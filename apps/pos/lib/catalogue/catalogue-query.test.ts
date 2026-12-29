import { expect, test } from 'vitest';
import { catalogueQuery, fieldShownByLevel, initialCatalogueQuery, takeOutShortcut } from './catalogue-query';
import type { CatalogueQuery, CatalogueQueryAction } from './catalogue-query';
import { isQuickFilterActive, quickFilterToQueryPatch } from './quick-filters';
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

test('search replaces the draft and term together, and closes the open level', () => {
  expect(catalogueQuery(state, { type: 'search', term: 'cotton' })).toEqual({ ...state, draft: 'cotton', term: 'cotton', place: null });
});

const inAll: CatalogueQuery = { ...state, place: { kind: 'all' } };

test('a blank search keeps the open level, and a search closes All products', () => {
  expect(catalogueQuery(state, { type: 'search', term: '  ' })).toEqual({ ...state, draft: '  ', term: '  ' });
  expect(catalogueQuery(inAll, { type: 'search', term: 'cotton' })).toEqual({ ...state, draft: 'cotton', term: 'cotton', place: null });
});

test.each([["the open level's own term", [7]], ['another term', [3]]])('a search closes the level and leaves the filters as they are, with %s in them', (_name, categories) => {
  const filters: CatalogueFilters = { categories, on_sale: true };
  const next = catalogueQuery({ ...state, filters }, { type: 'search', term: 'cotton' });
  expect(next.place).toBeNull();
  expect(next.filters).toBe(filters);
  expect(filters).toStrictEqual({ categories, on_sale: true });
});

const hats = (value: number[]) => ({ field: 'categories' as const, value });
const onSale = { field: 'on_sale' as const, value: true };
const cotton = { field: 'search' as const, value: 'cotton' };
test.each<[string, CatalogueQuery, QuickFilter['conditions'], 'categories' | 'tags', boolean]>([
  ['its own term, in that term', state, [hats([7])], 'categories', true],
  ['its own term and another, in that term', state, [hats([7, 8])], 'categories', false],
  ['only On sale, in a term', state, [onSale], 'categories', false],
  ['its own term and a search, in that term', state, [hats([7]), cotton], 'categories', false],
  ["the same id in another source's field, in a term", state, [hats([7])], 'tags', false],
  ['only On sale, in All products', inAll, [onSale], 'categories', true],
  ['a term, in All products', inAll, [hats([7])], 'categories', false],
  ['a search, in All products', inAll, [cotton], 'categories', false],
])('a quick filter with %s: the level stays or closes', (_name, from, conditions, placeField, stays) => {
  const next = catalogueQuery(from, { type: 'applyQuickFilter', quickFilter: { ...quickFilter, conditions }, baseline, placeField });
  const patch = quickFilterToQueryPatch({ ...quickFilter, conditions });
  expect(next.place).toEqual(stays ? from.place : null);
  expect(next).toMatchObject({ term: patch.search, filters: { ...baseline, ...patch.filters }, appliedId: 'hats' });
});

