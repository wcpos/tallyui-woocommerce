import { useCallback, useState } from 'react';
import { mintUuid, productSortValue } from '@tallyui/pos';
import type { ProductSort, ProductSortValue } from '@tallyui/pos';
import { BUILT_IN_PILL_IDS } from './filter-bar-pills';

export const QUICK_FILTERS_KEY = 'tallywoo.quick_filters.v1';
export type QuickFilterStockStatus = 'instock' | 'outofstock' | 'onbackorder';
export type QuickFilterProductType = 'simple' | 'variable' | 'grouped' | 'external';
export interface QuickFilterPriceRange { min?: number; max?: number }
export type QuickFilterCondition =
  | { field: 'categories'; value: number[] }
  | { field: 'tags'; value: number[] }
  | { field: 'brands'; value: number[] }
  | { field: 'price'; value: QuickFilterPriceRange }
  | { field: 'on_sale'; value: boolean }
  | { field: 'featured'; value: boolean }
  | { field: 'stock_status'; value: QuickFilterStockStatus }
  | { field: 'type'; value: QuickFilterProductType }
  | { field: 'search'; value: string };
export type QuickFilterConditionField = QuickFilterCondition['field'];
// v2's condition order.
export const QUICK_FILTER_CONDITION_FIELDS: readonly QuickFilterConditionField[] =
  ['categories', 'tags', 'brands', 'price', 'on_sale', 'featured', 'stock_status', 'type', 'search'];
export type QuickFilterSortField = 'name' | 'sku' | 'barcode' | 'type' | 'price' | 'date_created_gmt' | 'date_modified_gmt'
  | 'total_sales' | 'stock' | 'stock_status' | 'menu_order';
export const SORT_LABELS: Record<QuickFilterSortField, string> = {
  name: 'Name', sku: 'SKU', barcode: 'Barcode', type: 'Type', price: 'Price',
  date_created_gmt: 'Date Created', date_modified_gmt: 'Date Modified', total_sales: 'Popularity',
  stock: 'Stock Quantity', stock_status: 'Stock Status', menu_order: 'Menu Order',
};
// v2's sort order.
export const QUICK_FILTER_SORT_FIELDS = Object.keys(SORT_LABELS) as readonly QuickFilterSortField[];
export interface QuickFilterSort extends ProductSort { field: QuickFilterSortField }
export interface QuickFilter {
  id: string;
  type: 'quick';
  label: string;
  conditions: QuickFilterCondition[];
  sort?: QuickFilterSort;
}
/** The catalogue's applied filters. CATALOGUE_FILTER_BASELINE is the starting state. */
export interface CatalogueFilters {
  categories?: number[];
  tags?: number[];
  brands?: number[];
  price?: QuickFilterPriceRange;
  on_sale?: boolean;
  featured?: boolean;
  stock_status?: QuickFilterStockStatus;
  type?: QuickFilterProductType;
}
// v2's initialFilters with Show out-of-stock products off: the catalogue opens on In Stock only.
export const CATALOGUE_FILTER_BASELINE: CatalogueFilters = { stock_status: 'instock' };

/** v2's initialFilters: In Stock unless the cashier shows out-of-stock products. */
export function catalogueFilterBaseline(showOutOfStock: boolean): CatalogueFilters {
  return showOutOfStock ? {} : CATALOGUE_FILTER_BASELINE;
}

/** v2's rebaseFilter('stock_status', …): the setting moves the current stock filter with the baseline. */
export function rebaseStockStatus(filters: CatalogueFilters, showOutOfStock: boolean): CatalogueFilters {
  const next = { ...filters };
  if (showOutOfStock) delete next.stock_status;
  else next.stock_status = 'instock';
  return next;
}

export function createQuickFilterId(): string { return mintUuid(); }

export function isQuickFilterValid(quickFilter: QuickFilter): boolean {
  return quickFilter.label.trim() !== '' && (quickFilter.conditions.length > 0 || quickFilter.sort !== undefined)
    && quickFilter.conditions.every(condition => {
      switch (condition.field) {
        case 'categories': case 'tags': case 'brands':
          return Array.isArray(condition.value) && condition.value.length > 0 && condition.value.every(Number.isFinite);
        case 'search': return condition.value.trim() !== '';
        case 'price': {
          const { min, max } = condition.value;
          return (min !== undefined || max !== undefined)
            && (min === undefined || Number.isFinite(min)) && (max === undefined || Number.isFinite(max))
            && (min === undefined || max === undefined || min <= max);
        }
        default: return true;
      }
    });
}

