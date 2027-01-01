// An opened product's variations follow the cashier's columns in the table (v2 variations-pane.tsx) and the tile fields
// in the grid (v2 tiles/variation-tile.tsx).
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { CatalogueView } from '../components/catalogue-view';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { CATALOGUE_VIEW_DEFAULTS, CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { CatalogueColumnId, CatalogueTileFields } from '../lib/catalogue/catalogue-view-state';
import { classesOf } from './classes-of';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';

let data: Map<string, string>;
const view = (state: object) => data.set(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', ...state }));
beforeEach(() => {
  data = new Map();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const attributes = [
  { id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M'] },
  { id: 0, name: 'Colour', position: 1, visible: true, variation: true, options: ['Black', 'White'] },
];
// 104 (S / Black) is on sale with its own tax class, 105 (S / White) has no tax, 106 (M / Black) takes the parent's class.
const own: Record<number, object> = {
  104: { price: '20.00', regular_price: '22.00', sale_price: '20.00', on_sale: true, stock_quantity: 30, sku: 'C-1', barcode: '111', tax_class: 'reduced-rate' },
  105: { price: '9.00', regular_price: '9.00', stock_quantity: 4, sku: 'B-2', barcode: '222', tax_status: 'none' },
  106: { price: '31.00', regular_price: '31.00', stock_quantity: 12, sku: 'A-3', barcode: '333', tax_class: 'parent' },
};
/** T-Shirt with its three variations; `changes` are laid over them by id. */
const shirtWith = (changes: Record<number, object> = {}) => ({ ...products[2], attributes,
  variation_docs: variations.documents.map(doc => ({ ...doc.payload, ...own[doc.id], ...changes[doc.id] })) });
const soldOut = { stock_quantity: 0, stock_status: 'outofstock' };
// A second variable product, its variations 204, 205 and 206.
const polo = { ...shirtWith(), id: 202, name: 'Polo', variation_docs: shirtWith().variation_docs.map(doc => ({ ...doc, id: doc.id + 100, parent_id: 202 })) };

function renderView(items: unknown[] = [products[0], shirtWith()], extra: Partial<CatalogueViewProps> = {}) {
  const onSelect = vi.fn(), onAddEntry = vi.fn();
  render(<CatalogueView connector={createWooCommerceConnector()} currency={stores[0].currency} products={items}
    storeName={stores[0].name} cashierName="Paul" status="ready" onSignOut={() => {}} onSelect={onSelect} onAddEntry={onAddEntry} {...extra} />);
  return { onSelect, onAddEntry };
}
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const ids = (pattern: RegExp) => screen.queryAllByTestId(pattern).map(node => node.getAttribute('data-testid')!);
const rows = () => ids(/^product-row-variation-\d+$/).map(id => Number(id.replace('product-row-variation-', '')));
const heads = () => ids(/^product-table-head-/).map(id => id.replace('product-table-head-', ''));
const sorted = () => screen.queryAllByTestId(/^product-table-head-/).map(node => node.getAttribute('aria-sort'))
  .filter(sort => sort !== null && sort !== 'none');
const columns = (...shown: CatalogueColumnId[]) => [...shown.map(id => ({ id, visible: true })),
  ...CATALOGUE_VIEW_DEFAULTS.columns.filter(({ id }) => !shown.includes(id)).map(({ id }) => ({ id, visible: false }))];
const table = (state: object = {}) => view({ view: 'table', ...state });

test('V-1: an opened product shows each variation\'s own SKU, barcode and stock', () => {
  table({ columns: columns('name', 'sku', 'barcode', 'stock') });
  renderView();
  press('product-row-102');
  for (const [id, sku, barcode, left] of [[104, 'C-1', '111', '30'], [105, 'B-2', '222', '4'], [106, 'A-3', '333', '12']]) {
    const row = within(screen.getByTestId(`product-row-variation-${id}`));
    expect(row.getByTestId(`variation-row-sku-${id}`).textContent).toBe(sku);
    expect(row.getByTestId(`variation-row-barcode-${id}`).textContent).toBe(barcode);
    expect(row.getByTestId(`variation-row-stock-${id}`).getAttribute('aria-label')).toBe(`${left} left`);
  }
});

test('V-2: the opened product keeps the cashier\'s column order', () => {
  table({ columns: columns('price', 'stock', 'name', 'sku') });
  renderView();
  press('product-row-102');
  expect(rows()).toEqual([104, 105, 106]);
  expect(heads()).toEqual(['price', 'stock', 'name', 'sku']);
  expect(screen.getByTestId('product-row-variation-105').textContent).toBe('$9.004T-ShirtSWhiteB-2');
});

test('V-2: a hidden price column is hidden in the opened product', () => {
  table({ columns: columns('sku', 'name') });
  renderView();
  press('product-row-102');
  expect(heads()).toEqual(['sku', 'name']);
  expect(screen.getByTestId('variation-chip-104-Size')).not.toBeNull();
  expect(ids(/^variation-(price|was|sold-out)-/)).toEqual([]);
});

test('V-3: the name head reads Option and the categories column is left out, until the way back', () => {
  table({ columns: columns('name', 'category', 'price') });
  renderView();
  expect(heads()).toEqual(['name', 'category', 'price', 'drill']);
  press('product-row-102');
  expect(heads()).toEqual(['name', 'price']);
  expect(screen.getByTestId('product-table-head-name').textContent).toBe('Option');
  press('products-breadcrumb-back');
  expect(heads()).toEqual(['name', 'category', 'price', 'drill']);
  expect(screen.getByTestId('product-table-head-name').textContent).toContain('Name');
});

test('V-4 guard: a row press and its in-cart control each add that variation once, and the count follows', () => {
  table();
  const added: string[] = [];
  function Till() {
    const [counts, setCounts] = useState(new Map<string, number>());
    return <CatalogueView connector={createWooCommerceConnector()} currency={stores[0].currency} products={[shirtWith()]} inCartCounts={counts}
      storeName={stores[0].name} cashierName="Paul" status="ready" onSignOut={() => {}} onAddEntry={({ variant }) => {
        added.push(variant.id);
        setCounts(now => new Map(now).set(variant.id, (now.get(variant.id) ?? 0) + 1));
      }} />;
  }
  render(<Till />);
  press('product-row-102');
  press('variation-row-105');
  expect(added).toEqual(['105']);
  expect(screen.getByTestId('in-cart-variation-row-105').textContent).toBe('1');
  press('in-cart-press-variation-row-105');
  expect(added).toEqual(['105', '105']);
  expect(screen.getByTestId('in-cart-variation-row-105').textContent).toBe('2');
  press('add-to-cart-variation-row-106');
  expect(added).toEqual(['105', '105', '106']);
});

// A stock of 0 is a value and comes first; only a variation that has none goes last.
test.each([
  ['price', { 104: { price: '', regular_price: '', sale_price: '', on_sale: false },
    106: { price: '8.00', sale_price: '8.00', on_sale: true } }, [106, 105, 104], [105, 106, 104]],
  ['stock', { 104: { manage_stock: false, stock_quantity: null }, 106: { stock_quantity: 0, stock_status: 'onbackorder' } }, [106, 105, 104], [105, 106, 104]],
  ['sku', { 104: { sku: '' } }, [106, 105, 104], [105, 106, 104]],
  ['barcode', { 104: { barcode: '' } }, [105, 106, 104], [106, 105, 104]],
  ['name', {}, [106, 104, 105], [105, 104, 106]],
])('V-5: the %s head sorts the variations by their own value, a missing one last both ways', (column, changes, up, down) => {
  table({ columns: columns('name', 'price', 'stock', 'sku', 'barcode'), showOutOfStock: true });
  renderView([shirtWith(changes as Record<number, object>)]);
  press('product-row-102');
  expect(rows()).toEqual([104, 105, 106]);
  press(`product-table-sort-${column}`);
  expect(rows()).toEqual(up);
  press(`product-table-sort-${column}`);
  expect(rows()).toEqual(down);
  press(`product-table-sort-${column}`);
  expect(rows()).toEqual([104, 105, 106]);
});

test('V-6: a sort in an opened product changes no catalogue sort and is forgotten on leaving', () => {
  const sort = { field: 'name', dir: 'desc' };
  table({ sort });
  const saved = data.get(CATALOGUE_VIEW_KEY);
  const { onAddEntry } = renderView([products[0], polo, shirtWith()]);
  const before = ids(/^product-row-\d+$/);
  expect(before.slice(0, 2)).toEqual(['product-row-102', 'product-row-202']);
  press('product-row-102');
  press('product-table-sort-price');
  expect(rows()).toEqual([105, 104, 106]);
  press('product-table-sort-price');
  expect(rows()).toEqual([106, 104, 105]);
  press('variation-row-106');
  expect(onAddEntry.mock.calls.map(([entry]) => entry.variant.id)).toEqual(['106']);
  press('products-breadcrumb-back');
  expect(ids(/^product-row-\d+$/)).toEqual(before);
  expect(screen.getByTestId('product-table-head-name').getAttribute('aria-sort')).toBe('descending');
  expect(data.get(CATALOGUE_VIEW_KEY)).toBe(saved);
  press('product-row-102');
  expect(rows()).toEqual([104, 105, 106]);
  expect(sorted()).toEqual([]);
  press('products-breadcrumb-back');
  press('product-row-202');
  expect(rows()).toEqual([204, 205, 206]);
  expect(sorted()).toEqual([]);
});

test('V-7: a catalogue sorted by price opens a product in its own order, no head sorted', () => {
  table({ sort: { field: 'price', dir: 'asc' } });
  renderView();
  expect(sorted()).toEqual(['ascending']);
  press('product-row-102');
  expect(heads()).toEqual(['name', 'price', 'stock']);
  expect(rows()).toEqual([104, 105, 106]);
  expect(sorted()).toEqual([]);
});

test.each(['drill', 'inline'])('V-8: a variation on sale strikes its regular price (%s); a sold-out one does not', variationsStyle => {
  table({ variationsStyle, showOutOfStock: true });
  renderView([shirtWith({ 106: { ...own[104], ...soldOut } })]);
  press('product-row-102');
  const row = within(screen.getByTestId('product-row-variation-104'));
  expect(row.getByTestId('variation-was-104').textContent).toBe('$22.00');
  expect(row.getByTestId('variation-was-104').previousElementSibling).toBe(row.getByTestId('variation-price-104'));
  expect(classesOf('variation-was-104')).toEqual(expect.arrayContaining(['text-xs', 'text-muted-foreground', 'line-through']));
  expect(screen.getByTestId('variation-sold-out-106').textContent).toBe('Sold out');
  expect(ids(/^variation-was-/)).toEqual(['variation-was-104']);
});

/** Opens the T-Shirt in the grid with only the tile fields `on`; 20% tax, 5% in the reduced class. */
const none = Object.fromEntries(Object.keys(CATALOGUE_VIEW_DEFAULTS.tileFields).map(id => [id, false]));
function openGrid(on: Partial<CatalogueTileFields>, doc: unknown = shirtWith()) {
  view({ tileFields: { ...none, ...on }, showOutOfStock: true });
  const spies = renderView([doc], { tax: { getTaxRatePpm: taxClass => taxClass === 'reduced-rate' ? 50_000 : 200_000, pricesIncludeTax: false } });
  press('product-tile-102');
  return spies;
}
const tile = (id: number) => screen.getByTestId(`variation-tile-${id}`);

test('G-1: with Product Name off a tile has no name and no chips, and keeps its accessible name', () => {
  openGrid({ price: true });
  expect(tile(106).textContent).toBe('$31.00');
  expect(tile(106).getAttribute('aria-label')).toBe('T-Shirt · M / Black');
});

test('G-2: with Price off the struck price and the tax line go with it', () => {
  openGrid({ name: true, on_sale: true, tax: true });
  expect(tile(104).textContent).toBe('T-ShirtSBlack');
});

test.each([[{ price: true }, 'Sold out'], [{ stock: true }, 'Sold out'], [{ on_sale: true, tax: true }, '']])('G-3: a sold-out tile with %j reads "%s"', (on, words) => {
  openGrid(on, shirtWith({ 104: soldOut }));
  expect(tile(104).textContent).toBe(words);
});

test('G-4: the tax line follows the variation\'s own tax class and status; Tax off shows none', () => {
  openGrid({ price: true, tax: true });
  expect(screen.getByTestId('variation-tax-104').textContent).toBe('excl. $1.00 tax');
  expect(screen.getByTestId('variation-tax-106').textContent).toBe('excl. $6.20 tax');
  expect(tile(105).textContent).toBe('$9.00');
  cleanup();
  openGrid({ price: true });
  expect(tile(104).textContent).toBe('$20.00');
});

test('G-5: SKU and Barcode each show their own; an empty SKU draws nothing', () => {
  const doc = shirtWith({ 105: { sku: '' } });
  openGrid({ sku: true, barcode: true, category: true }, doc);
  expect(within(tile(104)).getByTestId('variation-facts-104').textContent).toBe('SKU C-1111');
  expect(screen.getByTestId('variation-sku-104').textContent).toBe('SKU C-1');
  expect(screen.getByTestId('variation-barcode-104').textContent).toBe('111');
  expect(tile(105).textContent).toBe('222');
  cleanup();
  openGrid({ sku: true }, doc);
  expect(tile(104).textContent).toBe('SKU C-1');
  expect(ids(/^variation-facts-/)).toEqual(['variation-facts-104', 'variation-facts-106']);
  cleanup();
  openGrid({ barcode: true }, doc);
  expect(tile(104).textContent).toBe('111');
});

test('G-6: with every field off a tile has no words and still adds', () => {
  const { onAddEntry } = openGrid({});
  expect(tile(105).textContent).toBe('');
  expect(screen.getByTestId('tile-picture-variation-105')).not.toBeNull();
  fireEvent.click(tile(105));
  expect(onAddEntry.mock.calls.map(([entry]) => entry.variant.id)).toEqual(['105']);
});

test('G-7 guard: with the default fields a tile shows name, chips and price, whatever the columns', () => {
  view({ columns: columns('sku', 'barcode') });
  renderView();
  press('product-tile-102');
  expect(tile(104).textContent).toBe('T-ShirtSBlack$20.00');
  expect(tile(105).textContent).toBe('T-ShirtSWhite$9.00');
});
