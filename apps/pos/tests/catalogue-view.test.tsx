import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { CATALOGUE_TILE_FIELDS, CATALOGUE_VIEW_DEFAULTS, CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { FILTER_BAR_PILLS_KEY } from '../lib/catalogue/filter-bar-pills';
import { QUICK_FILTERS_KEY } from '../lib/catalogue/quick-filters';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { classesOf, textPropsOf } from './classes-of';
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

const props: CatalogueViewProps = {
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', status: 'ready', onSignOut: () => {},
};

test('renders fixture names, store, cashier and prices in the store currency', () => {
  render(<CatalogueView {...props} />);
  for (const product of products) expect(screen.getByText(product.name)).not.toBeNull();
  expect(screen.getByText(stores[0].name)).not.toBeNull();
  expect(screen.getByText('Cashier: Paul')).not.toBeNull();
  expect(screen.getByText('$3.00')).not.toBeNull();
  expect(screen.getByText('3 products')).not.toBeNull();
});

test.each([products[0].sku, products[0].global_unique_id, 'Espres'])('searches by %s', async term => {
  render(<CatalogueView {...props} />);
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: term } });
  await screen.findByText('Showing 1 of 3');
  expect(screen.getByText(products[0].name)).not.toBeNull();
  for (const product of products.slice(1)) expect(screen.queryByText(product.name)).toBeNull();
});

test('calls onSignOut', () => {
  const onSignOut = vi.fn();
  render(<CatalogueView {...props} onSignOut={onSignOut} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(onSignOut).toHaveBeenCalledOnce();
});

test('the menu opens the drawer, and Orders closes it and opens orders', () => {
  const onOpenOrders = vi.fn();
  render(<><CatalogueView {...props} onOpenOrders={onOpenOrders} /><PortalHost /></>);
  expect(screen.queryByRole('button', { name: 'Orders' })).toBeNull();
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  fireEvent.click(screen.getByTestId('drawer-item-orders'));
  expect(onOpenOrders).toHaveBeenCalledOnce();
  expect(screen.queryByTestId('drawer-panel')).toBeNull();
});

test('the menu drawer opens Products and Coupons through their handlers', () => {
  const onOpenProducts = vi.fn();
  const onOpenCoupons = vi.fn();
  render(<><CatalogueView {...props} onOpenProducts={onOpenProducts} onOpenCoupons={onOpenCoupons} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  fireEvent.click(screen.getByTestId('drawer-item-products'));
  expect(onOpenProducts).toHaveBeenCalledOnce();
  expect(onOpenCoupons).not.toHaveBeenCalled();
  expect(screen.queryByTestId('drawer-panel')).toBeNull();
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  fireEvent.click(screen.getByTestId('drawer-item-coupons'));
  expect(onOpenCoupons).toHaveBeenCalledOnce();
});

test('Store health and Settings are in the drawer only when their handlers are supplied, and there is no Logs item', () => {
  const onOpenHealth = vi.fn();
  const onOpenSettings = vi.fn();
  const { rerender } = render(<><CatalogueView {...props} onOpenHealth={onOpenHealth} onOpenSettings={onOpenSettings} /><PortalHost /></>);
  expect(screen.queryByTestId('settings-entry')).toBeNull();
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  expect(screen.queryByTestId('drawer-item-logs')).toBeNull();
  fireEvent.click(screen.getByTestId('drawer-item-health'));
  expect(onOpenHealth).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  fireEvent.click(screen.getByTestId('drawer-item-settings'));
  expect(onOpenSettings).toHaveBeenCalledOnce();
  rerender(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  expect(screen.getByTestId('drawer-panel')).not.toBeNull();
  expect(screen.queryByTestId('drawer-item-health')).toBeNull();
  expect(screen.queryByTestId('drawer-item-settings')).toBeNull();
});

test('the menu drawer\'s Support item, after Settings in the bottom group, opens its handler', () => {
  const onOpenSettings = vi.fn();
  const onOpenSupport = vi.fn();
  render(<><CatalogueView {...props} onOpenSettings={onOpenSettings} onOpenSupport={onOpenSupport} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  const foot = Array.from(screen.getByTestId('drawer-bottom-group').querySelectorAll('[data-testid^="drawer-item-"]'));
  expect(foot.map(el => el.getAttribute('data-testid'))).toEqual(['drawer-item-settings', 'drawer-item-support']);
  fireEvent.click(screen.getByTestId('drawer-item-support'));
  expect(onOpenSupport).toHaveBeenCalledOnce();
  expect(onOpenSettings).not.toHaveBeenCalled();
  expect(screen.queryByTestId('drawer-panel')).toBeNull();
});

test('shows the syncing status', () => {
  render(<CatalogueView {...props} status="syncing" />);
  expect(screen.getByText('Syncing products…')).not.toBeNull();
});

test('shows notices and the error status on the single status line', () => {
  const { rerender } = render(<CatalogueView {...props} notice={{ code: 'auth', message: 'Sign in again' }} />);
  expect(screen.getByText('Sign in again')).not.toBeNull();
  expect(screen.queryByText('3 products')).toBeNull();
  rerender(<CatalogueView {...props} notice={{ code: 'auth' }} />);
  expect(screen.getByText('auth')).not.toBeNull();
  rerender(<CatalogueView {...props} status="error" />);
  expect(screen.getByText('Sync failed')).not.toBeNull();
});

const ten = Array.from({ length: 10 }, (_, i) => ({ ...products[0], id: 1000 + i, name: i < 2 ? `Zebra ${i}` : `Plain ${i}`, sku: `TEN-${i}`, global_unique_id: '' }));

test('the footer counts the products, or the shown of the total while a search narrows them', async () => {
  render(<CatalogueView {...props} products={ten} />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('10 products');
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'Zebra' } });
  await waitFor(() => expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2 of 10'));
  cleanup();
  render(<CatalogueView {...props} products={[products[0]]} />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('1 product');
});

test('the footer count shows syncing and a failed sync', () => {
  const { rerender } = render(<CatalogueView {...props} status="syncing" />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('Syncing products…');
  rerender(<CatalogueView {...props} status="error" />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('Sync failed');
});

test('Sync calls onSync once and turns, never disabled, while it is pending or the catalogue is syncing', async () => {
  let finish!: () => void;
  const onSync = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const { rerender } = render(<CatalogueView {...props} onSync={onSync} />);
  const button = () => screen.getByTestId('catalogue-sync');
  expect(button().getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.queryByTestId('catalogue-sync-active')).toBeNull();
  fireEvent.click(button());
  fireEvent.click(button());
  expect(onSync).toHaveBeenCalledOnce();
  expect(button().getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.queryByTestId('catalogue-sync-active')).not.toBeNull();
  await act(async () => { finish(); });
  expect(button().getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.queryByTestId('catalogue-sync-active')).toBeNull();
  rerender(<CatalogueView {...props} onSync={onSync} status="syncing" />);
  expect(button().getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.queryByTestId('catalogue-sync-active')).not.toBeNull();
  fireEvent.click(button());
  expect(onSync).toHaveBeenCalledOnce();
});

test('a rejected sync is caught and frees the button', async () => {
  const onSync = vi.fn(() => Promise.reject(new Error('offline')));
  render(<CatalogueView {...props} onSync={onSync} />);
  await act(async () => { fireEvent.click(screen.getByTestId('catalogue-sync')); });
  expect(screen.getByTestId('catalogue-sync').getAttribute('aria-disabled')).not.toBe('true');
});

test('there is no Sync button without onSync, and the footer row comes after the grid', () => {
  render(<CatalogueView {...props} />);
  expect(screen.queryByTestId('catalogue-sync')).toBeNull();
  const footer = screen.getByTestId('data-table-caption-row');
  expect(screen.getByTestId('product-tile-80').compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

// v2's EmptyState in the products list (pos/products/index.tsx:339-386, browse/level-place.ts:53-101).
const emptyTitle = () => screen.getByTestId('no-data-message-title').textContent;
const browseCategories = () => localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'categories' }));

test('an empty store shows No products yet with its description and no Clear filters', () => {
  render(<CatalogueView {...props} products={[]} />);
  expect(emptyTitle()).toBe('No products yet');
  expect(screen.getByTestId('no-data-message-description').textContent).toBe('Products you add to the store will appear here.');
  expect(screen.queryByTestId('no-data-message-action')).toBeNull();
});

test('a search with no matches names the census and conditions, and Clear filters brings the products back', async () => {
  render(<CatalogueView {...props} />);
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'missing' } });
  await waitFor(() => expect(emptyTitle()).toBe('None of the 3 products match “missing”, In Stock'));
  expect(screen.queryByTestId('no-data-message-description')).toBeNull();
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  expect((screen.getByPlaceholderText('Search products') as HTMLInputElement).value).toBe('');
  for (const product of products) expect(screen.getByText(product.name)).not.toBeNull();
  expect(screen.queryByTestId('no-data-message')).toBeNull();
});

test('a search with no matches does not name a pill hidden from the bar', async () => {
  localStorage.setItem(FILTER_BAR_PILLS_KEY, JSON.stringify(['stock_status']));
  render(<CatalogueView {...props} />);
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'missing' } });
  await waitFor(() => expect(emptyTitle()).toBe('None of the 3 products match “missing”'));
});

