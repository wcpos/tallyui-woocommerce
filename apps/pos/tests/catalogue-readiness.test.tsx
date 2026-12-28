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
  const { status, productsLoaded } = useCatalogue();
  return <><span data-testid="status">{status}</span><span data-testid="loaded">{String(productsLoaded)}</span></>;
}

test('R6: status goes ready, syncing, ready around a products Clear and Refresh', async () => {
  const productsReady$ = new BehaviorSubject(false);
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: of([]) }) } },
    notice$: of(undefined), productsReady$, stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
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

test('the products count as loaded once read, and some are stored or their download has ended', async () => {
  const productsReady$ = new BehaviorSubject(true);
  const stored$ = new Subject<{ toJSON(): object }[]>();
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: stored$ }) } },
    notice$: of(undefined), productsReady$, stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  });
  render(<CatalogueProvider><Status /></CatalogueProvider>);
  const loaded = () => screen.getByTestId('loaded').textContent;
  // Ready before the stored products were read.
  await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'));
  expect(loaded()).toBe('false');
  act(() => { productsReady$.next(false); stored$.next([]); });
  expect(loaded()).toBe('false');
  act(() => stored$.next([{ toJSON: () => ({ id: 1, name: 'Tea' }) }]));
  expect(loaded()).toBe('true');
  // A Clear and Refresh empties them.
  act(() => stored$.next([]));
  expect(loaded()).toBe('false');
  // A store without products: the end of the download speaks last, then the query.
  act(() => productsReady$.next(true));
  expect(loaded()).toBe('true');
  act(() => stored$.next([]));
  expect(loaded()).toBe('true');
});
