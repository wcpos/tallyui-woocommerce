import type { ProductSort } from '@tallyui/pos';
import type { BrowsePlace } from '../../components/browse-terms-view';
import type { BrowseField } from './browse-terms';
import { BUILT_IN_PILL_IDS, type BuiltInPillId } from './filter-bar-pills';
import { catalogueFilterBaseline, isQuickFilterActive, quickFilterToQueryPatch, rebaseStockStatus } from './quick-filters';
import type { CatalogueFilters, QuickFilter, QuickFilterCondition } from './quick-filters';

/** What the catalogue shows: the search, the filters, a sort that overrides the settings' sort, and the open browse place. */
export interface CatalogueQuery {
  draft: string;
  term: string;
  filters: CatalogueFilters;
  sortOverride: ProductSort | null;
  place: BrowsePlace | null;
  /** The quick filter whose chip was pressed last, kept exactly as long as it matches without a break: it tells filters that mean the same apart. */
  appliedId?: string;
}

export type CatalogueQueryAction =
  | { type: 'draft'; draft: string }
  /** As v2, a search looks in every product: it closes an open term or All products. Unlike v2's takeOutProjection it touches
   *  no filter: a limit whose chip went out and that has no pill would hide products unseen. */
  | { type: 'search'; term: string }
  | { type: 'filter'; filters: CatalogueFilters }
  | { type: 'open'; place: BrowsePlace | null }
  /** Browse by Shortcuts: applies the quick filter as its chip does, and opens its level. */
  | { type: 'openShortcut'; quickFilter: QuickFilter; baseline: CatalogueFilters }
  | { type: 'stockSettingChanged'; showOutOfStock: boolean }
  | { type: 'sortSettingChanged' }
  | { type: 'browseByChanged' }
  /** As v2, the open level stays only when the quick filter names exactly that level in the level's own field. */
  | { type: 'applyQuickFilter'; quickFilter: QuickFilter; baseline: CatalogueFilters; placeField?: BrowseField }
  /** The pressed quick filter no longer matches what the catalogue shows. */
  | { type: 'pressedStopped' }
  /** Pressing the active quick filter restores the baseline; as v2, All products stays open and any other level closes. */
  | { type: 'clearQuickFilter'; baseline: CatalogueFilters }
  /** Close a deleted or changed shortcut, keeping another applied chip in full, or reset a lost applied chip.
   *  Restore the baseline for any remaining limit that no chip, pill or open level shows. */
  | { type: 'quickFilterGone'; previous: QuickFilter[]; saved: QuickFilter[]; goneIds: string[]; baseline: CatalogueFilters;
      baselineSort: ProductSort | null; hiddenPills: readonly BuiltInPillId[]; placeField?: BrowseField }
  /** The applied quick filter was deleted or changed in the filter bar, or the empty state's Clear filters was pressed,
   *  so the catalogue resets to the baseline but stays in its browse place. An open shortcut goes back to how it opened. */
  | { type: 'appliedQuickFilterGone'; baseline: CatalogueFilters }
  /** v2's clearConditions (browse/level-place.ts:86-104), the chip row's Clear all: the filters go back to the baseline
   *  and the search clears; the open level's own field (`keep`), or its shortcut's own conditions, stays, and so do the sort and the place.
   *  Without `keep` a shortcut's level closes. */
  | { type: 'clearAll'; baseline: CatalogueFilters; keep?: BrowseField | 'shortcut' };

export function initialCatalogueQuery(baseline: CatalogueFilters): CatalogueQuery {
  return { draft: '', term: '', filters: baseline, sortOverride: null, place: null };
}

/** The open level's field while the crumb says all there is to it: no filter on it, or exactly the level's own term. Any other term needs its pill. */
export const fieldShownByLevel = (level: BrowsePlace | null, field: BrowseField | undefined, filters: CatalogueFilters): BrowseField | undefined => field && (filters[field] ?? []).every(id => level?.kind === 'term' && id === level.id) ? field : undefined;

