import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { CATALOGUE_VIEW_DEFAULTS, CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { QUICK_FILTERS_KEY } from '../lib/catalogue/quick-filters';
import { CARD_CLASSES, classesOf } from './classes-of';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The fixture: Espresso and Cold Brew in Coffee (25), T-Shirt in Merch (27). Two out-of-stock extras:
// Decaf in Coffee, and Old Mug alone in Clearance (40).
const decaf = { ...products[0], id: 90, name: 'Decaf', sku: 'COF-DEC', stock_status: 'outofstock', stock_quantity: 0 };
const oldMug = { ...products[0], id: 91, name: 'Old Mug', sku: 'MUG-OLD', stock_status: 'outofstock', stock_quantity: 0, categories: [{ id: 40, name: 'Clearance' }] };
const catalogue = [...products, decaf, oldMug];
const taggedCatalogue = catalogue.map(doc => ({ ...doc, tags: doc.id === 80 ? [{ id: 7, name: 'Hot', slug: 'hot' }]
  : doc.id === 84 ? [{ id: 8, name: 'Iced', slug: 'iced' }] : [] }));
// Tags on 80 and 84, brands on 84 and 102; by name the brands run 52, 51.
const brandedCatalogue = taggedCatalogue.map(doc => ({ ...doc, brands: doc.id === 84 ? [{ id: 52, name: 'Acme' }] : doc.id === 102 ? [{ id: 51, name: 'Zenith' }] : [] }));

const props: CatalogueViewProps = {
  connector: createWooCommerceConnector(), currency: stores[0].currency, products: catalogue,
  storeName: stores[0].name, cashierName: 'Paul', status: 'ready', onSignOut: () => {},
};

const ROOT = ['browse-all-products', 'browse-term-25', 'browse-term-27'];
const termIds = () => screen.getAllByTestId(/^browse-(all-products|term-\d+)$/).map(node => node.getAttribute('data-testid'));
const productTiles = () => screen.queryAllByTestId(/^product-tile-\d+$/).map(node => node.getAttribute('data-testid'));
const productRows = () => screen.queryAllByTestId(/^product-row-\d+$/).map(node => node.getAttribute('data-testid'));
const footer = () => screen.getByTestId('data-table-count').textContent;
const search = (value: string) => fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value } });

test('the default view opens on All products and then a tile per category, by name, with no product tile', () => {
  render(<CatalogueView {...props} />);
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  expect(screen.getByTestId('browse-all-products').textContent).toBe('All products');
  expect(screen.getByTestId('browse-term-25').textContent).toBe('Coffee2 products');
  expect(screen.getByTestId('browse-term-27').textContent).toBe('Merch1 product');
  expect(productTiles()).toEqual([]);
});

test('the root footer reads the categories and the products the baseline lets through', () => {
  render(<CatalogueView {...props} />);
  expect(footer()).toBe('2 categories · 3 products');
  cleanup();
  render(<CatalogueView {...props} products={[products[0]]} />);
  expect(footer()).toBe('1 category · 1 product');
});

test('pressing a category opens its products under a crumb, and Categories returns to the tiles', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-27'));
  expect(productTiles()).toEqual(['product-tile-102']);
  expect(screen.queryByTestId('browse-term-25')).toBeNull();
  const crumb = screen.getByTestId('products-breadcrumb');
  expect(within(crumb).getByTestId('products-breadcrumb-back').textContent).toBe('Categories');
  expect(crumb.textContent).toBe('CategoriesMerch');
  expect(footer()).toBe('1 product');
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  expect(productTiles()).toEqual([]);
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
});

test('All products opens every product under the crumb Categories › All products', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(productTiles()).toEqual(['product-tile-84', 'product-tile-80', 'product-tile-102']);
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesAll products');
});

test('a search inside a level looks in every product, and clearing it brings the root back', async () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  search('T-Shirt');
  await waitFor(() => expect(productTiles()).toEqual(['product-tile-102']));
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  search('');
  await waitFor(() => expect(termIds()).toEqual(ROOT));
  expect(productTiles()).toEqual([]);
});

