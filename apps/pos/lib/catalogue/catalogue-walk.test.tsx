// Every sequence of up to four presses in the catalogue (#904): each limit in force is on the bar, and the bar can take it off.
// The row is rendered for each distinct state and read back from the page, so what is drawn does not rest on unshownLimits' word.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { CatalogueFilterChips } from '../../components/catalogue-filter-chips';
import type { BrowsePlace } from '../../components/browse-terms-view';
import { catalogueQuery, fieldShownByLevel, initialCatalogueQuery } from './catalogue-query';
import type { CatalogueQuery } from './catalogue-query';
import type { BuiltInPillId } from './filter-bar-pills';
import { isQuickFilterActive, unshownLimits } from './quick-filters';
import type { CatalogueFilters, QuickFilter, QuickFilterCondition } from './quick-filters';

const baseline: CatalogueFilters = {};
const coffee: QuickFilterCondition = { field: 'categories', value: [25] };
const sale: QuickFilterCondition = { field: 'on_sale', value: true };
const cheap: QuickFilterCondition = { field: 'price', value: { max: 4 } };
const quickFilters = Object.entries<QuickFilterCondition[]>({
  'Coffee + On Sale': [coffee, sale], 'Coffee + price': [coffee, cheap], 'Coffee + On Sale + price': [coffee, sale, cheap], 'Price': [cheap],
  'Not on sale + Simple': [{ field: 'on_sale', value: false }, { field: 'type', value: 'simple' }],
  'Coffee, Merch + Not featured': [{ field: 'categories', value: [25, 27] }, { field: 'featured', value: false }],
}).map(([label, conditions]): QuickFilter => ({ id: label, type: 'quick', label, conditions }));
const places: [string, BrowsePlace][] = [['open Coffee', { kind: 'term', id: 25, name: 'Coffee' }], ['open All products', { kind: 'all' }]];

// The view browses by categories: what it hands the row, and what Clear all keeps.
const levelField = ({ place, filters }: CatalogueQuery) => place ? fieldShownByLevel(place, 'categories', filters) : undefined;
// The test's own word on it, so that a wrong fieldShownByLevel is found: the crumb names one category, or there is no filter to name.
const levelShowsCategory = ({ place, filters: { categories = [] } }: CatalogueQuery) => place !== null
  && (categories.length === 0 || (place.kind === 'term' && categories.length === 1 && categories[0] === place.id));
const litOnes = (query: CatalogueQuery) => quickFilters.filter(qf => isQuickFilterActive(qf, { filters: query.filters, search: query.term, sort: null }, null, baseline));
const inForce = ({ filters }: CatalogueQuery) => Object.entries(filters)
  .filter(([, value]) => Array.isArray(value) ? value.length > 0 : value !== undefined).map(([key]) => key);
const searchFor = (query: CatalogueQuery, term: string) => catalogueQuery(query, { type: 'search', term });
const filterTo = (query: CatalogueQuery, filters: CatalogueFilters) => catalogueQuery(query, { type: 'filter', filters });

/** What the row draws lit, read from the page: the limit, whether it is a chip of its own, the filters its × (or a toggle's press) leaves,
 *  and what is wrong with those. */
interface Drawn { key: string; own: boolean; after: CatalogueFilters; wrong: string[] }
const LIT = '[data-testid^="filter-pill-remove-"], [data-testid^="filter-limit-remove-"], [data-testid^="filter-pill-"][aria-pressed="true"]';
const rows = new Map<string, Drawn[]>();
function drawn(query: CatalogueQuery, hidden: BuiltInPillId[]): Drawn[] {
  const { filters } = query, placeField = levelField(query), lit = litOnes(query);
  const state = JSON.stringify([filters, placeField, hidden, lit.map(qf => qf.id)]);
  const known = rows.get(state);
  if (known) return known;
  let after = filters;
  function draw(): Element[] {
    cleanup();
    after = filters;
    return Array.from(render(<CatalogueFilterChips products={[]} filters={filters} onChange={next => { after = next; }} placeField={placeField} hidden={hidden}
      limits={{ keys: unshownLimits({ filters, baseline, hidden, placeField, lit }), baseline, describe: key => key }} />).container.querySelectorAll(LIT));
  }
  // Each × is pressed in a row of its own, and takes off its own limit and nothing else.
  const row = draw().map((node, index): Drawn => {
    const id = node.getAttribute('data-testid')!, key = id.replace(/^filter-(pill|limit)-(remove-)?/, '');
    fireEvent.click(draw()[index]);
    const value = (from: CatalogueFilters, other: string) => JSON.stringify(from[other as keyof CatalogueFilters]);
    const changed = Object.keys({ ...filters, ...after }).filter(other => other !== key && value(after, other) !== value(filters, other));
    return { key, own: id.startsWith('filter-limit-'), after,
      wrong: [...(key in after ? [`× ${key} took nothing off`] : []), ...changed.map(other => `× ${key} also changed ${other}`)] };
  });
  cleanup();
  rows.set(state, row);
  return row;
}

