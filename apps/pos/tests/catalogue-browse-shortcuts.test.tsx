import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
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
import variations from './fixtures/variations.json';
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
  vi.useRealTimers();
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(quickFilters: QuickFilter[], view: 'grid' | 'table' = 'grid', extra: Partial<CatalogueViewProps> = {}) {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, view, browseBy: 'shortcuts' }));
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify(quickFilters));
  render(<><CatalogueView {...props} {...extra} /><PortalHost /></>);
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
/** Holds the chip past react-native-web's 500 ms long-press delay, then lets go. */
function longPress(testID: string) {
  vi.useFakeTimers();
  const chip = screen.getByTestId(testID);
  fireEvent.mouseDown(chip, { button: 0, buttons: 1 });
  act(() => { vi.advanceTimersByTime(800); });
  fireEvent.mouseUp(chip, { button: 0 });
  vi.useRealTimers();
}
// The search and the chips stay in the one window head, at the root and in a level.
const wideWindow = () => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });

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

test('deleting another applied quick filter gives the open shortcut its products back', () => {
  const cheap = quick('cheap', 'Under 5', [{ field: 'price', value: { max: 5 } }]);
  open([dear, cheap]);
  press('browse-shortcut-dear');
  press('quick-filter-cheap');
  expect(tiles()).toEqual([84, 80]);
  expect(crumb()).toBe('ShortcutsDearest first');
  openFilterBar();
  press('filter-bar-delete-cheap');
  press('filter-bar-delete-confirm');
  expect(tiles()).toEqual([102, 92, 84, 80]);
  expect(crumb()).toBe('ShortcutsDearest first');
  press('products-breadcrumb-back');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-dear']);
});

const cheapCoffee = quick('cheap', 'Coffee up to 5', [...breakfast.conditions, { field: 'price', value: { max: 5 } }]);

test.each(['deleting', 'editing'])('%s the open shortcut keeps another applied quick filter in full', change => {
  open([breakfast, cheapCoffee]);
  // Get the chip's results through All products before the filter displaces the root tiles.
  press('browse-all-products');
  press('quick-filter-cheap');
  const expected = tiles();
  expect(expected).toEqual([84, 80]);
  press('quick-filter-cheap');
  press('products-breadcrumb-back');

  press('browse-shortcut-coffee');
  expect(tiles()).toEqual([84, 80, 92]);
  press('quick-filter-cheap');
  expect(crumb()).toBe('ShortcutsBreakfast');
  openFilterBar();
  if (change === 'deleting') {
    press('filter-bar-delete-coffee');
    press('filter-bar-delete-confirm');
  } else {
    press('filter-bar-edit-coffee');
    press('quick-filter-term-categories-27');
    press('quick-filter-save');
  }
  expect(crumb()).toBeNull();
  expect(lit('cheap')).toBe('true');
  expect(tiles()).toEqual(expected);
});

test('deleting the open shortcut after pressing On Sale keeps the pill and drops the hidden price', () => {
  const mug = { ...products[1], id: 93, name: 'Mug', sku: 'SALE', categories: products[2].categories,
    price: '8.00', regular_price: '9.00', sale_price: '8.00' };
  open([breakfast, cheapCoffee], 'grid', { products: [...catalogue, mug] });
  press('browse-shortcut-coffee');
  press('quick-filter-cheap');
  press('filter-pill-on_sale');
  expect(lit('cheap')).toBe('false');
  expect(tiles()).toEqual([84]);
  openFilterBar();
  press('filter-bar-delete-coffee');
  press('filter-bar-delete-confirm');
  expect(crumb()).toBeNull();
  expect(screen.getByTestId('filter-pill-on_sale').getAttribute('aria-pressed')).toBe('true');
  expect(tiles()).toEqual([84, 93]);
});

test('deleting the applied shortcut returns to the root even when an earlier chip has the same conditions', () => {
  open([quick('earlier', 'Earlier', breakfast.conditions), breakfast]);
  press('browse-shortcut-coffee');
  openFilterBar();
  press('filter-bar-delete-coffee');
  press('filter-bar-delete-confirm');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-earlier']);
  press('browse-all-products');
  expect(tiles()).toEqual([84, 80, 92, 102]);
});

test("removing the open shortcut from its chip's menu shows the root, and the question does not come back", () => {
  wideWindow();
  open([breakfast, dear]);
  press('browse-shortcut-coffee');
  longPress('quick-filter-coffee');
  press('filter-bar-menu-remove-coffee');
  press('filter-bar-delete-confirm');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-dear']);
  expect(screen.queryByTestId('filter-bar-delete-confirm')).toBeNull();
});

