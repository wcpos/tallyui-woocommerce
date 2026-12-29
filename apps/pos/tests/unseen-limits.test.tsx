// Beyond v2 (#904): v2's bar draws no pill that is switched off and has none for a price or a type, so a limit a quick
// filter leaves behind narrowed the products with nothing to show it. Every limit in force is now on the bar.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import { CATALOGUE_VIEW_DEFAULTS, CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { FILTER_BAR_PILLS_KEY } from '../lib/catalogue/filter-bar-pills';
import { QUICK_FILTERS_KEY } from '../lib/catalogue/quick-filters';
import type { QuickFilter, QuickFilterCondition } from '../lib/catalogue/quick-filters';
import { classesOf } from './classes-of';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';
import { memoryStorage } from './memory-storage';

// The fixture: Espresso 80 ($3.00) and Cold Brew 84 ($4.00, on sale) in Coffee 25; T-Shirt 102 ($25.00, variable) in Merch 27.
// Added: Mug 93 ($8.00, on sale) in Merch, and Decaf 90, sold out, in Coffee.
const catalogue = [...products, { ...products[1], id: 93, name: 'Mug', sku: 'MUG', price: '8.00', regular_price: '10.00', sale_price: '8.00', categories: products[2].categories },
  { ...products[0], id: 90, name: 'Decaf', sku: 'DEC', stock_status: 'outofstock', stock_quantity: 0 }];
const quick = (id: string, label: string, conditions: QuickFilterCondition[]): QuickFilter => ({ id, type: 'quick', label, conditions });
const coffee: QuickFilterCondition = { field: 'categories', value: [25] };
const sale: QuickFilterCondition = { field: 'on_sale', value: true };
const upToFour: QuickFilterCondition = { field: 'price', value: { max: 4 } };
const quickFilters = [
  quick('deal', 'Cheap coffee deals', [coffee, sale, upToFour]), quick('sale', 'Coffee deals', [coffee, sale]), quick('cheap', 'Cheap', [upToFour]),
  quick('plain', 'Plain', [{ field: 'on_sale', value: false }, { field: 'type', value: 'simple' }]),
  quick('out', 'Coffee to order', [coffee, { field: 'stock_status', value: 'outofstock' }]),
  quick('merch', 'Merch deals', [{ field: 'categories', value: [27] }, sale]),
];

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.useRealTimers(); cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function open({ hidden = [], items = catalogue, saved = quickFilters, ...view }: { hidden?: string[]; items?: unknown[]; saved?: QuickFilter[]; browseBy?: string; showOutOfStock?: boolean } = {}) {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'all', ...view }));
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify(saved));
  localStorage.setItem(FILTER_BAR_PILLS_KEY, JSON.stringify(hidden));
  const withProducts = (shown: unknown[]) => <><CatalogueView connector={createWooCommerceConnector()} currency={stores[0].currency} products={shown} storeName={stores[0].name}
    cashierName="Paul" status="ready" onSignOut={() => {}} onSelect={() => {}} onAddEntry={() => {}} /><PortalHost /></>;
  const { rerender } = render(withProducts(items));
  return { rerender: (next: unknown[]) => rerender(withProducts(next)) };
}
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const pill = (field: string) => screen.queryByTestId(`filter-pill-${field}`);
const limit = (field: string) => screen.queryByTestId(`filter-limit-${field}`);
const limits = () => screen.queryAllByTestId(/^filter-limit-(?!remove-)/).map(node => node.textContent);
const tiles = () => screen.queryAllByTestId(/^product-tile-\d+$/).map(node => Number(node.getAttribute('data-testid')!.slice(13))).sort((a, b) => a - b);
const crumb = () => screen.getByTestId('products-breadcrumb').textContent;
const levelClosed = () => screen.queryByTestId('products-breadcrumb') === null;
const lit = (id: string) => screen.getByTestId(`quick-filter-${id}`).getAttribute('aria-pressed');
const search = (text: string) => fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: text } });

test('a price left behind by a quick filter gets a chip with an ×, once the quick filter no longer shows it', () => {
  open();
  press('quick-filter-deal');
  expect(lit('deal')).toBe('true');
  expect(tiles()).toEqual([84]);
  expect(limits()).toEqual([]);

  press('filter-pill-remove-categories');
  expect(lit('deal')).toBe('false');
  expect(limits()).toEqual(['Price up to $4.00']);
  expect(screen.getByTestId('filter-limit-remove-price').getAttribute('aria-label')).toBe('Remove filter: Price up to $4.00');
  // Its text does nothing; only the × takes it off.
  press('filter-limit-price');
  expect(tiles()).toEqual([84]);
  press('filter-limit-remove-price');
  expect(limits()).toEqual([]);
  expect(tiles()).toEqual([84, 93]);
});

