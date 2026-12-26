import { expect, test } from 'vitest';
import { catalogueQuery, initialCatalogueQuery } from './catalogue-query';
import type { CatalogueQuery, CatalogueQueryAction } from './catalogue-query';
import { quickFilterToQueryPatch } from './quick-filters';
import type { CatalogueFilters, QuickFilter } from './quick-filters';

const state: CatalogueQuery = {
  draft: 'wool hat',
  term: 'wool',
  filters: { categories: [3], stock_status: 'outofstock', on_sale: true },
  sortOverride: { field: 'price', dir: 'desc' },
  place: { kind: 'term', id: 7, name: 'Hats' },
};
const baseline: CatalogueFilters = { stock_status: 'instock' };
const quickFilter: QuickFilter = {
  id: 'hats', type: 'quick', label: 'Hats',
  conditions: [{ field: 'categories', value: [7] }],
  sort: { field: 'name', dir: 'asc' },
};

test('initialCatalogueQuery starts with the supplied baseline', () => {
  expect(initialCatalogueQuery(state.filters)).toEqual({ draft: '', term: '', filters: state.filters, sortOverride: null, place: null });
});

test('draft changes the box without changing the search term', () => {
  expect(catalogueQuery(state, { type: 'draft', draft: 'cot' })).toEqual({ ...state, draft: 'cot' });
});

test('search replaces the draft and term together', () => {
  expect(catalogueQuery(state, { type: 'search', term: 'cotton' })).toEqual({ ...state, draft: 'cotton', term: 'cotton' });
});

test('filter replaces only the filters', () => {
  expect(catalogueQuery(state, { type: 'filter', filters: baseline })).toEqual({ ...state, filters: baseline });
});

test('open replaces only the place', () => {
  expect(catalogueQuery(state, { type: 'open', place: { kind: 'all' } })).toEqual({ ...state, place: { kind: 'all' } });
  expect(catalogueQuery(state, { type: 'open', place: null })).toEqual({ ...state, place: null });
});

test('stockSettingChanged rebases only the stock filter', () => {
  expect(catalogueQuery(state, { type: 'stockSettingChanged', showOutOfStock: true })).toEqual({
    ...state, filters: { categories: [3], on_sale: true },
  });
  expect(catalogueQuery(state, { type: 'stockSettingChanged', showOutOfStock: false })).toEqual({
    ...state, filters: { ...state.filters, stock_status: 'instock' },
  });
});

test('sortSettingChanged clears only the sort override', () => {
  expect(catalogueQuery(state, { type: 'sortSettingChanged' })).toEqual({ ...state, sortOverride: null });
});

test('browseByChanged clears only the place', () => {
  expect(catalogueQuery(state, { type: 'browseByChanged' })).toEqual({ ...state, place: null });
});

test('applyQuickFilter replaces the query from the baseline and keeps the place', () => {
  const patch = quickFilterToQueryPatch(quickFilter);
  expect(catalogueQuery(state, { type: 'applyQuickFilter', quickFilter, baseline })).toEqual({
    ...state, draft: patch.search, term: patch.search, filters: { ...baseline, ...patch.filters }, sortOverride: quickFilter.sort,
  });
  expect(catalogueQuery(state, { type: 'applyQuickFilter', quickFilter: { ...quickFilter, sort: undefined }, baseline })).toEqual({
    ...state, draft: patch.search, term: patch.search, filters: { ...baseline, ...patch.filters }, sortOverride: null,
  });
});

test('applyQuickFilter puts its search in both the draft and term', () => {
  const saved: QuickFilter = { ...quickFilter, conditions: [{ field: 'search', value: 'cotton' }] };
  expect(catalogueQuery(state, { type: 'applyQuickFilter', quickFilter: saved, baseline }))
    .toMatchObject({ draft: 'cotton', term: 'cotton' });
});

test('clearQuickFilter restores the baseline and returns to the browse root', () => {
  expect(catalogueQuery(state, { type: 'clearQuickFilter', baseline })).toEqual({
    draft: '', term: '', filters: baseline, sortOverride: null, place: null,
  });
});

test('appliedQuickFilterGone restores the baseline and keeps the place', () => {
  expect(catalogueQuery(state, { type: 'appliedQuickFilterGone', baseline })).toEqual({
    ...state, draft: '', term: '', filters: baseline, sortOverride: null,
  });
});

test('clearAll restores the baseline filters and the search, and keeps the sort and the place', () => {
  expect(catalogueQuery(state, { type: 'clearAll', baseline })).toEqual({ ...state, draft: '', term: '', filters: baseline });
});

test("clearAll keeps the open level's own categories when asked", () => {
  expect(catalogueQuery(state, { type: 'clearAll', baseline, keep: 'categories' })).toEqual({
    ...state, draft: '', term: '', filters: { ...baseline, categories: [3] },
  });
  const none = { ...state, filters: { on_sale: true, categories: [] } };
  expect(catalogueQuery(none, { type: 'clearAll', baseline, keep: 'categories' })).toEqual({ ...none, draft: '', term: '', filters: baseline });
});

test('every action returns a new object without mutating the state or its filters', () => {
  const before = { ...state, filters: { ...state.filters } };
  Object.freeze(state.filters);
  Object.freeze(state);
  const actions: CatalogueQueryAction[] = [
    { type: 'draft', draft: 'cot' },
    { type: 'search', term: 'cotton' },
    { type: 'filter', filters: baseline },
    { type: 'open', place: null },
    { type: 'stockSettingChanged', showOutOfStock: true },
    { type: 'sortSettingChanged' },
    { type: 'browseByChanged' },
    { type: 'applyQuickFilter', quickFilter, baseline },
    { type: 'clearQuickFilter', baseline },
    { type: 'appliedQuickFilterGone', baseline },
    { type: 'clearAll', baseline },
  ];
  for (const action of actions) {
    expect(catalogueQuery(state, action)).not.toBe(state);
    expect(state).toEqual(before);
  }
});
