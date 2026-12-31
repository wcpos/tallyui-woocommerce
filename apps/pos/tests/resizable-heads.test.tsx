import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { Customer, StoreOrder } from '@tallyui/core';
import { createTallyDatabase } from '@tallyui/database';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import { CouponsScreen } from '../components/coupons-screen';
import { CustomersScreen } from '../components/customers-screen';
import { OrdersScreen } from '../components/orders-screen';
import { OrdersTable } from '../components/orders-table';
import { ProductsScreen } from '../components/products-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { OutboxProvider } from '../lib/sale/outbox-context';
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
  vi.useRealTimers();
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
        // Shrinks below 64 px, so a narrow table keeps its right edge in view.
        expect(style.flexShrink).toBe('1');
        expect(style.minWidth).toBe('0px');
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
const orderWidths = [160, 110, 125, 200, null, 130, null, 140, 150, 155, null];

async function widenOrderNumber() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const list = vi.fn<OrderHistorySource['list']>(async (_, search) => ({ orders: search ? [] : store, hasMore: false }));
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
        <OrdersScreen onBack={vi.fn()} history={{ list }} storeName={stores[0].name} cashierName="Paul" />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByTestId('history-row-901');
  measure(orderWidths);
  widen('orders-resize-number', 'Order Number');
  expect(screen.getByTestId('orders-head-number').style.width).toBe('126px');
}

test('OrdersScreen keeps Order Number wide after clearing a search with no results', async () => {
  await widenOrderNumber();
  fireEvent.change(screen.getByPlaceholderText('Search Orders'), { target: { value: 'nope' } });
  expect(await screen.findByText('No orders match these filters')).not.toBeNull();
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  await screen.findByTestId('history-row-901');
  measure(orderWidths);
  expect(screen.getByTestId('orders-head-number').style.width).toBe('126px');
  expect(screen.getByTestId('history-901-number').style.width).toBe('126px');
});

test('OrdersScreen keeps Order Number wide after returning from a receipt', async () => {
  await widenOrderNumber();
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 901');
  expect(screen.queryByTestId('orders-table')).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: 'Back' }).find(button => button.dataset.testid !== 'orders-back')!);
  fireEvent.click(screen.getByTestId('order-modal-close'));
  measure(orderWidths);
  expect(screen.getByTestId('orders-head-number').style.width).toBe('126px');
  expect(screen.getByTestId('history-901-number').style.width).toBe('126px');
});

test('Orders keeps class widths until resized, then aligns all rows and placeholders with the heads', () => {
  const onOpen = vi.fn();
  const view = render(<OrdersTable local={[]} store={store} onOpen={onOpen} />);
  measure(orderWidths);
  expectWidths(/^history-row-/, orderWidths.map(() => null));
  expect(screen.queryByTestId('orders-resize-customer_note')).toBeNull();
  expect(screen.queryByTestId('orders-resize-created_via')).toBeNull();
  expect(screen.queryByTestId('orders-resize-total')).toBeNull();
  const heads = screen.getAllByRole('columnheader');
  for (const i of [4, 6, 9, 10]) expect(within(heads[i]).queryByRole('separator')).toBeNull();

  widen('orders-resize-number', 'Order Number');
  const resized = [160, 126, 125, 200, null, 130, null, 140, 150, 'flex', null] as const;
  expectWidths(/^history-row-/, resized);
  view.rerender(<OrdersTable local={[]} store={[]} placeholder onOpen={onOpen} />);
  expectWidths(/^orders-skeleton-row-/, resized);
});

test('Orders still stops narrowing a column at 64 px', () => {
  render(<OrdersTable local={[]} store={store} onOpen={vi.fn()} />);
  measure(orderWidths.map((width, i) => i === 1 ? 70 : width));
  for (let press = 0; press < 2; press++) {
    fireEvent.keyDown(screen.getByTestId('orders-resize-number'), { key: 'ArrowLeft' });
    expect(screen.getByTestId('orders-head-number').style.width).toBe('64px');
  }
});

test('Orders keeps the changed width when another column is hidden', () => {
  const props = { local: [], store, onOpen: vi.fn() };
  const view = render(<OrdersTable {...props} />);
  measure(orderWidths);
  widen('orders-resize-number', 'Order Number');
  view.rerender(<OrdersTable {...props} visible={['number', 'customer_id', 'date_created_gmt', 'created_via', 'cashier', 'payment_method', 'total']} />);
  expectWidths(/^history-row-/, [126, 125, 130, null, 140, 150, 'flex', null]);
});

