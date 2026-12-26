import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { CATALOGUE_VIEW_DEFAULTS, CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { FILTER_BAR_ORDER_KEY } from '../lib/catalogue/filter-bar-order';
import { QUICK_FILTERS_KEY } from '../lib/catalogue/quick-filters';
import type { QuickFilter, QuickFilterCondition, QuickFilterSort } from '../lib/catalogue/quick-filters';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';

// The fixture, in stock: Espresso 80 (3.00) and Cold Brew 84 (4.00, on sale) in Coffee 25, T-Shirt 102 (25.00) in Merch 27.
// Added: Iced Espresso 92 (6.00) in Coffee, and two sold out, Decaf 90 in Coffee and Old Mug 91 in Clearance.
const soldOut = { stock_status: 'outofstock', stock_quantity: 0 };
const catalogue = [...products, { ...products[0], id: 92, name: 'Iced Espresso', sku: 'ICE', price: '6.00', regular_price: '6.00' },
  { ...products[0], ...soldOut, id: 90, name: 'Decaf', sku: 'DEC' },
  { ...products[0], ...soldOut, id: 91, name: 'Old Mug', sku: 'MUG', categories: [{ id: 40, name: 'Clearance' }] }];

const quick = (id: string, label: string, conditions: QuickFilterCondition[], sort?: QuickFilterSort): QuickFilter =>
  ({ id, type: 'quick', label, conditions, ...(sort ? { sort } : {}) });
const breakfast = quick('coffee', 'Breakfast', [{ field: 'categories', value: [25] }]);
const strong = quick('strong', 'Strong', [{ field: 'search', value: 'Espresso' }], { field: 'price', dir: 'desc' });
const dear = quick('dear', 'Dearest first', [], { field: 'price', dir: 'desc' });
const merch = quick('merch', 'Shirts', [{ field: 'categories', value: [27] }]);
const inStock = quick('in', 'On the shelf', [{ field: 'stock_status', value: 'instock' }]);
const out = quick('out', 'Sold out', [{ field: 'stock_status', value: 'outofstock' }]);

const props: CatalogueViewProps = {
  connector: createWooCommerceConnector(), currency: stores[0].currency, products: catalogue,
  storeName: stores[0].name, cashierName: 'Paul', status: 'ready', onSignOut: () => {},
};

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(quickFilters: QuickFilter[], view: 'grid' | 'table' = 'grid') {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, view, browseBy: 'shortcuts' }));
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify(quickFilters));
  render(<><CatalogueView {...props} /><PortalHost /></>);
}
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const ids = (pattern: RegExp) => screen.queryAllByTestId(pattern).map(node => node.getAttribute('data-testid'));
const root = () => ids(/^browse-(all-products|term-\d+|shortcut-[a-z]+)$/);
const tiles = () => ids(/^product-tile-\d+$/).map(id => Number(id!.replace('product-tile-', '')));
const crumb = () => screen.queryByTestId('products-breadcrumb')?.textContent ?? null;
const footer = () => screen.getByTestId('data-table-count').textContent;
const lit = (id: string) => screen.getByTestId(`quick-filter-${id}`).getAttribute('aria-pressed');
const pill = (field: string) => screen.getByTestId(`filter-pill-${field}`).textContent;
const search = () => screen.getByPlaceholderText('Search products') as HTMLInputElement;
function pick(field: string, option: string) { press(`filter-pill-${field}`); press(option); }
function openFilterBar() { press('catalogue-settings-button'); press('customize-filter-bar'); }

test.each(['grid', 'table'] as const)('the %s root lists All products, then the shortcuts in the bar order, and counts only products', view => {
  localStorage.setItem(FILTER_BAR_ORDER_KEY, JSON.stringify(['strong', 'stock_status', 'coffee']));
  open([breakfast, dear, strong], view);
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-strong', 'browse-shortcut-coffee', 'browse-shortcut-dear']);
  expect(screen.getByTestId('browse-shortcut-strong').textContent).toBe('StrongSearch: Espresso · Sort: Price ↓');
  expect(screen.getByTestId('browse-shortcut-coffee').textContent).toBe('BreakfastCategory: 1 selected');
  expect(screen.getByTestId('browse-shortcut-coffee').getAttribute('aria-label')).toBe('Breakfast');
  expect(footer()).toBe('4 products');
  expect(tiles()).toEqual([]);
});

test('a shortcut opens its products under its crumb with its chip lit, and both ways back leave nothing of it', () => {
  open([breakfast, dear]);
  press('browse-shortcut-coffee');
  expect(tiles()).toEqual([84, 80, 92]);
  expect(crumb()).toBe('ShortcutsBreakfast');
  expect(lit('coffee')).toBe('true');
  expect(footer()).toBe('3 products');
  expect(screen.getByTestId('browse-parent-tile').textContent).toBe('BreakfastCategory: 1 selected');
  // Its own values are the place's, not filters the cashier set.
  expect(screen.queryByTestId('filter-bar-save-as-button')).toBeNull();
  press('products-breadcrumb-back');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-coffee', 'browse-shortcut-dear']);
  expect(crumb()).toBeNull();
  expect(pill('categories')).toBe('Category');
  press('browse-shortcut-dear');
  expect(tiles()).toEqual([102, 92, 84, 80]);
  expect(footer()).toBe('4 products');
  expect(search().value).toBe('');
  press('browse-parent-tile');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-coffee', 'browse-shortcut-dear']);
  press('browse-shortcut-coffee');
  expect(tiles()).toEqual([84, 80, 92]);
  // The lit chip is a third way back.
  press('quick-filter-coffee');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-coffee', 'browse-shortcut-dear']);
});