test('a scanned code that becomes a search inside a level looks in every product', () => {
  const onScan = vi.fn(() => 'search' as const);
  render(<CatalogueView {...props} onScan={onScan} />);
  fireEvent.click(screen.getByTestId('browse-term-27'));
  search('COF-ESP');
  fireEvent.keyDown(screen.getByPlaceholderText('Search products'), { key: 'Enter' });
  expect(onScan).toHaveBeenCalledWith('COF-ESP', true);
  expect(productTiles()).toEqual(['product-tile-80']);
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
});

const wideWindow = () => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });

// The keyboard stays with the input only while the page keeps the same input.
test.each([['grid', 'window'], ['table', 'window'], ['grid', 'phone'], ['table', 'phone']] as const)(
  'the %s on a %s keeps the search input and its focus when a search leaves the root and when it is cleared', async (view, size) => {
    if (size === 'window') wideWindow();
    render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, view }} onViewStateChange={() => {}} />);
    const input = screen.getByTestId('catalogue-search');
    const kept = () => {
      expect(screen.getByTestId('catalogue-search')).toBe(input);
      expect(document.activeElement).toBe(input);
    };
    input.focus();
    search('Cold');
    await screen.findByTestId(`product-${view === 'grid' ? 'tile' : 'row'}-84`);
    kept();
    search('');
    await waitFor(() => expect(termIds()).toEqual(ROOT));
    kept();
  });

test.each([['grid', 'window'], ['table', 'window'], ['grid', 'phone'], ['table', 'phone']] as const)(
  'the %s on a %s keeps the search input and its focus when a search leaves a level', async (view, size) => {
    if (size === 'window') wideWindow();
    render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, view }} onViewStateChange={() => {}} />);
    fireEvent.click(screen.getByTestId('browse-term-25'));
    const input = screen.getByTestId('catalogue-search');
    input.focus();
    search('T-Shirt');
    await screen.findByTestId(`product-${view === 'grid' ? 'tile' : 'row'}-102`);
    expect(screen.getByTestId('catalogue-search')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  });

test.each(['grid', 'table'] as const)('in a window the %s has its search in the window head, 8 round it over the root and the table', view => {
  wideWindow();
  render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, view }} onViewStateChange={() => {}} />);
  const head = (classes: string[]) => {
    expect(classesOf('catalogue-window-head')).toEqual(classes);
    expect(screen.getByTestId('catalogue-window-head').contains(screen.getByTestId('catalogue-search'))).toBe(true);
    expect(screen.getByTestId('register-products').contains(screen.getByTestId('catalogue-search'))).toBe(false);
  };
  head(['gap-2', 'px-3', 'py-2']);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  head(view === 'grid' ? ['px-3', 'pt-2'] : ['gap-2', 'px-3', 'py-2']);
});

test('the table view shows the term rows at the root, and a row opens the level as a table', () => {
  render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, view: 'table' }} onViewStateChange={() => {}} />);
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  expect(screen.getByTestId('browse-term-25').textContent).toBe('Coffee2 products');
  expect(productRows()).toEqual([]);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  expect(productRows()).toEqual(['product-row-84', 'product-row-80']);
  expect(productTiles()).toEqual([]);
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesCoffee');
});

test("the table view's root rows sit in v2's table card, each row laid out as v2's", () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1000, height: 800, scale: 1, fontScale: 1 });
  render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, view: 'table' }} onViewStateChange={() => {}} />);
  // v2's TableSurface (data-table/surface.tsx:31-36) round BrowseRootTable's rows (term-table.tsx:59).
  expect(classesOf('browse-root-card')).toEqual(expect.arrayContaining([...CARD_CLASSES, 'border-border', 'overflow-hidden', 'mx-3']));
  const inCard = within(screen.getByTestId('browse-root-card')).getAllByTestId(/^browse-(all-products|term-\d+)$/);
  expect(inCard.map(node => node.getAttribute('data-testid'))).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  // A 44 row with its hairline, whose cells carry the padding (term-row.tsx:60): none on the row itself.
  expect(classesOf('browse-term-25')).toEqual(expect.arrayContaining(['min-h-11', 'border-b', 'px-0', 'py-0']));
  expect(classesOf('browse-term-25')).not.toContain('py-2');
});

