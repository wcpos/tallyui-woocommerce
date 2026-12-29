import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { productSortValue, sortProducts } from '@tallyui/pos';
import type { ProductSort } from '@tallyui/pos';
import type { CatalogueFilters, QuickFilter } from '../lib/catalogue/quick-filters';
import {
  CATALOGUE_FILTER_BASELINE, QUICK_FILTERS_KEY, captureQuickFilter, catalogueFilterBaseline, catalogueSortValue, describeQuickFilter, isQuickFilterActive, isQuickFilterValid,
  loadQuickFilters, matchesCatalogueFilters, normalizeQuickFilters, quickFilterToQueryPatch,
  rebaseStockStatus, saveQuickFilters, unshownLimits, useQuickFilters,
} from '../lib/catalogue/quick-filters';
import products from './fixtures/products.json';
import { memoryStorage } from './memory-storage';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function qf(partial: Partial<QuickFilter> = {}): QuickFilter {
  return { id: 'a', type: 'quick', label: 'A', conditions: [{ field: 'on_sale', value: true }], ...partial };
}

test.each<[string, QuickFilter]>([
  ['a label plus one complete condition', qf()],
  ['a sort only', qf({ conditions: [], sort: { field: 'name', dir: 'asc' } })],
  ['a price with min only', qf({ conditions: [{ field: 'price', value: { min: 5 } }] })],
  ['a price with max only', qf({ conditions: [{ field: 'price', value: { max: 10 } }] })],
  ['a price with min equal to max', qf({ conditions: [{ field: 'price', value: { min: 10, max: 10 } }] })],
])('valid: %s', (_name, quickFilter) => {
  expect(isQuickFilterValid(quickFilter)).toBe(true);
});

test.each<[string, QuickFilter]>([
  ['a blank label', qf({ label: '  ' })],
  ['no conditions and no sort', qf({ conditions: [] })],
  ['empty categories', qf({ conditions: [{ field: 'categories', value: [] }] })],
  ['tags containing NaN', qf({ conditions: [{ field: 'tags', value: [NaN] }] })],
  ['a blank search', qf({ conditions: [{ field: 'search', value: '  ' }] })],
  ['a price with no bound', qf({ conditions: [{ field: 'price', value: {} }] })],
  ['a price with min greater than max', qf({ conditions: [{ field: 'price', value: { min: 11, max: 10 } }] })],
  ['an infinite price max', qf({ conditions: [{ field: 'price', value: { max: Infinity } }] })],
])('invalid: %s', (_name, quickFilter) => {
  expect(isQuickFilterValid(quickFilter)).toBe(false);
});

test('normalise: a non-array gives no quick filters', () => {
  for (const raw of [null, {}, 'x']) expect(normalizeQuickFilters(raw)).toEqual([]);
});

test('normalise drops malformed and invalid entries and keeps order', () => {
  const first = qf({ id: 'b' });
  const second = qf({ id: 'a', conditions: [{ field: 'tags', value: [2] }] });
  expect(normalizeQuickFilters([
    first,
    { ...qf(), type: 'pill' },
    { ...qf(), conditions: [{ field: 'vendor', value: [1] }] },
    { ...qf(), conditions: [{ field: 'stock_status', value: 'lowstock' }] },
    { ...qf(), sort: { field: 'rating', dir: 'asc' } },
    qf({ label: '  ' }), 7, second,
  ])).toEqual([first, second]);
  expect(normalizeQuickFilters([
    null, [], new Date(), { ...qf(), id: '' }, { ...qf(), label: 7 },
    { ...qf(), conditions: {} }, { ...qf(), conditions: [null] },
    { ...qf(), conditions: [{ field: 'vendor', value: [1] }] },
    { ...qf(), conditions: [{ field: 'categories', value: ['1'] }] },
    { ...qf(), conditions: [{ field: 'tags', value: 1 }] },
    { ...qf(), conditions: [{ field: 'search', value: 1 }] },
    { ...qf(), conditions: [{ field: 'on_sale', value: 'true' }] },
    { ...qf(), conditions: [{ field: 'type', value: 'variation' }] },
    { ...qf(), conditions: [{ field: 'price', value: null }] },
    { ...qf(), conditions: [{ field: 'price', value: { min: '5' } }] },
    { ...qf(), conditions: [{ field: 'price', value: { max: undefined } }] },
    qf({ conditions: [{ field: 'price', value: { min: NaN } }] }),
    qf({ conditions: [{ field: 'categories', value: [Infinity] }] }),
    { ...qf(), sort: null }, { ...qf(), sort: { field: 'name', dir: 'up' } },
  ])).toEqual([]);
});

