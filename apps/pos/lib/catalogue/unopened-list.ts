import { deepEqual, getAllCollectionDocuments, getRxReplicationMetaInstanceSchema, hasEncryption, prepareQuery, removeCollectionStorages,
  writeSingle, type RxDatabase, type RxJsonSchema } from 'rxdb';

/** A row as it is stored, whatever version wrote it: only the id is sure to be there. */
export type StoredRow = { id: string } & Record<string, unknown>;

// A storage worker that hangs never answers. Reading even a long list takes far less.
export const READ_LIMIT_MS = 20_000;

/** Every stored row of a list that is not open, by id. Rejects when any version cannot be read: a part never passes for the list. */
export async function readUnopened(db: RxDatabase, name: string): Promise<StoredRow[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The stored rows of ${name} were not read in time`)), READ_LIMIT_MS);
  });
  // A read that goes on after the limit still closes what it opens.
  try { return await Promise.race([readVersions(db, name), late]); } finally { clearTimeout(timer); }
}

const storedVersions = async (db: RxDatabase, name: string) => (await getAllCollectionDocuments(db.internalStore))
  .filter(({ data }) => data.name === name).sort((a, b) => a.data.version - b.data.version);

const openStorage = (db: RxDatabase, collectionName: string, schema: RxJsonSchema<any>) => db.storage.createStorageInstance<any>({
  collectionName, databaseInstanceToken: db.token, databaseName: db.name, multiInstance: db.multiInstance, options: {}, schema,
  password: db.password, devMode: false });

async function readVersions(db: RxDatabase, name: string): Promise<StoredRow[]> {
  // A stopped upgrade can leave a row in two versions: the newest one's wins, as in the upgrade itself.
  const rows = new Map<string, StoredRow>();
  for (const { data: { schema } } of await storedVersions(db, name)) {
    const storage = await openStorage(db, name, schema);
    try {
      const { documents } = await storage.query(prepareQuery<any>(schema,
        { selector: { _deleted: { $eq: false } }, sort: [{ id: 'asc' }], skip: 0 }));
      for (const { _rev, _meta, _attachments, _deleted, ...row } of documents) rows.set(row.id, row);
    } finally {
      await storage.close();
    }
  }
  return [...rows.values()].sort((a, b) => a.id < b.id ? -1 : 1);
}

/** Deletes every version of a list that is not open, but only while it still holds exactly the rows that were shown. */
export async function emptyUnopened(db: RxDatabase, name: string, shown: StoredRow[]): Promise<boolean> {
  if (!deepEqual(await readUnopened(db, name), shown)) return false;
  // A stopped upgrade keeps copies of the rows in a storage of its own, which removeCollectionStorages does not know.
  for (const { data: { schema, version } } of await storedVersions(db, name)) {
    await (await openStorage(db, `rx-migration-state-meta-${name}-${version}`,
      getRxReplicationMetaInstanceSchema(schema, hasEncryption(schema)))).remove();
  }
  // removeCollectionStorages removes all versions at once, and after each of them the one store they share: with two it rejects.
  // So the older versions go first, one after the other, each as RxDB's own upgrade drops it.
  for (const meta of (await storedVersions(db, name)).slice(0, -1)) {
    await (await openStorage(db, name, meta.data.schema)).remove();
    await writeSingle(db.internalStore, { previous: meta, document: { ...meta, _deleted: true } }, 'empty-unopened-list');
  }
  await removeCollectionStorages(db.storage, db.internalStore, db.token, db.name, name, db.multiInstance, db.password, db.hashFunction);
  return true;
}