test('a shortcut with its own search and sort holds its level, and the root clears both', () => {
  open([strong, breakfast]);
  press('browse-shortcut-strong');
  expect(search().value).toBe('Espresso');
  expect(crumb()).toBe('ShortcutsStrong');
  expect(tiles()).toEqual([92, 80]);
  expect(footer()).toBe('2 products');
  press('products-breadcrumb-back');
  expect(search().value).toBe('');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-strong', 'browse-shortcut-coffee']);
  press('browse-all-products');
  expect(tiles()).toEqual([84, 80, 92, 102]);
});

test('an added filter narrows the level, and Clear all keeps the shortcut', () => {
  open([breakfast]);
  press('browse-shortcut-coffee');
  press('filter-pill-on_sale');
  expect(tiles()).toEqual([84]);
  expect(crumb()).toBe('ShortcutsBreakfast');
  expect(footer()).toBe('Showing 1 of 3');
  expect(lit('coffee')).toBe('false');
  // One filter beyond the shortcut: its own category is not a second one.
  expect(screen.queryByTestId('filter-bar-save-as-button')).not.toBeNull();
  expect(screen.queryByTestId('filter-bar-clear-all')).toBeNull();
  pick('stock_status', 'stock-status-option-outofstock');
  press('filter-bar-clear-all');
  expect(crumb()).toBe('ShortcutsBreakfast');
  expect(tiles()).toEqual([84, 80, 92]);
});

test('Clear filters in an empty level keeps the shortcut and brings its products back', () => {
  open([merch]);
  press('browse-shortcut-merch');
  press('filter-pill-on_sale');
  expect(tiles()).toEqual([]);
  // All products are counted, and neither the shortcut nor its category is named.
  expect(screen.getByTestId('no-data-message-title').textContent).toBe('None of the 6 products match In Stock, On Sale');
  fireEvent.click(screen.getByText('Clear filters'));
  expect(crumb()).toBe('ShortcutsShirts');
  expect(tiles()).toEqual([102]);
  expect(lit('merch')).toBe('true');
});

test("changing the shortcut's own filter closes the level and keeps the cashier's choice", () => {
  open([breakfast]);
  press('browse-shortcut-coffee');
  pick('categories', 'category-option-27');
  expect(crumb()).toBeNull();
  expect(pill('categories')).toBe('Merch');
  expect(tiles()).toEqual([102]);
});

test('typing another search closes the level and finds a product outside the shortcut', async () => {
  open([breakfast]);
  press('browse-shortcut-coffee');
  fireEvent.change(search(), { target: { value: 'Shirt' } });
  expect(crumb()).toBe('ShortcutsBreakfast');
  await waitFor(() => expect(tiles()).toEqual([102]));
  expect(crumb()).toBeNull();
  expect(search().value).toBe('Shirt');
  expect(pill('categories')).toBe('Category');
});

test('a sort set in Product settings keeps the level', () => {
  open([breakfast]);
  press('browse-shortcut-coffee');
  press('catalogue-settings-button');
  press('sort-direction-segment-desc');
  expect(crumb()).toBe('ShortcutsBreakfast');
  expect(tiles()).toEqual([92, 80, 84]);
});

test('deleting the open shortcut in the filter bar returns to the root without its filters', () => {
  open([breakfast, dear]);
  press('browse-shortcut-coffee');
  openFilterBar();
  press('filter-bar-delete-coffee');
  press('filter-bar-delete-confirm');
  expect(crumb()).toBeNull();
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-dear']);
  expect(pill('categories')).toBe('Category');
});

test('renaming the open shortcut keeps its level under the new name', () => {
  open([breakfast]);
  press('browse-shortcut-coffee');
  openFilterBar();
  press('filter-bar-edit-coffee');
  fireEvent.change(screen.getByTestId('quick-filter-name'), { target: { value: 'Brunch' } });
  press('quick-filter-save');
  expect(crumb()).toBe('ShortcutsBrunch');
  expect(screen.getByTestId('browse-parent-tile-name').textContent).toBe('Brunch');
  expect(tiles()).toEqual([84, 80, 92]);
});

test('a shortcut on the stock status gives In Stock back when it closes', () => {
  open([inStock, out]);
  press('browse-shortcut-in');
  expect(tiles()).toEqual([84, 80, 92, 102]);
  press('products-breadcrumb-back');
  expect(pill('stock_status')).toBe('In Stock');
  press('browse-shortcut-out');
  expect(pill('stock_status')).toBe('Out of Stock');
  expect(tiles()).toEqual([90, 91]);
  expect(footer()).toBe('2 products');
  press('products-breadcrumb-back');
  expect(pill('stock_status')).toBe('In Stock');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-in', 'browse-shortcut-out']);
});

test('a shortcut that changes nothing at the root still leaves the root its tiles', () => {
  open([inStock]);
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-in']);
  press('browse-shortcut-in');
  expect(crumb()).toBe('ShortcutsOn the shelf');
  press('browse-parent-tile');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-in']);
});

test('with no shortcut saved the root is All products alone', () => {
  open([]);
  expect(root()).toEqual(['browse-all-products']);
  press('browse-all-products');
  expect(within(screen.getByTestId('products-breadcrumb')).getByTestId('products-breadcrumb-back').textContent).toBe('Shortcuts');
  expect(tiles()).toEqual([84, 80, 92, 102]);
});