test('normalise keeps the first of a duplicate id', () => {
  const first = qf({ label: 'First' });
  expect(normalizeQuickFilters([qf({ label: '' }), first, qf({ label: 'Later' })])).toEqual([first]);
});

test.each(['categories', 'tags'] as const)('normalise keeps each of the %s once, in the first order', field => {
  const [saved] = normalizeQuickFilters([qf({ conditions: [{ field, value: [25, 25, 27] }] })]);
  expect(saved.conditions).toEqual([{ field, value: [25, 27] }]);
  expect(isQuickFilterActive(saved, { filters: { [field]: [25, 27] }, search: '', sort: null }, null)).toBe(true);
  expect(normalizeQuickFilters([qf({ conditions: [{ field, value: [27, 25, 27] }] })])[0].conditions).toEqual([{ field, value: [27, 25] }]);
});

test('normalise strips unknown keys', () => {
  const raw = {
    id: 'a', type: 'quick', label: 'A', extra: true,
    conditions: [
      { field: 'price', value: { min: 5, max: 10, extra: true }, extra: true },
      { field: 'categories', value: [1, 2], extra: true },
    ],
    sort: { field: 'price', dir: 'desc', extra: true },
  };
  const normalized = normalizeQuickFilters([raw]);
  expect(normalized).toEqual([{
    id: 'a', type: 'quick', label: 'A',
    conditions: [{ field: 'price', value: { min: 5, max: 10 } }, { field: 'categories', value: [1, 2] }],
    sort: { field: 'price', dir: 'desc' },
  }]);
  expect(normalized[0]).not.toBe(raw);
  expect(normalized[0].conditions).not.toBe(raw.conditions);
  expect(normalized[0].sort).not.toBe(raw.sort);
  raw.conditions.forEach((condition, index) => {
    expect(normalized[0].conditions[index]).not.toBe(condition);
    expect(normalized[0].conditions[index].value).not.toBe(condition.value);
  });
  expect(normalizeQuickFilters([qf()])[0]).not.toHaveProperty('sort');
});

test('empty or broken storage loads no quick filters', () => {
  const storage = memoryStorage();
  expect(loadQuickFilters(storage)).toEqual([]);
  for (const raw of ['not json', '{"a":1}', '[{"id":"a"}]']) {
    storage.setItem(QUICK_FILTERS_KEY, raw);
    expect(loadQuickFilters(storage)).toEqual([]);
  }
  const broken = { ...storage, getItem: () => { throw new Error('unavailable'); } };
  expect(loadQuickFilters(broken)).toEqual([]);
});

test('saves the exact JSON and loads it back', () => {
  const storage = memoryStorage();
  const filters = [qf(), qf({ id: 'b', conditions: [], sort: { field: 'sku', dir: 'asc' } })];
  saveQuickFilters(filters, storage);
  expect(storage.getItem(QUICK_FILTERS_KEY)).toBe(JSON.stringify(filters));
  expect(loadQuickFilters(storage)).toEqual(filters);
  const broken = { ...storage, setItem: () => { throw new Error('unavailable'); } };
  expect(() => saveQuickFilters(filters, broken)).not.toThrow();
});

test('useQuickFilters saves and updates', () => {
  const initial = [qf()];
  saveQuickFilters(initial);
  const { result } = renderHook(() => useQuickFilters());
  expect(result.current[0]).toEqual(initial);
  const next = [qf({ id: 'b', label: 'B' })];
  act(() => result.current[1](next));
  expect(result.current[0]).toEqual(next);
  expect(localStorage.getItem(QUICK_FILTERS_KEY)).toBe(JSON.stringify(next));
});

