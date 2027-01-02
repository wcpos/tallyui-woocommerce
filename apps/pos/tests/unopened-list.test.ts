// Real storages after a real failed upgrade: a row that is not read, or deleted unseen, is lost.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, getAllCollectionDocuments, type RxDatabase, type RxStorageInstance } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { openList } from '../lib/catalogue/open-list';
import { emptyUnopened, READ_LIMIT_MS, readUnopened } from '../lib/catalogue/unopened-list';

addRxPlugin(RxDBMigrationSchemaPlugin);

interface Row { id: string; name: string; upgraded?: boolean }
const schema = (version: number) => ({
  version, primaryKey: 'id', type: 'object', required: ['id', 'name'],
  properties: { id: { type: 'string', maxLength: 40 }, name: { type: 'string' }, ...(version > 0 ? { upgraded: { type: 'boolean' } } : {}) },
});
const upgrade = (row: Row): Row => ({ ...row, upgraded: true });
const rowsOf = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `row-${String(i).padStart(4, '0')}`, name: `Sale ${i}` }));

let storage: ReturnType<typeof wrappedValidateAjvStorage>;
let name: string;
let db: RxDatabase;

const reopen = async () => { db = await createRxDatabase({ name, multiInstance: false, storage }); };
const open = (strategy: (row: Row) => Row = upgrade) => openList(db, 'list', { schema: schema(1), migrationStrategies: { 1: strategy } });
/** Stores the rows in the old version, then a later start whose upgrade fails on every row. */
async function unopened(rows: Row[]) {
  const { list } = await db.addCollections({ list: { schema: schema(0) } });
  await list.bulkInsert(rows);
  await db.close();
  await reopen();
  const opened = await open(() => { throw new Error('Bad row'); });
  expect(opened.collection).toBeUndefined();
  expect(opened.error).toBeDefined();
}
/** What a later start with a strategy that works opens. */
async function laterOpen() {
  await db.close();
  await reopen();
  const opened = await open();
  expect(opened.error).toBeUndefined();
  return (await opened.collection!.find({ sort: [{ id: 'asc' }] }).exec()).map(doc => doc.toJSON());
}
/** Writes one row straight into the storage of a version, as a stopped upgrade or another start leaves it. */
async function put(version: number, row: Row, deleted = false) {
  const { schema: full } = (await getAllCollectionDocuments(db.internalStore)).map(({ data }) => data)
    .find(data => data.name === 'list' && data.version === version)!;
  const instance = await db.storage.createStorageInstance<any>({ collectionName: 'list', databaseInstanceToken: db.token,
    databaseName: db.name, multiInstance: false, options: {}, schema: full, devMode: false });
  const [previous] = await instance.findDocumentsById([row.id], true);
  const { error } = await instance.bulkWrite([{ previous, document: {
    ...row, _deleted: deleted, _attachments: {}, _meta: { lwt: Date.now() }, _rev: `${previous ? 2 : 1}-test` } }], 'test');
  expect(error).toEqual([]);
  await instance.close();
}
/** Lets a test change each storage of the list as it is opened. */
function onOpened(change: (instance: RxStorageInstance<any, any, any>, version: number) => unknown) {
  const create = db.storage.createStorageInstance.bind(db.storage);
  return vi.spyOn(db.storage, 'createStorageInstance').mockImplementation(async params => {
    const instance: RxStorageInstance<any, any, any> = await create(params as never);
    if (params.collectionName === 'list') await change(instance, params.schema.version);
    return instance as never;
  });
}

beforeEach(async () => {
  storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  name = `unopened_list_${crypto.randomUUID()}`;
  await reopen();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.close();
});

test('U-1: every row of a list whose upgrade failed is read, and reading changes nothing', async () => {
  const rows = rowsOf(3);
  await unopened(rows);
  expect(await readUnopened(db, 'list')).toEqual(rows);
  expect(await laterOpen()).toEqual(rows.map(upgrade));
});

test('U-2: a row in both versions comes once, as the newer has it; the others all come', async () => {
  const [both, old, fresh] = rowsOf(3);
  await unopened([both, old]);
  await put(1, { ...both, name: 'Newer' });
  await put(1, upgrade(fresh));
  expect(await readUnopened(db, 'list')).toEqual([{ ...both, name: 'Newer' }, old, upgrade(fresh)]);
});