test('an empty store with a search names the zero census and conditions, and Clear filters clears the search', async () => {
  render(<CatalogueView {...props} products={[]} />);
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'missing' } });
  await waitFor(() => expect(emptyTitle()).toBe('None of the 0 products match “missing”, In Stock'));
  expect(screen.queryByTestId('no-data-message-description')).toBeNull();
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  expect((screen.getByPlaceholderText('Search products') as HTMLInputElement).value).toBe('');
});

test('products the baseline hides, with nothing on, show No products yet with its description and no Clear filters', () => {
  render(<CatalogueView {...props} products={products.map(doc => ({ ...doc, stock_status: 'outofstock' }))} />);
  expect(emptyTitle()).toBe('No products yet');
  expect(screen.getByTestId('no-data-message-description').textContent).toBe('Products you add to the store will appear here.');
  expect(screen.queryByTestId('no-data-message-action')).toBeNull();
});

test('All products with nothing on keeps the fallback title and has no Clear filters', () => {
  browseCategories();
  render(<CatalogueView {...props} products={products.map(doc => ({ ...doc, stock_status: 'outofstock' }))} />);
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(emptyTitle()).toBe('Nothing here matches the filters');
  expect(screen.queryByTestId('no-data-message-action')).toBeNull();
});

test('a search at an empty catalogue root names the zero census', async () => {
  browseCategories();
  render(<CatalogueView {...props} products={[]} />);
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'missing' } });
  await waitFor(() => expect(emptyTitle()).toBe('None of the 0 products match “missing”, In Stock'));
});