test('the patch puts search apart from the filters', () => {
  expect(quickFilterToQueryPatch(qf({ conditions: [
    { field: 'categories', value: [1] }, { field: 'tags', value: [2] },
    { field: 'search', value: 'old' }, { field: 'price', value: { min: 5 } },
    { field: 'on_sale', value: false }, { field: 'stock_status', value: 'instock' },
    { field: 'type', value: 'variable' }, { field: 'search', value: 'red' },
    { field: 'categories', value: [3] },
  ] }))).toEqual({
    filters: { categories: [3], tags: [2], price: { min: 5 }, on_sale: false, stock_status: 'instock', type: 'variable' },
    search: 'red',
  });
  expect(quickFilterToQueryPatch(qf({ conditions: [] }))).toEqual({ filters: {}, search: '' });
});

test('categories and tags match any listed id', () => {
  const doc = { categories: [{ id: 3 }], tags: [{ id: 8 }] };
  expect(matchesCatalogueFilters(doc, { categories: [1, 3], tags: [8, 9] })).toBe(true);
  expect(matchesCatalogueFilters(doc, { categories: [1], tags: [8] })).toBe(false);
  expect(matchesCatalogueFilters(doc, { categories: [3], tags: [9] })).toBe(false);
  expect(matchesCatalogueFilters({}, { categories: [3] })).toBe(false);
  expect(matchesCatalogueFilters({}, { tags: [8] })).toBe(false);
});

test('a brands condition needs ids, keeps each once, and matches a product by its brands, never by its tags', () => {
  expect(isQuickFilterValid(qf({ conditions: [{ field: 'brands', value: [51] }] }))).toBe(true);
  expect(isQuickFilterValid(qf({ conditions: [{ field: 'brands', value: [] }] }))).toBe(false);
  expect(normalizeQuickFilters([qf({ conditions: [{ field: 'brands', value: [51, 51, 52] }] })])[0].conditions)
    .toEqual([{ field: 'brands', value: [51, 52] }]);
  expect(matchesCatalogueFilters({ brands: [{ id: 51 }], tags: [{ id: 8 }] }, { brands: [51, 52] })).toBe(true);
  expect(matchesCatalogueFilters({ brands: [{ id: 52 }] }, { brands: [51, 52] })).toBe(true);
  expect(matchesCatalogueFilters({ brands: [{ id: 52 }], tags: [{ id: 51 }] }, { brands: [51] })).toBe(false);
  expect(matchesCatalogueFilters({}, { brands: [51] })).toBe(false);
});

test('price bounds are inclusive and a blank price never matches a bound', () => {
  expect(matchesCatalogueFilters({ price: '10' }, { price: { min: 10 } })).toBe(true);
  expect(matchesCatalogueFilters({ price: '10' }, { price: { max: 10 } })).toBe(true);
  expect(matchesCatalogueFilters({ price: '10' }, { price: { min: 10, max: 10 } })).toBe(true);
  expect(matchesCatalogueFilters({ price: '9.99' }, { price: { min: 10 } })).toBe(false);
  expect(matchesCatalogueFilters({ price: '10.01' }, { price: { max: 10 } })).toBe(false);
  expect(matchesCatalogueFilters({ price: '' }, { price: { max: 100 } })).toBe(false);
  expect(matchesCatalogueFilters({ price: '' }, { price: {} })).toBe(true);
});

test('on sale, stock status and type match exactly', () => {
  const doc = { on_sale: true, stock_status: 'onbackorder', type: 'variable' };
  expect(matchesCatalogueFilters(doc, { on_sale: true, stock_status: 'onbackorder', type: 'variable' })).toBe(true);
  expect(matchesCatalogueFilters(doc, { on_sale: false })).toBe(false);
  expect(matchesCatalogueFilters(doc, { stock_status: 'instock' })).toBe(false);
  expect(matchesCatalogueFilters(doc, { type: 'simple' })).toBe(false);
  expect(matchesCatalogueFilters({}, { on_sale: false, type: 'simple' })).toBe(true);
  expect(matchesCatalogueFilters({}, { on_sale: true })).toBe(false);
  expect(matchesCatalogueFilters({}, { type: 'variable' })).toBe(false);
  expect(matchesCatalogueFilters({ stock_status: 'lowstock' }, { stock_status: 'instock' })).toBe(false);
});

test('featured matches exactly, and a product without the field is not featured', () => {
  expect(matchesCatalogueFilters({ featured: true }, { featured: true })).toBe(true);
  expect(matchesCatalogueFilters({ featured: false }, { featured: true })).toBe(false);
  expect(matchesCatalogueFilters({}, { featured: true })).toBe(false);
  expect(matchesCatalogueFilters({ featured: false }, { featured: false })).toBe(true);
  expect(matchesCatalogueFilters({}, { featured: false })).toBe(true);
  expect(matchesCatalogueFilters({ featured: true }, { featured: false })).toBe(false);
});

