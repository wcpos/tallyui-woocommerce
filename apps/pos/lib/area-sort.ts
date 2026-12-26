import type { AreaId } from './area-columns';
import type { TableSort } from './table-sort';

export function areaSortKey(area: AreaId): string {
  return `tallywoo.${area}_sort.v1`;
}

export function loadAreaSort<F extends string>(area: AreaId, fields: readonly F[], fallback: TableSort<F>, storage?: Storage): TableSort<F> {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(areaSortKey(area));
    if (raw === null) return fallback;
    const { field, direction } = JSON.parse(raw);
    return fields.includes(field) && (direction === 'asc' || direction === 'desc') ? { field, direction } : fallback;
  } catch { return fallback; }
}

export function saveAreaSort(area: AreaId, sort: TableSort<string> | null, storage?: Storage): void {
  try {
    const target = storage ?? globalThis.localStorage;
    const key = areaSortKey(area);
    if (sort === null) target.removeItem(key);
    else target.setItem(key, JSON.stringify({ field: sort.field, direction: sort.direction }));
  } catch {}
}