test('a pill switched off comes back lit while its limit is in force, offers Customise only, and goes with its ×', () => {
  open({ hidden: ['categories'] });
  press('quick-filter-sale');
  expect(pill('categories')).toBeNull();

  press('filter-pill-on_sale');
  expect(pill('categories')!.textContent).toBe('Coffee');
  expect(tiles()).toEqual([80, 84]);
  // In its own place in the bar's order: after On Sale, before Tags.
  const bar = screen.queryAllByTestId(/^filter-pill-(?!remove-)/).map(node => node.getAttribute('data-testid')!.slice(12));
  expect(bar).toEqual(['stock_status', 'featured', 'on_sale', 'categories', 'tags', 'brands']);

  vi.useFakeTimers();
  fireEvent.mouseDown(pill('categories')!, { button: 0, buttons: 1 });
  act(() => { vi.advanceTimersByTime(800); });
  fireEvent.mouseUp(pill('categories')!, { button: 0 });
  vi.useRealTimers();
  expect(screen.queryAllByTestId(/^filter-bar-menu-/).map(row => row.textContent)).toEqual(['Customise filter bar']);

  press('filter-pill-remove-categories');
  expect(pill('categories')).toBeNull();
  expect(tiles()).toEqual([80, 84, 93, 102]);
});

test('a search puts out the quick filter, so its price gets a chip until the search is cleared', async () => {
  open();
  press('quick-filter-deal');
  search('Cold');
  await waitFor(() => expect(limits()).toEqual(['Price up to $4.00']));
  expect(lit('deal')).toBe('false');
  search('');
  await waitFor(() => expect(lit('deal')).toBe('true'));
  expect(limits()).toEqual([]);
});

test('"Not on sale" and a type get chips of their own when another condition puts out the quick filter', () => {
  open({ showOutOfStock: true });
  press('quick-filter-plain');
  expect(limits()).toEqual([]);
  press('filter-pill-stock_status');
  press('stock-status-option-instock');
  expect(limit('on_sale')!.textContent).toBe('Not on sale');
  expect(limit('type')!.textContent).toBe('Simple');
  // The On Sale pill stands on the bar but draws nothing for "not on sale".
  expect(pill('on_sale')!.getAttribute('aria-pressed')).toBe('false');
});

test('an open category shows itself in the crumb, so its switched-off pill stays off', () => {
  open({ hidden: ['categories'], browseBy: 'categories' });
  press('browse-term-25');
  press('quick-filter-sale');
  press('filter-pill-on_sale');
  expect(lit('sale')).toBe('false');
  expect(crumb()).toBe('CategoriesCoffee');
  expect(pill('categories')).toBeNull();
  // The filter really is Coffee: with the level closed, only the pill can say so.
  press('products-breadcrumb-back');
  expect(pill('categories')!.textContent).toBe('Coffee');
  expect(tiles()).toEqual([80, 84]);
});

test('an open shortcut shows its own price, also beside another filter', () => {
  open({ browseBy: 'shortcuts' });
  press('browse-shortcut-cheap');
  expect(limits()).toEqual([]);
  expect(tiles()).toEqual([80, 84]);
  press('filter-pill-on_sale');
  expect(tiles()).toEqual([84]);
  expect(lit('cheap')).toBe('false');
  expect(screen.getByTestId('products-breadcrumb').textContent).toContain('Cheap');
  expect(limits()).toEqual([]);
});

test("a switched-off Stock Status stays off at the store's own in-stock setting, comes back for another stock, and its × restores the setting", () => {
  open({ hidden: ['stock_status'] });
  expect(pill('stock_status')).toBeNull();
  press('quick-filter-out');
  expect(pill('stock_status')).toBeNull();
  press('filter-pill-remove-categories');
  expect(pill('stock_status')!.textContent).toBe('Out of Stock');
  expect(tiles()).toEqual([90]);
  press('filter-pill-remove-stock_status');
  expect(pill('stock_status')).toBeNull();
  expect(tiles()).toEqual([80, 84, 93, 102]);
});

test('the empty state names a limit only its own chip shows', async () => {
  open();
  press('quick-filter-deal');
  search('zzz');
  await waitFor(() => expect(screen.getByTestId('no-data-message-title').textContent).toContain('zzz'));
  expect(screen.getByTestId('no-data-message-title').textContent).toContain('Price up to $4.00');
});

