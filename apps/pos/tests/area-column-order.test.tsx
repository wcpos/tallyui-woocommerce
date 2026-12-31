// The cashier's column order (PARITY 47; v2's ui-settings/columns-form.tsx drags, here Move up and Move down): each
// area's table draws its columns in the order of its display settings, and the order is stored with the switches.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { StoreOrder } from '@tallyui/core';
import { createTallyDatabase } from '@tallyui/database';
import { PortalHost } from '@tallyui/primitives';
import { CouponsScreen } from '../components/coupons-screen';
import { CustomersScreen } from '../components/customers-screen';
import { OrdersScreen } from '../components/orders-screen';
import { ProductsScreen } from '../components/products-screen';
import { areaColumnsKey, moveItem, normalizeAreaColumns, type AreaId } from '../lib/area-columns';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { normalizeCatalogueColumns } from '../lib/catalogue/catalogue-view-state';
import { OutboxProvider } from '../lib/sale/outbox-context';
import { memoryStorage } from './memory-storage';

const connector = createWooCommerceConnector();

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const texts = (nodes: HTMLElement[]) => nodes.map(node => node.textContent?.replace(/ [▲▼]$/, '')).filter(Boolean);
const headers = () => texts(screen.getAllByRole('columnheader'));
const cells = (row: string) => texts(within(screen.getByTestId(row)).getAllByRole('cell'));
const open = (area: AreaId) => fireEvent.click(screen.getByTestId(`${area}-bar-display`));
const button = (area: AreaId, id: string, way: 'up' | 'down') => screen.getByTestId(`${area}-display-column-${id}-${way}`);
const move = (area: AreaId, id: string, way: 'up' | 'down') => fireEvent.click(button(area, id, way));
const disabled = (area: AreaId, id: string, way: 'up' | 'down') => button(area, id, way).getAttribute('aria-disabled') === 'true';
const storedIds = (area: AreaId) => JSON.parse(localStorage.getItem(areaColumnsKey(area))!).map((row: { id: string }) => row.id);
const sheetIds = (area: AreaId) => Array.from(screen.getByTestId(`${area}-display-options`).querySelectorAll('[role="switch"]'))
  .map(node => node.getAttribute('data-testid')!.replace(`${area}-display-column-`, ''));

const storeOrder: StoreOrder = {
  id: '901', reference: '901', status: 'on-hold', placedAt: new Date(2026, 10, 10, 10, 0).toISOString(),
  currency: 'USD', pricesIncludeTax: false, customer: null, lines: [], fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 600 }],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600,
};

async function renderOrders() {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Shop', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  render(<SessionProvider><OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
    <OrdersScreen onBack={vi.fn()} history={{ list: async () => ({ orders: [storeOrder], hasMore: false }) }} storeName="Shop" cashierName="Paul" />
    <PortalHost />
  </OutboxProvider></SessionProvider>);
  await screen.findByTestId('history-row-901');
}

