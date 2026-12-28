import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { PRODUCTS_COLUMNS, PRODUCTS_SORT_FIELDS, ProductsScreen } from '../components/products-screen';
import { saveAreaColumns } from '../lib/area-columns';
import { memoryStorage } from './memory-storage';
import fixtureProducts from './fixtures/products.json';
import { CARD_CLASSES, textPropsOf } from './classes-of';
import { COARSE, FINE, stubMatchMedia } from './match-media';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';

const connector = createWooCommerceConnector();

function product(id: number, name: string, fields: Record<string, unknown> = {}) {
  return {
    id, name, type: 'simple', status: 'publish', sku: `SKU-${id}`, price: '10.00', regular_price: '10.00', sale_price: '',
    on_sale: false, purchasable: true, stock_status: 'instock', stock_quantity: null, manage_stock: false,
    categories: [], images: [], variations: [], meta_data: [], ...fields,
  };
}

function variation(id: number, fields: Record<string, unknown> = {}) {
  return { id, status: 'publish', price: '10.00', regular_price: '10.00', sale_price: '', ...fields };
}

function setWidth(width: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
}

beforeEach(() => {
  setWidth(1000);
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderScreen(products: any[], onBack = vi.fn()) {
  // The chips' Select opens in a portal; the wrapper keeps the host across rerenders.
  const view = render(<ProductsScreen products={products} connector={connector} currency="USD" locale="en_US" onBack={onBack} />,
    { wrapper: ({ children }) => <>{children}<PortalHost /></> });
  return { ...view, onBack };
}

const rowIds = () => screen.queryAllByTestId(/^product-row-/).map(el => el.getAttribute('data-testid'));
const text = (testID: string) => screen.getByTestId(testID).textContent;
const typeSearch = (value: string) => fireEvent.change(screen.getByTestId('search-products'), { target: { value } });

test('the table shows v2 headers in order, and rows come name asc whatever the input order', () => {
  renderScreen([product(3, 'Cappuccino'), product(1, 'Tea'), product(2, 'Americano')]);
  expect(screen.getByTestId('screen-products')).not.toBeNull();
  expect(screen.getByRole('heading', { name: 'Products' })).not.toBeNull();
  const headers = screen.getAllByRole('columnheader').map(header => header.textContent?.replace(/ [▲▼]$/, ''));
  expect(headers).toEqual(['', 'Product', 'Stock', 'Stock Status', 'Categories', 'Price', 'Regular Price', 'Sale Price']);
  expect(rowIds()).toEqual(['product-row-2', 'product-row-3', 'product-row-1']);
});

test("v2's image column has no label, and every cell's content centres on the row", () => {
  renderScreen([product(1, 'Tea')]);
  expect(screen.getAllByRole('columnheader')[0].textContent).toBe('');
  expect(screen.queryByText(/^image$/i)).toBeNull();
  // v2's `hideLabel`: the head draws nothing but keeps the column's name, and it does not sort (`disableSort`).
  expect(screen.getByRole('columnheader', { name: 'Image' })).toBe(screen.getAllByRole('columnheader')[0]);
  expect(screen.queryByTestId('product-table-sort-image')).toBeNull();
  for (const id of ['image', 'name']) expect(classesOf(`product-cell-${id}-1`)).toEqual(['flex-1', 'justify-center']);
  expect(classesOf('product-cell-stock_status-1')).toEqual(['flex-1', 'justify-center', 'items-center']);
  expect(classesOf('product-cell-price-1')).toEqual(['flex-1', 'justify-center', 'items-end']);
});

// The head's classes, read off the View that took its columnheader role (TallyUI's TableHead).
function headClasses(label: string): string[] {
  const head = screen.getAllByRole('columnheader').find(el => el.textContent?.replace(/ [▲▼]$/, '') === label)!;
  const node = head as unknown as Record<string, unknown>;
  let fiber = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as
    { type?: unknown; memoizedProps?: { role?: string; className?: unknown }; return?: unknown } | undefined;
  for (; fiber; fiber = fiber.return as typeof fiber) {
    const { role, className } = fiber.memoizedProps ?? {};
    // The DOM node's own class is react-native-web's generated one; the View above it holds the uniwind classes.
    if (typeof fiber.type !== 'string' && role === 'columnheader' && typeof className === 'string') return className.split(/\s+/);
  }
  return [];
}

test("v2's aligns: Stock and Stock Status centre, the three prices sit right, on the head and the cell alike", () => {
  renderScreen([product(1, 'Tea', { manage_stock: true, stock_quantity: 4 })]);
  for (const id of ['stock_quantity', 'stock_status']) expect(classesOf(`product-cell-${id}-1`)).toContain('items-center');
  for (const id of ['price', 'regular_price', 'sale_price']) expect(classesOf(`product-cell-${id}-1`)).toContain('items-end');
  for (const label of ['Stock', 'Stock Status']) expect(headClasses(label)).toContain('items-center');
  for (const label of ['Price', 'Regular Price', 'Sale Price']) expect(headClasses(label)).toContain('items-end');
  expect(headClasses('Product')).not.toContain('items-center');
  expect(headClasses('Product')).not.toContain('items-end');
});

test('Regular Price and Sale Price heads do not sort; Price does', () => {
  renderScreen([
    product(1, 'Americano', { price: '30', regular_price: '30', sale_price: '' }),
    product(2, 'Beans', { price: '10', regular_price: '10', sale_price: '' }),
    product(3, 'Cortado', { price: '20', regular_price: '20', sale_price: '' }),
  ]);
  expect(screen.queryByTestId('product-table-sort-regular_price')).toBeNull();
  expect(screen.queryByTestId('product-table-sort-sale_price')).toBeNull();
  fireEvent.click(screen.getByText('Regular Price'));
  fireEvent.click(screen.getByText('Sale Price'));
  expect(rowIds()).toEqual(['product-row-1', 'product-row-2', 'product-row-3']);
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  expect(rowIds()).toEqual(['product-row-2', 'product-row-3', 'product-row-1']);
});

test('Price order survives reopening and the third tap restores name order on the next visit', () => {
  const products = [product(3, 'Cortado', { price: '20' }), product(1, 'Americano', { price: '30' }), product(2, 'Beans')];
  const tapPrice = () => fireEvent.click(screen.getByTestId('product-table-sort-price'));
  const first = renderScreen(products);
  tapPrice();
  first.unmount();
  const second = renderScreen(products);
  expect(rowIds()).toEqual(['product-row-2', 'product-row-3', 'product-row-1']);
  tapPrice();
  tapPrice();
  expect(rowIds()).toEqual(['product-row-3', 'product-row-1', 'product-row-2']);
  second.unmount();
  renderScreen(products);
  expect(rowIds()).toEqual(['product-row-1', 'product-row-2', 'product-row-3']);
});

test('Date Created sorts oldest first, then newest first, a product without a date last, and survives reopening', () => {
  saveAreaColumns('products', PRODUCTS_COLUMNS.map(column => ({ ...column, visible: column.visible || column.id === 'date_created_gmt' })));
  // By name: 1, 2, 3, 4.
  const products = [product(1, 'Americano', { date_created_gmt: null }), product(2, 'Beans', { date_created_gmt: '2026-10-05T22:20:33' }),
    product(3, 'Cortado', { date_created_gmt: '2026-12-01T08:00:00' }), product(4, 'Doppio', { date_created_gmt: '2025-12-31T23:59:59' })];
  const tapCreated = () => fireEvent.click(screen.getByTestId('product-table-sort-date_created_gmt'));
  const first = renderScreen(products);
  tapCreated();
  expect(rowIds()).toEqual(['product-row-4', 'product-row-2', 'product-row-3', 'product-row-1']);
  tapCreated();
  expect(rowIds()).toEqual(['product-row-3', 'product-row-2', 'product-row-4', 'product-row-1']);
  first.unmount();
  renderScreen(products);
  expect(rowIds()).toEqual(['product-row-3', 'product-row-2', 'product-row-4', 'product-row-1']);
});

test('only the fields accepted for a saved sort draw sort heads with all columns shown', () => {
  saveAreaColumns('products', PRODUCTS_COLUMNS.map(column => ({ ...column, visible: true })));
  renderScreen([product(1, 'Tea')]);
  const heads = PRODUCTS_COLUMNS.filter(({ id }) => screen.queryByTestId(`product-table-sort-${id}`));
  expect(heads.map(column => column.id)).toEqual(PRODUCTS_SORT_FIELDS);
});

test('Price still sorts for this visit when storage rejects writes', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
  renderScreen([product(2, 'Tea'), product(1, 'Beans', { price: '20' })]);
  expect(rowIds()).toEqual(['product-row-1', 'product-row-2']);
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  expect(rowIds()).toEqual(['product-row-2', 'product-row-1']);
});

test('the touch list keeps name order and leaves the saved table sort alone', () => {
  const products = [product(2, 'Tea'), product(1, 'Beans', { price: '20' })];
  const table = renderScreen(products);
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  table.unmount();
  setWidth(390);
  const touch = renderScreen(products);
  expect(screen.getAllByTestId(/^products-row-\d+$/).map(el => el.getAttribute('data-testid'))).toEqual(['products-row-1', 'products-row-2']);
  touch.unmount();
  setWidth(1000);
  renderScreen(products);
  expect(rowIds()).toEqual(['product-row-2', 'product-row-1']);
});

test('Stock Status sorts in stock, on backorder, out of stock ascending, and back descending', () => {
  renderScreen([
    product(1, 'Americano', { stock_status: 'onbackorder' }),
    product(2, 'Beans', { stock_status: 'instock' }),
    product(3, 'Cortado', { stock_status: 'outofstock' }),
  ]);
  fireEvent.click(screen.getByTestId('product-table-sort-stock_status'));
  expect(rowIds()).toEqual(['product-row-2', 'product-row-1', 'product-row-3']);
  fireEvent.click(screen.getByTestId('product-table-sort-stock_status'));
  expect(rowIds()).toEqual(['product-row-3', 'product-row-1', 'product-row-2']);
});

test('a variable product shows its variation count under the name, singular for one; a simple product shows none', () => {
  renderScreen([
    product(1, 'Hoodie', { type: 'variable', variations: [11, 12, 13] }),
    product(2, 'Mug', { type: 'variable', variations: [21] }),
    product(3, 'Sticker'),
  ]);
  expect(text('product-variations-1')).toBe('3 variations');
  expect(text('product-variations-2')).toBe('1 variation');
  expect(screen.queryByTestId('product-variations-3')).toBeNull();
});

test('stock: the managed quantity and its resolved badge; unmanaged shows a dash and follows stock_status', () => {
  renderScreen([
    product(1, 'Beans', { manage_stock: true, stock_quantity: 7, stock_status: 'instock' }),
    product(2, 'Filters', { manage_stock: true, stock_quantity: 0, stock_status: 'instock' }),
    product(3, 'Grinder', { manage_stock: false, stock_quantity: 4, stock_status: 'onbackorder' }),
  ]);
  expect(text('product-stock-quantity-1')).toBe('7');
  expect(text('product-stock-status-1')).toBe('In Stock');
  expect(text('product-stock-quantity-2')).toBe('0');
  expect(text('product-stock-status-2')).toBe('Out of Stock');
  expect(text('product-stock-quantity-3')).toBe('—');
  expect(text('product-stock-status-3')).toBe('On Backorder');
});

// react-native-web drops className from the DOM, so read it off the component that took the testID (as logs-screen.test).
type Fiber = { memoizedProps?: { testID?: string; className?: unknown }; return?: Fiber; alternate?: Fiber };
function classesOf(testID: string): string[] {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  const key = (prefix: string) => Object.keys(node).find(name => name.startsWith(prefix))!;
  const created = node[key('__reactFiber$')] as Fiber;
  let fiber: Fiber | undefined = created.memoizedProps === node[key('__reactProps$')] ? created : created.alternate;
  const found: string[] = [];
  for (; fiber; fiber = fiber.return) {
    const { className, testID: id } = fiber.memoizedProps ?? {};
    if (id === testID && typeof className === 'string') found.push(...className.split(/\s+/));
  }
  return found;
}

test('stock status is v2\'s dot and plain word: green In Stock, red Out of Stock, amber On Backorder; no badge', () => {
  renderScreen([
    product(1, 'Beans', { stock_status: 'instock' }),
    product(2, 'Filters', { stock_status: 'outofstock' }),
    product(3, 'Grinder', { stock_status: 'onbackorder' }),
  ]);
  expect(text('product-stock-status-1')).toBe('In Stock');
  expect(classesOf('product-stock-status-1-dot')).toEqual(expect.arrayContaining(['size-2', 'rounded-full', 'bg-success']));
  expect(classesOf('product-stock-status-2-dot')).toContain('bg-destructive');
  expect(classesOf('product-stock-status-2-dot')).not.toContain('bg-success');
  expect(classesOf('product-stock-status-3-dot')).toContain('bg-warning');
  // A Badge is a filled, bordered pill; the status is a plain row.
  expect(classesOf('product-stock-status-1')).not.toContain('border');
  expect(classesOf('product-stock-status-1')).not.toContain('bg-success');
});

test('prices: price, regular and sale price as money in the store currency; an empty sale price shows nothing', () => {
  renderScreen([
    product(1, 'Beans', { price: '15', regular_price: '20', sale_price: '15', on_sale: true }),
    product(2, 'Filters', { price: '4.50', regular_price: '4.50', sale_price: '' }),
  ]);
  expect(text('product-price-1')).toBe('$15.00');
  expect(text('product-regular_price-1')).toBe('$20.00');
  expect(text('product-sale_price-1')).toBe('$15.00');
  expect(text('product-regular_price-2')).toBe('$4.50');
  expect(text('product-sale_price-2')).toBe('');
});

test('a variable product shows its variations\' range in Price, Regular Price and Sale Price as "min - max"', () => {
  renderScreen([product(1, 'Hoodie', {
    type: 'variable', price: '99', regular_price: '99', sale_price: '', variations: [11, 12, 13],
    variation_docs: [
      variation(11, { price: '25', regular_price: '25', sale_price: '' }),
      variation(12, { price: '57', regular_price: '60', sale_price: '57' }),
      variation(13, { status: 'draft', price: '5', regular_price: '5', sale_price: '5' }),
    ],
  })]);
  expect(text('product-price-1')).toBe('$25.00 - $57.00');
  expect(text('product-regular_price-1')).toBe('$25.00 - $60.00');
  expect(text('product-sale_price-1')).toBe('$57.00');
});

test('a variable product whose variations share a price shows one price', () => {
  renderScreen([product(1, 'Hoodie', {
    type: 'variable', price: '99', regular_price: '99', sale_price: '', variations: [11, 12],
    variation_docs: [
      variation(11, { price: '30', regular_price: '30', sale_price: '' }),
      variation(12, { price: '30', regular_price: '30', sale_price: '' }),
    ],
  })]);
  expect(text('product-price-1')).toBe('$30.00');
  expect(text('product-regular_price-1')).toBe('$30.00');
});

test('a variable product with no variation on sale shows an empty Sale Price, as v2 omits that range', () => {
  renderScreen([product(1, 'Hoodie', {
    type: 'variable', price: '99', regular_price: '99', sale_price: '', variations: [11, 12],
    variation_docs: [
      variation(11, { price: '20', regular_price: '20', sale_price: '' }),
      variation(12, { price: '40', regular_price: '40', sale_price: '' }),
    ],
  })]);
  expect(text('product-sale_price-1')).toBe('');
  expect(text('product-price-1')).toBe('$20.00 - $40.00');
});

test('a variable product\'s Sale Price counts only variations whose sale is active, as v2 does', () => {
  renderScreen([product(1, 'Hoodie', {
    type: 'variable', price: '99', regular_price: '99', sale_price: '', variations: [11, 12],
    variation_docs: [
      variation(11, { price: '25', regular_price: '30', sale_price: '25' }),
      // A scheduled sale that has ended: WooCommerce keeps sale_price, but price is back at regular.
      variation(12, { price: '40', regular_price: '40', sale_price: '35' }),
    ],
  })]);
  expect(text('product-sale_price-1')).toBe('$25.00');
  expect(text('product-price-1')).toBe('$25.00 - $40.00');
});

test('a variable product with no variation on an active sale shows an empty Sale Price, not the parent\'s', () => {
  renderScreen([product(1, 'Hoodie', {
    type: 'variable', price: '20', regular_price: '20', sale_price: '9', variations: [11, 12],
    variation_docs: [
      variation(11, { price: '20', regular_price: '20', sale_price: '' }),
      variation(12, { price: '40', regular_price: '40', sale_price: '35' }),
    ],
  })]);
  expect(text('product-sale_price-1')).toBe('');
});

test('sorting by Price puts a variable product by its lowest variation price', () => {
  renderScreen([
    product(1, 'Americano', { price: '30' }),
    product(2, 'Beanie', {
      type: 'variable', price: '99', regular_price: '99', sale_price: '', variations: [21, 22],
      variation_docs: [
        variation(21, { price: '20', regular_price: '20' }),
        variation(22, { price: '80', regular_price: '80' }),
      ],
    }),
    product(3, 'Cortado', { price: '50' }),
  ]);
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  expect(rowIds()).toEqual(['product-row-2', 'product-row-1', 'product-row-3']);
});

test('a simple product keeps its own prices, and a narrow row shows a variable product\'s range', () => {
  renderScreen([product(1, 'Beans', { price: '15', regular_price: '20', sale_price: '15' })]);
  expect(text('product-price-1')).toBe('$15.00');
  expect(text('product-regular_price-1')).toBe('$20.00');
  expect(text('product-sale_price-1')).toBe('$15.00');
  cleanup();
  setWidth(390);
  renderScreen([product(2, 'Hoodie', {
    type: 'variable', price: '99', regular_price: '99', sale_price: '', variations: [21, 22],
    variation_docs: [
      variation(21, { price: '25', regular_price: '25' }),
      variation(22, { price: '57', regular_price: '57' }),
    ],
  })]);
  // v2's phone row (row.tsx:136-143): an en dash (U+2013) with no spaces between min and max.
  expect(text('products-phone-price-2')).toBe('$25.00\u2013$57.00');
  expect(screen.getByTestId('products-row-2').textContent).not.toContain(' - ');
  expect(screen.getByTestId('products-row-2').textContent).not.toContain('$99.00');
});

test('out-of-stock, unpurchasable and unpublished products still list', () => {
  renderScreen([
    product(1, 'Beans'),
    product(2, 'Filters', { manage_stock: true, stock_quantity: 0, stock_status: 'outofstock' }),
    product(3, 'Grinder', { purchasable: false }),
    product(4, 'Kettle', { status: 'draft' }),
  ]);
  expect(rowIds()).toEqual(['product-row-1', 'product-row-2', 'product-row-3', 'product-row-4']);
  expect(text('data-table-count')).toBe('Showing 4 of 4');
});

test('search: a SKU match narrows the list and the footer counts shown against total', async () => {
  renderScreen(fixtureProducts);
  expect(screen.getByTestId('search-products').getAttribute('placeholder')).toBe('Search products');
  expect(rowIds()).toHaveLength(3);
  expect(text('data-table-count')).toBe('Showing 3 of 3');
  typeSearch(fixtureProducts[0].sku);
  await waitFor(() => expect(rowIds()).toEqual([`product-row-${fixtureProducts[0].id}`]));
  expect(text('data-table-count')).toBe('Showing 1 of 3');
});

test('no match: "Nothing here matches the filters", and Clear filters brings the rows back', async () => {
  renderScreen(fixtureProducts);
  typeSearch('no such product');
  await waitFor(() => expect(text('no-data-message-title')).toBe('Nothing here matches the filters'));
  expect(rowIds()).toHaveLength(0);
  fireEvent.click(within(screen.getByTestId('no-data-message')).getByRole('button', { name: 'Clear filters' }));
  expect(rowIds()).toHaveLength(3);
  expect((screen.getByTestId('search-products') as HTMLInputElement).value).toBe('');
});

test('no products: "No products yet" with its description', () => {
  renderScreen([]);
  expect(text('no-data-message-title')).toBe('No products yet');
  expect(text('no-data-message-description')).toBe('Products you add to the store will appear here.');
  expect(screen.queryByTestId('data-table-count')).toBeNull();
});

// v2 data-table/index.tsx:392-414 and index.test.tsx:106-116: an empty list mid-sync draws 5 skeleton rows.
function renderSyncing(products: any[], status: string) {
  const screenFor = (value: string) => (
    <CatalogueContext.Provider value={{ catalogue: null, products: [], status: value as 'syncing' }}>
      <ProductsScreen products={products} connector={connector} currency="USD" locale="en_US" onBack={() => {}} />
    </CatalogueContext.Provider>
  );
  const view = render(screenFor(status), { wrapper: ({ children }) => <>{children}<PortalHost /></> });
  return { ...view, settle: () => view.rerender(screenFor('idle')) };
}
const syncingRows = () => screen.queryAllByTestId(/^products-syncing-row-/);

test('first sync: an empty store shows v2\'s 5 skeleton rows, not "No products yet"', () => {
  renderSyncing([], 'syncing');
  const rows = screen.getByTestId('products-syncing-rows');
  expect(rows.getAttribute('aria-busy')).toBe('true');
  expect(rows.getAttribute('aria-label')).toBe('Loading products…');
  expect(syncingRows()).toHaveLength(5);
  expect(within(syncingRows()[0]).queryAllByTestId(/^products-syncing-bar-/).map(el => el.getAttribute('data-testid')))
    .toEqual(['image', 'name', 'stock_quantity', 'stock_status', 'categories', 'price', 'regular_price', 'sale_price']
      .map(id => `products-syncing-bar-${id}`));
  expect(screen.queryByTestId('no-data-message-title')).toBeNull();
  expect(screen.queryByText('No products yet')).toBeNull();
  expect(screen.queryByTestId('data-table-count')).toBeNull();
});

test('first sync on a phone: 5 skeleton rows of an image square and two bars', () => {
  setWidth(390);
  renderSyncing([], 'syncing');
  expect(syncingRows()).toHaveLength(5);
  // react-native-web drops className: read the shape, the square then a column of two bars, and no table cells.
  for (const row of syncingRows()) {
    expect(row.children).toHaveLength(2);
    expect(row.children[0].children).toHaveLength(0);
    expect(row.children[1].children).toHaveLength(2);
  }
  expect(screen.queryAllByTestId(/^products-syncing-bar-/)).toHaveLength(0);
  expect(screen.queryByText('No products yet')).toBeNull();
});

test('the sync settles with no products: "No products yet", no skeleton rows', () => {
  const { settle } = renderSyncing([], 'syncing');
  expect(syncingRows()).toHaveLength(5);
  settle();
  expect(screen.queryByTestId('products-syncing-rows')).toBeNull();
  expect(text('no-data-message-title')).toBe('No products yet');
});

test('products while the sync runs: the rows draw as now, no skeleton', () => {
  renderSyncing([product(1, 'Tea'), product(2, 'Americano')], 'syncing');
  expect(rowIds()).toEqual(['product-row-2', 'product-row-1']);
  expect(screen.queryByTestId('products-syncing-rows')).toBeNull();
  expect(screen.queryByTestId('data-table-sync-active')).not.toBeNull();
});

test('live: rerendering with a new products array adds the new row', () => {
  const first = [product(1, 'Beans')];
  const { rerender } = renderScreen(first);
  expect(rowIds()).toEqual(['product-row-1']);
  expect(text('data-table-count')).toBe('Showing 1 of 1');
  rerender(<ProductsScreen products={[...first, product(2, 'Aeropress')]} connector={connector} currency="USD" locale="en_US" onBack={() => {}} />);
  expect(rowIds()).toEqual(['product-row-2', 'product-row-1']);
  expect(text('data-table-count')).toBe('Showing 2 of 2');
});

test('narrow window: a list row per product with name, price and stock badge; Back calls onBack', () => {
  setWidth(400);
  const { onBack } = renderScreen([
    product(1, 'Tea', { price: '3' }),
    product(2, 'Beans', { price: '12.5', manage_stock: true, stock_quantity: 0 }),
  ]);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getAllByTestId(/^products-row-\d+$/).map(el => el.getAttribute('data-testid'))).toEqual(['products-row-2', 'products-row-1']);
  const beans = within(screen.getByTestId('products-row-2'));
  expect(beans.getByText('Beans')).not.toBeNull();
  expect(beans.getByText('$12.50')).not.toBeNull();
  expect(beans.getByText('0 · Out of Stock')).not.toBeNull();
  const tea = within(screen.getByTestId('products-row-1'));
  expect(tea.getByText('Tea')).not.toBeNull();
  expect(tea.getByText('$3.00')).not.toBeNull();
  expect(tea.getByText('In Stock')).not.toBeNull();
  expect(screen.queryByTestId('products-back')).toBeNull();
});

