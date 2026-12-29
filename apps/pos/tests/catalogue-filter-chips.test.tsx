import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import { activeConditionLabels, CatalogueFilterChips, termOptions } from '../components/catalogue-filter-chips';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { BUILT_IN_PILL_IDS } from '../lib/catalogue/filter-bar-pills';
import { QUICK_FILTERS_KEY } from '../lib/catalogue/quick-filters';
import type { CatalogueFilters } from '../lib/catalogue/quick-filters';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { classesOf } from './classes-of';
import { memoryStorage } from './memory-storage';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const catalogue = [
  products[0],                                                    // Espresso, 80, Coffee, in stock
  { ...products[1], tags: [{ id: 8, name: 'Cold' }] },            // Cold Brew, 84, Coffee, on sale
  products[2],                                                    // T-Shirt, 102, Merch
  { ...products[0], id: 90, name: 'Banana Bread', stock_status: 'outofstock', stock_quantity: 0,
    categories: [{ id: 30, name: 'Bakery' }], tags: [{ id: 7, name: 'Vegan' }] },
  { ...products[1], id: 91, name: 'Iced Latte', stock_status: 'onbackorder', stock_quantity: 0,
    tags: [{ id: 8, name: 'Cold' }] },
];

const labelArgs = { products: catalogue, order: BUILT_IN_PILL_IDS, hidden: [], quickFilters: [], isActive: () => false };

test('active condition labels include baseline stock and on sale in bar order', () => {
  expect(activeConditionLabels({ ...labelArgs, filters: { stock_status: 'instock', on_sale: true } }))
    .toEqual(['In Stock', 'On Sale']);
});

test('active condition labels put Featured in bar order, and only when it is on', () => {
  expect(activeConditionLabels({ ...labelArgs, filters: { on_sale: true, featured: true, stock_status: 'instock' } }))
    .toEqual(['In Stock', 'Featured', 'On Sale']);
  expect(activeConditionLabels({ ...labelArgs, filters: { featured: false } })).toEqual([]);
});

test('active condition labels leave out hidden pills', () => {
  expect(activeConditionLabels({ ...labelArgs, hidden: ['stock_status'], filters: { stock_status: 'instock', on_sale: true } }))
    .toEqual(['On Sale']);
});

test.each<[number[], string]>([
  [[25], 'Coffee'], [[25, 27], 'Coffee, Merch'], [[999], 'Category'],
])('active condition labels name categories %j', (categories, label) => {
  expect(activeConditionLabels({ ...labelArgs, filters: { categories } })).toEqual([label]);
});

// 84 carries tag 8 and brand 52. By name the brands run 52, 51.
const branded = catalogue.map(doc => ({ ...doc, brands: doc.id === 84 ? [{ id: 52, name: 'Acme' }] : doc.id === 102 ? [{ id: 51, name: 'Zenith' }] : [] }));

test.each<[number[], string]>([[[52], 'Acme'], [[999], 'Brand']])('active condition labels name brands %j', (brands, label) => {
  expect(activeConditionLabels({ ...labelArgs, products: branded, filters: { brands } })).toEqual([label]);
});

test('active condition labels leave out the place field', () => {
  expect(activeConditionLabels({ ...labelArgs, filters: { categories: [25] }, placeField: 'categories' })).toEqual([]);
});

test('active quick filters appear at their place in bar order; inactive and unknown ids are skipped', () => {
  const qf = { id: 'sale', type: 'quick' as const, label: 'Sale picks', conditions: [] };
  const args = { ...labelArgs, filters: { stock_status: 'instock' as const, on_sale: true },
    order: ['on_sale', qf.id, 'unknown', 'stock_status'], quickFilters: [qf] };
  expect(activeConditionLabels({ ...args, isActive: filter => filter.id === qf.id })).toEqual(['On Sale', 'Sale picks', 'In Stock']);
  expect(activeConditionLabels(args)).toEqual(['On Sale', 'In Stock']);
});