// The padding and least-width classes a head or cell hands to its View, merged: those of the nearest component above
// `element` that has a className (react-native-web keeps it off the DOM, where the `div` has its own `css-` classes).
type Fiber = { memoizedProps?: { className?: unknown }; return?: Fiber };
function widthClasses(element: HTMLElement): string[] {
  const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'))!;
  let fiber = (element as unknown as Record<string, Fiber>)[key].return;
  while (fiber && typeof fiber.memoizedProps?.className !== 'string') fiber = fiber.return;
  return String(fiber?.memoizedProps?.className).split(/\s+/).filter(name => /^(px-|min-w-)/.test(name)).sort();
}
// The default Orders columns in order: the head's id, and the classes its head and cells hold.
const orderClasses: [string, string[]][] = [['status', ['min-w-[100px]', 'px-3']], ['number', ['px-3']], ['customer_id', ['px-3']], ['billing', ['px-3']],
  ['customer_note', ['px-0']], ['date_created_gmt', ['min-w-[100px]', 'px-3']], ['created_via', ['px-0']], ['cashier', ['px-3']],
  ['payment_method', ['min-w-[60px]', 'px-3']], ['total', ['px-3']]];
const cellClasses = (row: string) => within(screen.getByTestId(row)).getAllByRole('cell').map(widthClasses);

test("Orders heads and cells hold v2's px-3, icon columns px-0, and Status, Date Created and Payment Method alone a least width", () => {
  render(<OrdersTable local={[]} store={store.slice(0, 1)} onOpen={vi.fn()} />);
  expect(orderClasses.map(([id]) => [id, widthClasses(screen.getByTestId(`orders-head-${id}`))])).toEqual(orderClasses);
  expect(widthClasses(screen.getAllByRole('columnheader')[orderClasses.length])).toEqual(['px-4']);
  // The last cell holds the open button.
  expect(cellClasses('history-row-901')).toEqual([...orderClasses.map(([, classes]) => classes), ['px-0']]);
});

test('Orders skeleton cells hold the same padding and least widths', () => {
  render(<OrdersTable local={[]} store={[]} placeholder onOpen={vi.fn()} />);
  expect(cellClasses('orders-skeleton-row-0')).toEqual([...orderClasses.map(([, classes]) => classes), ['px-4']]);
});

test('a resized Orders table takes the least width off Status and Date Created', () => {
  render(<OrdersTable local={[]} store={store} onOpen={vi.fn()} />);
  measure(orderWidths);
  widen('orders-resize-number', 'Order Number');
  for (const id of ['orders-head-status', 'history-901-status', 'orders-head-date_created_gmt', 'history-901-date']) {
    expect(screen.getByTestId(id).style.minWidth, id).toBe('0px');
  }
});

test.each([['static', undefined], ['pressed', vi.fn()]])('the %s Date Created head holds px-3 and its least width', (_, onSort) => {
  render(<OrdersTable local={[]} store={store} onSort={onSort} onOpen={vi.fn()}
    sorts={[{ key: 'date', direction: 'asc' }, { key: 'date', direction: 'desc' }]} />);
  expect(screen.queryByTestId('data-table-header-date_created_gmt') !== null).toBe(onSort !== undefined);
  expect(widthClasses(screen.getByTestId('orders-head-date_created_gmt'))).toEqual(['min-w-[100px]', 'px-3']);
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

test('the till keeps the cart column fixed and widens Product Name in the head and first row', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', view: 'table' }));
  render(<CatalogueView connector={connector} currency={stores[0].currency} products={products}
    storeName={stores[0].name} cashierName="Paul" status="ready" onSignOut={vi.fn()} inCartCounts={new Map()} onSelect={vi.fn()} />);
  const cart = screen.getByTestId('product-table-head-in_cart');
  expect(cart.style.width).toBe('92px');
  expect(within(cart).queryByRole('separator')).toBeNull();
  expect(within(screen.getByTestId('product-table-head-category')).queryByRole('separator')).toBeNull();
  measure([150, 150, 150, 150, null], screen.getAllByTestId(/^product-table-head-/));
  fireEvent.keyDown(screen.getByTestId('product-table-resize-name'), { key: 'ArrowRight' });
  expect(screen.getByTestId('product-table-head-name').style.width).toBe('166px');
  const first = screen.getAllByTestId(/^product-row-/)[0];
  expect(within(first).getAllByRole('cell')[0].style.width).toBe('166px');
});

test('the till keeps the drill column fixed while widening Product Name without cart counts', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', view: 'table' }));
  render(<CatalogueView connector={connector} currency={stores[0].currency} products={products}
    storeName={stores[0].name} cashierName="Paul" status="ready" onSignOut={vi.fn()} onAddEntry={vi.fn()} />);
  const drill = screen.getByTestId('product-table-head-drill');
  expect(drill.style.width).toBe('68px');
  expect(within(drill).queryByRole('separator')).toBeNull();
  measure([150, 150, 150, 150, null], screen.getAllByTestId(/^product-table-head-/));
  fireEvent.keyDown(screen.getByTestId('product-table-resize-name'), { key: 'ArrowRight' });
  expect(screen.getByTestId('product-table-head-name').style.width).toBe('166px');
});
