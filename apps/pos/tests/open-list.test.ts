// Real RxDB migrations: the point of every test is which rows are stored afterwards.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, getSingleDocument, type RxDatabase, type RxStorageInstance } from 'rxdb';
import { RxDBMigrationSchemaPlugin, type RxMigrationStatusDocument } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { openList } from '../lib/catalogue/open-list';

addRxPlugin(RxDBMigrationSchemaPlugin);

interface Row { id: string; name: string; upgraded?: boolean }
type Strategy = (row: Row) => Row | Promise<Row>;
const schema = (version: number) => ({
  version, primaryKey: 'id', type: 'object', required: ['id', 'name'],
  properties: { id: { type: 'string', maxLength: 40 }, name: { type: 'string' }, ...(version > 0 ? { upgraded: { type: 'boolean' } } : {}) },
});
const upgrade = (row: Row): Row => ({ ...row, upgraded: true });
const rowsOf = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `row-${String(i).padStart(4, '0')}`, name: `Sale ${i}` }));
const upgraded = (rows: Row[]) => rows.map(upgrade);

let storage: ReturnType<typeof wrappedValidateAjvStorage>;
let name: string;
let db: RxDatabase;

const reopen = async () => { db = await createRxDatabase({ name, multiInstance: false, storage }); };
/** Stores the rows in the old version of the list, then opens the database again. */
async function stored(rows: Row[]) {
  const { list } = await db.addCollections({ list: { schema: schema(0) } });
  await list.bulkInsert(rows);
  await db.close();
  await reopen();
}
const open = (strategy: Strategy = upgrade) => openList(db, 'list', { schema: schema(1), migrationStrategies: { 1: strategy } });
/** Every stored row, by id: one stored twice shows as one too many. */
async function read(opened: Awaited<ReturnType<typeof open>>) {
  expect(opened.error).toBeUndefined();
  return (await opened.collection!.find({ sort: [{ id: 'asc' }] }).exec()).map(doc => doc.toJSON());
}
/** A later session with a strategy that works. */
async function laterOpen() {
  await db.close();
  await reopen();
  return read(await open());
}
/** Makes the clean-up of the old list fail, each time it runs, until `mend`. */
function breakCleanUp(closeToo: boolean) {
  const create = db.storage.createStorageInstance.bind(db.storage);
  const failed = vi.fn();
  const spy = vi.spyOn(db.storage, 'createStorageInstance').mockImplementation(async params => {
    const instance: RxStorageInstance<any, any, any> = await create(params as never);
    if (params.collectionName === 'list' && params.schema.version === 0) {
      instance.remove = async () => { failed(); throw new Error('Drop failed'); };
      // After a failed run RxDB closes the old list: when that fails too, the run rejects instead of storing its ERROR.
      if (closeToo) {
        const close = instance.close.bind(instance);
        instance.close = async () => { await close(); throw new Error('Close failed'); };
      }
    }
    return instance as never;
  });
  return { failed, mend: () => spy.mockRestore() };
}

beforeEach(async () => {
  storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  name = `open_list_${crypto.randomUUID()}`;
  await reopen();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.close();
});

test('O-1: a list that needs no upgrade opens, takes writes and keeps its rows', async () => {
  const opened = await open();
  expect(await read(opened)).toEqual([]);
  await opened.collection!.insert({ id: 'new', name: 'New', upgraded: true });
  await db.close();
  await reopen();
  expect(await read(await open())).toEqual([{ id: 'new', name: 'New', upgraded: true }]);
});

test('O-2: a strategy that throws in the first try only loses no row and doubles none', async () => {
  const rows = rowsOf(5);
  await stored(rows);
  let throws = 1;
  const strategy = vi.fn<Strategy>(row => { if (row.id === rows[3].id && throws-- > 0) throw new Error('Bad row'); return upgrade(row); });
  const opened = await open(strategy);
  expect(await read(opened)).toEqual(upgraded(rows));
  expect(throws).toBeLessThan(0);
  await opened.collection!.insert({ id: 'z-new', name: 'New' });
  expect(await laterOpen()).toEqual([...upgraded(rows), { id: 'z-new', name: 'New' }]);
});