test("on a phone the table view's root card runs edge to edge under a hairline, as v2's", () => {
  render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, view: 'table' }} onViewStateChange={() => {}} />);
  expect(classesOf('browse-root-card')).toEqual(expect.arrayContaining(['bg-card', 'border-border', 'border-t']));
  expect(classesOf('browse-root-card')).not.toContain('rounded-lg');
});

test('the grid view root has no table card', () => {
  render(<CatalogueView {...props} />);
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  expect(screen.queryByTestId('browse-root-card')).toBeNull();
});

test('a search at the root shows the matching products, and clearing it brings the tiles back', async () => {
  render(<CatalogueView {...props} />);
  search('Cold');
  await screen.findByTestId('product-tile-84');
  expect(screen.queryByTestId('browse-all-products')).toBeNull();
  expect(productTiles()).toEqual(['product-tile-84']);
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  search('');
  await waitFor(() => expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']));
  expect(productTiles()).toEqual([]);
});

test('a Category chip set at the root shows the matching products, and clearing it brings the tiles back', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('filter-pill-categories'));
  fireEvent.click(screen.getByTestId('category-option-27'));
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Merch');
  expect(screen.queryByTestId('browse-root')).toBeNull();
  expect(screen.queryByTestId('browse-all-products')).toBeNull();
  expect(productTiles()).toEqual(['product-tile-102']);
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  fireEvent.click(screen.getByTestId('filter-pill-remove-categories'));
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  expect(productTiles()).toEqual([]);
});

test('with out-of-stock hidden, a category of only out-of-stock products is absent and counts leave them out', () => {
  render(<CatalogueView {...props} />);
  expect(screen.queryByTestId('browse-term-40')).toBeNull();
  expect(screen.getByTestId('browse-term-25').textContent).toBe('Coffee2 products');
  cleanup();
  render(<CatalogueView {...props} viewState={{ ...CATALOGUE_VIEW_DEFAULTS, showOutOfStock: true }} onViewStateChange={() => {}} />);
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-40', 'browse-term-25', 'browse-term-27']);
  expect(screen.getByTestId('browse-term-25').textContent).toBe('Coffee3 products');
  expect(footer()).toBe('3 categories · 5 products');
});

test('browseBy all shows the flat product grid as before', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'all' }));
  render(<CatalogueView {...props} />);
  expect(screen.queryByTestId('browse-all-products')).toBeNull();
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(productTiles()).toEqual(['product-tile-84', 'product-tile-80', 'product-tile-102']);
  expect(footer()).toBe('Showing 3 of 5');
});

test('Browse by in Product settings switches between All, Categories and Tags; Brands without products stays disabled', () => {
  render(<><CatalogueView {...props} products={taggedCatalogue} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  const row = (value: string) => screen.getByTestId(`ui-settings-browse-by-${value}`);
  expect(row('categories').getAttribute('aria-checked')).toBe('true');
  fireEvent.click(row('all'));
  expect(row('all').getAttribute('aria-checked')).toBe('true');
  expect(row('categories').getAttribute('aria-checked')).toBe('false');
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).browseBy).toBe('all');
  expect(screen.queryByTestId('browse-all-products')).toBeNull();
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(productTiles()).toEqual(['product-tile-84', 'product-tile-80', 'product-tile-102']);
  fireEvent.click(row('categories'));
  expect(row('categories').getAttribute('aria-checked')).toBe('true');
  // The level opened before the switch dropped with it: the root shows the tiles.
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-25', 'browse-term-27']);
  expect(productTiles()).toEqual([]);
  fireEvent.click(row('tags'));
  expect(row('tags').getAttribute('aria-checked')).toBe('true');
  expect(row('categories').getAttribute('aria-checked')).toBe('false');
  expect(row('brands').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(row('brands'));
  expect(row('brands').getAttribute('aria-checked')).toBe('false');
  expect(row('tags').getAttribute('aria-checked')).toBe('true');
});

test('Browse by disables empty Tags and leaves Categories checked when pressed', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  const tags = screen.getByTestId('ui-settings-browse-by-tags');
  expect(tags.getAttribute('aria-disabled')).toBe('true');
  expect(tags.textContent).toContain('No tags yet');
  fireEvent.click(tags);
  expect(screen.getByTestId('ui-settings-browse-by-categories').getAttribute('aria-checked')).toBe('true');
});