test('Clear filters in a category level turns the quick filter off and keeps the level open', () => {
  browseCategories();
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([
    { id: 'ext', type: 'quick', label: 'External', conditions: [{ field: 'categories', value: [25] }, { field: 'type', value: 'external' }] },
  ]));
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('quick-filter-ext'));
  expect(screen.getByTestId('quick-filter-ext').getAttribute('aria-pressed')).toBe('true');
  expect(emptyTitle()).toBe('None of the 2 products in Coffee match In Stock, External');
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  expect(screen.getByTestId('quick-filter-ext').getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByTestId('products-breadcrumb')).not.toBeNull();
  expect(screen.getByTestId('product-tile-80')).not.toBeNull();
  expect(screen.getByTestId('product-tile-84')).not.toBeNull();
});

test('inside a category level, the categories condition is the place and only the quick filter is named', () => {
  browseCategories();
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([
    { id: 'merch', type: 'quick', label: 'Merch picks', conditions: [{ field: 'categories', value: [25] }, { field: 'type', value: 'external' }] },
  ]));
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('quick-filter-merch'));
  expect(emptyTitle()).toBe('None of the 2 products in Coffee match In Stock, Merch picks');
});

test('a quick filter for another category closes the level, and the root names that category beside the quick filter', () => {
  browseCategories();
  localStorage.setItem(QUICK_FILTERS_KEY, JSON.stringify([
    { id: 'merch', type: 'quick', label: 'Merch picks', conditions: [{ field: 'categories', value: [27] }, { field: 'type', value: 'external' }] },
  ]));
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-25'));
  fireEvent.click(screen.getByTestId('quick-filter-merch'));
  expect(screen.queryByTestId('products-breadcrumb')).toBeNull();
  expect(emptyTitle()).toBe('None of the 3 products match In Stock, Merch, Merch picks');
});

test('an empty level with nothing on shows the no-results title and no Clear filters', () => {
  browseCategories();
  const { rerender } = render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-term-27'));
  rerender(<CatalogueView {...props} products={products.filter(doc => doc.id !== 102)} />);
  expect(emptyTitle()).toBe('Nothing here matches the filters');
  expect(screen.queryByTestId('no-data-message-action')).toBeNull();
  expect(screen.getByTestId('products-breadcrumb')).not.toBeNull();
});

test('shows the grid by default with names in ascending order', () => {
  render(<CatalogueView {...props} />);
  expect(screen.getByTestId('view-mode-toggle').getAttribute('aria-label')).toBe('Switch to table view');
  expect(screen.queryAllByTestId(/^product-row-/)).toHaveLength(0);
  expect(screen.getAllByText(/^(Espresso|Cold Brew|T-Shirt)$/).map(node => node.textContent)).toEqual(['Cold Brew', 'Espresso', 'T-Shirt']);
});

test('toggles to a name-sorted table and saves the view', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  expect(screen.getAllByTestId(/^product-row-/).map(node => node.getAttribute('data-testid'))).toEqual(['product-row-84', 'product-row-80', 'product-row-102']);
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).view).toBe('table');
});

test('the table view survives a remount', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  cleanup();
  render(<CatalogueView {...props} />);
  expect(screen.getByTestId('product-row-80')).not.toBeNull();
  expect(screen.getByTestId('view-mode-toggle').getAttribute('aria-label')).toBe('Switch to grid view');
});

test.each(['{not json', '{"view":"list","gridColumns":99}'])('bad stored value %s falls back to the name-sorted grid', raw => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, raw);
  render(<CatalogueView {...props} />);
  // The defaults open on the category tiles; All products shows the grid of every product.
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(screen.getByTestId('view-mode-toggle').getAttribute('aria-label')).toBe('Switch to table view');
  expect(screen.queryAllByTestId(/^product-row-/)).toHaveLength(0);
  expect(screen.getAllByText(/^(Espresso|Cold Brew|T-Shirt)$/).map(node => node.textContent)).toEqual(['Cold Brew', 'Espresso', 'T-Shirt']);
});

test('price header cycles through ascending, descending and unsorted and saves each sort', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  expect(screen.getAllByTestId(/^product-row-/).map(node => node.getAttribute('data-testid'))).toEqual(['product-row-80', 'product-row-84', 'product-row-102']);
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).sort).toEqual({ field: 'price', dir: 'asc' });
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  expect(screen.getAllByTestId(/^product-row-/).map(node => node.getAttribute('data-testid'))).toEqual(['product-row-102', 'product-row-84', 'product-row-80']);
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).sort).toEqual({ field: 'price', dir: 'desc' });
  fireEvent.click(screen.getByTestId('product-table-sort-price'));
  expect(screen.getAllByTestId(/^product-row-/).map(node => node.getAttribute('data-testid'))).toEqual(['product-row-80', 'product-row-84', 'product-row-102']);
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).sort).toBeNull();
});

test('the grid follows the stored sort', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"view":"grid","gridColumns":4,"sort":{"field":"price","dir":"desc"},"categoryId":null,"browseBy":"all"}');
  render(<CatalogueView {...props} />);
  expect(screen.getAllByText(/^(Espresso|Cold Brew|T-Shirt)$/).map(node => node.textContent)).toEqual(['T-Shirt', 'Cold Brew', 'Espresso']);
});

test('pressing a table row selects its product once', () => {
  const onSelect = vi.fn();
  render(<CatalogueView {...props} onSelect={onSelect} />);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  fireEvent.click(screen.getByTestId('product-row-80'));
  expect(onSelect).toHaveBeenCalledOnce();
  expect(onSelect).toHaveBeenCalledWith(products[0]);
});

test('search filters the table', async () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'Espres' } });
  await waitFor(() => expect(screen.getAllByTestId(/^product-row-/).map(node => node.getAttribute('data-testid'))).toEqual(['product-row-80']));
});

