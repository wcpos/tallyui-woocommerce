import { getRxReplicationMetaInstanceSchema, getSingleDocument, hasEncryption, overwritable, type RxCollection, type RxCollectionCreator,
  type RxDatabase } from 'rxdb';
import type { RxMigrationStatusDocument } from 'rxdb/plugins/migration-schema';
import { withoutWriteParameters } from '../logs/log-store';

export type Opened<T> = { collection: T; error?: undefined } | { collection?: undefined; error: string };

// RxDB sets the private `closePromise` as close() begins, `closed` only once every store is closed.
const closing = (db: RxDatabase) => db.closed || !!(db as unknown as { closePromise: unknown }).closePromise;

/** Runs `open` up to twice. A list that fails both times is left as it is stored; a database that closes meanwhile is no answer about the list. */
export async function openTwice<T>(db: RxDatabase, open: () => Promise<T>): Promise<Opened<T>> {
  let error: unknown;
  for (let tries = 0; tries < 2; tries++) {
    try {
      return { collection: await open() };
    } catch (cause) {
      if (closing(db)) throw cause;
      error = cause;
    }
  }
  return { error: withoutWriteParameters(error instanceof Error ? error.message : String(error)) };
}

/** Opens one local list with its upgrade. Resolves the reason when it could not be opened; its stored rows are then untouched. */
export const openList = <C extends RxCollection<any>>(db: RxDatabase, name: string, creator: RxCollectionCreator) =>
  openTwice(db, () => openOnce(db, name, creator) as Promise<C>);

async function openOnce(db: RxDatabase, name: string, creator: RxCollectionCreator): Promise<RxCollection> {
  // Automatic migration can reject on an earlier run's ERROR before this run finishes.
  const { [name]: collection } = await db.addCollections({ [name]: { ...creator, autoMigrate: false } });
  try {
    const state = collection.getMigrationState();
    const needed = await state.mustMigrate;
    if (needed) {
      await state.updateStatus(status => {
        delete status.error;
        status.status = 'RUNNING';
        status.count = { total: 0, handled: 0, percent: 0 };
        return status;
      });
      // A failed run leaves a checkpoint that can be past a row it never copied; the next run would skip that row and then
      // delete the old list with it. So every run starts from the first row (rows already copied are found equal and skipped).
      // This store holds checkpoints only. Nothing else in this file may be removed: every other store here can hold rows.
      const old = (await state.oldCollectionMeta)!.data.schema;
      const checkpoint = await db.storage.createStorageInstance({ databaseName: db.name,
        collectionName: `rx-migration-state-meta-${name}-${old.version}`, databaseInstanceToken: db.token, multiInstance: db.multiInstance,
        options: {}, password: db.password, schema: getRxReplicationMetaInstanceSchema(old, hasEncryption(old)),
        devMode: overwritable.isDevMode() });
      await checkpoint.remove();
    }
    // A migration that is cancelled by the database's close never settles.
    await Promise.race([state.startMigration(), new Promise((_, reject) => {
      db.onClose.push(async () => reject(new Error(`The database closed while ${name} was opened`)));
    })]);
    if (needed) {
      // The stored status, not the status stream: its change events can be late.
      const status = (await getSingleDocument<RxMigrationStatusDocument>(db.internalStore, state.statusDocId))?.data;
      if (status?.status !== 'DONE') throw new Error(status?.error?.message ?? 'The upgrade did not finish');
    }
    return collection;
  } catch (error) {
    await collection.close();
    throw error;
  }
}