test('stored Tags opens on All products then tag tiles by name, with the tag and product tally', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'tags' }));
  render(<CatalogueView {...props} products={taggedCatalogue} />);
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-7', 'browse-term-8']);
  expect(screen.getByTestId('browse-term-7').textContent).toBe('Hot1 product');
  expect(screen.getByTestId('browse-term-8').textContent).toBe('Iced1 product');
  expect(productTiles()).toEqual([]);
  expect(footer()).toBe('2 tags · 3 products');
});

test('pressing a tag opens only its products under Tags, and Tags returns to the tiles', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'tags' }));
  render(<CatalogueView {...props} products={taggedCatalogue} />);
  fireEvent.click(screen.getByTestId('browse-term-7'));
  expect(productTiles()).toEqual(['product-tile-80']);
  const crumb = screen.getByTestId('products-breadcrumb');
  expect(crumb.textContent).toBe('TagsHot');
  fireEvent.click(within(crumb).getByRole('button', { name: 'Tags' }));
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-7', 'browse-term-8']);
  expect(productTiles()).toEqual([]);
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
});

test.each([['tags', 7, 'categories'], ['categories', 25, 'tags'], ['brands', 52, 'tags']] as const)('inside %s its chip is hidden and the other source stays visible', (browseBy, id, other) => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy }));
  render(<CatalogueView {...props} products={brandedCatalogue} />);
  fireEvent.click(screen.getByTestId(`browse-term-${id}`));
  expect(screen.queryByTestId(`filter-pill-${browseBy}`)).toBeNull();
  expect(screen.getByTestId(`filter-pill-${other}`)).toBeTruthy();
});

test('stored Brands opens on All products then brand tiles by name, with the brand and product tally', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'brands' }));
  render(<CatalogueView {...props} products={brandedCatalogue} />);
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-52', 'browse-term-51']);
  expect(screen.getByTestId('browse-term-52').textContent).toBe('Acme1 product');
  expect(productTiles()).toEqual([]);
  expect(footer()).toBe('2 brands · 3 products');
});

test('pressing a brand opens only its products under Brands, and Brands returns to the tiles', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'brands' }));
  render(<CatalogueView {...props} products={brandedCatalogue} />);
  fireEvent.click(screen.getByTestId('browse-term-52'));
  expect(productTiles()).toEqual(['product-tile-84']);
  const crumb = screen.getByTestId('products-breadcrumb');
  expect(crumb.textContent).toBe('BrandsAcme');
  fireEvent.click(within(crumb).getByRole('button', { name: 'Brands' }));
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-52', 'browse-term-51']);
  expect(productTiles()).toEqual([]);
});

test('Browse by enables Brands with their count when products carry one', () => {
  render(<><CatalogueView {...props} products={brandedCatalogue} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  const brands = screen.getByTestId('ui-settings-browse-by-brands');
  expect(brands.getAttribute('aria-disabled')).not.toBe('true');
  expect(brands.textContent).toContain('2 brands');
  fireEvent.click(brands);
  expect(brands.getAttribute('aria-checked')).toBe('true');
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-52', 'browse-term-51']);
});

test('switching from Categories to Tags in Product settings drops the category level and shows tag tiles', () => {
  render(<><CatalogueView {...props} products={taggedCatalogue} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesCoffee');
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByTestId('ui-settings-browse-by-tags'));
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).browseBy).toBe('tags');
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(termIds()).toEqual(['browse-all-products', 'browse-term-7', 'browse-term-8']);
  expect(productTiles()).toEqual([]);
});

const saveSale = (...more: object[]) => localStorage.setItem(QUICK_FILTERS_KEY,
  JSON.stringify([{ id: 'sale', type: 'quick', label: 'Sale', conditions: [{ field: 'on_sale', value: true }, ...more] }]));

test.each([['Coffee', 25], ['Merch', 27]])('a quick filter inside %s looks in every product, and pressed again it brings the root back', (_name, id) => {
  saveSale();
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId(`browse-term-${id}`));
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(productTiles()).toEqual(['product-tile-84']);
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(termIds()).toEqual(ROOT);
});