test('a phone row shows the SKU under the name and the managed quantity in its stock badge', () => {
  setWidth(400);
  renderScreen([product(1, 'Tea', { manage_stock: true, stock_quantity: 7 })]);
  const sku = screen.getByTestId('products-phone-sku-1');
  expect(sku.textContent).toBe('SKU-1');
  expect(screen.getByText('Tea').compareDocumentPosition(sku) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(text('product-stock-status-1')).toBe('7 · In Stock');
  expect(within(screen.getByTestId('products-row-1')).getByText('$10.00')).not.toBeNull();
});

// v2 list-row/index.tsx:31,54-65 and products/row.tsx:154-159: min-h-14 px-3 py-2, the name in regular weight on one
// line, the SKU in variant="key" (text-sm text-muted-foreground).
test("phone rows are v2's list-row size: min-h-14 px-3 py-2, a regular-weight name and a text-sm SKU", () => {
  setWidth(390);
  renderScreen([product(1, 'Tea'), product(3, 'Shirt', {
    type: 'variable', sku: '', variations: [31],
    attributes: [{ id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S'] }],
    variation_docs: [variation(31, { sku: 'SH-S', attributes: [{ name: 'Size', option: 'S' }] })],
  })]);
  for (const cls of ['min-h-14', 'px-3', 'py-2']) expect(classesOf('products-row-1')).toContain(cls);
  expect(classesOf('products-row-1')).not.toContain('px-4');
  expect(classesOf('products-row-1')).not.toContain('py-3');
  const name = textPropsOf(within(screen.getByTestId('products-row-1')).getByText('Tea'));
  expect(name.classes).toContain('text-foreground');
  expect(name.classes).not.toContain('font-medium');
  expect(name.numberOfLines).toBe(1);
  expect(classesOf('products-phone-sku-1')).toEqual(expect.arrayContaining(['text-sm', 'text-muted-foreground']));
  fireEvent.click(screen.getByTestId('product-variations-3'));
  for (const cls of ['min-h-14', 'px-3', 'py-2']) expect(classesOf('products-row-31')).toContain(cls);
  expect(classesOf('products-phone-sku-31')).toContain('text-sm');
});

test("the wide table's name keeps font-medium", () => {
  setWidth(1280);
  renderScreen([product(1, 'Tea')]);
  expect(textPropsOf(screen.getByText('Tea')).classes).toContain('font-medium');
});

test('a phone row draws v2\'s price column: even-width figures, a single price with no dash, and a muted chevron', () => {
  setWidth(400);
  renderScreen([product(1, 'Tea')]);
  expect(text('products-phone-price-1')).toBe('$10.00');
  expect(text('products-phone-price-1')).not.toMatch(/[-\u2013]/);
  expect(classesOf('products-phone-figures-1')).toContain('tabular-nums');
  expect(within(screen.getByTestId('products-row-1')).getByTestId('products-row-chevron-1')).not.toBeNull();
  expect(classesOf('products-row-chevron-1')).toContain('text-muted-foreground');
});

test('a drilled variation row at phone width ends in the chevron with an even-width price', () => {
  setWidth(400);
  renderScreen([product(3, 'Shirt', {
    type: 'variable', sku: '', variations: [31],
    attributes: [{ id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S'] }],
    variation_docs: [variation(31, { attributes: [{ name: 'Size', option: 'S' }] })],
  })]);
  fireEvent.click(screen.getByTestId('product-variations-3'));
  expect(text('products-phone-price-31')).toBe('$10.00');
  expect(classesOf('products-phone-figures-31')).toContain('tabular-nums');
  expect(within(screen.getByTestId('products-row-31')).getByTestId('products-row-chevron-31')).not.toBeNull();
});

test('a phone row without a SKU draws no SKU line, and unmanaged stock shows the word alone', () => {
  setWidth(400);
  renderScreen([product(2, 'Beans', { sku: '' })]);
  expect(screen.queryByTestId('products-phone-sku-2')).toBeNull();
  expect(text('product-stock-status-2')).toBe('In Stock');
});

test('a variation row at phone width shows its SKU and the managed quantity, and none for a variation without them', () => {
  setWidth(400);
  renderScreen([product(3, 'Shirt', {
    type: 'variable', sku: '', variations: [31, 32],
    attributes: [{ id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M'] }],
    variation_docs: [
      variation(31, { sku: 'SH-S', manage_stock: true, stock_quantity: 4, attributes: [{ name: 'Size', option: 'S' }] }),
      variation(32, { attributes: [{ name: 'Size', option: 'M' }] }),
    ],
  })]);
  fireEvent.click(screen.getByTestId('product-variations-3'));
  expect(text('products-phone-sku-31')).toBe('SH-S');
  expect(text('product-stock-status-31')).toBe('4 · In Stock');
  expect(screen.queryByTestId('products-phone-sku-32')).toBeNull();
  expect(text('product-stock-status-32')).toBe('In Stock');
});

const [espresso, coldBrew] = fixtureProducts;
const onSalePill = () => screen.getByTestId('filter-pill-on_sale');

test('the chips start off: every product lists, out of stock too, and the stock chip reads Stock Status', () => {
  renderScreen([product(1, 'Beans'), product(2, 'Filters', { stock_status: 'outofstock' }), product(3, 'Grinder', { stock_status: 'onbackorder' })]);
  expect(rowIds()).toEqual(['product-row-1', 'product-row-2', 'product-row-3']);
  expect(text('data-table-count')).toBe('Showing 3 of 3');
  expect(text('filter-pill-stock_status')).toBe('Stock Status');
  expect(screen.queryByTestId('filter-pill-remove-stock_status')).toBeNull();
  expect(onSalePill().getAttribute('aria-pressed')).toBe('false');
});

test('On Sale leaves the on-sale products and the footer follows; pressing it again brings every product back', () => {
  renderScreen(fixtureProducts);
  fireEvent.click(onSalePill());
  expect(onSalePill().getAttribute('aria-pressed')).toBe('true');
  expect(rowIds()).toEqual([`product-row-${coldBrew.id}`]);
  expect(text('data-table-count')).toBe('Showing 1 of 3');
  fireEvent.click(onSalePill());
  expect(onSalePill().getAttribute('aria-pressed')).toBe('false');
  expect(rowIds()).toHaveLength(3);
  expect(text('data-table-count')).toBe('Showing 3 of 3');
});

test('Category leaves that category, and with a search only products that match both', async () => {
  renderScreen(fixtureProducts);
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  fireEvent.click(screen.getByTestId('category-option-25'));
  expect(text('filter-pill-categories')).toBe('Coffee');
  expect(rowIds()).toEqual([`product-row-${coldBrew.id}`, `product-row-${espresso.id}`]);
  expect(text('data-table-count')).toBe('Showing 2 of 3');
  typeSearch(espresso.sku);
  await waitFor(() => expect(rowIds()).toEqual([`product-row-${espresso.id}`]));
  expect(text('data-table-count')).toBe('Showing 1 of 3');
});

test('a chip and a search that leave nothing: "Nothing here matches the filters", and Clear filters clears both', async () => {
  renderScreen(fixtureProducts);
  fireEvent.click(onSalePill());
  typeSearch(espresso.sku);
  await waitFor(() => expect(text('no-data-message-title')).toBe('Nothing here matches the filters'));
  fireEvent.click(within(screen.getByTestId('no-data-message')).getByRole('button', { name: 'Clear filters' }));
  expect(rowIds()).toHaveLength(3);
  expect(text('data-table-count')).toBe('Showing 3 of 3');
  expect((screen.getByTestId('search-products') as HTMLInputElement).value).toBe('');
  expect(onSalePill().getAttribute('aria-pressed')).toBe('false');
});

test('the Category chip offers every product\'s categories, not only the shown ones', () => {
  renderScreen(fixtureProducts);
  fireEvent.click(onSalePill());
  expect(rowIds()).toEqual([`product-row-${coldBrew.id}`]);
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  // Merch (27) is carried only by the T-Shirt, which On Sale hides.
  expect(screen.getAllByTestId(/^category-option-/).map(el => el.getAttribute('data-testid')))
    .toEqual(['category-option-25', 'category-option-27']);
});

test("at 1280 the table sits on v2's card, and the count row sits under it, outside it", () => {
  setWidth(1280);
  renderScreen([product(1, 'Tea'), product(2, 'Americano')]);
  const surface = screen.getByTestId('products-table-surface');
  expect(classesOf('products-table-surface')).toEqual(expect.arrayContaining(CARD_CLASSES));
  expect(surface.contains(screen.getByTestId('products-body'))).toBe(true);
  const count = screen.getByTestId('data-table-count');
  expect(screen.getByTestId('data-table-caption-inset').contains(count)).toBe(true);
  expect(surface.contains(count)).toBe(false);
});

// v2 list-frame/index.tsx:158: the row follows the pointer, not the width.
test("a touch tablet at 1024 gets the touch rows; a mouse at 1024 keeps the table", () => {
  setWidth(1024);
  stubMatchMedia({ ...COARSE });
  renderScreen([product(1, 'Tea')]);
  expect(screen.getByTestId('products-phone-figures-1')).not.toBeNull();
  expect(screen.queryByRole('table')).toBeNull();
  cleanup();
  stubMatchMedia({ ...FINE });
  renderScreen([product(1, 'Tea')]);
  expect(screen.getByRole('table')).not.toBeNull();
  expect(screen.queryByTestId('products-phone-figures-1')).toBeNull();
});

// react-native-web drops a ScrollView's horizontal and contentContainerClassName from the DOM, so read the props of the
// component that took the testID (as product-settings-sheet.test's contentClassesOf).
function scrollerPropsOf(testID: string): Record<string, unknown> {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  type ScrollFiber = { memoizedProps?: Record<string, unknown>; return?: ScrollFiber };
  for (let fiber = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as ScrollFiber | undefined; fiber; fiber = fiber.return) {
    const props = fiber.memoizedProps ?? {};
    if (props.testID === testID && props.horizontal !== undefined) return props;
  }
  return {};
}

test("at 390 the filter chips sit on v2's ChipRow: one horizontal scroller, no wrap, inside the gutter row", () => {
  setWidth(390);
  renderScreen([product(1, 'Tea')]);
  const scroller = screen.getByTestId('products-chip-row');
  expect(screen.getByTestId('products-filter-row').contains(scroller)).toBe(true);
  expect(scroller.contains(screen.getByTestId('filter-chips'))).toBe(true);
  const props = scrollerPropsOf('products-chip-row');
  expect(props.horizontal).toBe(true);
  expect(props.showsHorizontalScrollIndicator).toBe(false);
  expect(String(props.contentContainerClassName).split(/\s+/)).toEqual(['items-center', 'gap-2']);
  expect(classesOf('filter-chips')).not.toContain('flex-wrap');
});

test('a touch row that throws while it is built shows the bar in place of the list; the search stays', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setWidth(390);
  renderScreen([product(1, 'Hoodie', { type: 'variable', variations: [11], variation_docs: [variation(11, { price: 25 })] })]);
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.queryByTestId('products-row-1')).toBeNull();
  expect(screen.getByTestId('search-products')).not.toBeNull();
  expect(screen.getByTestId('products-filter-row')).not.toBeNull();
});

// The variation's option is not a string: variationName throws for it, and nothing in the product's own row reads it.
const brokenVariationShirt = () => product(3, 'Shirt', { type: 'variable', variations: [31],
  variation_docs: [variation(31, { attributes: [{ name: 'Size', option: 42 }] })] });

test('a touch variation row that throws shows the bar under the crumb; Escape and the crumb go back to the products', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setWidth(390);
  renderScreen([brokenVariationShirt()]);
  for (const goBack of [
    () => fireEvent.keyDown(screen.getByTestId('products-crumb-row'), { key: 'Escape' }),
    () => fireEvent.click(screen.getByTestId('products-breadcrumb-back')),
  ]) {
    fireEvent.click(screen.getByTestId('product-variations-3'));
    expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
    expect(screen.queryByTestId('products-row-31')).toBeNull();
    expect(screen.getByTestId('products-crumb-row')).not.toBeNull();
    goBack();
    expect(screen.getByTestId('products-row-3')).not.toBeNull();
    expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  }
});

test('a table variation row that throws shows the bar under the crumb', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setWidth(1280);
  renderScreen([brokenVariationShirt()]);
  expect(rowIds()).toEqual(['product-row-3']);
  fireEvent.click(screen.getByTestId('product-variations-3'));
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.queryByTestId('products-variations-body')).toBeNull();
  expect(screen.getByTestId('products-crumb-row')).not.toBeNull();
});

test('the strip stays usable when a variation throws and filtering it out restores the rows', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setWidth(1280);
  renderScreen([product(3, 'Shirt', { type: 'variable', variations: [31, 32],
    attributes: [{ name: 'Size', variation: true, options: ['S', 'M'] }],
    variation_docs: [
      variation(31, { attributes: [{ name: 'Size', option: 42 }] }),
      variation(32, { attributes: [{ name: 'Size', option: 'M' }] }),
    ] })]);
  fireEvent.click(screen.getByTestId('product-variations-3'));
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  const strip = screen.getByTestId('products-variation-filters');
  fireEvent.click(within(strip).getByTestId('variation-filter-Size'));
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-M'));
  expect(screen.getByTestId('products-variation-filters')).toBe(strip);
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  expect(rowIds()).toEqual(['product-row-32']);
});