function presses(query: CatalogueQuery, hidden: BuiltInPillId[]): [string, CatalogueQuery][] {
  const lit = litOnes(query), keep = levelField(query);
  return [
    ...(query.place ? [] : places.map(([name, place]): [string, CatalogueQuery] => [name, catalogueQuery(query, { type: 'open', place })])),
    ...quickFilters.map((qf): [string, CatalogueQuery] => [qf.label, catalogueQuery(query, lit.includes(qf)
      ? { type: 'clearQuickFilter', baseline } : { type: 'applyQuickFilter', quickFilter: qf, baseline, placeField: query.place ? 'categories' : undefined })]),
    ...drawn(query, hidden).map(({ key, after }): [string, CatalogueQuery] => [`× ${key}`, filterTo(query, after)]),
    ...(inForce(query).filter(key => key !== keep).length < 2 ? [] : [['Clear all', catalogueQuery(query, { type: 'clearAll', baseline, keep })] as [string, CatalogueQuery]]),
  ];
}

/** Presses × on everything drawn; a quick filter still lit after that shows the rest, and its own press takes it off. */
function takeOff(query: CatalogueQuery, hidden: BuiltInPillId[]): CatalogueQuery {
  for (let turn = 0; turn < 12; turn++) {
    const [first] = drawn(query, hidden);
    if (first) query = filterTo(query, first.after);
    else if (litOnes(query).length) query = catalogueQuery(query, { type: 'clearQuickFilter', baseline });
    else break;
  }
  return query;
}

function problems(query: CatalogueQuery, hidden: BuiltInPillId[]): string[] {
  const row = drawn(query, hidden);
  const byLevel = levelShowsCategory(query) ? ['categories'] : [];
  const shown: string[] = [...byLevel, ...litOnes(query).flatMap(qf => qf.conditions.map(condition => condition.field))];
  // At the root the level's own field is back on the bar, and with the search gone a quick filter may be lit again.
  const root = catalogueQuery(takeOff(query, hidden), { type: 'open', place: null });
  const end = takeOff(searchFor(root, ''), hidden);
  return [
    ...inForce(query).filter(key => !shown.includes(key) && !row.some(chip => chip.key === key)).map(key => `${key} is nowhere`),
    ...row.filter(chip => (chip.own ? shown : byLevel).includes(chip.key)).map(chip => `${chip.key} is shown twice`),
    ...row.flatMap(chip => chip.wrong),
    ...inForce(end).map(key => `${key} cannot be taken off`), ...(end.term ? ['the search stays'] : []),
  ];
}

test.each<[string, BuiltInPillId[]]>([['on the bar', []], ['switched off', ['categories']]])('no press leaves a limit unseen, with the Category pill %s', (_, hidden) => {
  let walks = 0;
  const wrong: string[] = [], seen = new Set<string>();
  function check(query: CatalogueQuery, path: string[]): void {
    walks++;
    const state = JSON.stringify(query);
    if (seen.has(state)) return;
    seen.add(state);
    wrong.push(...problems(query, hidden).map(problem => `${path.join(' > ')}: ${problem}`));
  }
  function walk(query: CatalogueQuery, path: string[]): void {
    const during = searchFor(query, 'x');
    check(query, path);
    check(during, [...path, 'search']);
    for (const { key, after } of drawn(during, hidden)) check(searchFor(filterTo(during, after), ''), [...path, 'search', `× ${key}`, 'clear the search']);
    if (path.length < 4) for (const [name, next] of presses(query, hidden)) walk(next, [...path, name]);
  }
  walk(initialCatalogueQuery(baseline), []);
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(walks).toBeGreaterThan(4000);
}, 60_000);
