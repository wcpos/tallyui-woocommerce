// An area's column switches (v2's DisplayOptions, WCPOS monorepo `screens/main/components/display-options.tsx`):
// which of the area's columns show, kept per area in localStorage as `{ id, visible }` rows, like the catalogue's
// columns in `catalogue/catalogue-view-state.ts`. The rows are in the order the cashier chose.
import { useCallback, useState } from 'react';

/** v2's DisplayOptions ids: the areas whose bar carries the settings icon. */
export type AreaId = 'orders' | 'customers' | 'products' | 'coupons';
/** One of a column's display lines (v2's `display` keys, `initial-settings.json`), e.g. the Product column's SKU. */
export interface AreaDisplaySetting { id: string; visible: boolean }
export interface AreaColumnSetting<Id extends string = string> { id: Id; visible: boolean; display?: AreaDisplaySetting[] }
/** One column of an area, its v2 label and its v2 default (`initial-settings.json`'s `show`), and its display lines. */
export interface AreaColumn<Id extends string = string> extends AreaColumnSetting<Id> {
  label: string;
  display?: (AreaDisplaySetting & { label: string })[];
}

export function areaColumnsKey(area: AreaId): string {
  return `tallywoo.${area}_columns.v1`;
}

/** Columns as stored rows: `{ id, visible }`, plus `display` rows only for a column that has them, so a label never
 *  reaches storage and an area without display lines stores what it always has. */
export function areaColumnRows<Id extends string>(columns: readonly AreaColumnSetting<Id>[]): AreaColumnSetting<Id>[] {
  return columns.map(({ id, visible, display }) => display
    ? { id, visible, display: display.map(line => ({ id: line.id, visible: line.visible })) } : { id, visible });
}

/** The stored row with `id` in `rows`, when `rows` is an array and holds one. */
const storedRow = (rows: unknown, id: string): { visible?: unknown; display?: unknown } | undefined => Array.isArray(rows)
  ? rows.find(item => typeof item === 'object' && item !== null && (item as { id?: unknown }).id === id) : undefined;
const storedVisible = (row: { visible?: unknown } | undefined, fallback: boolean): boolean =>
  typeof row?.visible === 'boolean' ? row.visible : fallback;

/** A copy with the item at `at` and its neighbour swapped; unchanged when the move would leave the list. */
export function moveItem<T>(items: readonly T[], at: number, by: -1 | 1): T[] {
  if (!(at in items && at + by in items)) return [...items];
  return items.map((item, i) => i === at ? items[at + by] : i === at + by ? items[at] : item);
}

/** `rows` with each missing default put right after the one that precedes it in `defaults`, the first at the front. */
export function placeMissing<T extends { id: string }>(rows: readonly T[], defaults: readonly T[]): T[] {
  const placed = [...rows];
  defaults.forEach((row, i) => {
    if (!placed.some(({ id }) => id === row.id)) placed.splice(placed.findIndex(({ id }) => id === defaults[i - 1]?.id) + 1, 0, row);
  });
  return placed;
}

/** Reads stored rows against the area's defaults, in the stored order: an unknown or repeated id is dropped, a missing
 *  or malformed one takes its default, a missing one placed by `placeMissing`; display lines keep the defaults' order. */
export function normalizeAreaColumns<Id extends string>(raw: unknown, defaults: readonly AreaColumnSetting<Id>[]): AreaColumnSetting<Id>[] {
  if (!Array.isArray(raw)) return areaColumnRows(defaults);
  return placeMissing([...new Set(raw.map(item => item?.id))].flatMap(id => defaults.filter(column => column.id === id)), defaults).map(({ id, visible, display }) => {
    const entry = storedRow(raw, id);
    const row = { id, visible: storedVisible(entry, visible) };
    return !display ? row
      : { ...row, display: display.map(line => ({ id: line.id, visible: storedVisible(storedRow(entry?.display, line.id), line.visible) })) };
  });
}

/** Whether a column is shown with its display line `key` on (v2's name cell `show(key)`). */
export function areaDisplayShown(settings: readonly AreaColumnSetting[], columnId: string, key: string): boolean {
  const setting = settings.find(row => row.id === columnId);
  return setting?.visible === true && setting.display?.some(line => line.id === key && line.visible) === true;
}

/** The columns whose setting is visible, in the settings' order; a column with no setting is hidden. */
export function visibleAreaColumns<C extends { id: string }>(columns: readonly C[], settings: readonly AreaColumnSetting[]): C[] {
  return settings.flatMap(setting => setting.visible ? columns.filter(column => column.id === setting.id) : []);
}

export function loadAreaColumns<Id extends string>(area: AreaId, defaults: readonly AreaColumnSetting<Id>[], storage?: Storage): AreaColumnSetting<Id>[] {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(areaColumnsKey(area));
    if (raw === null) return areaColumnRows(defaults);
    return normalizeAreaColumns(JSON.parse(raw), defaults);
  } catch { return areaColumnRows(defaults); }
}

export function saveAreaColumns<Id extends string>(area: AreaId, columns: readonly AreaColumnSetting<Id>[], storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).setItem(areaColumnsKey(area), JSON.stringify(areaColumnRows(columns)));
  } catch {}
}

/** The area's column rows and their setter, which saves as it sets. */
export function useAreaColumns<Id extends string>(area: AreaId, defaults: readonly AreaColumnSetting<Id>[]):
  [AreaColumnSetting<Id>[], (next: readonly AreaColumnSetting<Id>[]) => void] {
  const [columns, setColumns] = useState(() => loadAreaColumns(area, defaults));
  const update = useCallback((next: readonly AreaColumnSetting<Id>[]) => {
    saveAreaColumns(area, next);
    setColumns(areaColumnRows(next));
  }, [area]);
  return [columns, update];
}
