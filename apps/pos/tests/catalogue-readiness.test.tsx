import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { afterEach, expect, test, vi } from 'vitest';
import { CatalogueProvider, useCatalogue } from '../lib/catalogue/catalogue-context';

const mocks = vi.hoisted(() => ({ startCatalogue: vi.fn() }));
vi.mock('../lib/catalogue/start-catalogue', () => ({ startCatalogue: mocks.startCatalogue }));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, hold: vi.fn(), session: { site: { home: 'https://shop.test' }, tokens: { accessToken: 'access', user: { id: 2 } } } }),
}));

afterEach(() => { cleanup(); mocks.startCatalogue.mockReset(); });

function Status() {
  const { status, productsLoaded, productsDownloaded } = useCatalogue();
  return <><span data-testid="status">{status}</span><span data-testid="loaded">{String(productsLoaded)}</span><span data-testid="downloaded">{String(productsDownloaded)}</span></>;
}

test('R6: status goes ready, syncing, ready around a products Clear and Refresh', async () => {
  const productsReady$ = new BehaviorSubject(false);
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: of([]) }) } },
    cashier$: of(), notice$: of(undefined), productsReady$, productsDownloaded$: of(false), stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  });
  render(<CatalogueProvider><Status /></CatalogueProvider>);
  const status = () => screen.getByTestId('status').textContent;
  await waitFor(() => expect(status()).toBe('syncing'));
  act(() => productsReady$.next(true));
  expect(status()).toBe('ready');
  act(() => productsReady$.next(false));
  expect(status()).toBe('syncing');
  act(() => productsReady$.next(true));
  expect(status()).toBe('ready');
});

/** A started catalogue at ready, its products not read yet; the test drives what it stores and says. */
async function startedCatalogue(downloaded: boolean) {
  const productsReady$ = new BehaviorSubject(true);
  const productsDownloaded$ = new BehaviorSubject(downloaded);
  const stored$ = new Subject<{ toJSON(): object }[]>();
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: stored$ }) } },
    cashier$: of(), notice$: of(undefined), productsReady$, productsDownloaded$, stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  });
  render(<CatalogueProvider><Status /></CatalogueProvider>);
  await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'));
  return { productsReady$, productsDownloaded$, stored$, loaded: () => screen.getByTestId('loaded').textContent };
}
const tea = { toJSON: () => ({ id: 1, name: 'Tea' }) };

test('the products count as loaded once read, and some are stored or their download has ended', async () => {
  const { productsDownloaded$, stored$, loaded } = await startedCatalogue(true);
  // The download ended before the stored products were read.
  expect(loaded()).toBe('false');
  act(() => { productsDownloaded$.next(false); stored$.next([]); });
  expect(loaded()).toBe('false');
  act(() => stored$.next([tea]));
  expect(loaded()).toBe('true');
  // Some are stored, but the download has not ended.
  expect(screen.getByTestId('downloaded').textContent).toBe('false');
  // A Clear and Refresh empties them.
  act(() => stored$.next([]));
  expect(loaded()).toBe('false');
  // A store without products: the end of the download speaks last, then the query.
  act(() => productsDownloaded$.next(true));
  expect(loaded()).toBe('true');
  expect(screen.getByTestId('downloaded').textContent).toBe('true');
  act(() => stored$.next([]));
  expect(loaded()).toBe('true');
});

test('T4: with no product in the store, a Clear and Refresh of the coupons alone leaves the products loaded throughout', async () => {
  const { productsReady$, stored$, loaded } = await startedCatalogue(true);
  act(() => stored$.next([]));
  expect(loaded()).toBe('true');
  act(() => productsReady$.next(false));
  expect(screen.getByTestId('status').textContent).toBe('syncing');
  expect(loaded()).toBe('true');
  act(() => productsReady$.next(true));
  expect(loaded()).toBe('true');
});

test('T5: a Clear and Refresh of the products leaves them not loaded until their new download ends', async () => {
  const { productsReady$, productsDownloaded$, stored$, loaded } = await startedCatalogue(true);
  act(() => stored$.next([tea]));
  expect(loaded()).toBe('true');
  act(() => { productsReady$.next(false); productsDownloaded$.next(false); });
  // The till still holds the old products.
  expect(loaded()).toBe('true');
  act(() => stored$.next([]));
  expect(loaded()).toBe('false');
  // Ready alone does not load them.
  act(() => productsReady$.next(true));
  expect(loaded()).toBe('false');
  act(() => productsDownloaded$.next(true));
  expect(loaded()).toBe('true');
});

test('the context follows cashier$ on the same catalogue object', async () => {
  const cashier$ = new BehaviorSubject({ known: true, granted: ['a'] });
  const catalogue = {
    db: { products: { find: () => ({ $: of([]) }) } }, cashier$,
    notice$: of(undefined), productsReady$: of(true), productsDownloaded$: of(true), stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  };
  mocks.startCatalogue.mockResolvedValue(catalogue);
  let context!: ReturnType<typeof useCatalogue>;
  function Probe() { context = useCatalogue(); return null; }
  render(<CatalogueProvider><Probe /></CatalogueProvider>);
  await waitFor(() => expect(context.cashier).toEqual({ known: true, granted: ['a'] }));
  act(() => cashier$.next({ known: true, granted: ['b'] }));
  expect(context.cashier).toEqual({ known: true, granted: ['b'] });
  expect(context.catalogue).toBe(catalogue);
});