test('search text survives toggling views', async () => {
  render(<CatalogueView {...props} />);
  fireEvent.change(screen.getByPlaceholderText('Search products'), { target: { value: 'Espres' } });
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  await waitFor(() => expect(screen.getAllByTestId(/^product-row-/).map(node => node.getAttribute('data-testid'))).toEqual(['product-row-80']));
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  expect(screen.getAllByText(/^(Espresso|Cold Brew|T-Shirt)$/).map(node => node.textContent)).toEqual(['Espresso']);
});

test('v2 search row: "Search products" with the view toggle and Product settings beside it, the chips below', () => {
  render(<CatalogueView {...props} />);
  const search = screen.getByPlaceholderText('Search products');
  const toggle = screen.getByTestId('view-mode-toggle');
  const settings = screen.getByTestId('catalogue-settings-button');
  const row = toggle.parentElement!;
  expect(settings.parentElement).toBe(row);
  expect(row.contains(search)).toBe(true);
  expect(row.contains(screen.getByTestId('filter-pill-on_sale'))).toBe(false);
  expect(screen.queryByTestId('view-toggle-grid')).toBeNull();
  expect(screen.queryByTestId('view-toggle-table')).toBeNull();
  expect(screen.queryByText('Product settings')).toBeNull();
});

// P11-S2: v2's 12 px page gutter (apps/main/global.css:30, TallyUI's px-3) with no column padding of its own, and its
// 44 px controls (`h-ctl`, global.css:40) across the search row and the chips.
test('v2 insets and controls: no column padding, a 44 px search row and 44 px chips', () => {
  render(<CatalogueView {...props} />);
  expect(classesOf('pos-products-column')).toEqual(['flex-1']);
  expect(classesOf('catalogue-search')).toContain('h-11');
  for (const id of ['view-mode-toggle', 'catalogue-settings-button']) {
    expect(classesOf(id)).toEqual(expect.arrayContaining(['h-11', 'w-11']));
  }
  expect(classesOf('filter-pill-on_sale')).toContain('h-11');
  expect(classesOf('filter-pill-on_sale')).not.toContain('h-9');
});

// P13-S2: v2's bar row a page gutter under the column's top and its ChipRow's gutter all round (page-bar/index.tsx:86,
// chip-row/index.tsx:29): 4 over TallyUI's py-2 above and below, 12 between the rows. A phone keeps its own spacing.
test.each([[1280, ['gap-3', 'pt-1', 'pb-1']], [390, ['gap-2']]])('v2 head rhythm at %ipx: 4 px over TallyUI\'s slot padding and 12 between the rows in a window', (width, classes) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  render(<CatalogueView {...props} />);
  expect(classesOf('catalogue-search-slot')).toEqual(classes);
});

// P13-S2: v2's IconButton glyph, the Icon's default 18 px, muted at rest (icon/index.tsx:27, icon-button/index.tsx:93).
test('the view toggle and Product settings glyphs are v2\'s 18 px in the muted foreground', () => {
  render(<CatalogueView {...props} />);
  for (const id of ['view-mode-toggle-icon', 'catalogue-settings-button-icon']) {
    expect(screen.getByTestId(id).getAttribute('width')).toBe('18');
    expect(classesOf(id)).toContain('text-muted-foreground');
    expect(classesOf(id)).not.toContain('text-foreground');
  }
});

test('the view toggle switches the grid to the table and back, and the view persists', () => {
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch to table view' }));
  expect(screen.getAllByTestId(/^product-row-/)).toHaveLength(3);
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).view).toBe('table');
  fireEvent.click(screen.getByRole('button', { name: 'Switch to grid view' }));
  expect(screen.queryAllByTestId(/^product-row-/)).toHaveLength(0);
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).view).toBe('grid');
  cleanup();
  render(<CatalogueView {...props} />);
  expect(screen.getByTestId('view-mode-toggle').getAttribute('aria-label')).toBe('Switch to table view');
});

test('the Product settings icon carries its label and opens the dialog', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  const settings = screen.getByTestId('catalogue-settings-button');
  expect(settings.getAttribute('aria-label')).toBe('Product settings');
  fireEvent.click(screen.getByRole('button', { name: 'Product settings' }));
  expect(screen.getByTestId('catalogue-settings')).not.toBeNull();
});

test('Escape dismisses the Product settings sheet and the trigger opens it again', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.keyDown(screen.getByTestId('catalogue-settings'), { key: 'Escape' });
  expect(screen.queryByTestId('catalogue-settings')).toBeNull();
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  expect(screen.getByTestId('catalogue-settings')).not.toBeNull();
});

function gridCellWidth(): number {
  let cell = screen.getByText(products[0].name).parentElement;
  while (cell && !cell.style.width.endsWith('%')) cell = cell.parentElement;
  expect(cell, document.body.innerHTML).not.toBeNull();
  return parseFloat(cell!.style.width);
}

test('the tile size slider changes the wide grid immediately and saves the selection', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(gridCellWidth()).toBeCloseTo(25);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  const thumb = screen.getByRole('slider');
  expect(thumb.getAttribute('aria-valuenow')).toBe('4');
  fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  expect(gridCellWidth()).toBeCloseTo(100 / 6);
  expect(thumb.getAttribute('aria-valuenow')).toBe('6');
  expect(screen.getByTestId('tile-size-value').textContent).toBe('6');
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).gridColumns).toBe(6);
  fireEvent.keyDown(thumb, { key: 'End' });
  expect(thumb.getAttribute('aria-valuenow')).toBe('8');
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).gridColumns).toBe(8);
  fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  expect(thumb.getAttribute('aria-valuenow')).toBe('8');
  fireEvent.keyDown(thumb, { key: 'Home' });
  expect(thumb.getAttribute('aria-valuenow')).toBe('2');
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).gridColumns).toBe(2);
  expect(gridCellWidth()).toBeCloseTo(50);
});

