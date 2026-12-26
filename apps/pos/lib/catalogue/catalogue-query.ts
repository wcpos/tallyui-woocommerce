import type { ProductSort } from '@tallyui/pos';
import type { BrowsePlace } from '../../components/browse-terms-view';
import { quickFilterToQueryPatch, rebaseStockStatus } from './quick-filters';
import type { CatalogueFilters, QuickFilter } from './quick-filters';

/** What the catalogue shows: the search, the filters, a sort that overrides the settings' sort, and the open browse place. */
export interface CatalogueQuery {
  draft: string;
  term: string;
  filters: CatalogueFilters;
  sortOverride: ProductSort | null;
  place: BrowsePlace | null;
}

export type CatalogueQueryAction =
  | { type: 'draft'; draft: string }
  | { type: 'search'; term: string }
  | { type: 'filter'; filters: CatalogueFilters }
  | { type: 'open'; place: BrowsePlace | null }
  | { type: 'stockSettingChanged'; showOutOfStock: boolean }
  | { type: 'sortSettingChanged' }
  | { type: 'browseByChanged' }
  | { type: 'applyQuickFilter'; quickFilter: QuickFilter; baseline: CatalogueFilters }
  /** Pressing the active quick filter restores the baseline and returns to the browse root, as v2. */
  | { type: 'clearQuickFilter'; baseline: CatalogueFilters }
  /** The applied quick filter was deleted or changed in the filter bar, or the empty state's Clear filters was pressed,
   *  so the catalogue resets to the baseline but stays in its browse place. */
  | { type: 'appliedQuickFilterGone'; baseline: CatalogueFilters }
  /** v2's clearConditions (browse/level-place.ts:86-104), the chip row's Clear all: the filters go back to the baseline
   *  and the search clears; the open level's own field (`keep`) stays, and so do the sort and the place. */
  | { type: 'clearAll'; baseline: CatalogueFilters; keep?: 'categories' | 'tags' };

export function initialCatalogueQuery(baseline: CatalogueFilters): CatalogueQuery {
  return { draft: '', term: '', filters: baseline, sortOverride: null, place: null };
}

export function catalogueQuery(state: CatalogueQuery, action: CatalogueQueryAction): CatalogueQuery {
  switch (action.type) {
    case 'draft': return { ...state, draft: action.draft };
    case 'search': return { ...state, draft: action.term, term: action.term };
    case 'filter': return { ...state, filters: action.filters };
    case 'open': return { ...state, place: action.place };
    case 'stockSettingChanged': return { ...state, filters: rebaseStockStatus(state.filters, action.showOutOfStock) };
    case 'sortSettingChanged': return { ...state, sortOverride: null };
    case 'browseByChanged': return { ...state, place: null };
    case 'applyQuickFilter': {
      const patch = quickFilterToQueryPatch(action.quickFilter);
      return { ...state, draft: patch.search, term: patch.search, filters: { ...action.baseline, ...patch.filters }, sortOverride: action.quickFilter.sort ?? null };
    }
    case 'clearQuickFilter': return initialCatalogueQuery(action.baseline);
    case 'appliedQuickFilterGone': return { ...state, draft: '', term: '', filters: action.baseline, sortOverride: null };
    case 'clearAll': {
      const kept = action.keep ? state.filters[action.keep] : undefined;
      return { ...state, draft: '', term: '', filters: kept?.length ? { ...action.baseline, [action.keep!]: kept } : action.baseline };
    }
  }
}
