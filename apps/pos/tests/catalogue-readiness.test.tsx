import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, expect, test, vi } from 'vitest';
import { CatalogueProvider, useCatalogue } from '../lib/catalogue/catalogue-context';

const mocks = vi.hoisted(() => ({ startCatalogue: vi.fn() }));
vi.mock('../lib/catalogue/start-catalogue', () => ({ startCatalogue: mocks.startCatalogue }));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, hold: vi.fn(), session: { site: { home: 'https://shop.test' }, tokens: { accessToken: 'access', user: { id: 2 } } } }),
}));

afterEach(() => { cleanup(); mocks.startCatalogue.mockReset(); });

function Status() {
  return <span data-testid="status">{useCatalogue().status}</span>;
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