function browseCellWidth(): number {
  let cell = screen.getByTestId('browse-all-products').parentElement;
  while (cell && !cell.style.width.endsWith('%')) cell = cell.parentElement;
  expect(cell, document.body.innerHTML).not.toBeNull();
  return parseFloat(cell!.style.width);
}

// v2 takes the Tile Size setting as the column count at every width (tiles/tile-grid.tsx useGridColumns).
test.each([390, 1280])('at %ipx the default view lays the category and product tiles four to a row', width => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  localStorage.removeItem(CATALOGUE_VIEW_KEY);
  render(<CatalogueView {...props} />);
  expect(browseCellWidth()).toBeCloseTo(25);
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(gridCellWidth()).toBeCloseTo(25);
});

test('on a phone the stored tile size holds for both grids, and the slider changes it', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"gridColumns":6}');
  render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(browseCellWidth()).toBeCloseTo(100 / 6);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.keyDown(screen.getByRole('slider'), { key: 'Home' });
  expect(browseCellWidth()).toBeCloseTo(50);
  fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' });
  fireEvent.keyDown(screen.getByTestId('catalogue-settings'), { key: 'Escape' });
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(gridCellWidth()).toBeCloseTo(100 / 3);
});

test('column switches update the table immediately and survive a remount', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table","browseBy":"all"}');
  const { unmount } = render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(screen.queryByTestId('product-table-sort-sku')).toBeNull();
  expect(screen.getByTestId('product-table-sort-category')).not.toBeNull();
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByRole('switch', { name: 'Show SKU' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Show Categories' }));
  expect(screen.getByTestId('product-table-sort-sku')).not.toBeNull();
  expect(screen.queryByTestId('product-table-sort-category')).toBeNull();
  expect(screen.getByText(products[0].sku)).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).columns).toEqual([
    { id: 'name', visible: true }, { id: 'price', visible: true }, { id: 'stock', visible: true },
    { id: 'category', visible: false }, { id: 'sku', visible: true }, { id: 'barcode', visible: false },
  ]);
  unmount();
  render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(screen.getByTestId('product-table-sort-sku')).not.toBeNull();
  expect(screen.queryByTestId('product-table-sort-category')).toBeNull();
  expect(screen.getByText(products[0].sku)).not.toBeNull();
});

test('the name column switch is disabled and cannot hide the name', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table","browseBy":"all"}');
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  const toggle = screen.getByRole('switch', { name: 'Show Product Name' });
  expect(toggle.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByTestId('product-table-sort-name')).not.toBeNull();
});

test.each(['grid', 'table'])('%s settings show only the relevant controls and close', view => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ view }));
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  if (view === 'grid') {
    expect(screen.getByText('Tile Size')).not.toBeNull();
    expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('4');
    expect(screen.queryAllByTestId(/^column-toggle-/)).toHaveLength(0);
    expect(screen.getAllByTestId(/^tile-field-toggle-[a-z_]+$/).map(node => node.getAttribute('data-testid'))).toEqual(CATALOGUE_TILE_FIELDS.map(({ id }) => `tile-field-toggle-${id}`));
  } else {
    expect(screen.getByTestId('column-toggle-name')).not.toBeNull();
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
    expect(screen.queryAllByTestId(/^tile-field-toggle-/)).toHaveLength(0);
  }
  fireEvent.click(screen.getByTestId('catalogue-settings-close'));
  expect(screen.queryByTestId('catalogue-settings')).toBeNull();
});

test('restore resets the whole catalogue and keeps the settings dialog open', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table","gridColumns":7,"sort":{"field":"price","dir":"desc"},"categoryId":null,"columns":[{"id":"sku","visible":true}]}');
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByTestId('catalogue-settings-restore'));
  expect(screen.getByTestId('view-mode-toggle').getAttribute('aria-label')).toBe('Switch to table view');
  expect(localStorage.getItem(CATALOGUE_VIEW_KEY)).toBe(JSON.stringify(CATALOGUE_VIEW_DEFAULTS));
  expect(screen.getByTestId('catalogue-settings')).not.toBeNull();
  expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('4');
});

test('Product settings has no panel position and its restore keeps the side', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table","position":"right"}');
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  expect(screen.queryByText('Panel position')).toBeNull();
  expect(screen.queryByTestId('panel-position-left')).toBeNull();
  fireEvent.click(screen.getByTestId('catalogue-settings-restore'));
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!)).toEqual({ ...CATALOGUE_VIEW_DEFAULTS, position: 'right' });
  expect(screen.getByTestId('view-mode-toggle').getAttribute('aria-label')).toBe('Switch to table view');
});

test('default tiles show name and price without optional fields', () => {
  render(<CatalogueView {...props} />);
  const tile = within(screen.getByTestId('product-tile-80'));
  expect(tile.getByText('Espresso')).not.toBeNull();
  expect(tile.getByText('$3.00')).not.toBeNull();
  expect(tile.queryByTestId('tile-sku-80')).toBeNull();
  expect(tile.queryByText('2000000000015')).toBeNull();
  expect(tile.queryByText('Coffee')).toBeNull();
  expect(screen.getByTestId('product-tile-80').textContent).not.toContain('In Stock');
});

