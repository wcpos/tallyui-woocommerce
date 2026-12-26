import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ConnectorUnauthorizedError } from '@tallyui/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { firstValueFrom } from 'rxjs';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { loadSession, saveSession, SessionExpiredError, type Session } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { CatalogueProvider, useCatalogue } from '../lib/catalogue/catalogue-context';
import { startCatalogue, type Catalogue } from '../lib/catalogue/start-catalogue';
import { START_REQUEST_TIMEOUT_MS } from '../lib/online/fetch-with-deadline';
import { useTillStoreSettings } from '../lib/sale/use-till-store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';
import { memoryStorage } from './memory-storage';

const TOO_LATE = 'The store did not answer in 30 seconds.';
let session: Session;
let catalogue: Catalogue | undefined;

beforeEach(() => {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  session = {
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 't1', refreshToken: 'refresh', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
  };
  for (const key of ['localStorage', 'sessionStorage']) vi.stubGlobal(key, memoryStorage());
});

afterEach(async () => {
  cleanup();
  await catalogue?.stop();
  catalogue = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** After the first `answered`, the store goes silent on this route or fails as specified.
 *  Returns the signals for those requests. As in a browser, abort ends a pending request or body. */
function storeSilentOn(silent: string, answered = 0, failure?: 'stalls' | 'breaks off' | 'offline') {
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const { pathname, searchParams } = new URL(String(input));
    if (pathname.endsWith(silent) && answered-- <= 0) {
      const signal = init?.signal;
      signals.push(signal);
      if (failure === 'offline') throw new TypeError('Failed to fetch');
      if (failure) {
        return new Response(new ReadableStream({
          start(body) {
            if (failure === 'breaks off') body.error(new TypeError('Body broke off'));
            else if (signal?.aborted) body.error(signal.reason);
            else signal?.addEventListener('abort', () => body.error(signal.reason));
          },
        }), { status: 401 });
      }
      return new Promise<Response>((_, reject) => {
        if (signal?.aborted) reject(signal.reason);
        else signal?.addEventListener('abort', () => reject(signal.reason));
      });
    }
    // This store has no time zone, so its settings ask /site for one.
    if (pathname.endsWith('/stores')) return Response.json(stores);
    if (pathname.endsWith('/cashier/2')) return Response.json({ id: 2, capabilities: ['create_customers'] });
    if (pathname.endsWith('/status')) return Response.json({ capabilities: ['order_payments_list'] });
    if (pathname.endsWith('/site')) return Response.json({ wcpos_version: '2.1.0' });
    if (pathname.endsWith('/coupons') || pathname.endsWith('/taxes/classes')) return Response.json([]);
    if (pathname.endsWith('/variations')) {
      const included = searchParams.get('include')?.split(',').map(Number) ?? [];
      return Response.json({ documents: variations.documents.filter(({ id }) => included.includes(id)), meta: {} });
    }
    if (!pathname.endsWith('/products')) throw new Error(`Unexpected request: ${pathname}`);
    const modifiedAfter = searchParams.get('modified_after');
    const matching = products.filter(product => !modifiedAfter || product.date_modified_gmt > modifiedAfter);
    const offset = Number(searchParams.get('offset') ?? 0);
    return Response.json(matching.slice(offset, offset + Number(searchParams.get('per_page'))),
      { headers: { 'X-WP-Total': String(matching.length) } });
  }));
  return signals;
}

/** Takes the limit of each start request into the test's hand: `pass` ends every one that was not cleared. */
function holdLimits() {
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  const limits = new Map<unknown, () => void>();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay?: number, ...args: []) => {
    if (delay !== START_REQUEST_TIMEOUT_MS) return set(run, delay, ...args);
    const id = {};
    limits.set(id, run);
    return id;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(id => { if (!limits.delete(id)) clear(id); });
  return () => act(async () => {
    const due = [...limits.values()];
    limits.clear();
    due.forEach(run => run());
  });
}

/** Time enough for whatever does not wait for the store. */
const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });

/** Starts on a store silent on `silent` after the first `answered`, which the start then asks `times` times, one after the other. */
async function startPast(silent: string, times: number, answered = 0, onProgress?: (percent: number) => void): Promise<Catalogue> {
  const signals = storeSilentOn(silent, answered);
  const pass = holdLimits();
  const ended = vi.fn();
  const start = startCatalogue(session, { storage: getRxStorageMemory(), onProgress });
  start.then(ended, ended);
  for (let asked = 1; asked <= times; asked++) {
    await waitFor(() => expect(signals).toHaveLength(asked));
    await settle();
    expect(ended).not.toHaveBeenCalled();
    await pass();
  }
  return start;
}

async function expectProductsSync({ db, replication }: Catalogue) {
  await replication.awaitInitialReplication();
  expect(await db.products.find().exec()).toHaveLength(products.length);
}

test('S1: the till opens when /site never answers, and keeps the permission gates', async () => {
  // Once for the registry and once for the capabilities.
  catalogue = await startPast('/site', 2);
  expect(catalogue.cashier).toEqual({ known: true, granted: ['create_customers'], registry: true });
  await expectProductsSync(catalogue);
});