type ShortcutPlace = Extract<BrowsePlace, { kind: 'shortcut' }>;

/** The shortcut's own filter keys that still hold its value, by isQuickFilterActive's comparison of one condition. */
function heldKeys(filters: CatalogueFilters, quickFilter: QuickFilter): (keyof CatalogueFilters)[] {
  const own = quickFilterToQueryPatch(quickFilter).filters;
  return (Object.keys(own) as (keyof CatalogueFilters)[]).filter(field => isQuickFilterActive(
    { ...quickFilter, conditions: [{ field, value: own[field] } as QuickFilterCondition], sort: undefined },
    { filters: { [field]: filters[field] }, search: '', sort: null }, null));
}

/** The filters without what the shortcut put in: each value it still holds goes back to the baseline it was applied over. */
export function filtersBeyondShortcut(filters: CatalogueFilters, { quickFilter, baseline }: ShortcutPlace): CatalogueFilters {
  const next = { ...filters };
  for (const key of heldKeys(filters, quickFilter)) {
    delete next[key];
    if (baseline[key] !== undefined) Object.assign(next, { [key]: baseline[key] });
  }
  return next;
}

/** v2's takeOutProjection (browse/use-browse-path.ts): leaving a shortcut takes out exactly what it put in, and closes its place. */
export function takeOutShortcut(state: CatalogueQuery): CatalogueQuery {
  if (state.place?.kind !== 'shortcut') return state;
  const { search } = quickFilterToQueryPatch(state.place.quickFilter);
  const { sort } = state.place.quickFilter;
  const ownSearch = search.trim() !== '' && state.term.trim() === search.trim();
  const ownSort = sort !== undefined && state.sortOverride?.field === sort.field && state.sortOverride.dir === sort.dir;
  return {
    draft: ownSearch ? '' : state.draft, term: ownSearch ? '' : state.term,
    filters: filtersBeyondShortcut(state.filters, state.place), sortOverride: ownSort ? null : state.sortOverride, place: null,
    appliedId: state.appliedId,
  };
}

const isExactly = (ids: number[] | undefined, id: number) => ids?.length === 1 && ids[0] === id;

function applied(state: CatalogueQuery, quickFilter: QuickFilter, baseline: CatalogueFilters, appliedId?: string): CatalogueQuery {
  const { search, filters } = quickFilterToQueryPatch(quickFilter);
  return { ...state, draft: search, term: search, filters: { ...baseline, ...filters }, sortOverride: quickFilter.sort ?? null, appliedId };
}

/** v2's liveness: a shortcut's level holds while its own filters and search do. Another search spans the whole catalogue,
 *  so it takes the shortcut out; anything else leaves the query as the cashier set it and only closes the place. */
export function catalogueQuery(state: CatalogueQuery, action: CatalogueQueryAction): CatalogueQuery {
  const next = reduce(state, action);
  if (state.place?.kind !== 'shortcut' || next.place?.kind !== 'shortcut') return next;
  const { quickFilter } = next.place;
  const own = quickFilterToQueryPatch(quickFilter);
  if (next.term.trim() === own.search.trim() && heldKeys(next.filters, quickFilter).length === Object.keys(own.filters).length) return next;
  return action.type === 'search' ? takeOutShortcut(next) : { ...next, place: null };
}