test('the SKU tile switch updates immediately, saves and survives a remount', () => {
  const { unmount } = render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByRole('switch', { name: 'Show SKU on tiles' }));
  expect(within(screen.getByTestId('product-tile-80')).getByTestId('tile-sku-80').textContent).toBe('SKU COF-ESP');
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!).tileFields.sku).toBe(true);
  unmount();
  render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(within(screen.getByTestId('product-tile-80')).getByTestId('tile-sku-80').textContent).toBe('SKU COF-ESP');
});

test('category, barcode and stock switches show their tile fields', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  for (const label of ['Categories', 'Barcode', 'Stock']) {
    fireEvent.click(screen.getByRole('switch', { name: `Show ${label} on tiles` }));
  }
  const tile = within(screen.getByTestId('product-tile-80'));
  expect(tile.getByText('Coffee')).not.toBeNull();
  expect(tile.getByText('2000000000015')).not.toBeNull();
  expect(screen.getByTestId('tile-stock-80').textContent).toBe('100');
});

test('the price tile switch hides price and keeps name visible', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByRole('switch', { name: 'Show Price on tiles' }));
  const tile = within(screen.getByTestId('product-tile-80'));
  expect(tile.queryByText('$3.00')).toBeNull();
  expect(tile.getByText('Espresso')).not.toBeNull();
});

test('the name tile switch hides name and keeps price visible', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByRole('switch', { name: 'Show Product Name on tiles' }));
  const tile = within(screen.getByTestId('product-tile-80'));
  expect(tile.queryByText('Espresso')).toBeNull();
  expect(tile.getByText('$3.00')).not.toBeNull();
});

test('restore resets tile fields and saves the complete defaults', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, '{"tileFields":{"name":false,"price":false,"sku":true,"stock":true},"browseBy":"all"}');
  render(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  fireEvent.click(screen.getByTestId('catalogue-settings-restore'));
  // The restored defaults open on the category tiles; All products shows the product tiles.
  fireEvent.click(screen.getByTestId('browse-all-products'));
  const tile = within(screen.getByTestId('product-tile-80'));
  expect(tile.getByText('Espresso')).not.toBeNull();
  expect(tile.getByText('$3.00')).not.toBeNull();
  expect(tile.queryByTestId('tile-sku-80')).toBeNull();
  expect(localStorage.getItem(CATALOGUE_VIEW_KEY)).toBe(JSON.stringify(CATALOGUE_VIEW_DEFAULTS));
});

test('pressing a grid tile selects its product once', () => {
  const onSelect = vi.fn();
  render(<CatalogueView {...props} onSelect={onSelect} />);
  fireEvent.click(screen.getByTestId('product-tile-84'));
  expect(onSelect).toHaveBeenCalledOnce();
  expect(onSelect).toHaveBeenCalledWith(products[1]);
});

function openTileFields(...labels: string[]) {
  fireEvent.click(screen.getByTestId('catalogue-settings-button'));
  for (const label of labels) fireEvent.click(screen.getByRole('switch', { name: `Show ${label} on tiles` }));
}

test('the On Sale tile field strikes the regular price only when on', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  const tile = screen.getByTestId('product-tile-84');
  expect(within(tile).getByText('$4.00')).not.toBeNull();
  expect(screen.queryByTestId('tile-was-84')).toBeNull();
  expect(tile.textContent).not.toContain('$5.00');
  openTileFields('On Sale');
  expect(screen.getByTestId('tile-was-84').textContent).toBe('$5.00');
});

test('the Tax tile field shows the till\'s tax for a taxable product', () => {
  render(<><CatalogueView {...props} products={[{ ...products[0], tax_status: 'taxable' }]}
    tax={{ pricesIncludeTax: false, getTaxRatePpm: () => 100000 }} /><PortalHost /></>);
  expect(screen.queryByTestId('tile-tax-80')).toBeNull();
  openTileFields('Tax');
  expect(screen.getByTestId('tile-tax-80').textContent).toBe('excl. $0.30 tax');
});

test('the Tax tile field shows nothing without the till\'s tax', () => {
  render(<><CatalogueView {...props} products={[{ ...products[0], tax_status: 'taxable' }]} /><PortalHost /></>);
  openTileFields('Tax');
  expect(screen.queryByTestId('tile-tax-80')).toBeNull();
});

test('a sold-out product says Sold out instead of its price', () => {
  render(<><CatalogueView {...props} products={[{ ...products[0], stock_status: 'outofstock', stock_quantity: 0 }]} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('filter-pill-remove-stock_status'));
  expect(screen.getByTestId('tile-sold-out-80').textContent).toBe('Sold out');
  expect(screen.getByTestId('product-tile-80').textContent).not.toContain('$3.00');
  openTileFields('Price');
  expect(screen.queryByTestId('tile-sold-out-80')).toBeNull();
});

test('a variable product is never sold out and has no stock mark', () => {
  render(<><CatalogueView {...props} products={[{ ...products[2], stock_status: 'outofstock', manage_stock: true, stock_quantity: 5 }]} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('filter-pill-remove-stock_status'));
  expect(screen.getByTestId('product-tile-102')).not.toBeNull();
  openTileFields('Stock');
  expect(screen.queryByTestId('tile-sold-out-102')).toBeNull();
  expect(screen.queryByTestId('tile-stock-102')).toBeNull();
});

