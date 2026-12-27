const KEY = 'tallywoo.open_carts.v1';

export function loadOpenCartCounts(storage?: Storage): Record<string, number> {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(KEY);
    if (raw === null) return {};
    const counts = JSON.parse(raw);
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return {};
    return Object.fromEntries(Object.entries(counts).filter((entry): entry is [string, number] =>
      typeof entry[1] === 'number' && Number.isInteger(entry[1]) && entry[1] > 0));
  } catch { return {}; }
}

export function saveOpenCartCount(database: string, count: number, storage?: Storage): void {
  try {
    const target = storage ?? globalThis.localStorage;
    const counts = loadOpenCartCounts(target);
    if (count === 0) delete counts[database];
    else counts[database] = count;
    target.setItem(KEY, JSON.stringify(counts));
  } catch {}
}