test.each([
  { silent: '/status', answered: 0 },
  // The start's own request is answered, the connector's is not.
  { silent: '/stores', answered: 1 },
])('S2: the start fails when the connector\'s $silent never answers', async ({ silent, answered }) => {
  const onProgress = vi.fn();
  await expect(startPast(silent, 1, answered, onProgress)).rejects.toThrow(TOO_LATE);
  expect(onProgress).toHaveBeenLastCalledWith(25);
});

test('S2: the till opens when the cashier\'s permissions never come', async () => {
  catalogue = await startPast('/cashier/2', 1);
  expect(catalogue.cashier.known).toBe(false);
  expect(catalogue.capabilities?.multiplePayments).toBe(true);
  await expectProductsSync(catalogue);
});

test('S3: the start fails when /stores never answers', async () => {
  await expect(startPast('/stores', 1)).rejects.toThrow(TOO_LATE);
});

test('S4: the products download has no limit', async () => {
  const signals = storeSilentOn('/products');
  const pass = holdLimits();
  catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  await waitFor(() => expect(signals.length).toBeGreaterThan(0));
  const asked = signals.length;
  for (let round = 0; round < 2; round++) { await pass(); await settle(); }
  expect(signals).toHaveLength(asked);
  expect(signals.filter(signal => signal?.aborted)).toEqual([]);
  expect(await firstValueFrom(catalogue.notice$)).toBeUndefined();
  expect(await firstValueFrom(catalogue.productsReady$)).toBe(false);
});

test.each([
  { silent: '/taxes/classes', asked: 1, after: 'error' },
  // Once for the time zone and once for the capabilities.
  { silent: '/site', asked: 2, after: 'ready' },
])('S5: the store settings go from loading to $after when $silent never answers', async ({ silent, asked, after }) => {
  const signals = storeSilentOn(silent);
  const pass = holdLimits();
  const { result } = renderHook(() => useTillStoreSettings(session));
  await waitFor(() => expect(signals).toHaveLength(asked));
  await settle();
  expect(result.current.state).toBe('loading');
  await pass();
  await waitFor(() => expect(result.current.state).toBe(after));
});

test('S6: a refresh that never answers keeps the session and lets the start go on', async () => {
  session.tokens.expiresAt = Math.floor(Date.now() / 1000) + 60;
  saveSession(session);
  const signals = storeSilentOn('/auth/refresh');
  const pass = holdLimits();
  function Probe() {
    const { ready, held, session: current } = useSession();
    return <span data-testid="session">{JSON.stringify({ ready, held, token: current?.tokens.accessToken })}</span>;
  }
  render(<SessionProvider><Probe /></SessionProvider>);
  const shown = () => JSON.parse(screen.getByTestId('session').textContent!);
  await waitFor(() => expect(signals).toHaveLength(1));
  await settle();
  expect(shown()).toEqual({ ready: false, held: false, token: 't1' });
  await pass();
  await waitFor(() => expect(shown()).toEqual({ ready: true, held: false, token: 't1' }));
  expect(loadSession()).toEqual(session);
});

test.each([
  { from: 'start', body: 'stalls' },
  { from: 'start', body: 'breaks off' },
  { from: 'connector', body: 'stalls' },
  { from: 'connector', body: 'breaks off' },
] as const)('S7: a 401 on /stores for the $from stops the start at once when its body $body', async ({ from, body }) => {
  storeSilentOn('/stores', from === 'start' ? 0 : 1, body);
  const pass = holdLimits();
  const start = startCatalogue(session, { storage: getRxStorageMemory() });
  if (from === 'start') {
    await expect(start).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(start).rejects.not.toHaveProperty('status');
  } else {
    await expect(start).rejects.toBeInstanceOf(ConnectorUnauthorizedError);
    await expect(start).rejects.toHaveProperty('status', 401);
  }
  await pass();
});

test('S7b: a stalled 401 on the connector\'s /stores holds the session and offers Log in without Try again', async () => {
  saveSession(session);
  storeSilentOn('/stores', 1, 'stalls');
  const pass = holdLimits();
  function Notice() {
    const { error, status } = useCatalogue();
    const { held } = useSession();
    return <><CatalogueUnavailable message={error ?? status} /><span data-testid="held">{String(held)}</span></>;
  }
  render(<SessionProvider><CatalogueProvider><Notice /><SessionHoldBanner /></CatalogueProvider></SessionProvider>);
  await screen.findByText('The store did not accept this sign-in. Log in again to load the catalogue.');
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  expect(screen.queryByTestId('catalogue-error-retry')).toBeNull();
  await pass();
});

test('S8: a 401 on /auth/refresh holds the session before the limit even when its body stalls', async () => {
  session.tokens.expiresAt = Math.floor(Date.now() / 1000) + 60;
  saveSession(session);
  const signals = storeSilentOn('/auth/refresh', 0, 'stalls');
  const pass = holdLimits();
  const { result } = renderHook(() => useSession(), { wrapper: SessionProvider });
  await waitFor(() => expect(result.current).toMatchObject({ ready: true, held: true, session }));
  expect(signals).toHaveLength(1);
  expect(loadSession()).toEqual(session);
  await pass();
});

test('S9: the till opens when /status refuses the connection', async () => {
  const signals = storeSilentOn('/status', 0, 'offline');
  catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  expect(signals).toHaveLength(1);
  await expectProductsSync(catalogue);
});