export function normalizeQuickFilters(raw: unknown): QuickFilter[] {
  if (!Array.isArray(raw)) return [];
  const result: QuickFilter[] = [];
  entries: for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null
      || (Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null)
      || typeof entry.id !== 'string' || entry.id === '' || entry.type !== 'quick'
      || typeof entry.label !== 'string' || !Array.isArray(entry.conditions)) continue;
    const conditions: QuickFilterCondition[] = [];
    for (const condition of entry.conditions) {
      if (typeof condition !== 'object' || condition === null || Array.isArray(condition)) continue entries;
      const { field, value } = condition;
      switch (field) {
        case 'categories': case 'tags': case 'brands':
          if (!Array.isArray(value) || !value.every(id => typeof id === 'number')) continue entries;
          conditions.push({ field, value: [...new Set<number>(value)] });
          break;
        case 'price':
          if (typeof value !== 'object' || value === null || Array.isArray(value)
            || ('min' in value && typeof value.min !== 'number') || ('max' in value && typeof value.max !== 'number')) continue entries;
          conditions.push({ field, value: { ...('min' in value ? { min: value.min } : {}), ...('max' in value ? { max: value.max } : {}) } });
          break;
        case 'on_sale': case 'featured':
          if (typeof value !== 'boolean') continue entries;
          conditions.push({ field, value });
          break;
        case 'stock_status':
          if (value !== 'instock' && value !== 'outofstock' && value !== 'onbackorder') continue entries;
          conditions.push({ field, value });
          break;
        case 'type':
          if (value !== 'simple' && value !== 'variable' && value !== 'grouped' && value !== 'external') continue entries;
          conditions.push({ field, value });
          break;
        case 'search':
          if (typeof value !== 'string') continue entries;
          conditions.push({ field, value });
          break;
        default: continue entries;
      }
    }
    const quickFilter: QuickFilter = { id: entry.id, type: 'quick', label: entry.label, conditions };
    if ('sort' in entry) {
      const sort = entry.sort;
      if (typeof sort !== 'object' || sort === null || Array.isArray(sort)
        || !QUICK_FILTER_SORT_FIELDS.includes(sort.field) || (sort.dir !== 'asc' && sort.dir !== 'desc')) continue;
      quickFilter.sort = { field: sort.field, dir: sort.dir };
    }
    if (isQuickFilterValid(quickFilter) && !result.some(kept => kept.id === quickFilter.id)) result.push(quickFilter);
  }
  return result;
}

export function loadQuickFilters(storage?: Storage): QuickFilter[] {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(QUICK_FILTERS_KEY);
    return raw === null ? [] : normalizeQuickFilters(JSON.parse(raw));
  } catch { return []; }
}

export function saveQuickFilters(quickFilters: QuickFilter[], storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).setItem(QUICK_FILTERS_KEY, JSON.stringify(quickFilters));
  } catch {}
}

export function useQuickFilters(): [QuickFilter[], (next: QuickFilter[]) => void] {
  const [state, setState] = useState(() => loadQuickFilters());
  const update = useCallback((next: QuickFilter[]) => {
    saveQuickFilters(next);
    setState(next);
  }, []);
  return [state, update];
}

export function quickFilterToQueryPatch(quickFilter: QuickFilter): { filters: CatalogueFilters; search: string } {
  const filters: CatalogueFilters = {};
  let search = '';
  for (const condition of quickFilter.conditions) {
    if (condition.field === 'search') search = condition.value;
    else Object.assign(filters, { [condition.field]: condition.value });
  }
  return { filters, search };
}

export interface CapturedQuickFilter { conditions: QuickFilterCondition[]; sort?: QuickFilterSort }

/** v2's captureQuickFilter (apply-quick-filter.ts:87-120): what differs from the baseline, the trimmed search, a non-settings sort. */
export function captureQuickFilter(
  state: { filters: CatalogueFilters; search: string; sort: ProductSort | null },
  baseline: CatalogueFilters,
  settingsSort: ProductSort | null,
): CapturedQuickFilter {
  const conditions: QuickFilterCondition[] = [];
  for (const field of QUICK_FILTER_CONDITION_FIELDS) {
    if (field === 'search') continue;
    let value: unknown = state.filters[field];
    if (field === 'price') {
      value = Object.fromEntries(Object.entries(state.filters.price ?? {}).filter(([, bound]) => typeof bound === 'number' && Number.isFinite(bound)));
      if (!Object.keys(value as object).length) continue;
    }
    if (value === undefined || value === null || (Array.isArray(value) && !value.length)) continue;
    if (JSON.stringify(value) !== JSON.stringify(baseline[field])) conditions.push({ field, value } as QuickFilterCondition);
  }
  const search = state.search.trim();
  if (search) conditions.push({ field: 'search', value: search });
  const sort = state.sort;
  const keepSort = sort !== null && QUICK_FILTER_SORT_FIELDS.includes(sort.field as QuickFilterSortField)
    && (settingsSort === null || sort.field !== settingsSort.field || sort.dir !== settingsSort.dir);
  return { conditions, ...(keepSort ? { sort: { field: sort.field as QuickFilterSortField, dir: sort.dir } } : {}) };
}

