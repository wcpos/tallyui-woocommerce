import type { RxStorage } from 'rxdb';
import type { RxStorageSQLiteWasm } from '@tallyui/storage-sqlite/web';
import { createStorage } from './storage';
import { holdTill } from './till-hold';

// One SQLite worker per page, ADR-061.
let storage: RxStorageSQLiteWasm | undefined;
let closed = false;
let closing: Promise<void> | undefined;
// The close of every database that is open on the storage.
const openCloses = new Set<() => Promise<void>>();

export function appStorage(): RxStorage<any, any> {
  if (closed) throw new Error('The till was taken over in another tab. Reload this page.');
  return storage ??= holdingWrites(createStorage());
}

/** Another tab gets the till only between writes (v2 wrapped-error-handler-storage.ts). */
function holdingWrites(real: RxStorageSQLiteWasm): RxStorageSQLiteWasm {
  const create = real.createStorageInstance.bind(real) as RxStorageSQLiteWasm['createStorageInstance'];
  real.createStorageInstance = async params => {
    const instance = await create(params);
    const write = instance.bulkWrite.bind(instance);
    instance.bulkWrite = async (...args) => {
      const release = holdTill('write');
      try { return await write(...args); } finally { release(); }
    };
    return instance;
  };
  return real;
}

/** Registers an open database's close for the hand-over. The returned close runs the original at most once. */
export function trackOpen(close: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  const closeOnce = () => running ??= (async () => {
    try { await close(); } finally { openCloses.delete(closeOnce); }
  })();
  openCloses.add(closeOnce);
  return closeOnce;
}

/**
 * Closes every open database, then ends the storage worker, which frees the files for another tab. For good: a page
 * builds one storage in its life. A database still opening is not waited for past the deadline: ending the worker frees it.
 */
export function closeAppStorage(deadlineMs = 10_000): Promise<void> {
  closed = true;
  return closing ??= (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, deadlineMs); });
    await Promise.race([Promise.allSettled([...openCloses].map(close => close())), deadline]);
    clearTimeout(timer);
    storage?.terminate();
  })();
}
