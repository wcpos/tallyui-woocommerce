import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { Customer, StoreOrder } from '@tallyui/core';
import { createTallyDatabase } from '@tallyui/database';
import { CatalogueView } from '../components/catalogue-view';
import { CouponsScreen } from '../components/coupons-screen';
import { CustomersScreen } from '../components/customers-screen';
import { OrdersTable } from '../components/orders-table';
import { ProductsScreen } from '../components/products-screen';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { memoryStorage } from './memory-storage';
import products from './fixtures/products.json';
import variations from './fixtures/variations.json';
import stores from './fixtures/stores.json';

const connector = createWooCommerceConnector();
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// jsdom has no layout. Report each flexible head's width to RNW, leaving fixed columns (null) alone.
type Measured = HTMLElement & { __reactLayoutHandler(event: { nativeEvent: { layout: { width: number } } }): void };
function measure(widths: (number | null)[], heads = screen.getAllByRole('columnheader')) {
  expect(heads).toHaveLength(widths.length);
  act(() => widths.forEach((width, i) => {
    if (width !== null) (heads[i] as Measured).__reactLayoutHandler({ nativeEvent: { layout: { width } } });
  }));
}

function expectWidths(rows: RegExp, widths: readonly (number | null | 'flex')[]) {
  const cells = screen.getAllByTestId(rows).map(row => within(row).getAllByRole('cell'));
  for (const nodes of [screen.getAllByRole('columnheader'), ...cells]) {
    expect(nodes).toHaveLength(widths.length);
    widths.forEach((width, i) => {
      const { style } = nodes[i];
      if (width === null) expect(style.cssText).toBe('');
      else if (width === 'flex') {
        expect(style.width).toBe('');
        expect(style.flexGrow).toBe('1');
        expect(style.minWidth).toBe('64px');
      } else {
        expect(style.width).toBe(`${width}px`);
        expect(style.flexBasis).toBe(`${width}px`);
      }
    });
  }
}

function widen(testID: string, label: string) {
  const handle = screen.getByTestId(testID);
  expect(handle).toBe(screen.getByRole('separator', { name: `Resize ${label} column` }));
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
}

const store: StoreOrder[] = ['901', '902'].map((id, i) => ({
  id, reference: id, status: 'on-hold', placedAt: `2026-11-1${i}T10:00:00Z`,
  currency: 'USD', pricesIncludeTax: false, customer: null,
  lines: [], fees: [], shipping: [], coupons: [], taxLines: [], refunds: [], payments: [],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 0,
}));
const orderWidths = [160, 110, 125, 130, null, 140, 150, 155, null];

test('Orders keeps class widths until resized, then aligns all rows and placeholders with the heads', () => {
  const onOpen = vi.fn();
  const view = render(<OrdersTable local={[]} store={store} onOpen={onOpen} />);
  measure(orderWidths);
  expectWidths(/^history-row-/, orderWidths.map(() => null));
  expect(screen.queryByTestId('orders-resize-created_via')).toBeNull();
  expect(screen.queryByTestId('orders-resize-total')).toBeNull();
  const heads = screen.getAllByRole('columnheader');
  for (const i of [4, 7, 8]) expect(within(heads[i]).queryByRole('separator')).toBeNull();

  widen('orders-resize-number', 'Order Number');
  const resized = [160, 126, 125, 130, null, 140, 150, 'flex', null] as const;
  expectWidths(/^history-row-/, resized);
  view.rerender(<OrdersTable local={[]} store={[]} placeholder onOpen={onOpen} />);
  expectWidths(/^orders-skeleton-row-/, resized);
});

test('Orders keeps the changed width when another column is hidden', () => {
  const props = { local: [], store, onOpen: vi.fn() };
  const view = render(<OrdersTable {...props} />);
  measure(orderWidths);
  widen('orders-resize-number', 'Order Number');
  view.rerender(<OrdersTable {...props} visible={['number', 'customer_id', 'date_created_gmt', 'created_via', 'cashier', 'payment_method', 'total']} />);
  expectWidths(/^history-row-/, [126, 125, 130, null, 140, 150, 'flex', null]);
});

test('Enter and ArrowDown on an Orders handle leave the focused order alone', () => {
  const onOpen = vi.fn();
  render(<OrdersTable local={[]} store={store} onOpen={onOpen} />);
  fireEvent.keyDown(screen.getByTestId('orders-keyboard'), { key: 'ArrowDown' });
  const first = screen.getByTestId('history-keyrow-902');
  expect(document.activeElement).toBe(first);
  const handle = screen.getByTestId('orders-resize-number');
  fireEvent.keyDown(handle, { key: 'Enter' });
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  expect(onOpen).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(first);
  expect(first.tabIndex).toBe(0);
});