// No press in the view reaches an open level with another category in force any more, so the rule is held here directly.
const inCoffee = { kind: 'term' as const, id: 25, name: 'Coffee' };
test.each<[string, CatalogueQuery['place'], 'categories' | undefined, CatalogueFilters, 'categories' | undefined]>([
  ['its own category', inCoffee, 'categories', { categories: [25] }, 'categories'],
  ['another category', inCoffee, 'categories', { categories: [27] }, undefined],
  ['its own category and another', inCoffee, 'categories', { categories: [25, 27] }, undefined],
  ['no category', inCoffee, 'categories', {}, 'categories'],
  ['an empty list', inCoffee, 'categories', { categories: [] }, 'categories'],
  ['a category, in All products', { kind: 'all' }, 'categories', { categories: [25] }, undefined],
  ['no category, in All products', { kind: 'all' }, 'categories', {}, 'categories'],
  ['no field given', inCoffee, undefined, { categories: [25] }, undefined],
])('fieldShownByLevel, with %s', (_name, level, field, filters, shown) => {
  expect(fieldShownByLevel(level, field, filters)).toBe(shown);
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

test('applyQuickFilter replaces the query from the baseline and keeps the place it names', () => {
  const patch = quickFilterToQueryPatch(quickFilter);
  expect(catalogueQuery(state, { type: 'applyQuickFilter', quickFilter, baseline, placeField: 'categories' })).toEqual({
    ...state, draft: patch.search, term: patch.search, filters: { ...baseline, ...patch.filters }, sortOverride: quickFilter.sort, appliedId: 'hats',
  });
  expect(catalogueQuery(state, { type: 'applyQuickFilter', quickFilter: { ...quickFilter, sort: undefined }, baseline, placeField: 'categories' })).toEqual({
    ...state, draft: patch.search, term: patch.search, filters: { ...baseline, ...patch.filters }, sortOverride: null, appliedId: 'hats',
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

test('clearQuickFilter in All products restores the baseline and stays there', () => {
  expect(catalogueQuery(inAll, { type: 'clearQuickFilter', baseline })).toEqual({
    draft: '', term: '', filters: baseline, sortOverride: null, place: { kind: 'all' },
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

// Browse by Shortcuts: a level over the In Stock baseline, with two filters, a search and a sort of its own.
const lunch: QuickFilter = {
  id: 'lunch', type: 'quick', label: 'Lunch', sort: { field: 'price', dir: 'desc' },
  conditions: [{ field: 'categories', value: [7, 8] }, { field: 'price', value: { max: 9 } }, { field: 'search', value: 'soup' }],
};
const inLunch: CatalogueQuery = {
  draft: 'soup', term: 'soup', filters: { stock_status: 'instock', categories: [7, 8], price: { max: 9 } },
  sortOverride: { field: 'price', dir: 'desc' }, place: { kind: 'shortcut', quickFilter: lunch, baseline },
};
const root: CatalogueQuery = { draft: '', term: '', filters: { stock_status: 'instock' }, sortOverride: null, place: null };

test('openShortcut applies the quick filter over the baseline and opens its place', () => {
  expect(catalogueQuery(state, { type: 'openShortcut', quickFilter: lunch, baseline })).toEqual(inLunch);
});

test('takeOutShortcut leaves nothing of an untouched shortcut, and returns any other state as it is', () => {
  expect(takeOutShortcut(inLunch)).toEqual(root);
  expect(catalogueQuery(inLunch, { type: 'open', place: null })).toEqual(root);
  expect(catalogueQuery(inLunch, { type: 'browseByChanged' })).toEqual(root);
  expect(takeOutShortcut(state)).toBe(state);
});

test("takeOutShortcut keeps a changed filter, an added filter, another search and another sort", () => {
  expect(takeOutShortcut({ ...inLunch, draft: 'pie', term: 'pie', sortOverride: { field: 'name', dir: 'asc' },
    filters: { stock_status: 'instock', categories: [7], price: { max: 9 }, on_sale: true } })).toEqual({
    draft: 'pie', term: 'pie', sortOverride: { field: 'name', dir: 'asc' }, place: null,
    filters: { stock_status: 'instock', categories: [7], on_sale: true },
  });
});

test("takeOutShortcut puts the baseline's own value back", () => {
  const soldOut: QuickFilter = { id: 'out', type: 'quick', label: 'Out', conditions: [{ field: 'stock_status', value: 'outofstock' }] };
  const opened = catalogueQuery(root, { type: 'openShortcut', quickFilter: soldOut, baseline });
  expect(opened.filters).toEqual({ stock_status: 'outofstock' });
  expect(takeOutShortcut(opened)).toEqual(root);
});

test.each<[string, CatalogueQueryAction, Partial<CatalogueQuery>]>([
  ['an added filter', { type: 'filter', filters: { ...inLunch.filters, on_sale: true } }, { filters: { ...inLunch.filters, on_sale: true } }],
  ['its ids in another order', { type: 'filter', filters: { ...inLunch.filters, categories: [8, 7] } }, { filters: { ...inLunch.filters, categories: [8, 7] } }],
  ['another stock status', { type: 'filter', filters: { ...inLunch.filters, stock_status: 'outofstock' } }, { filters: { ...inLunch.filters, stock_status: 'outofstock' } }],
  ['a space after its search', { type: 'search', term: 'soup ' }, { draft: 'soup ', term: 'soup ' }],
  ['a draft alone', { type: 'draft', draft: 'pie' }, { draft: 'pie' }],
  ['the settings sort', { type: 'sortSettingChanged' }, { sortOverride: null }],
])('the shortcut level holds through %s', (_name, action, asked) => {
  expect(catalogueQuery(inLunch, action).place).toEqual({ kind: 'shortcut', quickFilter: lunch, baseline });
  expect(catalogueQuery(inLunch, action)).toEqual({ ...inLunch, ...asked });
});

test('another quick filter with equal filters and another search applies in full and closes the place', () => {
  const stew: QuickFilter = { ...lunch, id: 'stew', conditions: [...lunch.conditions.slice(0, 2), { field: 'search', value: 'stew' }] };
  expect(catalogueQuery(inLunch, { type: 'applyQuickFilter', quickFilter: stew, baseline })).toEqual({ ...inLunch, draft: 'stew', term: 'stew', place: null, appliedId: 'stew' });
});

test("a shortcut's sort goes with it: another shortcut without one, and the settings sort, clear it", () => {
  const plain: QuickFilter = { id: 'plain', type: 'quick', label: 'Plain', conditions: [{ field: 'on_sale', value: true }] };
  const second = catalogueQuery(inLunch, { type: 'openShortcut', quickFilter: plain, baseline });
  expect(second.sortOverride).toBeNull();
  expect(second.place).toEqual({ kind: 'shortcut', quickFilter: plain, baseline });
  const dearest: QuickFilter = { id: 'dear', type: 'quick', label: 'Dearest', conditions: [], sort: { field: 'price', dir: 'desc' } };
  const inDearest = catalogueQuery(root, { type: 'openShortcut', quickFilter: dearest, baseline });
  expect(inDearest.sortOverride).toEqual({ field: 'price', dir: 'desc' });
  expect(catalogueQuery(inDearest, { type: 'sortSettingChanged' })).toEqual({ ...inDearest, sortOverride: null });
});

test.each(['pie', ''])('the search "%s" alone takes the shortcut out and spans the catalogue', term => {
  expect(catalogueQuery(inLunch, { type: 'search', term })).toEqual({ ...root, draft: term, term });
});

test("changing or removing the shortcut's own filter closes only the place", () => {
  for (const filters of [{ ...inLunch.filters, categories: [7] }, { ...inLunch.filters, price: { min: 1, max: 9 } }, { stock_status: 'instock' as const }]) {
    expect(catalogueQuery(inLunch, { type: 'filter', filters })).toEqual({ ...inLunch, filters, place: null });
  }
  expect(catalogueQuery(inLunch, { type: 'applyQuickFilter', quickFilter, baseline })).toEqual({
    draft: '', term: '', filters: { stock_status: 'instock', categories: [7] }, sortOverride: { field: 'name', dir: 'asc' }, place: null, appliedId: 'hats',
  });
});

test('Clear all and Clear filters go back to the shortcut; without keep the level closes', () => {
  const narrowed: CatalogueQuery = { ...inLunch, draft: 'soup b', filters: { ...inLunch.filters, stock_status: 'outofstock', on_sale: true }, sortOverride: { field: 'name', dir: 'asc' } };
  expect(catalogueQuery(narrowed, { type: 'clearAll', baseline, keep: 'shortcut' })).toEqual({ ...inLunch, sortOverride: { field: 'name', dir: 'asc' } });
  expect(catalogueQuery(narrowed, { type: 'appliedQuickFilterGone', baseline })).toEqual(inLunch);
  expect(catalogueQuery(inLunch, { type: 'clearAll', baseline })).toEqual(root);
});

test("stockSettingChanged moves the shortcut's baseline with the filters, so leaving adds no stock status", () => {
  const shown = catalogueQuery(inLunch, { type: 'stockSettingChanged', showOutOfStock: true });
  expect(shown).toEqual({ ...inLunch, filters: { categories: [7, 8], price: { max: 9 } }, place: { kind: 'shortcut', quickFilter: lunch, baseline: {} } });
  expect(catalogueQuery(shown, { type: 'open', place: null })).toEqual({ ...root, filters: {} });
});

test('after a quick filter goes, every limit has a pill, an open level or a saved active chip', () => {
  const a: QuickFilter = { id: 'a', type: 'quick', label: 'Coffee', conditions: [{ field: 'categories', value: [25] }] };
  const b: QuickFilter = { ...a, id: 'b', label: 'Cheap coffee', conditions: [...a.conditions, { field: 'price', value: { max: 5 } }] };
  const c: QuickFilter = { ...a, id: 'c', label: 'Simple', conditions: [{ field: 'type', value: 'simple' }] };
  const previous = [a, b, c];
  let checked = 0;
  for (const place of ['none', 'shortcut', 'categories']) {
    const placeField = place === 'categories' ? 'categories' : undefined;
    let opened = initialCatalogueQuery(baseline);
    if (place === 'shortcut') opened = catalogueQuery(opened, { type: 'openShortcut', quickFilter: a, baseline });
    if (place === 'categories') opened = catalogueQuery(opened, { type: 'open', place: { kind: 'term', id: 25, name: 'Coffee' } });
    for (const last of ['none', 'a', 'b', 'sale', 'changed category']) {
      let before = last === 'none' ? opened : catalogueQuery(opened, { type: 'applyQuickFilter', quickFilter: last === 'a' ? a : b, baseline, placeField });
      if (last === 'sale') before = catalogueQuery(before, { type: 'filter', filters: { ...before.filters, on_sale: true } });
      if (last === 'changed category') before = catalogueQuery(before, { type: 'filter', filters: { ...before.filters, categories: [27] } });

      for (const gone of previous) {
        const saved = previous.filter(qf => qf !== gone);
        for (const hiddenPills of [[], ['categories']] as const) {
          const result = catalogueQuery(before, {
            type: 'quickFilterGone', previous, saved, goneIds: [gone.id], baseline, baselineSort: null,
            hiddenPills, placeField,
          });
          const { filters, term, sortOverride } = result;
          const active = saved.some(qf => isQuickFilterActive(qf, { filters, search: term, sort: sortOverride }, null, baseline));
          const pills = ['stock_status', 'on_sale', 'categories', 'tags'].filter(key => !hiddenPills.some(id => id === key));
          const own = result.place?.kind === 'shortcut' ? result.place.quickFilter.conditions : [];
          const scenario = JSON.stringify([place, last, gone.id, hiddenPills]);
          for (const key of Object.keys({ ...baseline, ...filters }) as (keyof CatalogueFilters)[]) {
            if (filters[key] === baseline[key]) continue;
            const held = own.some(condition => condition.field === key && JSON.stringify(condition.value) === JSON.stringify(filters[key]));
            const level = result.place?.kind === 'term' && key === 'categories';
            expect(active || pills.includes(key) || level || held, `${scenario} ${key}`).toBe(true);
          }
          if (last === 'sale' && (place === 'categories' || (place === 'shortcut' && gone !== a))) {
            expect(filters.categories, scenario).toEqual([25]);
          }
          checked++;
        }
      }
    }
  }
  expect(checked).toBe(90);
});

test.each(['on_sale', 'featured'] as const)('a quick filter that goes leaves no %s: false behind that no chip shows', field => {
  const n: QuickFilter = { id: 'n', type: 'quick', label: 'Not', conditions: [{ field, value: false }] };
  const yes: QuickFilter = { ...n, conditions: [{ field, value: true }] };
  const twin: QuickFilter = { ...n, id: 'twin' };
  const other: QuickFilter = { ...n, id: 'other', conditions: [{ field: 'type', value: 'simple' }] };
  const apply = (qf: QuickFilter) => catalogueQuery(root, { type: 'applyQuickFilter', quickFilter: qf, baseline });
  const remove = (query: CatalogueQuery, gone: QuickFilter, saved: QuickFilter[]) => catalogueQuery(query, {
    type: 'quickFilterGone', previous: [...saved, gone], saved, goneIds: [gone.id], baseline, baselineSort: null, hiddenPills: [],
  });

  const searched = remove(catalogueQuery(apply(n), { type: 'search', term: 'wool' }), n, []);
  expect.soft(searched.filters, 'G1 the false goes').toStrictEqual(baseline);
  expect.soft(searched.term, 'G1 the search stays').toBe('wool');

  // The twin comes first and means the same, but n is the one that was pressed, so its condition goes with it.
  expect.soft(remove(apply(n), n, [twin]).filters, 'G2 a saved active chip').toStrictEqual(baseline);

  const shown = remove(catalogueQuery(apply(yes), { type: 'search', term: 'wool' }), yes, []);
  expect.soft(shown.filters, 'G3 the chip shows true').toStrictEqual({ ...baseline, [field]: true });

  // The added tag keeps the shortcut open but not active, so its level alone holds the false.
  const opened = catalogueQuery(root, { type: 'openShortcut', quickFilter: n, baseline });
  const narrowed = catalogueQuery(opened, { type: 'filter', filters: { ...opened.filters, tags: [4] } });
  expect.soft(remove(narrowed, other, [n]), 'G4 the open shortcut').toStrictEqual(narrowed);
});

// Two quick filters that mean the same, B saved first; the cashier presses C.
const twinB: QuickFilter = { id: 'b', type: 'quick', label: 'B', conditions: [{ field: 'on_sale', value: true }, { field: 'search', value: 'wool' }] };
const twinC: QuickFilter = { ...twinB, id: 'c', label: 'C' };
const pressC = (from: CatalogueQuery) => catalogueQuery(from, { type: 'applyQuickFilter', quickFilter: twinC, baseline });
const deleteFrom = (query: CatalogueQuery, previous: QuickFilter[], gone: QuickFilter, over = baseline) => catalogueQuery(query, {
  type: 'quickFilterGone', previous, saved: previous.filter(qf => qf !== gone), goneIds: [gone.id], baseline: over, baselineSort: null, hiddenPills: [],
});

test.each<[string, CatalogueQueryAction, CatalogueFilters]>([
  ['Show out-of-stock switched on', { type: 'stockSettingChanged', showOutOfStock: true }, {}],
  ['the same search from the box', { type: 'search', term: 'wool ' }, baseline],
  ['a draft', { type: 'draft', draft: 'wool h' }, baseline],
  ['an opened level', { type: 'open', place: { kind: 'all' } }, baseline],
  ['equal filters from a pill', { type: 'filter', filters: { ...baseline, on_sale: true } }, baseline],
  ['the settings sort', { type: 'sortSettingChanged' }, baseline],
  ['another Browse by', { type: 'browseByChanged' }, baseline],
])('the pressed quick filter stays the applied one through %s, so deleting its twin keeps the limit', (_name, action, over) => {
  const after = deleteFrom(catalogueQuery(pressC(root), action), [twinB, twinC], twinB, over);
  expect(after.filters).toEqual({ ...over, on_sale: true });
  expect(after.term.trim()).toBe('wool');
});

test('a quick filter pressed in a shortcut stays the applied one when the shortcut is deleted, and then its twin', () => {
  const wool: QuickFilter = { id: 's', type: 'quick', label: 'S', conditions: [{ field: 'search', value: 'wool' }] };
  const saved = [wool, twinB, twinC];
  const inWool = pressC(catalogueQuery(root, { type: 'openShortcut', quickFilter: wool, baseline }));
  expect(inWool.place?.kind).toBe('shortcut');
  const alone = deleteFrom(inWool, saved, wool);
  expect(alone.place).toBeNull();
  expect(alone.filters).toEqual({ ...baseline, on_sale: true });
  expect(deleteFrom(alone, [twinB, twinC], twinB)).toMatchObject({ term: 'wool', filters: { ...baseline, on_sale: true } });
});

test('a quick filter pressed in a shortcut stays when the stock setting makes the two the same and the shortcut is deleted', () => {
  const inStock: QuickFilter = { ...twinC, id: 'in', conditions: [...twinC.conditions, { field: 'stock_status', value: 'instock' }] };
  let query = catalogueQuery({ ...root, filters: {} }, { type: 'openShortcut', quickFilter: twinB, baseline: {} });
  query = catalogueQuery(query, { type: 'applyQuickFilter', quickFilter: inStock, baseline: {} });
  query = catalogueQuery(query, { type: 'stockSettingChanged', showOutOfStock: false });
  expect(query.place?.kind).toBe('shortcut');
  expect(deleteFrom(query, [twinB, inStock], twinB)).toMatchObject({ term: 'wool', filters: { ...baseline, on_sale: true }, place: null });
});

test('pressedStopped forgets the pressed quick filter and changes nothing else', () => {
  const pressed: CatalogueQuery = { ...inLunch, draft: 'soup b', appliedId: 'lunch' };
  expect(catalogueQuery(pressed, { type: 'pressedStopped' })).toStrictEqual({ ...pressed, appliedId: undefined });
});

test('editing the pressed quick filter that is also the open shortcut forgets it', () => {
  const narrower: QuickFilter = { ...twinC, id: 'n', conditions: [...twinC.conditions, { field: 'featured', value: true }] };
  let query = catalogueQuery(root, { type: 'openShortcut', quickFilter: twinC, baseline });
  query = pressC(catalogueQuery(query, { type: 'applyQuickFilter', quickFilter: narrower, baseline }));
  expect(query).toMatchObject({ appliedId: 'c', place: { kind: 'shortcut', quickFilter: twinC } });
  const edited: QuickFilter = { ...twinC, conditions: [{ field: 'on_sale', value: false }] };
  const after = catalogueQuery(query, {
    type: 'quickFilterGone', previous: [twinC, narrower], saved: [edited, narrower], goneIds: ['c'], baseline, baselineSort: null, hiddenPills: [],
  });
  expect(after.appliedId).toBeUndefined();
  expect(after).toEqual(root);
});