function reduce(state: CatalogueQuery, action: CatalogueQueryAction): CatalogueQuery {
  switch (action.type) {
    case 'draft': return { ...state, draft: action.draft };
    case 'search': {
      const next: CatalogueQuery = { ...state, draft: action.term, term: action.term };
      if (action.term.trim() && state.place?.kind !== 'shortcut') next.place = null;
      return next;
    }
    case 'filter': return { ...state, filters: action.filters };
    case 'open': return { ...takeOutShortcut(state), place: action.place };
    case 'openShortcut': return { ...applied(state, action.quickFilter, action.baseline), place: { kind: 'shortcut', quickFilter: action.quickFilter, baseline: action.baseline } };
    case 'stockSettingChanged': return {
      ...state, filters: rebaseStockStatus(state.filters, action.showOutOfStock),
      place: state.place?.kind === 'shortcut' ? { ...state.place, baseline: catalogueFilterBaseline(action.showOutOfStock) } : state.place,
    };
    case 'sortSettingChanged': return { ...state, sortOverride: null };
    case 'browseByChanged': return { ...takeOutShortcut(state), place: null };
    case 'applyQuickFilter': {
      const next = applied(state, action.quickFilter, action.baseline, action.quickFilter.id);
      const { place } = state;
      if (place === null || place.kind === 'shortcut') return next;
      const own = action.placeField && next.filters[action.placeField];
      const holds = !next.term.trim() && (place.kind === 'all' ? !own?.length : isExactly(own, place.id));
      return holds ? next : { ...next, place: null };
    }
    case 'pressedStopped': return { ...state, appliedId: undefined };
    case 'clearQuickFilter': return { ...initialCatalogueQuery(action.baseline), place: state.place?.kind === 'all' ? state.place : null };
    case 'quickFilterGone': {
      const { previous, saved, goneIds, baseline, baselineSort, hiddenPills, placeField } = action;
      const isActive = (qf: QuickFilter, query: CatalogueQuery) => isQuickFilterActive(qf,
        { filters: query.filters, search: query.term, sort: query.sortOverride ?? baselineSort }, baselineSort, baseline);
      const own = state.place?.kind === 'shortcut' ? state.place.quickFilter : null;
      // The one the cashier pressed, while it still matches; filters that mean the same all match, so else the first.
      const pressed = previous.find(qf => qf.id === state.appliedId && isActive(qf, state));
      const active = pressed ?? previous.find(qf => isActive(qf, state));
      // A pressed quick filter that goes is forgotten, whichever way the query settles below.
      let next = goneIds.some(id => id === state.appliedId) ? { ...state, appliedId: undefined } : state;
      if (own && goneIds.includes(own.id)) {
        next = (pressed || !isActive(own, state)) && active && !goneIds.includes(active.id)
          ? applied({ ...state, place: null }, active, baseline, pressed?.id) : takeOutShortcut(next);
      } else if (active && goneIds.includes(active.id)) {
        next = reduce(state, { type: 'appliedQuickFilterGone', baseline });
      }
      if (saved.some(qf => isActive(qf, next))) return next;

      // A chip shows only `true`, so a `false` ("Not featured") counts as hidden.
      const shown = new Set<keyof CatalogueFilters>(BUILT_IN_PILL_IDS.filter(id => !hiddenPills.includes(id) && next.filters[id] !== false));
      if (placeField) shown.add(placeField);
      if (next.place?.kind === 'shortcut') {
        for (const key of heldKeys(next.filters, next.place.quickFilter)) shown.add(key);
      }
      const keys = Object.keys({ ...baseline, ...next.filters }) as (keyof CatalogueFilters)[];
      for (const key of keys) {
        if (shown.has(key) || next.filters[key] === baseline[key]) continue;
        const filters = { ...next.filters, [key]: baseline[key] };
        if (baseline[key] === undefined) delete filters[key];
        next = { ...next, filters };
      }
      return next;
    }
    case 'appliedQuickFilterGone': return state.place?.kind === 'shortcut' ? applied(state, state.place.quickFilter, action.baseline) : { ...state, draft: '', term: '', filters: action.baseline, sortOverride: null, appliedId: undefined };
    case 'clearAll': {
      if (action.keep === 'shortcut') return state.place?.kind === 'shortcut'
        ? { ...applied(state, state.place.quickFilter, action.baseline, state.appliedId), sortOverride: state.sortOverride } : state;
      const kept = action.keep ? state.filters[action.keep] : undefined;
      return { ...takeOutShortcut(state), draft: '', term: '', filters: kept?.length ? { ...action.baseline, [action.keep!]: kept } : action.baseline };
    }
  }
}