test.each([['On Sale', ['On Sale']], ['Sale picks', ['On Sale', 'Sale picks']]])('an active quick filter called %s beside the lit On Sale pill reads %j', (label, labels) => {
  const qf = { id: 'sale', type: 'quick' as const, label, conditions: [{ field: 'on_sale' as const, value: true }] };
  expect(activeConditionLabels({ ...labelArgs, filters: { on_sale: true }, order: ['on_sale', qf.id], quickFilters: [qf], isActive: () => true })).toEqual(labels);
});

test('active condition labels count a selected category that has no name', () => {
  expect(activeConditionLabels({ ...labelArgs, filters: { categories: [999, 27] } })).toEqual(['Merch +1']);
});

test.each<[number[], string, string]>([
  [[999, 27], 'Merch+1', 'Remove filter: Merch +1'], [[999], '#999', 'Remove filter: #999'],
])('the pill for categories %j reads %s, and its × is called %s', (categories, text, name) => {
  render(<CatalogueFilterChips products={catalogue} filters={{ categories }} onChange={() => {}} />);
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe(text);
  expect(screen.getByTestId('filter-pill-remove-categories').getAttribute('aria-label')).toBe(name);
});

test('the × of the stock pill names its filter and takes it off', () => {
  const onChange = vi.fn();
  render(<CatalogueFilterChips products={catalogue} filters={{ stock_status: 'instock', on_sale: true }} onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Remove filter: In Stock' }));
  expect(onChange.mock.calls).toStrictEqual([[{ on_sale: true }]]);
});

const props: CatalogueViewProps = {
  connector: createWooCommerceConnector(), currency: stores[0].currency, products: catalogue,
  storeName: stores[0].name, cashierName: 'Paul', status: 'ready', onSignOut: () => {},
};

function visible(name: string): boolean { return screen.queryByText(name) !== null; }

function quick(filters: unknown[]): void { localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify(filters)); }

function renderView(overrides: Partial<CatalogueViewProps> = {}) {
  return render(<><CatalogueView {...props} {...overrides} /><PortalHost /></>);
}

const coffee = { id: 'coffee', type: 'quick', label: 'Coffee', conditions: [{ field: 'categories', value: [25] }] };

test('the filter chips show under the search with In Stock on', () => {
  renderView();
  expect(screen.getByTestId('filter-chips').textContent).toBe('In StockFeaturedOn SaleCategoryTagBrand');
  expect(screen.getByTestId('filter-pill-remove-stock_status')).not.toBeNull();
  for (const name of ['Espresso', 'Cold Brew', 'T-Shirt']) expect(visible(name)).toBe(true);
  for (const name of ['Banana Bread', 'Iced Latte']) expect(visible(name)).toBe(false);
});

test('an on chip is v2\'s borderless selected tint with one selected ink on icon and clear; an off chip stays on the card', () => {
  renderView();
  const glyph = (testID: string) => screen.getByTestId(testID).querySelector('svg')?.getAttribute('class') ?? '';
  expect(glyph('filter-pill-stock_status')).toBe('text-selected-foreground');
  expect(screen.getByTestId('filter-pill-stock_status').querySelectorAll('svg')).toHaveLength(1);
  expect(glyph('filter-pill-remove-stock_status')).toBe('text-selected-foreground');
  expect(classesOf('filter-pill-on_sale')).toEqual(expect.arrayContaining(['border-border', 'bg-card']));
  expect(glyph('filter-pill-on_sale')).toBe('text-foreground');
  fireEvent.click(screen.getByTestId('filter-pill-on_sale'));
  expect(classesOf('filter-pill-on_sale')).toEqual(expect.arrayContaining(['border-selected', 'bg-selected']));
  expect(classesOf('filter-pill-on_sale')).not.toContain('border-primary');
  expect(glyph('filter-pill-on_sale')).toBe('text-selected-foreground');
});

