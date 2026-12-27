import { act, cleanup, render, waitFor } from '@testing-library/react';
import { outboxLogger, type useOrderOutbox } from '@tallyui/pos';
import type { ContextType } from 'react';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadSession, saveCashiers, saveSession } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import stores from './fixtures/stores.json';

let captured: Parameters<typeof useOrderOutbox>[0] | undefined;
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  const useOrderOutbox: typeof pos.useOrderOutbox = options => {
    captured = options;
    return pos.useOrderOutbox(options);
  };
  return { ...pos, useOrderOutbox };
});

beforeEach(() => {
  captured = undefined;
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ready(capabilities: Catalogue['capabilities']): ContextType<typeof CatalogueContext> {
  return { catalogue: { capabilities } as unknown as Catalogue, products: [], productsLoaded: true, status: 'ready' };
}

function harness(value: ContextType<typeof CatalogueContext>) {
  return (
    <SessionProvider>
      <CatalogueContext.Provider value={value}>
        <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>{null}</OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>
  );
}

test("the outbox reads the catalogue's customLineFacts", () => {
  render(harness(ready({ orderCreate: 14, customLineFacts: { virtual: true, downloadable: true } })));
  expect(captured?.getCustomLineFacts?.()).toEqual({ virtual: true, downloadable: true });
});

test('the outbox reads the latest catalogue on each call', () => {
  const { rerender } = render(harness(ready({ orderCreate: 14, customLineFacts: { virtual: true } })));
  const firstGetter = captured?.getCustomLineFacts;
  expect(firstGetter?.()).toEqual({ virtual: true });
  rerender(harness(ready({ orderCreate: 13 })));
  expect(firstGetter?.()).toBeUndefined();
  expect(captured?.getCustomLineFacts?.()).toBeUndefined();
});

test('without the capability the outbox gets a function that returns undefined', () => {
  render(harness(ready({ orderCreate: 14 })));
  expect(typeof captured?.getCustomLineFacts).toBe('function');
  expect(captured?.getCustomLineFacts?.()).toBeUndefined();
});

test('with no catalogue yet the function returns undefined', () => {
  render(harness({ catalogue: null, products: [], productsLoaded: false, status: 'idle' }));
  expect(captured?.getCustomLineFacts?.()).toBeUndefined();
});

test('openFailed follows the cashier from A to B and back to A', async () => {
  const a = loadSession()!;
  const b = { ...a, tokens: { ...a.tokens, user: { id: 3, uuid: 'b', displayName: 'Sam' } } };
  saveCashiers({ [a.site.home]: [b] });
  const log = vi.spyOn(outboxLogger, 'error');
  const error = new Error('storage failed');
  const storage = getRxStorageMemory();
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async () => { throw error; };
  let auth!: ReturnType<typeof useSession>;
  let box!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  const seenByB: boolean[] = [];
  function Probe() {
    auth = useSession();
    const outbox = useOutbox();
    if (outbox.enabled) {
      box = outbox;
      if (auth.session?.tokens.user.uuid === 'b') seenByB.push(box.openFailed);
    }
    return null;
  }
  render(<SessionProvider><OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={storage}>
    <Probe />
  </OutboxProvider></SessionProvider>);
  await act(async () => {});
  await act(async () => {
    await expect(box.record({ payments: [], totalMinor: 0 } as never)).rejects.toBe(error);
  });
  expect.soft(box.openFailed).toBe(true);
  expect(box.orders).toBeNull();
  storage.createStorageInstance = create;
  await act(async () => { await auth.switchCashier('b'); });
  await waitFor(() => expect(box.orders).not.toBeNull());
  expect.soft(seenByB[0]).toBe(false);
  expect.soft(box.openFailed).toBe(false);

  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  storage.createStorageInstance = async params => { await held; return create(params); };
  await act(async () => { await auth.switchCashier(a.tokens.user.uuid); });
  expect(auth.session?.tokens.user.uuid).toBe(a.tokens.user.uuid);
  expect(box.orders).toBeNull();
  expect.soft(box.openFailed).toBe(false);
  release();
  await waitFor(() => expect(box.orders).not.toBeNull());
  expect(log.mock.calls).toEqual([['Order store could not open', { error: error.message }]]);
});

test('openFailed turns true after 20 seconds of opening, for the cashier whose store it is (#799)', async () => {
  const a = loadSession()!;
  saveCashiers({ [a.site.home]: [{ ...a, tokens: { ...a.tokens, user: { id: 3, uuid: 'b', displayName: 'Sam' } } }] });
  const storage = getRxStorageMemory();
  storage.createStorageInstance = () => new Promise(() => {});
  let auth!: ReturnType<typeof useSession>;
  let failed: boolean | undefined;
  function Probe() {
    auth = useSession();
    const outbox = useOutbox();
    failed = outbox.enabled ? outbox.openFailed : undefined;
    return null;
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    render(<SessionProvider><OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={storage}>
      <Probe />
    </OutboxProvider></SessionProvider>);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(failed).toBe(true);
    await act(async () => { await auth.switchCashier('b'); });
    expect(auth.session?.tokens.user.uuid).toBe('b');
    expect(failed).toBe(false);
    act(() => { vi.advanceTimersByTime(19_999); });
    expect(failed).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(failed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test('keeps the order across a keyed remount', async () => {
  const storage = getRxStorageMemory();
  let orders!: ReturnType<typeof useOrderOutbox>['orders'];
  function Probe() {
    const outbox = useOutbox();
    orders = outbox.enabled ? outbox.orders : null;
    return null;
  }
  const provider = (key: number) => (
    <SessionProvider>
      <OutboxProvider key={key} transportFor={() => ({ send: vi.fn() })} storage={storage}>
        <Probe />
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender, unmount } = render(provider(1));
  await waitFor(() => expect(orders).not.toBeNull());
  const first = orders!;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await act(async () => {
    await first.insert({
      id, commandId: crypto.randomUUID(), createdAt: now, updatedAt: now, syncStatus: 'applied',
      currency: 'EUR', pricesIncludeTax: false, lines: [], payments: [], customer: null,
      subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 0,
      taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
    });
  });
  rerender(provider(2));
  await waitFor(() => expect(orders).not.toBeNull());
  expect(orders).not.toBe(first);
  expect((await orders!.findOne(id).exec())?.id).toBe(id);
  unmount();
  await waitFor(() => expect(orders!.database.closed).toBe(true));
});