test('normalise keeps a featured condition that is true or false and drops one that is text', () => {
  const on = qf({ id: 'on', conditions: [{ field: 'featured', value: true }] });
  const off = qf({ id: 'off', conditions: [{ field: 'featured', value: false }] });
  expect(normalizeQuickFilters([on, { ...qf({ id: 'text' }), conditions: [{ field: 'featured', value: 'yes' }] }, off])).toEqual([on, off]);
});

test('empty filters match every product', () => {
  expect(matchesCatalogueFilters({}, {})).toBe(true);
  expect(matchesCatalogueFilters({ price: '', stock_status: 'lowstock' }, {})).toBe(true);
});

test('a quick filter is active only with its complete state', () => {
  const sort = { field: 'price', dir: 'desc' } as const;
  const baselineSort: ProductSort = { field: 'name', dir: 'asc' };
  const quickFilter = qf({ conditions: [{ field: 'categories', value: [3, 1] }, { field: 'search', value: 'red' }], sort });
  const state = { filters: { categories: [1, 3] }, search: 'red', sort };
  expect(isQuickFilterActive(quickFilter, state, baselineSort)).toBe(true);
  expect(isQuickFilterActive(quickFilter, { ...state, filters: { ...state.filters, on_sale: true } }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, { ...state, search: 'blue' }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, { ...state, sort: baselineSort }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, { ...state, filters: { categories: [1] } }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, { ...state, filters: { categories: [1, 2] } }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, { ...state, sort: { field: 'price', dir: 'asc' } }, baselineSort)).toBe(false);
  const priceFilter = qf({ conditions: [{ field: 'price', value: { min: 5, max: 10 } }, { field: 'on_sale', value: false }] });
  const priceState = { filters: { price: { min: 5, max: 10 }, on_sale: false }, search: '', sort: null };
  expect(isQuickFilterActive(priceFilter, priceState, null)).toBe(true);
  expect(isQuickFilterActive(priceFilter, { ...priceState, filters: { price: { min: 5 }, on_sale: false } }, null)).toBe(false);
  expect(isQuickFilterActive(priceFilter, { ...priceState, filters: { price: { min: 6, max: 10 }, on_sale: false } }, null)).toBe(false);
  expect(isQuickFilterActive(priceFilter, { ...priceState, filters: { ...priceState.filters, on_sale: true } }, null)).toBe(false);
});

test('a space round either search keeps a quick filter active', () => {
  const searchFor = (value: string) => qf({ conditions: [{ field: 'search', value }] });
  const active = (saved: string, search: string) => isQuickFilterActive(searchFor(saved), { filters: {}, search, sort: null }, null);
  expect(active('red', 'red ')).toBe(true);
  expect(active('red', ' red')).toBe(true);
  expect(active(' red ', 'red')).toBe(true);
  expect(active('red', 'red hat')).toBe(false);
  expect(active('red', '')).toBe(false);
});

test('a quick filter without a sort expects the baseline sort', () => {
  const quickFilter = qf();
  const baselineSort: ProductSort = { field: 'name', dir: 'asc' };
  const state = { filters: { on_sale: true }, search: '', sort: baselineSort };
  expect(isQuickFilterActive(quickFilter, state, baselineSort)).toBe(true);
  expect(isQuickFilterActive(quickFilter, { ...state, sort: { field: 'price', dir: 'desc' } }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, { ...state, sort: null }, null)).toBe(true);
  expect(isQuickFilterActive(quickFilter, { ...state, sort: null }, baselineSort)).toBe(false);
  expect(isQuickFilterActive(quickFilter, state, null)).toBe(false);
});

test('a stray undefined filter key does not break the active check', () => {
  expect(isQuickFilterActive(qf(), { filters: { on_sale: true, tags: undefined }, search: '', sort: null }, null)).toBe(true);
});