test.each(['opened', 'queried'])('U-3: one version that cannot be %s fails the whole read, and every storage is closed', async what => {
  await unopened(rowsOf(2));
  const closed: number[] = [], opened: number[] = [];
  onOpened((instance, version) => {
    if (version === 1 && what === 'opened') throw new Error('Cannot open');
    opened.push(version);
    if (version === 1) instance.query = async () => { throw new Error('Cannot query'); };
    const close = instance.close.bind(instance);
    instance.close = async () => { closed.push(version); await close(); };
  });
  await expect(readUnopened(db, 'list')).rejects.toThrow(what === 'opened' ? 'Cannot open' : 'Cannot query');
  expect(opened).toEqual(what === 'opened' ? [0] : [0, 1]);
  expect(closed).toEqual(opened);
});

test('U-4: a storage that never answers fails the read after 20 s, and one that opens late is still closed', async () => {
  await unopened(rowsOf(1));
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  const closed: number[] = [];
  onOpened(async (instance, version) => {
    const close = instance.close.bind(instance);
    instance.close = async () => { closed.push(version); await close(); };
    await held;
  });
  vi.useFakeTimers();
  const failed = vi.fn();
  const reading = readUnopened(db, 'list').catch(failed);
  await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
  expect([READ_LIMIT_MS, failed.mock.calls.length]).toEqual([20_000, 0]);
  await vi.advanceTimersByTimeAsync(1);
  await reading;
  expect(failed.mock.calls[0][0].message).toContain('not read in time');
  expect(closed).toEqual([]);
  vi.useRealTimers();
  answer();
  await vi.waitFor(() => expect(closed).toEqual([0, 1]));
});

test('U-5: the shown rows are deleted in every version; the list then opens empty and another list keeps its rows', async () => {
  const other = { other: { schema: schema(0) } };
  await (await db.addCollections(other)).other.bulkInsert(rowsOf(2));
  await unopened(rowsOf(3));
  await put(1, upgrade({ id: 'row-9', name: 'Copied' }));
  const shown = await readUnopened(db, 'list');
  expect(shown).toHaveLength(4);
  expect(await emptyUnopened(db, 'list', shown)).toBe(true);
  expect(await readUnopened(db, 'list')).toEqual([]);
  expect(await laterOpen()).toEqual([]);
  expect((await (await db.addCollections(other)).other.find().exec()).map(doc => doc.toJSON())).toEqual(rowsOf(2));
});

test.each<[string, () => Promise<void>, string[]]>([
  ['changed', () => put(0, { id: 'row-0001', name: 'Changed' }), ['Sale 0', 'Changed', 'Sale 2']],
  ['added', () => put(0, { id: 'row-0003', name: 'Added' }), ['Sale 0', 'Sale 1', 'Sale 2', 'Added']],
  ['removed', () => put(0, { id: 'row-0001', name: 'Sale 1' }, true), ['Sale 0', 'Sale 2']],
])('U-6: a row %s since the rows were shown: nothing is deleted', async (_what, change, names) => {
  await unopened(rowsOf(3));
  const shown = await readUnopened(db, 'list');
  await change();
  expect(await emptyUnopened(db, 'list', shown)).toBe(false);
  expect((await readUnopened(db, 'list')).map(row => row.name)).toEqual(names);
});

test('U-7: when one version cannot be removed the call fails, and what is left can still be read', async () => {
  const rows = rowsOf(2);
  await unopened(rows);
  await put(1, { id: 'row-9', name: 'Copied' });
  const shown = await readUnopened(db, 'list');
  const spy = onOpened((instance, version) => {
    if (version === 0) instance.remove = async () => { throw new Error('Drop failed'); };
  });
  await expect(emptyUnopened(db, 'list', shown)).rejects.toThrow('Drop failed');
  spy.mockRestore();
  expect(await readUnopened(db, 'list')).toEqual(rows);
});

test('U-8: a long list is read whole', async () => {
  await unopened(rowsOf(450));
  expect(await readUnopened(db, 'list')).toEqual(rowsOf(450));
});
