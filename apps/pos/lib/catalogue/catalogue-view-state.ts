import { useSyncExternalStore } from 'react';
import { normalizeCatalogueViewState } from '@tallyui/pos';
import type { CatalogueViewState } from '@tallyui/pos';
import { placeMissing } from '../area-columns';

export const CATALOGUE_VIEW_KEY = 'tallywoo.catalogue_view.v1';
export type CatalogueColumnId = 'name' | 'price' | 'stock' | 'category' | 'sku' | 'barcode';
export interface CatalogueColumnSetting { id: CatalogueColumnId; visible: boolean }
export type CatalogueTileFieldId = 'name' | 'price' | 'tax' | 'on_sale' | 'category' | 'sku' | 'barcode' | 'stock';
export type CatalogueTileFields = Record<CatalogueTileFieldId, boolean>;
export type PanelPosition = 'left' | 'right';
// WCPOS v2's pos-products.width: the products pane's share of the till in percent. Both panes keep at least 25%,
// and the resize handle's arrow keys move it 5 points.
export const PRODUCTS_WIDTH_DEFAULT = 60;
export const PRODUCTS_WIDTH_MIN = 25;
export const PRODUCTS_WIDTH_MAX = 75;
export const PRODUCTS_WIDTH_STEP = 5;
// v2's browse-source.ts BROWSE_BY, as far as the app goes: only Brands waits, since the connector stores no brands.
export const BROWSE_BY = ['all', 'categories', 'tags', 'shortcuts'] as const;
export type BrowseBy = (typeof BROWSE_BY)[number];
// v2's DEFAULT_BROWSE_BY: a till opens on its categories until the cashier chooses.
export const DEFAULT_BROWSE_BY: BrowseBy = 'categories';
export type VariationsStyle = 'drill' | 'inline';
export interface AppCatalogueViewState extends CatalogueViewState { columns: CatalogueColumnSetting[]; tileFields: CatalogueTileFields; position: PanelPosition; width: number; showOutOfStock: boolean; browseBy: BrowseBy; variationsStyle: VariationsStyle }
// Stock and categories are columns here because ProductTable has no name sub-fields. Labels are v2's pos-products
// labels (use-ui-label.ts): `name` is "Product Name", `category` is "Categories", in columns and tile fields alike.
export const CATALOGUE_COLUMNS: { id: CatalogueColumnId; label: string; visible: boolean }[] = [
  { id: 'name', label: 'Product Name', visible: true },
  { id: 'price', label: 'Price', visible: true },
  { id: 'stock', label: 'Stock', visible: true },
  { id: 'category', label: 'Categories', visible: true },
  { id: 'sku', label: 'SKU', visible: false },
  { id: 'barcode', label: 'Barcode', visible: false },
];
// Grid tile fields in WCPOS v2's order, with v2's defaults (name and price on). v2's Cost of Goods Sold field is
// left out: the connector has no COGS trait.
export const CATALOGUE_TILE_FIELDS: { id: CatalogueTileFieldId; label: string; visible: boolean }[] = [
  { id: 'name', label: 'Product Name', visible: true },
  { id: 'price', label: 'Price', visible: true },
  { id: 'tax', label: 'Tax', visible: false },
  { id: 'on_sale', label: 'On Sale', visible: false },
  { id: 'category', label: 'Categories', visible: false },
  { id: 'sku', label: 'SKU', visible: false },
  { id: 'barcode', label: 'Barcode', visible: false },
  { id: 'stock', label: 'Stock', visible: false },
];
// WCPOS v2's products panel defaults: grid, 4 tiles a row, name ascending.
export const CATALOGUE_VIEW_DEFAULTS: AppCatalogueViewState = {
  view: 'grid', gridColumns: 4, sort: { field: 'name', dir: 'asc' }, categoryId: null,
  columns: CATALOGUE_COLUMNS.map(({ id, visible }) => ({ id, visible })),
  tileFields: Object.fromEntries(CATALOGUE_TILE_FIELDS.map(({ id, visible }) => [id, visible])) as CatalogueTileFields,
  // v2's pos-products.position: the side the products pane takes, with the cart on the other side.
  position: 'left',
  // v2's pos-products.width.
  width: PRODUCTS_WIDTH_DEFAULT,
  // v2's pos-products.showOutOfStock.
  showOutOfStock: false,
  // v2's pos-products.browseBy.
  browseBy: DEFAULT_BROWSE_BY,
  // v2's pos-products.variationsStyle (initial-settings.json:40).
  variationsStyle: 'drill',
};

/** v2's readBrowseBy: a missing value, or one the app does not know (a newer build wrote it), reads as the default. */
export function readBrowseBy(raw: unknown): BrowseBy {
  return (BROWSE_BY as readonly unknown[]).includes(raw) ? raw as BrowseBy : DEFAULT_BROWSE_BY;
}