test('a quick filter inside All products stays there, pressed once and again', () => {
  saveSale();
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-all-products'));
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(productTiles()).toEqual(['product-tile-84']);
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesAll products');
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesAll products');
  expect(productTiles()).toEqual(['product-tile-84', 'product-tile-80', 'product-tile-102']);
});

test('the On sale pill narrows the open level and keeps it', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('filter-pill-on_sale'));
  expect(productTiles()).toEqual(['product-tile-84']);
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesCoffee');
});

test('a quick filter that names the open level keeps it, and a search then closes the level and shows its term in the pill', async () => {
  saveSale({ field: 'categories', value: [25] });
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(productTiles()).toEqual(['product-tile-84']);
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesCoffee');
  search('T-Shirt');
  await waitFor(() => expect(productTiles()).toEqual([]));
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(screen.getByTestId('filter-pill-categories').textContent).toBe('Coffee');
  expect(screen.getByTestId('filter-pill-remove-categories')).toBeTruthy();
  search('');
  await waitFor(() => expect(productTiles()).toEqual(['product-tile-84']));
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(screen.getByTestId('quick-filter-sale').getAttribute('aria-pressed')).toBe('true');
});

// Price has no pill: only the quick filter's chip tells the cashier why Cold Brew (4) is not there.
test('a quick filter with a highest price, pressed in the level it names, lights again when a search is cleared', async () => {
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([{ id: 'cheap', type: 'quick', label: 'Cheap coffee',
    conditions: [{ field: 'categories', value: [25] }, { field: 'price', value: { max: 3 } }] }]));
  render(<CatalogueView {...props} />);
  const lit = () => screen.getByTestId('quick-filter-cheap').getAttribute('aria-pressed');
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('quick-filter-cheap'));
  expect(lit()).toBe('true');
  search('Espresso');
  await waitFor(() => expect(lit()).toBe('false'));
  expect(productTiles()).toEqual(['product-tile-80']);
  search('');
  await waitFor(() => expect(lit()).toBe('true'));
  expect(productTiles()).toEqual(['product-tile-80']);
});

test('a quick filter at the root shows the products it matches, not the tiles', () => {
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([{ id: 'sale', type: 'quick', label: 'Sale', conditions: [{ field: 'on_sale', value: true }] }]));
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(screen.queryByTestId('browse-all-products')).toBeNull();
  expect(productTiles()).toEqual(['product-tile-84']);
});

test('pressing a product inside a level calls onSelect with that doc', () => {
  const onSelect = vi.fn();
  render(<CatalogueView {...props} onSelect={onSelect} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByText('Espresso'));
  expect(onSelect).toHaveBeenCalledOnce();
  expect(onSelect).toHaveBeenCalledWith(products[0]);
});

test('inside a tag level the place field does not count toward Clear all or name an empty condition', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'tags' }));
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([{ id: 'sale-picks', type: 'quick', label: 'Sale picks',
    conditions: [{ field: 'tags', value: [7] }, { field: 'on_sale', value: true }] }]));
  render(<CatalogueView {...props} products={taggedCatalogue} />);
  fireEvent.click(screen.getByTestId('browse-term-7'));
  fireEvent.click(screen.getByTestId('quick-filter-sale-picks'));
  expect(within(screen.getByTestId('catalogue-chip-row')).queryByTestId('filter-bar-clear-all')).toBeNull();
  const title = screen.getByTestId('no-data-message-title').textContent;
  expect(title).toBe('None of the 1 products in Hot match In Stock, On Sale, Sale picks');
  expect(title).not.toMatch(/Hot,|Tag/);
});