test('Customers keeps Email and Billing aligned through a new search and its skeleton rows', async () => {
  const customers = [{ id: '7', name: 'Gee Four', email: 'gee@example.com' }, { id: '9', name: 'Ada Lovelace', email: 'ada@example.com' }];
  let finish!: (rows: Customer[]) => void;
  const search = (query: string) => query ? new Promise<Customer[]>(resolve => { finish = resolve; }) : Promise.resolve(customers);
  render(<CustomersScreen source={{ search, create: vi.fn() }} createBlockedReason={undefined} onBack={vi.fn()} />);
  await screen.findByTestId('customers-row-7');
  measure([null, 100, 120, 200, 220, 140, null]);
  expect(screen.queryByTestId('customers-resize-avatar_url')).toBeNull();
  expect(within(screen.getAllByRole('columnheader')[0]).queryByRole('separator')).toBeNull();
  widen('customers-resize-email', 'Email');
  const widths = [null, 100, 120, 216, 220, 'flex', null] as const;
  expectWidths(/^customers-row-\d+$/, widths);
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'ada' } });
  await screen.findByTestId('customers-skeleton');
  expectWidths(/^customers-skeleton-row-/, widths);
  await act(async () => finish([customers[1]]));
  expect(screen.getByTestId('customers-row-9')).toBeTruthy();
  expect(screen.queryByTestId('customers-row-7')).toBeNull();
  expectWidths(/^customers-row-\d+$/, widths);
});

test('Coupons resizes Code and keeps its ascending sort', async () => {
  const db = await createTallyDatabase({ connector, name: `resize_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  try {
    await db.coupons.bulkInsert(['Zeta', 'alpha'].map((code, id) => ({
      uuid: `c-${id + 1}`, id: id + 1, code, discount_type: 'percent', amount: '10', used_by: [], status: 'publish',
      date_created_gmt: '2026-03-01T10:00:00', usage_count: 3,
    })));
    render(<CouponsScreen coupons={db.coupons} currency="USD" locale="en_US" onBack={vi.fn()} />);
    await screen.findByTestId('coupons-row-Zeta');
    fireEvent.click(screen.getByTestId('data-table-header-code'));
    expect(screen.getByTestId('data-table-sort-code-asc')).toBeTruthy();
    measure([140, 200, 105, 110, 210, 115, 120]);
    widen('coupons-resize-code', 'Code');
    expectWidths(/^coupons-row-/, [140, 216, 105, 110, 210, 115, 'flex']);
    expect(screen.getByTestId('data-table-sort-code-asc')).toBeTruthy();
    expect(screen.getAllByTestId(/^coupons-row-/).map(row => row.dataset.testid)).toEqual(['coupons-row-alpha', 'coupons-row-Zeta']);
  } finally {
    cleanup();
    await db.close();
  }
});

function resizeProductName(sortable: boolean) {
  const heads = screen.getAllByTestId(/^product-table-head-/);
  measure(heads.map(() => 150), heads);
  const rows = () => screen.getAllByTestId(/^product-row-/).map(row => row.dataset.testid);
  const before = rows();
  const sort = () => screen.queryAllByTestId(/^product-table-sort-.*-(asc|desc)$/).map(node => node.dataset.testid);
  const expected = sortable ? ['product-table-sort-name-asc'] : [];
  expect(sort()).toEqual(expected);
  fireEvent.keyDown(screen.getByTestId('product-table-resize-name'), { key: 'ArrowLeft' });
  expect(screen.getByTestId('product-table-head-name').style.width).toBe('134px');
  expect(sort()).toEqual(expected);
  expect(rows()).toEqual(before);
}

test('Products and its variations pane resize without changing the sort', () => {
  const shirt = { ...products[2], variation_docs: variations.documents.map(doc => doc.payload) };
  render(<ProductsScreen products={[products[0], shirt]} connector={connector} currency="USD" locale="en_US" onBack={vi.fn()} />);
  resizeProductName(true);
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(screen.getByTestId('products-variations-body')).toBeTruthy();
  resizeProductName(false);
});

test('the till table resizes without changing the sort', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', view: 'table' }));
  render(<CatalogueView connector={connector} currency={stores[0].currency} products={products}
    storeName={stores[0].name} cashierName="Paul" status="ready" onSignOut={vi.fn()} />);
  resizeProductName(true);
});