export function readVariationsStyle(raw: unknown): VariationsStyle {
  return raw === 'inline' ? 'inline' : 'drill';
}

export function normalizePanelPosition(raw: unknown): PanelPosition {
  return raw === 'right' ? 'right' : 'left';
}

export function clampProductsWidth(width: number): number {
  return Math.min(PRODUCTS_WIDTH_MAX, Math.max(PRODUCTS_WIDTH_MIN, width));
}

export function normalizeProductsWidth(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? clampProductsWidth(raw) : PRODUCTS_WIDTH_DEFAULT;
}

// Moves the handle between the panes by `delta` points (positive is rightwards). With the products on the right,
// moving the handle right narrows them.
export function moveProductsWidth(width: number, delta: number, position: PanelPosition): number {
  return clampProductsWidth(width + (position === 'right' ? -delta : delta));
}

// The products width after dragging the handle `dx` pixels across a till `groupWidth` pixels wide.
export function dragProductsWidth(start: number, dx: number, groupWidth: number, position: PanelPosition): number {
  if (!(groupWidth > 0)) return clampProductsWidth(start);
  return moveProductsWidth(start, (dx / groupWidth) * 100, position);
}

export function normalizeCatalogueColumns(raw: unknown): CatalogueColumnSetting[] {
  if (!Array.isArray(raw)) return CATALOGUE_VIEW_DEFAULTS.columns.map(column => ({ ...column }));
  const columns: CatalogueColumnSetting[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || typeof entry.visible !== 'boolean') continue;
    const column = CATALOGUE_COLUMNS.find(column => column.id === entry.id);
    if (!column || columns.some(kept => kept.id === column.id)) continue;
    columns.push({ id: column.id, visible: column.id === 'name' ? true : entry.visible });
  }
  return placeMissing(columns, CATALOGUE_COLUMNS.map(({ id, visible }) => ({ id, visible })));
}

export function normalizeCatalogueTileFields(raw: unknown): CatalogueTileFields {
  return Object.fromEntries(CATALOGUE_TILE_FIELDS.map(({ id, visible }) => {
    const value = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>)[id] : undefined;
    return [id, typeof value === 'boolean' ? value : visible];
  })) as CatalogueTileFields;
}

export function loadCatalogueView(storage?: Storage): AppCatalogueViewState {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(CATALOGUE_VIEW_KEY);
    if (raw === null) return CATALOGUE_VIEW_DEFAULTS;
    const parsed = JSON.parse(raw);
    return {
      ...normalizeCatalogueViewState(parsed, CATALOGUE_VIEW_DEFAULTS),
      columns: normalizeCatalogueColumns(typeof parsed === 'object' && parsed !== null ? parsed.columns : undefined),
      tileFields: normalizeCatalogueTileFields(typeof parsed === 'object' && parsed !== null ? parsed.tileFields : undefined),
      position: normalizePanelPosition(typeof parsed === 'object' && parsed !== null ? parsed.position : undefined),
      width: normalizeProductsWidth(typeof parsed === 'object' && parsed !== null ? parsed.width : undefined),
      showOutOfStock: typeof parsed === 'object' && parsed !== null && parsed.showOutOfStock === true,
      browseBy: readBrowseBy(typeof parsed === 'object' && parsed !== null ? parsed.browseBy : undefined),
      variationsStyle: readVariationsStyle(typeof parsed === 'object' && parsed !== null ? parsed.variationsStyle : undefined),
    };
  } catch { return CATALOGUE_VIEW_DEFAULTS; }
}

export function saveCatalogueView(state: AppCatalogueViewState, storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).setItem(CATALOGUE_VIEW_KEY, JSON.stringify(state));
  } catch {}
}

// Like v2's shared pos-products doc, keep the till (which stays mounted) in sync with other screens.
let cache: { storage: unknown; raw: string | null; state: AppCatalogueViewState } | null = null;
const listeners = new Set<() => void>();
function currentStorage(): unknown { try { return globalThis.localStorage; } catch { return undefined; } }
function readRaw(): string | null {
  try { return globalThis.localStorage.getItem(CATALOGUE_VIEW_KEY); } catch { return null; }
}
function getSnapshot(): AppCatalogueViewState {
  const storage = currentStorage();
  const raw = readRaw();
  if (!cache || cache.storage !== storage || cache.raw !== raw) cache = { storage, raw, state: loadCatalogueView() };
  return cache.state;
}
function update(next: AppCatalogueViewState): void {
  saveCatalogueView(next);
  cache = { storage: currentStorage(), raw: readRaw(), state: next };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useCatalogueView(): [AppCatalogueViewState, (next: AppCatalogueViewState) => void] {
  return [useSyncExternalStore(subscribe, getSnapshot, getSnapshot), update];
}
