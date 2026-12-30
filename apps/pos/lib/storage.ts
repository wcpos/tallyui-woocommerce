import { getRxStorageSQLiteWasm, type RxStorageSQLiteWasm } from '@tallyui/storage-sqlite/web';

// The build script builds the worker into public/ before the Expo export.
export const SQLITE_WORKER_URL = '/tallyui-sqlite-worker.js';

export function createStorage(): RxStorageSQLiteWasm {
  return getRxStorageSQLiteWasm({ workerInput: SQLITE_WORKER_URL });
}