test('describes conditions and sort like v2', () => {
  const formatPrice = (value: number) => '$' + value.toFixed(2);
  expect(describeQuickFilter(qf({ conditions: [
    { field: 'categories', value: [1, 2] }, { field: 'price', value: { min: 5 } }, { field: 'on_sale', value: false },
  ], sort: { field: 'stock', dir: 'desc' } }), formatPrice))
    .toBe('Category: 2 selected · Price $5.00+ · Not on sale · Sort: Stock Quantity ↓');
  expect(describeQuickFilter(qf({ conditions: [
    { field: 'tags', value: [1] }, { field: 'brands', value: [51, 52] }, { field: 'on_sale', value: true }, { field: 'search', value: 'red' },
    { field: 'stock_status', value: 'instock' }, { field: 'stock_status', value: 'outofstock' },
    { field: 'stock_status', value: 'onbackorder' }, { field: 'type', value: 'simple' },
    { field: 'type', value: 'variable' }, { field: 'type', value: 'grouped' }, { field: 'type', value: 'external' },
  ] }), formatPrice)).toBe('Tag: 1 selected · Brand: 2 selected · On Sale · Search: red · In Stock · Out of Stock · On Backorder · Simple · Variable · Grouped · External');
  const labels = { name: 'Name', sku: 'SKU', barcode: 'Barcode', type: 'Type', price: 'Price', date_created_gmt: 'Date Created', date_modified_gmt: 'Date Modified',
    total_sales: 'Popularity', stock: 'Stock Quantity', stock_status: 'Stock Status', menu_order: 'Menu Order' } as const;
  for (const field of ['name', 'sku', 'barcode', 'type', 'price', 'date_created_gmt', 'date_modified_gmt', 'total_sales', 'stock', 'stock_status', 'menu_order'] as const) {
    expect(describeQuickFilter(qf({ conditions: [], sort: { field, dir: 'asc' } }), formatPrice)).toBe(`Sort: ${labels[field]} ↑`);
  }
});

test('describes Featured and Not featured at their place in the conditions', () => {
  const describe = (featured: boolean) => describeQuickFilter(qf({ conditions: [
    { field: 'on_sale', value: true }, { field: 'featured', value: featured }, { field: 'stock_status', value: 'instock' },
  ] }), String);
  expect(describe(true)).toBe('On Sale · Featured · In Stock');
  expect(describe(false)).toBe('On Sale · Not featured · In Stock');
});

test('describes a price range and a price ceiling', () => {
  const formatPrice = (value: number) => '$' + value.toFixed(2);
  expect(describeQuickFilter(qf({ conditions: [{ field: 'price', value: { min: 5, max: 10 } }] }), formatPrice)).toBe('Price $5.00–$10.00');
  expect(describeQuickFilter(qf({ conditions: [{ field: 'price', value: { max: 10 } }] }), formatPrice)).toBe('Price up to $10.00');
});

test('a quick filter is active over the baseline filters', () => {
  const quickFilter = qf({ conditions: [{ field: 'categories', value: [25] }] });
  const state: { filters: CatalogueFilters; search: string; sort: null } = { filters: { stock_status: 'instock', categories: [25] }, search: '', sort: null };
  expect(isQuickFilterActive(quickFilter, state, null, CATALOGUE_FILTER_BASELINE)).toBe(true);
  expect(isQuickFilterActive(quickFilter, { ...state, filters: { categories: [25] } }, null, CATALOGUE_FILTER_BASELINE)).toBe(false);
  expect(isQuickFilterActive(quickFilter, state, null)).toBe(false);
  const soldOut = qf({ conditions: [{ field: 'stock_status', value: 'outofstock' }] });
  expect(isQuickFilterActive(soldOut, { filters: { stock_status: 'outofstock' }, search: '', sort: null }, null, CATALOGUE_FILTER_BASELINE)).toBe(true);
});

test('catalogueFilterBaseline is In Stock unless out-of-stock products show', () => {
  expect(catalogueFilterBaseline(false)).toEqual({ stock_status: 'instock' });
  expect(catalogueFilterBaseline(true)).toEqual({});
});

test('rebaseStockStatus deletes stock_status when out-of-stock products show and restores In Stock otherwise', () => {
  const shown = rebaseStockStatus({ stock_status: 'outofstock', on_sale: true }, true);
  expect('stock_status' in shown).toBe(false);
  expect(shown.on_sale).toBe(true);
  expect(rebaseStockStatus({ on_sale: true }, false)).toEqual({ on_sale: true, stock_status: 'instock' });
});