test("editing the open shortcut from its chip's menu shows the root, and the old definition does not come back", () => {
  wideWindow();
  open([breakfast, dear]);
  press('browse-shortcut-coffee');
  longPress('quick-filter-coffee');
  press('filter-bar-menu-edit-coffee');
  press('quick-filter-term-categories-27');
  press('quick-filter-save');
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-coffee', 'browse-shortcut-dear']);
  expect(screen.getByTestId('browse-shortcut-coffee').textContent).toBe('BreakfastCategory: 2 selected');
  expect(screen.queryByTestId('quick-filter-name')).toBeNull();
});

test("an empty level names only the cashier's own filter", () => {
  open([out]);
  press('browse-shortcut-out');
  press('filter-pill-on_sale');
  expect(screen.getByTestId('no-data-message-title').textContent).toBe('None of the 6 products match On Sale');
});

test('in the table a product opened inside a shortcut comes back to its level', () => {
  const attributes = [
    { id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M'] },
    { id: 0, name: 'Colour', position: 1, visible: true, variation: true, options: ['Black', 'White'] },
  ];
  const shirt = { ...products[2], attributes, variation_docs: variations.documents.map(doc => ({ ...doc.payload, barcode: doc.payload.global_unique_id })) };
  const rows = () => ids(/^product-row-\d+$/);
  open([merch], 'table', { products: [products[0], shirt], onAddEntry: () => {} });
  press('browse-shortcut-merch');
  expect(rows()).toEqual(['product-row-102']);
  press('product-row-102');
  expect(screen.getByTestId('catalogue-variations-table')).not.toBeNull();
  expect(crumb()).toBe('ShortcutsShirtsT-Shirt');
  press('products-breadcrumb-back');
  expect(screen.queryByTestId('catalogue-variations-table')).toBeNull();
  expect(crumb()).toBe('ShortcutsShirts');
  expect(rows()).toEqual(['product-row-102']);
});

test.each([
  ['leaves the hidden out-of-stock products out', false, breakfast, ['Cold Brew', 'Espresso', 'Iced Espresso']],
  ['counts out-of-stock products the till shows', true, breakfast, ['Cold Brew', 'Decaf', 'Espresso', 'Iced Espresso']],
  ["lets the filter's own stock condition win", false, out, ['Decaf', 'Old Mug']],
] as const)("the editor's preview %s", (_name, showOutOfStock, quickFilter, names) => {
  open([quickFilter], 'grid', { viewState: { ...CATALOGUE_VIEW_DEFAULTS, showOutOfStock }, onViewStateChange: () => {} });
  openFilterBar();
  vi.useFakeTimers();
  press(`filter-bar-edit-${quickFilter.id}`);
  act(() => { vi.advanceTimersByTime(250); });
  expect(screen.getByTestId('quick-filter-preview-count').textContent).toBe(`${names.length} products match on this device`);
  expect(screen.getAllByTestId(/^quick-filter-preview-item-\d+$/).map(node => node.textContent)).toEqual(names);
});

// Two quick filters that mean the same, bee saved first; the cashier presses cee.
const bee = quick('bee', 'Bee', [{ field: 'on_sale', value: true }]);
const cee = quick('cee', 'Cee', bee.conditions);

test.each(['deleting', 'editing'])('%s the pressed quick filter resets the list though its twin still matches', change => {
  open([bee, cee]);
  press('quick-filter-cee');
  expect(tiles()).toEqual([84]);
  openFilterBar();
  if (change === 'deleting') {
    press('filter-bar-delete-cee');
    press('filter-bar-delete-confirm');
  } else {
    press('filter-bar-edit-cee');
    press('quick-filter-toggle-on_sale-no');
    press('quick-filter-save');
  }
  expect(tiles()).toEqual([]);
  expect(root()).toEqual(['browse-all-products', 'browse-shortcut-bee', ...(change === 'editing' ? ['browse-shortcut-cee'] : [])]);
  expect(screen.getByTestId('filter-pill-on_sale').getAttribute('aria-pressed')).toBe('false');
});

test('deleting the twin of the pressed quick filter keeps the list limited and its chip lit', () => {
  open([bee, cee]);
  press('quick-filter-cee');
  openFilterBar();
  press('filter-bar-delete-bee');
  press('filter-bar-delete-confirm');
  expect(screen.queryByTestId('quick-filter-bee')).toBeNull();
  expect(tiles()).toEqual([84]);
  expect(lit('cee')).toBe('true');
});

const low = quick('low', 'Low', [...bee.conditions, ...out.conditions]);
const dearBee = { ...bee, sort: dear.sort }, dearCee = { ...cee, sort: dear.sort };
const cheapestBee: QuickFilter = { ...bee, sort: { field: 'price', dir: 'asc' } };
const settings = (...testIDs: string[]) => ['catalogue-settings-button', ...testIDs].forEach(press);

// The pressed quick filter counts as pressed only while it has matched without a break.
test.each<[string, 'root' | 'cee', QuickFilter[], () => void | Promise<void>]>([
  ['N1 the pressed one stops matching and an edit makes it match again', 'root', [bee, low], () => {
    press('browse-shortcut-bee');
    press('quick-filter-low');
    settings('show-out-of-stock');
    expect(lit('low')).toBe('false');
    openFilterBar();
    ['filter-bar-edit-low', 'quick-filter-condition-remove-1', 'quick-filter-save'].forEach(press);
    expect(lit('low')).toBe('true');
  }],
  ['N2 the stock status already chosen is chosen again', 'cee', [bee, cee], () => {
    press('quick-filter-cee');
    pick('stock_status', 'stock-status-option-instock');
  }],
  ['N3 Browse by moves away from the open shortcut', 'cee', [dear, bee, cee], () => {
    press('browse-shortcut-dear');
    press('quick-filter-cee');
    settings('ui-settings-browse-by-categories');
  }],
  ['N4 the settings sort by Price', 'cee', [bee, cee], () => {
    press('quick-filter-cee');
    settings('sort-by', 'sort-by-option-price');
  }],
  ['N5 the settings sort leaves its sort and comes back to it', 'root', [dearBee, dearCee], () => {
    press('quick-filter-cee');
    settings('sort-direction-segment-desc');
    expect(lit('cee')).toBe('false');
    settings('sort-by', 'sort-by-option-price');
    expect(lit('cee')).toBe('true');
  }],
  ['N6 a pill goes on and off again', 'root', [bee, cee], () => {
    press('quick-filter-cee');
    press('filter-pill-featured');
    expect(lit('cee')).toBe('false');
    press('filter-pill-featured');
    expect(lit('cee')).toBe('true');
  }],
  ['N7 a search runs and is cleared', 'root', [bee, cee], async () => {
    press('quick-filter-cee');
    fireEvent.change(search(), { target: { value: 'Shirt' } });
    await waitFor(() => expect(lit('cee')).toBe('false'));
    fireEvent.change(search(), { target: { value: '' } });
    await waitFor(() => expect(lit('cee')).toBe('true'));
  }],
  ['N8 a match kept when the open shortcut is deleted was not pressed', 'root', [cheapestBee, cee, dear], () => {
    press('browse-shortcut-dear');
    press('quick-filter-cee');
    press('filter-pill-featured');
    expect(lit('cee')).toBe('false');
    press('filter-pill-featured');
    expect(lit('cee')).toBe('true');
    openFilterBar();
    ['filter-bar-delete-dear', 'filter-bar-delete-confirm', 'filter-bar-modal-close'].forEach(press);
    expect(lit('cee')).toBe('true');
    settings('sort-by', 'sort-by-option-price');
    expect(lit('bee')).toBe('true');
  }],
])('%s: deleting the first twin then shows %s', async (_name, result, saved, steps) => {
  open(saved);
  await steps();
  openFilterBar();
  press('filter-bar-delete-bee');
  press('filter-bar-delete-confirm');
  expect(screen.queryByTestId('quick-filter-bee')).toBeNull();
  if (result === 'cee') {
    expect(tiles()).toEqual([84]);
    expect(lit('cee')).toBe('true');
  } else {
    expect(tiles()).toEqual([]);
    expect(root()).toEqual(['browse-all-products', `browse-shortcut-${saved[1].id}`]);
    expect(screen.getByTestId('filter-pill-on_sale').getAttribute('aria-pressed')).toBe('false');
  }
});

test("giving the pressed quick filter the settings' own sort gives the open shortcut its order back", () => {
  open([dear, bee]);
  press('browse-shortcut-dear');
  press('quick-filter-bee');
  expect(tiles()).toEqual([84]);
  openFilterBar();
  press('filter-bar-edit-bee');
  press('quick-filter-sort-field');
  press('quick-filter-sort-option-name');
  press('quick-filter-save');
  expect(JSON.parse(localStorage.getItem(QUICK_FILTERS_KEY)!)[1]).toEqual({ ...bee, sort: { field: 'name', dir: 'asc' } });
  expect(crumb()).toBe('ShortcutsDearest first');
  expect(tiles()).toEqual([102, 92, 84, 80]);
});