test('O-3: a strategy that throws in both tries gives the reason, and a later good open has every row once', async () => {
  const rows = rowsOf(5);
  await stored(rows);
  const tries = vi.fn();
  expect(await open(row => { if (row.id === rows[3].id) { tries(); throw new Error('Bad row'); } return upgrade(row); }))
    .toEqual({ error: expect.stringContaining('Bad row') });
  expect(tries).toHaveBeenCalledTimes(2);
  expect(db.collections.list).toBeUndefined();
  expect(await laterOpen()).toEqual(upgraded(rows));
});

// RxDB copies 200 rows a batch and keeps a checkpoint per batch; 950 rows put the bad one behind several of them.
test('O-4: a row of a later batch that throws in the first try only is not skipped by the second', async () => {
  const rows = rowsOf(950);
  await stored(rows);
  let throws = 1;
  expect(await read(await open(row => { if (row.id === rows[500].id && throws-- > 0) throw new Error('Bad row'); return upgrade(row); })))
    .toEqual(upgraded(rows));
  expect(throws).toBeLessThan(0);
}, 60_000);

test('O-4: a row of a later batch that throws in both tries is there after a later good open', async () => {
  const rows = rowsOf(950);
  await stored(rows);
  expect(await open(row => { if (row.id === rows[500].id) throw new Error('Bad row'); return upgrade(row); }))
    .toEqual({ error: expect.stringContaining('Bad row') });
  expect(await laterOpen()).toEqual(upgraded(rows));
}, 60_000);

test.each([
  ['rejects', true, 'Close failed'],
  ['ends as a stored ERROR', false, 'Drop failed'],
])('O-5: when only the clean-up of the old list fails and %s, a later good open has every row', async (_how, closeToo, reason) => {
  const rows = rowsOf(5);
  await stored(rows);
  const { failed, mend } = breakCleanUp(closeToo);
  expect(await open()).toEqual({ error: expect.stringContaining(reason) });
  expect(failed).toHaveBeenCalledTimes(2);
  mend();
  expect(await laterOpen()).toEqual(upgraded(rows));
});

test("O-6: an earlier session's stored ERROR does not fail the first try", async () => {
  const rows = rowsOf(5);
  await stored(rows);
  await expect(db.addCollections({ list: { schema: schema(1), migrationStrategies: { 1: () => { throw new Error('Bad row'); } } } }))
    .rejects.toMatchObject({ code: 'DM4' });
  await db.close();
  await reopen();
  const add = vi.spyOn(db, 'addCollections');
  expect(await read(await open())).toEqual(upgraded(rows));
  expect(add).toHaveBeenCalledTimes(1);
});

test("O-6: an upgrade that worked keeps nothing of an earlier session's error", async () => {
  await stored(rowsOf(5));
  await expect(db.addCollections({ list: { schema: schema(1), migrationStrategies: { 1: () => { throw new Error('Bad row'); } } } }))
    .rejects.toMatchObject({ code: 'DM4' });
  await db.close();
  await reopen();
  const status = async (id: string) => (await getSingleDocument<RxMigrationStatusDocument>(db.internalStore, id))!.data;
  const { statusDocId } = (await open()).collection!.getMigrationState();
  expect(await status(statusDocId)).toMatchObject({ status: 'DONE' });
  expect(await status(statusDocId)).not.toHaveProperty('error');
});

test('O-7: a database that closes during the try rejects, and the rows are there at the next open', async () => {
  const rows = rowsOf(5);
  await stored(rows);
  let closed: Promise<unknown> | undefined;
  // close() waits until the database is idle and then runs its handlers: every row waits for them, so the upgrade still runs.
  let handlersRan!: () => void;
  const closing = new Promise<void>(resolve => { handlersRan = resolve; });
  const strategy: Strategy = async row => {
    if (!closed) {
      db.onClose.push(async () => handlersRan());
      closed = db.close();
    }
    await closing;
    return upgrade(row);
  };
  const add = vi.spyOn(db, 'addCollections');
  await expect(open(strategy)).rejects.toThrow('The database closed while list was opened');
  expect(add).toHaveBeenCalledTimes(1);
  await closed;
  await reopen();
  expect(await read(await open())).toEqual(upgraded(rows));
});

test('O-8: the reason keeps nothing of a document the storage names in its error', async () => {
  const answer = JSON.stringify({ methodName: 'bulkWrite', params: [[{ document: { customer: { name: 'Jane Buyer' } } }]],
    error: { message: 'disk is full' } });
  vi.spyOn(db, 'addCollections').mockRejectedValue(new Error(`could not requestRemote: ${answer}`));
  expect(await open()).toEqual({ error: 'could not requestRemote: bulkWrite: disk is full' });
});