test('Stock shows Backorder for a product that sells at none', () => {
  render(<><CatalogueView {...props} products={[{ ...products[0], stock_status: 'onbackorder', stock_quantity: 0 }]} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('filter-pill-remove-stock_status'));
  openTileFields('Stock');
  expect(screen.getByTestId('tile-stock-80').textContent).toBe('Backorder');
  expect(screen.getByTestId('tile-stock-80-glyph').innerHTML).toContain('M12 7v5l3 3');
  expect(screen.getByLabelText('Backorder')).toBe(screen.getByTestId('tile-stock-80'));
  expect(within(screen.getByTestId('product-tile-80')).getByText('$3.00')).not.toBeNull();
});

// v2's poster-tile/stock-pill.tsx:8-43: the count pill draws the box glyph and the number; "{n} left" is its label.
test('the stock pill shows the count alone with the box glyph and says how many are left', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  openTileFields('Stock');
  const pill = screen.getByTestId('tile-stock-80');
  expect(pill.textContent).toBe('100');
  expect(pill.textContent).not.toContain('left');
  expect(within(pill).getByTestId('tile-stock-80-glyph').innerHTML).toContain('m12 3l8 4.5');
  expect(screen.getByLabelText('100 left')).toBe(pill);
});

// v2's stock-pill.tsx: low is the warning fill with no border, and its glyph and number in the warning's own ink.
test('the stock pill turns to the warning colour at or below the product\'s low stock threshold', () => {
  render(<><CatalogueView {...props} products={[{ ...products[0], stock_quantity: 4, low_stock_amount: 5 }]} /><PortalHost /></>);
  openTileFields('Stock');
  const pill = screen.getByTestId('tile-stock-80');
  expect(classesOf('tile-stock-80')).toEqual(['h-5.5', 'flex-row', 'items-center', 'gap-1', 'rounded-full', 'bg-warning', 'px-2']);
  expect(classesOf('tile-stock-80-glyph')).toContain('text-warning-foreground');
  expect(classesOf('tile-stock-80-glyph')).not.toContain('text-foreground');
  const { classes } = textPropsOf(within(pill).getByText('4'));
  expect(classes).toEqual(expect.arrayContaining(['text-xs', 'font-bold', 'tabular-nums', 'text-warning-foreground']));
  expect(pill.textContent).toBe('4');
  expect(screen.getByLabelText('4 left')).toBe(pill);
});

test.each([3, null])('the stock pill keeps its card colour with 4 left and a low stock threshold of %s', threshold => {
  render(<><CatalogueView {...props} products={[{ ...products[0], stock_quantity: 4, low_stock_amount: threshold }]} /><PortalHost /></>);
  openTileFields('Stock');
  expect(classesOf('tile-stock-80')).toEqual(expect.arrayContaining(['bg-card', 'border', 'border-border']));
  expect(classesOf('tile-stock-80')).not.toContain('bg-warning');
  expect(classesOf('tile-stock-80-glyph')).toContain('text-foreground');
  expect(textPropsOf(within(screen.getByTestId('tile-stock-80')).getByText('4')).classes).toContain('text-foreground');
});

test('no stock pill while the Stock field is off', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(screen.getByTestId('product-tile-80')).not.toBeNull();
  expect(screen.queryByTestId('tile-stock-80')).toBeNull();
});

test('tiles show the in-cart count and no badge at zero', () => {
  render(<><CatalogueView {...props} inCartCounts={new Map([['80', 2]])} /><PortalHost /></>);
  expect(screen.getByTestId('in-cart-tile-80').textContent).toBe('2');
  expect(screen.getByLabelText('In cart: 2')).not.toBeNull();
  expect(screen.queryByTestId('in-cart-tile-84')).toBeNull();
});