// v2's captureQuickFilter (apply-quick-filter.ts:87-120; its own cases in apply-quick-filter.test.ts).
const nameAsc: ProductSort = { field: 'name', dir: 'asc' };
const capture = (filters: CatalogueFilters, search = '', sort: ProductSort | null = nameAsc) =>
  captureQuickFilter({ filters, search, sort }, CATALOGUE_FILTER_BASELINE, nameAsc);

test('captureQuickFilter: an unchanged filter is not captured', () => {
  expect(capture({ stock_status: 'instock' })).toEqual({ conditions: [] });
});

test('captureQuickFilter: a changed filter becomes a condition', () => {
  expect(capture({ stock_status: 'outofstock', on_sale: true, brands: [51], tags: [8], categories: [25] }).conditions).toEqual([
    { field: 'categories', value: [25] }, { field: 'tags', value: [8] }, { field: 'brands', value: [51] },
    { field: 'on_sale', value: true }, { field: 'stock_status', value: 'outofstock' },
  ]);
  expect(capture({ stock_status: 'instock', on_sale: false }).conditions).toEqual([{ field: 'on_sale', value: false }]);
});

test('captureQuickFilter: On Sale comes before Featured', () => {
  expect(capture({ stock_status: 'instock', featured: true, on_sale: true }).conditions)
    .toEqual([{ field: 'on_sale', value: true }, { field: 'featured', value: true }]);
});

test('captureQuickFilter: an empty array is skipped', () => {
  expect(capture({ stock_status: 'instock', categories: [], tags: [] }).conditions).toEqual([]);
});

test('captureQuickFilter: a non-finite price bound is dropped', () => {
  expect(capture({ price: { min: 2, max: Infinity } }).conditions).toEqual([{ field: 'price', value: { min: 2 } }]);
  expect(capture({ stock_status: 'instock', price: { max: Number.NaN } }).conditions).toEqual([]);
});

test('captureQuickFilter: a search is trimmed and kept', () => {
  expect(capture({ stock_status: 'instock' }, '  esp  ').conditions).toEqual([{ field: 'search', value: 'esp' }]);
  expect(capture({ stock_status: 'instock' }, '   ').conditions).toEqual([]);
});

test('captureQuickFilter: the sort is kept only when it differs from the settings', () => {
  expect(capture({ stock_status: 'instock' }, '', { field: 'name', dir: 'asc' }).sort).toBeUndefined();
  expect(capture({ stock_status: 'instock' }, '', { field: 'price', dir: 'asc' }).sort).toEqual({ field: 'price', dir: 'asc' });
  expect(capture({ stock_status: 'instock' }, '', { field: 'name', dir: 'desc' }).sort).toEqual({ field: 'name', dir: 'desc' });
  expect(capture({ stock_status: 'instock' }, '', { field: 'date_created', dir: 'desc' }).sort).toBeUndefined();
});

test.each(['type', 'date_created_gmt', 'date_modified_gmt', 'total_sales', 'stock_status', 'menu_order'] as const)('normalise keeps a quick filter sorted by %s', field => {
  const quickFilter = qf({ conditions: [], sort: { field, dir: 'desc' } });
  expect(normalizeQuickFilters([quickFilter])).toEqual([quickFilter]);
});

const traits = createWooCommerceConnector().traits.product;
const namesBy = (docs: any[], field: string, dir: ProductSort['dir']) =>
  sortProducts(docs, { field, dir }, (doc, by) => catalogueSortValue(doc, by, traits, { currency: 'USD' })).map(doc => doc.name);

test('sorts by type, and a product without one is simple', () => {
  const docs = [{ name: 'V', type: 'variable' }, { name: 'None' }, { name: 'G', type: 'grouped' }, { name: 'S', type: 'simple' }, { name: 'E', type: 'external' }];
  expect(namesBy(docs, 'type', 'asc')).toEqual(['E', 'G', 'None', 'S', 'V']);
  expect(namesBy(docs, 'type', 'desc')).toEqual(['V', 'None', 'S', 'G', 'E']);
});