async function renderCustomers() {
  const customers = [{ id: '7', name: 'Gee Four', firstName: 'Gee', lastName: 'Four', email: 'gee@example.invalid', billing: { firstName: 'Gee', lastName: 'Four' } }];
  render(<><CustomersScreen source={{ search: vi.fn(async () => customers), create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} /><PortalHost /></>);
  await screen.findByTestId('customers-row-7');
}

test('Orders: Move up on Total draws it before Payment Method, stores it, keeps it over a remount, and Restore undoes it', async () => {
  await renderOrders();
  expect(headers()).toEqual(['Status', 'Order Number', 'Customer', 'Billing Address', 'Date Created', 'Cashier', 'Payment Method', 'Total']);
  expect(cells('history-row-901').slice(-2)).toEqual(['Cash', '$6.00']);
  const moved = ['Status', 'Order Number', 'Customer', 'Billing Address', 'Date Created', 'Cashier', 'Total', 'Payment Method'];
  open('orders');
  move('orders', 'total', 'up');
  expect(headers()).toEqual(moved);
  expect(cells('history-row-901').slice(-2)).toEqual(['$6.00', 'Cash']);
  expect(storedIds('orders')).toEqual(['status', 'number', 'customer_id', 'billing', 'shipping', 'customer_note', 'date_created_gmt', 'date_modified_gmt',
    'date_completed_gmt', 'date_paid_gmt', 'created_via', 'cashier', 'total', 'payment_method', 'receipt']);

  cleanup();
  await renderOrders();
  expect(headers()).toEqual(moved);
  open('orders');
  fireEvent.click(screen.getByTestId('orders-display-restore'));
  expect(headers()).toEqual(['Status', 'Order Number', 'Customer', 'Billing Address', 'Date Created', 'Cashier', 'Payment Method', 'Total']);
  expect(storedIds('orders')).toEqual(['status', 'number', 'customer_id', 'billing', 'shipping', 'customer_note', 'date_created_gmt', 'date_modified_gmt',
    'date_completed_gmt', 'date_paid_gmt', 'created_via', 'cashier', 'payment_method', 'total', 'receipt']);
});

test('Customers: Move down on First Name puts Last Name first, in the header and the cells', async () => {
  await renderCustomers();
  expect(cells('customers-row-7')).toEqual(['GF', 'Gee', 'Four', 'gee@example.invalid', 'Gee Four']);
  open('customers');
  move('customers', 'first_name', 'down');
  expect(headers()).toEqual(['Last Name', 'First Name', 'Email', 'Billing Address', 'Date Created']);
  expect(cells('customers-row-7')).toEqual(['GF', 'Four', 'Gee', 'gee@example.invalid', 'Gee Four']);
});

test("Products: Price moved before Product changes the header, and Product's display switches stay under it", () => {
  const tea = { id: 1, name: 'Tea', type: 'simple', status: 'publish', sku: 'SKU-1', price: '10.00', regular_price: '12.00', sale_price: '',
    stock_status: 'instock', stock_quantity: null, manage_stock: false, categories: [], tags: [], images: [], variations: [], meta_data: [] };
  render(<><ProductsScreen products={[tea]} connector={connector} currency="USD" locale="en_US" onBack={vi.fn()} /><PortalHost /></>);
  open('products');
  for (let i = 0; i < 9; i++) move('products', 'price', 'up');
  expect(headers()).toEqual(['Price', 'Product', 'Stock', 'Stock Status', 'Categories', 'Regular Price', 'Sale Price']);
  expect(sheetIds('products').slice(0, 8)).toEqual(['image', 'id', 'price', 'price-tax', 'name', 'name-sku', 'name-barcode', 'name-attributes']);
});

test('Coupons: one move changes the header and the cells together', async () => {
  const db = await createTallyDatabase({ connector, name: `column_order_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  await db.coupons.bulkInsert([{ uuid: 'c-1', id: 1, code: '10off', discount_type: 'percent', amount: '10', description: 'Ten percent off',
    status: 'publish', date_created_gmt: '2026-03-01T10:00:00', usage_count: 3, usage_limit: 10, used_by: [] }]);
  render(<><CouponsScreen coupons={db.coupons} currency="USD" locale="en_US" onBack={vi.fn()} /><PortalHost /></>);
  await screen.findByTestId('coupons-row-10off');
  open('coupons');
  move('coupons', 'code', 'up');
  expect(headers()).toEqual(['Code', 'Active', 'Amount', 'Type', 'Description', 'Usage', 'Expiry Date']);
  expect(within(screen.getByTestId('coupons-row-10off')).getAllByTestId(/^coupons-cell-/).map(node => node.getAttribute('data-testid')))
    .toEqual(['code', 'active', 'amount', 'discount_type', 'description', 'usage_count', 'date_expires_gmt'].map(id => `coupons-cell-${id}-10off`));
  await db.close();
});

test("the first row's up and the last row's down are disabled, and follow a move", async () => {
  await renderOrders();
  open('orders');
  expect([disabled('orders', 'status', 'up'), disabled('orders', 'status', 'down')]).toEqual([true, false]);
  expect([disabled('orders', 'number', 'up'), disabled('orders', 'number', 'down')]).toEqual([false, false]);
  expect([disabled('orders', 'receipt', 'up'), disabled('orders', 'receipt', 'down')]).toEqual([false, true]);
  expect(screen.getByRole('button', { name: 'Move Order Number up' })).toBe(button('orders', 'number', 'up'));
  expect(screen.getByRole('button', { name: 'Move Order Number down' })).toBe(button('orders', 'number', 'down'));
  move('orders', 'number', 'up');
  expect([disabled('orders', 'number', 'up'), disabled('orders', 'status', 'up')]).toEqual([true, false]);
});

test('a switch keeps the moved order, and a hidden column moves and shows at its new place', async () => {
  await renderCustomers();
  open('customers');
  move('customers', 'last_name', 'up');
  fireEvent.click(screen.getByTestId('customers-display-column-email'));
  expect(headers()).toEqual(['Last Name', 'First Name', 'Billing Address', 'Date Created']);
  // ID is off by default; moved down, it stays hidden until its switch is turned on.
  move('customers', 'id', 'down');
  expect(headers()).toEqual(['Last Name', 'First Name', 'Billing Address', 'Date Created']);
  fireEvent.click(screen.getByTestId('customers-display-column-id'));
  expect(headers()).toEqual(['Last Name', 'ID', 'First Name', 'Billing Address', 'Date Created']);
  expect(storedIds('customers')).toEqual(['avatar_url', 'last_name', 'id', 'first_name', 'email', 'role', 'username', 'billing', 'shipping', 'date_created_gmt', 'date_modified_gmt']);
});

test('normalizeAreaColumns keeps the stored order and puts a missing column after its default neighbour', () => {
  const defaults = ['a', 'b', 'c', 'd'].map(id => ({ id, visible: true }));
  const ids = (raw: unknown) => normalizeAreaColumns(raw, defaults).map(row => row.id);
  expect(ids([{ id: 'c', visible: true }, { id: 'a', visible: true }])).toEqual(['c', 'd', 'a', 'b']);
  expect(ids([{ id: 'd', visible: true }, { id: 'c', visible: true }, { id: 'b', visible: true }])).toEqual(['a', 'd', 'c', 'b']);
  expect(normalizeAreaColumns([null, { id: 'b', visible: false }, { id: 'x', visible: true }, { id: 'a', visible: true }, { id: 'b', visible: true },
    { id: 'd', visible: true }, { id: 'c', visible: true }], defaults))
    .toEqual([{ id: 'b', visible: false }, { id: 'a', visible: true }, { id: 'd', visible: true }, { id: 'c', visible: true }]);
});

test('moveItem swaps neighbours, stops at both ends and never changes its argument', () => {
  const items = Object.freeze(['a', 'b', 'c']);
  expect(moveItem(items, 1, -1)).toEqual(['b', 'a', 'c']);
  expect(moveItem(items, 1, 1)).toEqual(['a', 'c', 'b']);
  expect(moveItem(items, 0, -1)).toEqual(['a', 'b', 'c']);
  expect(moveItem(items, 2, 1)).toEqual(['a', 'b', 'c']);
  expect(items).toEqual(['a', 'b', 'c']);
});

test('normalizeCatalogueColumns puts a missing Stock right after Price', () => {
  const stored = ['price', 'name', 'barcode', 'sku', 'category'].map(id => ({ id, visible: true }));
  expect(normalizeCatalogueColumns(stored).map(row => row.id)).toEqual(['price', 'stock', 'name', 'barcode', 'sku', 'category']);
});