test('table rows show the in-cart count and keep their order', () => {
  render(<><CatalogueView {...props} inCartCounts={new Map([['80', 3]])} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  expect(screen.getByTestId('in-cart-row-80').textContent).toBe('3');
  expect(screen.queryByTestId('in-cart-row-84')).toBeNull();
  expect(screen.getAllByTestId(/^product-row-/).map(row => row.getAttribute('data-testid'))).toEqual(['product-row-84', 'product-row-80', 'product-row-102']);
});

test('table row add buttons and in-cart counts each add once', () => {
  const onSelect = vi.fn();
  render(<><CatalogueView {...props} inCartCounts={new Map([['80', 3]])} onSelect={onSelect} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  const add = screen.getByTestId('add-to-cart-row-84');
  expect(add.getAttribute('aria-label')).toBe('Add to Cart');
  fireEvent.click(add);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(String(onSelect.mock.calls[0][0].id)).toBe('84');
  expect(screen.queryByTestId('add-to-cart-row-80')).toBeNull();
  const count = screen.getByTestId('in-cart-press-row-80');
  expect(count.getAttribute('aria-label')).toBe('In cart: 3');
  fireEvent.click(count);
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(String(onSelect.mock.calls[1][0].id)).toBe('80');
});

test('table rows without in-cart counts have no add buttons', () => {
  render(<CatalogueView {...props} onSelect={vi.fn()} />);
  fireEvent.click(screen.getByTestId('view-mode-toggle'));
  expect(screen.queryAllByTestId(/^add-to-cart-/)).toEqual([]);
});

test('a variable tile says how many options it has and stacks two cards behind it', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  expect(screen.getByTestId('tile-options-102').textContent).toBe('6 options');
  expect(screen.getByTestId('tile-stack-102').children.length).toBe(2);
  expect(screen.queryByTestId('tile-options-80')).toBeNull();
  expect(screen.queryByTestId('tile-stack-80')).toBeNull();
});

test('a product photo fills the tile under the card-colour scrim', () => {
  render(<CatalogueView {...props} />);
  expect(screen.getByTestId('tile-image-80')).not.toBeNull();
  expect(screen.queryByTestId('tile-initial-80')).toBeNull();
  expect(within(screen.getByTestId('tile-scrim-80')).getByText('Espresso')).not.toBeNull();
});

test('a product without a photo shows its initial on a tint and no scrim', () => {
  render(<CatalogueView {...props} products={[{ ...products[0], images: [] }]} />);
  expect(screen.getByTestId('tile-initial-80').textContent).toBe('E');
  expect(screen.queryByTestId('tile-image-80')).toBeNull();
  expect(screen.queryByTestId('tile-scrim-80')).toBeNull();
  expect(within(screen.getByTestId('product-tile-80')).getByText('$3.00')).not.toBeNull();
});

test('a sold-out tile greys its picture and an in-stock one does not', () => {
  render(<><CatalogueView {...props} products={[{ ...products[0], stock_status: 'outofstock', stock_quantity: 0 }, products[1]]} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('filter-pill-remove-stock_status'));
  expect(screen.getByTestId('tile-picture-80').style.opacity).toBe('0.4');
  expect(screen.getByTestId('tile-picture-84').style.opacity).toBe('');
});

test('the stock mark stays on the tile when Stock is on', () => {
  render(<><CatalogueView {...props} /><PortalHost /></>);
  openTileFields('Stock');
  expect(within(screen.getByTestId('product-tile-80')).getByTestId('tile-stock-80').textContent).toBe('100');
});

// P13-S6: v2's phone ground (lib/ground.ts:60-72): the search, the chips and the tiles 16 from the screen's edge. The
// search stands in the app's px-4 head above the grid, the grid takes px-2 over TallyUI's 8. R12-S2: a window's tiles
// stand a gutter in (ground.ts:46-58), under the app's own px-3 head, the grid at px-1 over TallyUI's 8.
test.each([[390, true], [1280, false]])('at %ipx the phone gutter is %s', (width, phone) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  render(<CatalogueView {...props} />);
  const search = screen.getByTestId('catalogue-search');
  if (phone) {
    expect(classesOf('catalogue-phone-head')).toEqual(expect.arrayContaining(['px-4', 'py-2']));
    expect(screen.getByTestId('catalogue-phone-head').contains(search)).toBe(true);
    expect(classesOf('catalogue-grid')).toContain('px-2');
  } else {
    expect(screen.queryByTestId('catalogue-phone-head')).toBeNull();
    expect(classesOf('catalogue-window-head')).toEqual(['px-3', 'pt-2']);
    expect(screen.getByTestId('catalogue-window-head').contains(search)).toBe(true);
    expect(classesOf('catalogue-grid')).toContain('px-1');
    expect(classesOf('catalogue-grid')).not.toContain('px-2');
  }
  expect(screen.getByTestId('catalogue-grid').contains(search)).toBe(false);
});

// R12-S2: v2's crumb row (breadcrumb/index.tsx:49 `min-h-ctl ... pr-2`) in a window, over a level's tiles a gutter in;
// a phone keeps its 36 px row in its own head.
test.each([[1280, ['min-h-11', 'pt-4', 'pr-2'], 'px-1'], [390, ['min-h-9'], 'px-2']])('at %ipx a level\'s crumb row is %j', (width, crumbClasses, gutter) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  localStorage.removeItem(CATALOGUE_VIEW_KEY);
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(classesOf('products-breadcrumb')).toEqual(['flex-row', 'flex-wrap', 'items-center', 'gap-1', ...crumbClasses]);
  expect(classesOf('browse-level')).toContain(gutter);
  expect(screen.getByTestId(width > 768 ? 'catalogue-window-head' : 'catalogue-phone-head').contains(screen.getByTestId('products-breadcrumb'))).toBe(true);
});

test("in a window a level's crumb row over the table keeps the 36 px row, without the tiles' space above it", () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 844, scale: 1, fontScale: 1 });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ ...CATALOGUE_VIEW_DEFAULTS, view: 'table' }));
  render(<CatalogueView {...props} />);
  fireEvent.click(screen.getByTestId('browse-all-products'));
  expect(screen.getAllByTestId(/^product-row-\d+$/)).toHaveLength(3);
  expect(screen.queryAllByTestId(/^product-tile-\d+$/)).toEqual([]);
  // The whole list: neither `pt-4` nor `min-h-11`.
  expect(classesOf('products-breadcrumb')).toEqual(['flex-row', 'flex-wrap', 'items-center', 'gap-1', 'min-h-9']);
});

test.each([[390, 'px-3 py-1'], [1280, 'px-2']])('at %ipx the category tiles sit on %s', (width, tiles) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  localStorage.removeItem(CATALOGUE_VIEW_KEY);
  render(<CatalogueView {...props} />);
  // A FlatList's contentContainerClassName, read off the fibers that took its testID (as classesOf reads className).
  type Fiber = { memoizedProps?: { testID?: string; contentContainerClassName?: string }; return?: Fiber };
  const node = screen.getByTestId('browse-root-tiles') as unknown as Record<string, unknown>;
  const found: string[] = [];
  for (let fiber = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as Fiber | undefined; fiber; fiber = fiber.return) {
    const { testID, contentContainerClassName } = fiber.memoizedProps ?? {};
    if (testID === 'browse-root-tiles' && contentContainerClassName) found.push(contentContainerClassName);
  }
  expect(found).toContain(tiles);
  const search = screen.getByTestId('catalogue-search');
  expect(screen.getByTestId('browse-root').contains(search)).toBe(false);
  expect(screen.getByTestId(width > 768 ? 'catalogue-window-head' : 'catalogue-phone-head').contains(search)).toBe(true);
});