test('sorts by date modified, a missing date last', () => {
  const docs = [{ name: 'Missing' }, { name: 'Empty', date_modified_gmt: '' }, { name: 'Mid', date_modified_gmt: '2026-10-05T22:20:33' },
    { name: 'New', date_modified_gmt: '2026-12-01T08:00:00' }, { name: 'Old', date_modified_gmt: '2025-12-31T23:59:59' }];
  expect(namesBy(docs, 'date_modified_gmt', 'desc')).toEqual(['New', 'Mid', 'Old', 'Missing', 'Empty']);
  expect(namesBy(docs, 'date_modified_gmt', 'asc')).toEqual(['Old', 'Mid', 'New', 'Missing', 'Empty']);
});

test('sorts by date created, a missing, empty or null date last', () => {
  const docs = [{ name: 'Missing' }, { name: 'Empty', date_created_gmt: '' }, { name: 'Null', date_created_gmt: null },
    { name: 'Mid', date_created_gmt: '2026-10-05T22:20:33' }, { name: 'New', date_created_gmt: '2026-12-01T08:00:00' }, { name: 'Old', date_created_gmt: '2025-12-31T23:59:59' }];
  expect(namesBy(docs, 'date_created_gmt', 'desc')).toEqual(['New', 'Mid', 'Old', 'Missing', 'Empty', 'Null']);
  expect(namesBy(docs, 'date_created_gmt', 'asc')).toEqual(['Old', 'Mid', 'New', 'Missing', 'Empty', 'Null']);
});

test('sorts by popularity: 0 sold is a number, a missing one comes last', () => {
  const docs = [{ name: 'Missing' }, { name: 'Five', total_sales: 5 }, { name: 'None sold', total_sales: 0 }, { name: 'Forty', total_sales: 40 }];
  expect(namesBy(docs, 'total_sales', 'desc')).toEqual(['Forty', 'Five', 'None sold', 'Missing']);
  expect(namesBy(docs, 'total_sales', 'asc')).toEqual(['None sold', 'Five', 'Forty', 'Missing']);
});

test('sorts by menu order: a negative and 0 are numbers, a missing one comes last', () => {
  const docs = [{ name: 'Missing' }, { name: 'Zero', menu_order: 0 }, { name: 'Three', menu_order: 3 }, { name: 'Minus', menu_order: -1 }];
  expect(namesBy(docs, 'menu_order', 'asc')).toEqual(['Minus', 'Zero', 'Three', 'Missing']);
  expect(namesBy(docs, 'menu_order', 'desc')).toEqual(['Three', 'Zero', 'Minus', 'Missing']);
});

test('sorts by stock status', () => {
  // The quantities run the other way, so sorting by quantity would not pass.
  const docs = [{ name: 'Missing', stock_quantity: 5 }, { name: 'Out', stock_status: 'outofstock', stock_quantity: 1 },
    { name: 'In', stock_status: 'instock', stock_quantity: 3 }, { name: 'Back', stock_status: 'onbackorder', stock_quantity: 2 }];
  expect(namesBy(docs, 'stock_status', 'asc')).toEqual(['In', 'Back', 'Out', 'Missing']);
  expect(namesBy(docs, 'stock_status', 'desc')).toEqual(['Out', 'Back', 'In', 'Missing']);
});

test.each(['name', 'sku', 'barcode', 'price', 'stock'])('the five older fields sort as the library does: %s', field => {
  const values = products.map(doc => catalogueSortValue(doc, field, traits, { currency: 'USD' }));
  expect(values).toEqual(products.map(doc => productSortValue(doc as any, field, traits, { currency: 'USD' })));
  expect(values.some(value => value !== undefined)).toBe(true);
});

test('an unknown field leaves the order alone', () => {
  const docs = [{ name: 'B', rating: 2 }, { name: 'C', rating: 3 }, { name: 'A', rating: 1 }];
  expect(docs.map(doc => catalogueSortValue(doc, 'rating', traits))).toEqual([undefined, undefined, undefined]);
  expect(namesBy(docs, 'rating', 'asc')).toEqual(['B', 'C', 'A']);
  expect(namesBy(docs, 'rating', 'desc')).toEqual(['B', 'C', 'A']);
});

test("a limit on the open level's own field is shown by its crumb, also with its pill switched off", () => {
  const limits: Parameters<typeof unshownLimits>[0] = {
    filters: { categories: [25], stock_status: 'instock' }, baseline: { stock_status: 'instock' }, hidden: ['categories'], lit: [],
  };
  expect(unshownLimits({ ...limits, placeField: 'categories' })).toEqual([]);
  expect(unshownLimits(limits)).toEqual(['categories']);
});