test("the clear is v2's trailing cell, the chip's height square over its end padding, with v2's 16 mark", () => {
  renderView();
  expect(classesOf('filter-pill-remove-stock_status'))
    .toEqual(expect.arrayContaining(['min-w-11', '-mr-3', 'items-center', 'justify-center', 'self-stretch']));
  const mark = screen.getByTestId('filter-pill-remove-stock_status').querySelector('svg')!;
  expect([mark.getAttribute('width'), mark.getAttribute('height')]).toEqual(['16', '16']);
});

test('removing In Stock shows sold-out and backorder products', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-remove-stock_status'));
  expect(visible('Banana Bread')).toBe(true);
  expect(visible('Iced Latte')).toBe(true);
  expect(screen.getByTestId('tile-sold-out-90').textContent).toBe('Sold out');
  expect(screen.queryByTestId('filter-pill-remove-stock_status')).toBeNull();
  expect(screen.getByTestId('filter-pill-stock_status').textContent).toBe('Stock Status');
});

test('choosing Out of Stock shows only sold-out products', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-stock_status'));
  fireEvent.click(screen.getByTestId('stock-status-option-outofstock'));
  expect(visible('Banana Bread')).toBe(true);
  expect(visible('Espresso')).toBe(false);
  expect(visible('Iced Latte')).toBe(false);
  expect(screen.getByTestId('filter-pill-stock_status').textContent).toBe('Out of Stock');
});

test('On Sale toggles on and off', () => {
  renderView();
  const pill = () => screen.getByTestId('filter-pill-on_sale');
  expect(pill().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(pill());
  expect(pill().getAttribute('aria-pressed')).toBe('true');
  expect(visible('Cold Brew')).toBe(true);
  expect(visible('Espresso')).toBe(false);
  fireEvent.click(pill());
  expect(pill().getAttribute('aria-pressed')).toBe('false');
  expect(visible('Espresso')).toBe(true);
  expect(visible('Cold Brew')).toBe(true);
});

test('Featured turns its filter on, and off again by taking its key away', () => {
  const onChange = vi.fn();
  const chips = (filters: CatalogueFilters) => <><CatalogueFilterChips products={catalogue} filters={filters} onChange={onChange} /><PortalHost /></>;
  const others: CatalogueFilters = { stock_status: 'instock', categories: [25] };
  const { rerender } = render(chips(others));
  const pill = () => screen.getByTestId('filter-pill-featured');
  expect(pill().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(pill());
  expect(onChange).toHaveBeenLastCalledWith({ ...others, featured: true });
  rerender(chips(onChange.mock.lastCall![0]));
  expect(pill().getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(pill());
  // toStrictEqual: a key left at undefined would still filter.
  expect(onChange.mock.lastCall![0]).toStrictEqual(others);
  expect(onChange).toHaveBeenCalledTimes(2);
});

test('the row draws one Featured chip, right after Stock Status, and one Tag chip', () => {
  renderView();
  expect(screen.getAllByTestId(/^filter-pill-(?!remove-)/).map(chip => chip.getAttribute('data-testid')))
    .toEqual(['stock_status', 'featured', 'on_sale', 'categories', 'tags', 'brands'].map(id => `filter-pill-${id}`));
  expect(screen.getAllByText('Featured')).toHaveLength(1);
  expect(screen.getAllByText('Tag')).toHaveLength(1);
});

test('Category lists the synced categories and narrows the grid', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  expect(screen.getAllByTestId(/^category-option-/).map(el => el.getAttribute('data-testid')))
    .toEqual(['category-option-30', 'category-option-25', 'category-option-27']);
  fireEvent.click(screen.getByTestId('category-option-27'));
  expect(visible('T-Shirt')).toBe(true);
  expect(visible('Espresso')).toBe(false);
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Merch');
  fireEvent.click(screen.getByTestId('filter-pill-remove-categories'));
  expect(visible('Espresso')).toBe(true);
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Category');
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  fireEvent.click(screen.getByTestId('category-option-30'));
  expect(screen.getByText('None of the 5 products match In Stock, Bakery')).not.toBeNull();
});

test('Tag narrows the grid to products with that tag', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-tags'));
  fireEvent.click(screen.getByTestId('tag-option-8'));
  expect(visible('Cold Brew')).toBe(true);
  expect(visible('Espresso')).toBe(false);
  expect(visible('Iced Latte')).toBe(false);
  expect(screen.getByTestId('filter-pill-tags').textContent).toBe('Cold');
  fireEvent.click(screen.getByTestId('filter-pill-remove-tags'));
  expect(visible('Espresso')).toBe(true);
});

const options = (prefix: string) => screen.queryAllByTestId(new RegExp(`^${prefix}-option-`)).map(el => el.getAttribute('data-testid'));
const type = (field: string, text: string) => fireEvent.change(screen.getByTestId(`filter-pill-${field}-search`), { target: { value: text } });

// v2 filter-bar.tsx:344-366 (TreeCombobox searchPlaceholder/emptyMessage), core en.json:771 and :700.
test('the Category chip opens a searchable list: Search Categories, typing narrows it, a miss says No category found, a pick applies', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  expect(screen.getByTestId('filter-pill-categories-search').getAttribute('placeholder')).toBe('Search Categories');
  expect(options('category')).toEqual(['category-option-30', 'category-option-25', 'category-option-27']);
  type('categories', 'co');
  expect(options('category')).toEqual(['category-option-25']);
  type('categories', 'zzz');
  expect(options('category')).toEqual([]);
  expect(screen.getByTestId('filter-pill-categories-empty').textContent).toBe('No category found');
  type('categories', 'mer');
  fireEvent.click(screen.getByTestId('category-option-27'));
  expect(visible('T-Shirt')).toBe(true);
  expect(visible('Espresso')).toBe(false);
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Merch');
  expect(screen.queryByTestId('filter-pill-categories-menu')).toBeNull();
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  expect(options('category')).toEqual(['category-option-30', 'category-option-25', 'category-option-27']);
});

