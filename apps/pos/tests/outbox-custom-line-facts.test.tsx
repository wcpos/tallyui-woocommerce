import { cleanup, render } from '@testing-library/react';
import type { useOrderOutbox } from '@tallyui/pos';
import type { ContextType } from 'react';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OutboxProvider } from '../lib/sale/outbox-context';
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