export function matchesCatalogueFilters(doc: any, filters: CatalogueFilters): boolean {
  return Object.entries(filters).every(([field, value]) => {
    switch (field) {
      case 'categories': case 'tags': case 'brands':
        return Array.isArray(doc[field]) && doc[field].some((item: { id: number }) => value.includes(item.id));
      case 'price': {
        const { min, max } = value;
        if (min === undefined && max === undefined) return true;
        const p = Number.parseFloat(doc.price);
        return Number.isFinite(p) && (min === undefined || p >= min) && (max === undefined || p <= max);
      }
      case 'on_sale': case 'featured': return (doc[field] === true) === value;
      case 'stock_status': return doc.stock_status === value;
      case 'type': return (doc.type ?? 'simple') === value;
      default: return true;
    }
  });
}

/** productSortValue plus the fields only the WooCommerce product has. undefined sorts last in both directions. */
export function catalogueSortValue(...[doc, field, traits, context]: Parameters<typeof productSortValue<any>>): ProductSortValue {
  switch (field) {
    case 'type': return doc.type ?? 'simple';
    case 'date_created_gmt': case 'date_modified_gmt': case 'stock_status': return doc[field] || undefined;
    case 'total_sales': return productSortValue(doc, 'sales', traits, context);
    case 'menu_order': return productSortValue(doc, 'menuOrder', traits, context);
    default: return productSortValue(doc, field, traits, context);
  }
}

export function isQuickFilterActive(
  quickFilter: QuickFilter,
  state: { filters: CatalogueFilters; search: string; sort: ProductSort | null },
  baselineSort: ProductSort | null,
  baselineFilters: CatalogueFilters = {},
): boolean {
  const patch = quickFilterToQueryPatch(quickFilter);
  const expectedFilters: CatalogueFilters = { ...baselineFilters, ...patch.filters };
  const expectedSort = quickFilter.sort ?? baselineSort;
  if (state.search.trim() !== patch.search.trim()) return false;
  if (state.sort === null || expectedSort === null) {
    if (state.sort !== expectedSort) return false;
  } else if (state.sort.field !== expectedSort.field || state.sort.dir !== expectedSort.dir) return false;
  if (Object.values(state.filters).filter(value => value !== undefined).length !== Object.keys(expectedFilters).length) return false;
  return Object.entries(expectedFilters).every(([field, expected]) => {
    const actual = state.filters[field as keyof CatalogueFilters];
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every(id => actual.includes(id));
    if (field === 'price') return state.filters.price !== undefined && state.filters.price.min === expected.min && state.filters.price.max === expected.max;
    return actual === expected;
  });
}

/** Whether the field has a built-in pill that draws lit for a value in force: a toggle pill does so only for `true`. */
export function pillDrawsLit(field: keyof CatalogueFilters, value: unknown): boolean {
  return (BUILT_IN_PILL_IDS as readonly string[]).includes(field) && value !== false;
}

/** The limits in force (set, and not the baseline's value) that nothing shows, in CatalogueFilters' own key order: not the open
 *  level's field, not named by a lit quick filter, and with no pill on the bar that draws lit for the value.
 *  `filters` come without what an open shortcut holds (filtersBeyondShortcut), since its crumb shows that. */
export function unshownLimits({ filters, baseline, hidden, placeField, lit }: {
  filters: CatalogueFilters; baseline: CatalogueFilters; hidden: readonly string[]; placeField?: string; lit: readonly QuickFilter[];
}): (keyof CatalogueFilters)[] {
  return QUICK_FILTER_CONDITION_FIELDS.filter((key): key is keyof CatalogueFilters => {
    if (key === 'search' || key === placeField) return false;
    const value = filters[key];
    if (value === undefined || (Array.isArray(value) && !value.length) || JSON.stringify(value) === JSON.stringify(baseline[key])) return false;
    return !lit.some(qf => qf.conditions.some(condition => condition.field === key)) && (hidden.includes(key) || !pillDrawsLit(key, value));
  });
}

export function describeQuickFilter(quickFilter: QuickFilter, formatPrice: (value: number) => string): string {
  const parts = quickFilter.conditions.map(condition => {
    switch (condition.field) {
      case 'categories': return `Category: ${condition.value.length} selected`;
      case 'tags': return `Tag: ${condition.value.length} selected`;
      case 'brands': return `Brand: ${condition.value.length} selected`;
      case 'on_sale': return condition.value ? 'On Sale' : 'Not on sale';
      case 'featured': return condition.value ? 'Featured' : 'Not featured';
      case 'stock_status': return { instock: 'In Stock', outofstock: 'Out of Stock', onbackorder: 'On Backorder' }[condition.value];
      case 'type': return { simple: 'Simple', variable: 'Variable', grouped: 'Grouped', external: 'External' }[condition.value];
      case 'search': return `Search: ${condition.value}`;
      case 'price': {
        const { min, max } = condition.value;
        if (min !== undefined && max !== undefined) return `Price ${formatPrice(min)}–${formatPrice(max)}`;
        if (min !== undefined) return `Price ${formatPrice(min)}+`;
        return max !== undefined ? `Price up to ${formatPrice(max)}` : '';
      }
    }
  });
  if (quickFilter.sort) {
    parts.push(`Sort: ${SORT_LABELS[quickFilter.sort.field]} ${quickFilter.sort.dir === 'asc' ? '↑' : '↓'}`);
  }
  return parts.join(' · ');
}