test('with a product open the chip is dimmed and has no ×', () => {
  const attributes = [{ id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M'] },
    { id: 0, name: 'Colour', position: 1, visible: true, variation: true, options: ['Black', 'White'] }];
  const shirt = { ...products[2], price: '4.00', on_sale: true, attributes, variation_docs: variations.documents.map(doc => doc.payload) };
  open({ items: [products[1], shirt] });
  press('quick-filter-deal');
  press('filter-pill-remove-categories');
  expect(limits()).toEqual(['Price up to $4.00']);
  expect(classesOf('filter-limit-price')).not.toContain('opacity-45');
  press('product-tile-102');
  expect(screen.getByTestId('products-breadcrumb-here').textContent).toBe('T-Shirt');
  expect(limits()).toEqual(['Price up to $4.00']);
  expect(classesOf('filter-limit-price')).toContain('opacity-45');
  expect(screen.queryByTestId('filter-limit-remove-price')).toBeNull();
});

test.each([['on the bar', []], ['switched off', ['categories']]])('a quick filter with a category closes "All products", and its category is a lit pill with an ×, with the pill %s', (_, hidden) => {
  open({ hidden, browseBy: 'categories' });
  press('browse-all-products');
  press('quick-filter-sale');
  expect(levelClosed()).toBe(true);
  press('filter-pill-on_sale');
  expect(pill('categories')!.textContent).toBe('Coffee');
  expect(tiles()).toEqual([80, 84]);

  press('filter-pill-remove-categories');
  expect(screen.queryByTestId('browse-term-25')).not.toBeNull();
  expect(tiles()).toEqual([]);
});

test('a quick filter for another category closes the open one, and its category is a lit pill with an ×', () => {
  open({ hidden: ['categories'], browseBy: 'categories' });
  press('browse-term-25');
  press('quick-filter-merch');
  expect(levelClosed()).toBe(true);
  press('filter-pill-on_sale');
  expect(pill('categories')!.textContent).toBe('Merch');
  expect(tiles()).toEqual([93, 102]);
  press('filter-pill-remove-categories');
  expect(screen.queryByTestId('browse-term-25')).not.toBeNull();
  expect(tiles()).toEqual([]);
});

test('an × that makes a quick filter match again lights it, and the returned pill goes in the same press', () => {
  open({ hidden: ['categories'], saved: [quick('sale', 'Coffee deals', [coffee, sale]),
    quick('four', 'Featured coffee deals', [coffee, sale, upToFour, { field: 'featured', value: true }])] });
  press('quick-filter-four');
  press('filter-pill-featured');
  expect(pill('categories')!.textContent).toBe('Coffee');
  expect(limits()).toEqual(['Price up to $4.00']);
  expect(lit('sale')).toBe('false');
  expect(tiles()).toEqual([84]);

  press('filter-limit-remove-price');
  expect(lit('sale')).toBe('true');
  expect(pill('categories')).toBeNull();
  expect(limits()).toEqual([]);
  expect(tiles()).toEqual([84]);
});

test('Clear all counts and takes off the category and the price a quick filter left at the root', () => {
  open({ hidden: ['categories'], browseBy: 'categories' });
  press('browse-all-products');
  press('quick-filter-deal');
  expect(levelClosed()).toBe(true);
  press('filter-pill-on_sale');
  expect(pill('categories')!.textContent).toBe('Coffee');
  expect(limits()).toEqual(['Price up to $4.00']);
  press('filter-bar-clear-all');
  expect(pill('categories')).toBeNull();
  expect(limits()).toEqual([]);
  expect(screen.queryByTestId('browse-term-25')).not.toBeNull();
  expect(tiles()).toEqual([]);
});

test('the empty state names the filters in a level whose category no product carries any more', () => {
  const { rerender } = open({ browseBy: 'categories' });
  press('browse-term-27');
  press('filter-pill-on_sale');
  expect(tiles()).toEqual([93]);
  rerender(catalogue.filter(doc => doc.id !== 93 && doc.id !== 102));
  expect(screen.getByTestId('no-data-message-title').textContent).toBe('Nothing here matches In Stock, On Sale');
});

test('the empty state names the category of a switched-off pill that came back', () => {
  open({ hidden: ['categories'] });
  press('quick-filter-sale');
  press('filter-pill-featured');
  expect(pill('categories')!.textContent).toBe('Coffee');
  expect(tiles()).toEqual([]);
  expect(screen.getByTestId('no-data-message-title').textContent).toBe('None of the 5 products match In Stock, Featured, On Sale, Coffee');
});
