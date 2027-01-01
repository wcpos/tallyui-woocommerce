import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { CatalogueView } from '../components/catalogue-view';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { SEARCH_DEBOUNCE_MS } from '../lib/search-term';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const props: CatalogueViewProps = {
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', status: 'ready', onSignOut: () => {},
};

test('typing updates the box immediately and filters the products after the pause', () => {
  render(<CatalogueView {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Espres' } });
  expect(input.value).toBe('Espres');
  act(() => { vi.advanceTimersByTime(249); });
  for (const product of products) expect(screen.getByText(product.name)).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.getByText('Showing 1 of 3')).not.toBeNull();
  expect(screen.getByText('Espresso')).not.toBeNull();
});

test('a second key after 200 ms restarts the wait', () => {
  render(<CatalogueView {...props} />);
  const input = screen.getByPlaceholderText('Search products');
  fireEvent.change(input, { target: { value: 'Co' } });
  act(() => { vi.advanceTimersByTime(200); });
  fireEvent.change(input, { target: { value: 'Col' } });
  act(() => { vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1); });
  expect(screen.getByText('3 products')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.getByText('Showing 1 of 3')).not.toBeNull();
  expect(screen.getByText('Cold Brew')).not.toBeNull();
});

test('Clear filters discards a pending draft', () => {
  render(<CatalogueView {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'missing' } });
  act(() => { vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS); });
  fireEvent.change(input, { target: { value: 'Cold' } });
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  expect(input.value).toBe('');
  act(() => { vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS); });
  expect(input.value).toBe('');
  expect(screen.getByText('3 products')).not.toBeNull();
});

test('Enter immediately scans the code in the box', () => {
  const onScan = vi.fn(() => 'clear' as const);
  render(<CatalogueView {...props} onScan={onScan} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2000000000015' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onScan).toHaveBeenCalledWith('2000000000015', true);
  expect(input.value).toBe('');
  act(() => { vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS); });
  expect(input.value).toBe('');
});

test('a wedge scan does not say it was typed', () => {
  const onScan = vi.fn((_code: string, _typed?: boolean) => 'clear' as const);
  render(<CatalogueView {...props} onScan={onScan} />);
  act(() => {
    for (const key of [...'2000000000015', 'Enter']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(5);
    }
  });
  expect(onScan).toHaveBeenCalledTimes(1);
  expect(onScan.mock.calls[0][0]).toBe('2000000000015');
  expect(onScan.mock.calls[0][1]).toBeFalsy();
});