// v2 collection-search.tsx:30 (tag: search_tags, no_tag_found), core en.json:779 and :712.
test('the Tag chip searches with Search Tags and says No tag found on a miss', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-tags'));
  expect(screen.getByTestId('filter-pill-tags-search').getAttribute('placeholder')).toBe('Search Tags');
  type('tags', 'veg');
  expect(options('tag')).toEqual(['tag-option-7']);
  type('tags', 'zzz');
  expect(options('tag')).toEqual([]);
  expect(screen.getByTestId('filter-pill-tags-empty').textContent).toBe('No tag found');
  type('tags', 'col');
  fireEvent.click(screen.getByTestId('tag-option-8'));
  expect(screen.getByTestId('filter-pill-tags').textContent).toBe('Cold');
  expect(visible('Espresso')).toBe(false);
});

test('the Brand chip searches with Search Brands, narrows the grid, takes the brand\'s name and clears', () => {
  renderView({ products: branded });
  const chip = () => screen.getByTestId('filter-pill-brands');
  expect(chip().textContent).toBe('Brand');
  fireEvent.click(chip());
  expect(screen.getByTestId('filter-pill-brands-search').getAttribute('placeholder')).toBe('Search Brands');
  expect(options('brand')).toEqual(['brand-option-52', 'brand-option-51']);
  type('brands', 'zzz');
  expect(options('brand')).toEqual([]);
  expect(screen.getByTestId('filter-pill-brands-empty').textContent).toBe('No brand found');
  type('brands', 'zen');
  fireEvent.click(screen.getByTestId('brand-option-51'));
  expect(chip().textContent).toBe('Zenith');
  expect(visible('T-Shirt')).toBe(true);
  expect(visible('Espresso')).toBe(false);
  expect(visible('Cold Brew')).toBe(false);
  fireEvent.click(screen.getByTestId('filter-pill-remove-brands'));
  expect(chip().textContent).toBe('Brand');
  for (const name of ['Espresso', 'Cold Brew', 'T-Shirt']) expect(visible(name)).toBe(true);
});