test('Clear all inside a tag level keeps the place field and the crumb', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'tags' }));
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([{ id: 'simple-sale', type: 'quick', label: 'Simple sale',
    conditions: [{ field: 'tags', value: [7] }, { field: 'on_sale', value: true }, { field: 'type', value: 'simple' }] }]));
  render(<CatalogueView {...props} products={taggedCatalogue} />);
  fireEvent.click(screen.getByTestId('browse-term-7'));
  fireEvent.click(screen.getByTestId('quick-filter-simple-sale'));
  const clear = within(screen.getByTestId('catalogue-chip-row')).queryByTestId('filter-bar-clear-all');
  expect(clear).not.toBeNull();
  expect(productTiles()).toEqual([]);
  fireEvent.click(clear!);
  expect(productTiles()).toEqual(['product-tile-80']);
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('TagsHot');
  // Outside the level only the kept field still narrows the products.
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  expect(productTiles()).toEqual(['product-tile-80']);
  expect(screen.getByTestId('filter-pill-tags').textContent).toBe('Hot');
  expect(screen.getByTestId('filter-pill-remove-tags')).toBeTruthy();
});

test('a quick filter for another tag, pressed inside a tag level, shows its tag in the pill, and Clear all takes it off', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, browseBy: 'tags' }));
  saveSale({ field: 'tags', value: [8] }, { field: 'type', value: 'simple' });
  render(<CatalogueView {...props} products={taggedCatalogue} />);
  fireEvent.click(screen.getByTestId('browse-term-7'));
  fireEvent.click(screen.getByTestId('quick-filter-sale'));
  expect(screen.getByTestId('filter-pill-tags').textContent).toBe('Iced');
  expect(productTiles()).toEqual(['product-tile-84']);
  fireEvent.click(within(screen.getByTestId('catalogue-chip-row')).getByTestId('filter-bar-clear-all'));
  const pills = screen.getAllByTestId(/^filter-pill-(?!remove-)/).map(node => node.textContent);
  expect(pills).toContain('Tag');
  expect(pills).not.toContain('Iced');
});

const saveQuick = (conditions: object[], sort?: object) => localStorage.setItem(QUICK_FILTERS_KEY,
  JSON.stringify([{ id: 'one', type: 'quick', label: 'One', conditions, ...(sort ? { sort } : {}) }]));

test.each([
  ["the settings' own sort", [], { field: 'name', dir: 'asc' }],
  ['In Stock, the baseline itself', [{ field: 'stock_status', value: 'instock' }], undefined],
] as const)('a saved quick filter with only %s leaves the root its tiles', (_name, conditions, sort) => {
  saveQuick([...conditions], sort);
  render(<CatalogueView {...props} />);
  expect(screen.getByTestId('quick-filter-one').getAttribute('aria-pressed')).toBe('true');
  expect(termIds()).toEqual(ROOT);
  expect(productTiles()).toEqual([]);
});

test("pressing a quick filter with the settings' own sort clears a search back to the root's tiles", async () => {
  saveQuick([], { field: 'name', dir: 'asc' });
  render(<CatalogueView {...props} />);
  search('Cold');
  await waitFor(() => expect(productTiles()).toEqual(['product-tile-84']));
  fireEvent.click(screen.getByTestId('quick-filter-one'));
  expect((screen.getByPlaceholderText('Search products') as HTMLInputElement).value).toBe('');
  expect(termIds()).toEqual(ROOT);
  expect(productTiles()).toEqual([]);
});

// The settings sort by name, asc. Prices: Espresso (80) 3, Cold Brew (84) 4, T-Shirt (102) 25.
test.each([
  ['field and direction', { field: 'price', dir: 'desc' }, ['product-tile-102', 'product-tile-84', 'product-tile-80']],
  ['only the field', { field: 'price', dir: 'asc' }, ['product-tile-80', 'product-tile-84', 'product-tile-102']],
  ['only the direction', { field: 'name', dir: 'desc' }, ['product-tile-102', 'product-tile-80', 'product-tile-84']],
])('a quick filter with another sort (%s) shows the products at the root, and pressed again the tiles', (_name, sort, tiles) => {
  saveQuick([], sort);
  render(<CatalogueView {...props} />);
  expect(termIds()).toEqual(ROOT);
  fireEvent.click(screen.getByTestId('quick-filter-one'));
  expect(screen.queryByTestId('browse-all-products')).toBeNull();
  expect(productTiles()).toEqual(tiles);
  fireEvent.click(screen.getByTestId('quick-filter-one'));
  expect(termIds()).toEqual(ROOT);
  expect(productTiles()).toEqual([]);
});