test('a brand is found and shown as typed, not as HTML', () => {
  renderView({ products: catalogue.map(doc => doc.id === 102 ? { ...doc, brands: [{ id: 51, name: 'Smith &amp; Sons' }] } : doc) });
  fireEvent.click(screen.getByTestId('filter-pill-brands'));
  type('brands', 'h & s');
  expect(options('brand')).toEqual(['brand-option-51']);
  fireEvent.click(screen.getByTestId('brand-option-51'));
  expect(screen.getByTestId('filter-pill-brands').textContent).toBe('Smith & Sons');
  expect(visible('T-Shirt')).toBe(true);
  expect(visible('Espresso')).toBe(false);
});

test.each([['categories', 'category'], ['tags', 'tag']] as const)('the options of %s read as typed, not as HTML', (field, prefix) => {
  expect(termOptions([{ id: 1, [field]: [{ id: 32, name: 'Smith &amp; Sons' }] }], field, prefix))
    .toEqual([{ value: '32', label: 'Smith & Sons', testID: `${prefix}-option-32` }]);
});

test('Stock status keeps its plain select with no search box, and On Sale stays a toggle', () => {
  renderView();
  fireEvent.click(screen.getByTestId('filter-pill-stock_status'));
  expect(screen.getByTestId('stock-status-option-outofstock')).not.toBeNull();
  expect(screen.queryByTestId('filter-pill-stock_status-search')).toBeNull();
  expect(screen.queryByPlaceholderText(/^Search (Categories|Tags)$/)).toBeNull();
  expect(screen.getByTestId('filter-pill-on_sale').getAttribute('aria-pressed')).toBe('false');
});

test('a category quick filter keeps In Stock on and shows its chip', () => {
  quick([coffee]);
  renderView();
  fireEvent.click(screen.getByTestId('quick-filter-coffee'));
  expect(visible('Espresso')).toBe(true);
  expect(visible('Cold Brew')).toBe(true);
  expect(visible('Iced Latte')).toBe(false);
  expect(visible('T-Shirt')).toBe(false);
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Coffee');
  expect(screen.getByTestId('filter-pill-remove-stock_status')).not.toBeNull();
  expect(screen.getByTestId('quick-filter-coffee').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByTestId('quick-filter-coffee'));
  expect(screen.getByTestId('quick-filter-coffee').getAttribute('aria-pressed')).toBe('false');
  expect(visible('T-Shirt')).toBe(true);
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Category');
  expect(screen.getByTestId('filter-pill-remove-stock_status')).not.toBeNull();
});

test('a quick filter with two categories shows the first name and a count', () => {
  quick([{ id: 'both', type: 'quick', label: 'Both', conditions: [{ field: 'categories', value: [25, 27] }] }]);
  renderView();
  fireEvent.click(screen.getByTestId('quick-filter-both'));
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Coffee+1');
});

test('removing In Stock turns an applied quick filter off', () => {
  quick([coffee]);
  renderView();
  fireEvent.click(screen.getByTestId('quick-filter-coffee'));
  fireEvent.click(screen.getByTestId('filter-pill-remove-stock_status'));
  expect(screen.getByTestId('quick-filter-coffee').getAttribute('aria-pressed')).toBe('false');
  expect(visible('Iced Latte')).toBe(true);
});

// v2 counts no products: with nothing on, a baseline that hides every product still says No products yet (index.tsx:361).
test('sold-out products hidden by In Stock, with nothing on, say No products yet', () => {
  renderView({ products: [catalogue[3]] });
  expect(screen.getByText('No products yet')).not.toBeNull();
});
