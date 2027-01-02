import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, getDefaultRevision, getDefaultRxDocumentMeta, getSingleDocument, RxCollectionBase, writeSingle,
  type RxDatabase, type RxJsonSchema } from 'rxdb';
import { RxDBMigrationSchemaPlugin, RxMigrationState, type RxMigrationStatusDocument } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { NEVER } from 'rxjs';
import { outboxLogger, taxLogger } from '@tallyui/pos';
import { attachLogStore, logRecordMigrationStrategies, logRecordSchema, openLogCollection, toLogRecord, withoutWriteParameters,
  type LogCollection, type LogRecord } from '../lib/logs/log-store';
import { setVerboseDiagnostics } from '../lib/logs/verbose';
import { memoryStorage } from './memory-storage';

addRxPlugin(RxDBMigrationSchemaPlugin);

let db: RxDatabase;
let collection: LogCollection;
let store: ReturnType<typeof attachLogStore>;

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  db = await createRxDatabase({ name: `logs_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  ({ logs: collection } = await db.addCollections<{ logs: LogCollection }>({
    logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies } }));
  store = attachLogStore(collection, { loggers: [taxLogger, outboxLogger] });
});

afterEach(async () => {
  await store.detach();
  await db.close();
  vi.unstubAllGlobals();
});

test('writes warn and error entries from the TallyUI loggers with code, duration and the error message', async () => {
  taxLogger.warn('Tax class missing', { taxClass: 'reduced' });
  outboxLogger.error('Order refused', { code: 'woocommerce_rest_invalid', durationMs: 1200, cause: new Error('boom') });
  await store.flush();
  const rows = await collection.find({ sort: [{ id: 'asc' }] }).exec();
  expect(rows).toHaveLength(2);
  expect(rows[0].toJSON()).toMatchObject({ scope: 'tax', level: 'warn', message: 'Tax class missing' });
  expect(rows[0].code).toBeUndefined();
  expect(rows[0].durationMs).toBeUndefined();
  expect(rows[1].toJSON()).toMatchObject({ scope: 'outbox', level: 'error', message: 'Order refused',
    code: 'woocommerce_rest_invalid', durationMs: 1200 });
  expect(rows[1].detail).toContain('"message":"boom"');
});

test('stores debug entries only while verbose diagnostics is on; info, warn and error always', async () => {
  taxLogger.debug('noise');
  taxLogger.info('i1');
  taxLogger.warn('w1');
  outboxLogger.error('e1');
  await store.flush();
  expect((await collection.find({ sort: [{ id: 'asc' }] }).exec()).map(row => row.message)).toEqual(['i1', 'w1', 'e1']);
  setVerboseDiagnostics(true);
  taxLogger.debug('verbose');
  taxLogger.info('i2');
  await store.flush();
  setVerboseDiagnostics(false);
  taxLogger.debug('noise again');
  await store.flush();
  const rows = (await collection.find({ sort: [{ id: 'asc' }] }).exec()).map(row => row.toJSON());
  expect(rows.map(row => row.message)).toEqual(['i1', 'w1', 'e1', 'verbose', 'i2']);
  expect(rows[3].level).toBe('debug');
});

test('keeps only the newest cap rows', async () => {
  await store.detach();
  store = attachLogStore(collection, { cap: 3, loggers: [taxLogger, outboxLogger] });
  for (let i = 1; i <= 5; i++) taxLogger.warn(`w${i}`);
  await store.flush();
  expect((await collection.find({ sort: [{ id: 'asc' }] }).exec()).map(row => row.message)).toEqual(['w3', 'w4', 'w5']);
});

test('a failed write warns on the console and the next entry is still stored', async () => {
  const failure = new Error('disk full');
  const insert = vi.spyOn(collection, 'insert').mockRejectedValueOnce(failure);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    taxLogger.warn('lost');
    taxLogger.warn('kept');
    await store.flush();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[tallywoo] could not store a log entry', failure);
    expect(insert).toHaveBeenCalledTimes(2);
    expect((await collection.find().exec()).map(row => row.message)).toEqual(['kept']);
  } finally {
    insert.mockRestore();
    warn.mockRestore();
  }
});

test('stops writing after detach', async () => {
  taxLogger.warn('before');
  await store.flush();
  await store.detach();
  taxLogger.warn('late');
  await new Promise(resolve => setTimeout(resolve, 20));
  expect((await collection.find().exec()).map(row => row.message)).toEqual(['before']);
});

test('stores unserializable data as a marker', async () => {
  const data: Record<string, unknown> = {};
  data.self = data;
  taxLogger.warn('circular', data);
  await store.flush();
  expect((await collection.find().exec())[0].detail).toBe('[unserializable]');
});

test('keeps RxDB write parameters out of the detail', () => {
  const error = Object.assign(new Error('\nDocument update conflict.\n' + '-'.repeat(20)
    + '\nParameters:\nwriteRow: {"billing":{"email":"jane@example.com"}}\n'), { code: 'CONFLICT' });
  const row = toLogRecord({ timestamp: 1, level: 'error', scope: 'outbox', message: 'Failed',
    data: { cause: error, error: String(error) } }, 'x');
  expect(row.detail).not.toContain('jane@example.com');
  expect(row.detail).not.toContain('Parameters:');
  expect(row.detail).toContain('Document update conflict.');
  expect(row.detail).toContain('CONFLICT');
});

test('withoutWriteParameters leaves ordinary text alone', () => {
  expect(withoutWriteParameters('Network request failed')).toBe('Network request failed');
});

const workerError = 'Save failed: could not requestRemote: ' + JSON.stringify({
  methodName: 'bulkWrite',
  params: [[{ document: { message: 'Jane Buyer', detail: '{"type":"register.opened"}', value: '-'.repeat(20) + '\n' } }]],
  error: { message: 'disk is full\n' + '-'.repeat(20) + '\nParameters:\nJane Buyer' },
}, null, 4);

test("L-13: a storage worker's error keeps its cause and loses the written rows", () => {
  expect(withoutWriteParameters(workerError)).toBe('Save failed: could not requestRemote: bulkWrite: disk is full');
});

test.each([workerError.slice(0, workerError.indexOf('"detail"')), workerError + ' at line 1'])(
  "L-14: a storage worker's error that is cut off keeps none of its rows", text => {
    expect(withoutWriteParameters(text)).toBe('Save failed: could not requestRemote');
  });

test('toLogRecord keeps the storage worker cause without the written rows', () => {
  const row = toLogRecord({ timestamp: 1, level: 'error', scope: 'outbox', message: 'Failed',
    data: { error: workerError } }, 'x');
  expect(row.detail).not.toContain('Jane Buyer');
  expect(row.detail).toContain('disk is full');
});

test('toLogRecord keeps an actor that names an id or a name, with only its string fields', () => {
  const entry = { timestamp: 1, level: 'info' as const, scope: 'register-facts', message: 'Drawer opened' };
  const extra = { email: 'jane@example.com' } as object;
  expect(toLogRecord({ ...entry, actor: { id: '7', role: 'cashier', ...extra } }, 'a').actor)
    .toEqual({ id: '7', role: 'cashier' });
  expect(toLogRecord({ ...entry, actor: { name: 'Jane' } }, 'b').actor).toEqual({ name: 'Jane' });
  expect(toLogRecord({ ...entry, actor: { id: '', name: '' } }, 'c')).not.toHaveProperty('actor');
  expect(toLogRecord(entry, 'd')).not.toHaveProperty('actor');
});

test('toLogRecord keeps a syncRecord with its reason cleaned of RxDB write parameters', () => {
  const reason = 'Document update conflict.\n' + '-'.repeat(20) + '\nParameters:\n{"billing":{"email":"jane@example.com"}}';
  const row = toLogRecord({ timestamp: 1, level: 'warn', scope: 'outbox', message: 'Order refused',
    syncRecord: { collection: 'pos_orders', recordId: 'o1', outcome: 'failed', code: 'refused', reason,
      ...({ extra: 'x' } as object) } }, 'x');
  expect(row.syncRecord).toEqual({ collection: 'pos_orders', recordId: 'o1', outcome: 'failed', code: 'refused',
    reason: 'Document update conflict.' });
  expect(toLogRecord({ timestamp: 1, level: 'info', scope: 'outbox', message: 'Sent',
    syncRecord: { collection: 'pos_orders', recordId: 'o1', outcome: 'ok' } }, 'y').syncRecord)
    .toEqual({ collection: 'pos_orders', recordId: 'o1', outcome: 'ok' });
});

test('three attempts 40 seconds apart keep the first row and extend the window from each repeat', async () => {
  const clock = vi.spyOn(Date, 'now');
  try {
    clock.mockReturnValueOnce(100_000);
    taxLogger.error('A');
    await store.flush();
    const first = (await collection.find().exec())[0].toJSON();
    expect(first.timestamp).toBe(100_000);
    expect(first).not.toHaveProperty('count');
    expect(first).not.toHaveProperty('lastSeen');
    clock.mockReturnValueOnce(140_000);
    taxLogger.error('A');
    clock.mockReturnValueOnce(180_000);
    taxLogger.error('A');
    await store.flush();
    expect((await collection.find().exec()).map(doc => doc.toJSON())).toEqual([{ ...first, count: 3, lastSeen: 180_000 }]);
  } finally { clock.mockRestore(); }
});

test.each([[0, 1], [60_000, 1], [60_001, 2], [-1000, 2]])('a gap of %i ms gives %i rows', async (gap, size) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(100_000).mockReturnValueOnce(100_000 + gap);
  try {
    taxLogger.warn('A');
    taxLogger.warn('A');
  } finally { clock.mockRestore(); }
  await store.flush();
  const rows = await collection.find().exec();
  expect(rows).toHaveLength(size);
  if (size === 1) expect(rows[0].toJSON()).toMatchObject({ count: 2, lastSeen: 100_000 + gap });
});

test.each(['level', 'scope', 'message', 'code', 'outcome', 'actor id', 'actor name', 'actor role', 'other data', 'record id'])(
  'a change to %s makes a separate row', async field => {
    const data = { code: 'refused', outcome: 'failed', other: 1 };
    const syncRecord = { collection: 'pos_orders', recordId: 'o1', outcome: 'failed' as const };
    const actor = { id: '7', name: 'Jane', role: 'cashier' };
    outboxLogger.error('A', data, { actor, syncRecord });
    const logger = field === 'scope' ? taxLogger : outboxLogger;
    logger[field === 'level' ? 'warn' : 'error'](field === 'message' ? 'B' : 'A', {
      code: field === 'code' ? 'invalid' : data.code, outcome: field === 'outcome' ? 'pending' : data.outcome,
      other: field === 'other data' ? 2 : data.other,
    }, { actor: { id: field === 'actor id' ? '8' : actor.id, name: field === 'actor name' ? 'Alex' : actor.name,
      role: field === 'actor role' ? 'manager' : actor.role },
      syncRecord: { ...syncRecord, recordId: field === 'record id' ? 'o2' : 'o1' } });
    await store.flush();
    expect(await collection.find().exec()).toHaveLength(2);
  });

test.each([
  ['outcome', { outcome: 'pending' }], ['reason', { reason: 'Retrying' }],
  ['code', { code: 'invalid' }], ['collection', { collection: 'customers' }],
] as const)('a change to syncRecord.%s makes a separate row', async (_, change) => {
  const syncRecord = { collection: 'pos_orders', recordId: 'o1', outcome: 'failed' as const, reason: 'Refused', code: 'refused' };
  outboxLogger.error('A', undefined, { syncRecord });
  outboxLogger.error('A', undefined, { syncRecord: { ...syncRecord, ...change } });
  await store.flush();
  expect((await collection.find().exec()).map(row => row.count)).toEqual([undefined, undefined]);
});

test.each([[1, 2], [15, 2], [16, 1]])('%i other identities between equal lines leave %i attempts on the first', async (n, count) => {
  taxLogger.warn('A');
  for (let i = 0; i < n; i++) taxLogger.warn(String(i));
  taxLogger.warn('A');
  await store.flush();
  const rows = await collection.find().exec();
  expect(rows).toHaveLength(n + (count === 2 ? 1 : 2));
  expect(rows.filter(row => row.message === 'A').map(row => row.count)).toEqual(count === 2 ? [2] : [undefined, undefined]);
});

test('a repeat moves its identity to the newest place in memory', async () => {
  taxLogger.warn('A');
  for (let i = 0; i < 15; i++) taxLogger.warn(String(i));
  taxLogger.warn('A');
  taxLogger.warn('new');
  taxLogger.warn('A');
  await store.flush();
  expect((await collection.find({ selector: { message: 'A' } }).exec()).map(row => row.count)).toEqual([3]);
});

test.each([
  ['pos_orders', 'o1', undefined, 3], ['pos_orders', 'o1', 42, 3],
  ['pos_orders', 'o2', undefined, 2], ['customers', 'o1', undefined, 2],
] as const)('sent for %s %s with duration %s leaves %i rows across two failures', async (name, recordId, durationMs, size) => {
  const failed = { syncRecord: { collection: 'pos_orders', recordId: 'o1', outcome: 'failed' as const } };
  outboxLogger.error('Failed', undefined, failed);
  outboxLogger.info('Sent', durationMs === undefined ? undefined : { durationMs },
    { syncRecord: { collection: name, recordId, outcome: 'ok' } });
  outboxLogger.error('Failed', undefined, failed);
  await store.flush();
  const rows = await collection.find().exec();
  expect(rows).toHaveLength(size);
  expect(rows.filter(row => row.message === 'Failed').map(row => row.count)).toEqual(size === 2 ? [2] : [undefined, undefined]);
});

test('identical timings stay separate and do not evict other identities', async () => {
  taxLogger.warn('A');
  for (let i = 0; i < 15; i++) taxLogger.warn(String(i));
  taxLogger.info('Timed', { durationMs: 0 });
  taxLogger.info('Timed', { durationMs: 0 });
  taxLogger.warn('A');
  await store.flush();
  const rows = await collection.find().exec();
  expect(rows.filter(row => row.message === 'Timed')).toHaveLength(2);
  expect(rows.filter(row => row.message === 'A').map(row => row.count)).toEqual([2]);
});

test('after removal the next line starts a new row and further repeats fold into it without a warning', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    taxLogger.warn('A');
    await store.flush();
    const [old] = await collection.find().exec();
    await old.remove();
    taxLogger.warn('A');
    await store.flush();
    const [fresh] = await collection.find().exec();
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.toJSON()).not.toHaveProperty('count');
    taxLogger.warn('A');
    await store.flush();
    expect((await collection.find().exec()).map(row => [row.id, row.count])).toEqual([[fresh.id, 2]]);
    expect(warn).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

test('a failed insert leaves the next equal line fresh', async () => {
  const insert = vi.spyOn(collection, 'insert').mockRejectedValueOnce(new Error('disk full'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    taxLogger.warn('A');
    taxLogger.warn('A');
    await store.flush();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(2);
    expect((await collection.find().exec()).map(row => [row.message, row.count])).toEqual([['A', undefined]]);
  } finally { insert.mockRestore(); warn.mockRestore(); }
});

test('only the first line checks for rows over the cap', async () => {
  const find = vi.spyOn(collection, 'find');
  try {
    taxLogger.warn('A');
    await store.flush();
    expect(find).toHaveBeenCalledTimes(1);
    taxLogger.warn('A');
    await store.flush();
    expect(find).toHaveBeenCalledTimes(1);
  } finally { find.mockRestore(); }
});

test('a repeat raises the first row’s count even when its cap cleanup failed', async () => {
  await store.detach();
  store = attachLogStore(collection, { cap: 0, loggers: [taxLogger] });
  const remove = vi.spyOn(collection, 'bulkRemove').mockRejectedValueOnce(new Error('cleanup failed'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    taxLogger.warn('A');
    await store.flush();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const [first] = await collection.find().exec();
    taxLogger.warn('A');
    await store.flush();
    expect((await collection.find().exec()).map(row => [row.id, row.count])).toEqual([[first.id, 2]]);
  } finally { remove.mockRestore(); warn.mockRestore(); }
});

test('a repeat keeps its original place under the cap, then starts fresh after eviction', async () => {
  await store.detach();
  store = attachLogStore(collection, { cap: 2, loggers: [taxLogger] });
  for (const message of ['A', 'B', 'A', 'C']) taxLogger.warn(message);
  await store.flush();
  expect((await collection.find({ sort: [{ id: 'asc' }] }).exec()).map(row => row.message)).toEqual(['B', 'C']);
  taxLogger.warn('A');
  await store.flush();
  expect((await collection.find({ sort: [{ id: 'asc' }] }).exec()).map(row => [row.message, row.count]))
    .toEqual([['C', undefined], ['A', undefined]]);
});

describe('openLogCollection', () => {
  const rows: LogRecord[] = [
    { id: 'a', timestamp: 1, level: 'info', scope: 'sync', message: 'First' },
    { id: 'b', timestamp: 2, level: 'warn', scope: 'tax', message: 'Second' },
  ];
  const fresh: LogRecord = { id: 'new', timestamp: 3, level: 'info', scope: 'sync', message: 'New' };
  const upgrade = logRecordMigrationStrategies[2];
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: '', multiInstance: false, storage };
  let database: RxDatabase;

  beforeEach(async () => {
    options.name = `logs_open_${crypto.randomUUID()}`;
    database = await createRxDatabase(options);
  });
  afterEach(async () => {
    logRecordMigrationStrategies[2] = upgrade;
    await database.close();
  });

  test('L-4: a new log accepts writes', async () => {
    const { logs, emptied } = await openLogCollection(database);
    expect(emptied).toBeUndefined();
    await logs.insert(fresh);
    expect((await logs.findOne(fresh.id).exec())?.toJSON()).toEqual(fresh);
  });

  test('L-17: a stored ERROR is ignored when no upgrade is needed any more', async () => {
    const { logs: current } = await openLogCollection(database);
    for (const row of rows) await current.insert(row);
    const { statusDocId: id, statusDocKey: key } = current.getMigrationState();
    await writeSingle<RxMigrationStatusDocument>(database.internalStore, { document: {
      id, key, context: 'rx-migration-status', _deleted: false, _meta: getDefaultRxDocumentMeta(), _rev: getDefaultRevision(), _attachments: {},
      data: { collectionName: 'logs', status: 'ERROR', error: { name: 'Error', message: 'Old failure' }, count: { total: 2, handled: 0, percent: 0 } },
    } }, 'test');
    await database.close();
    database = await createRxDatabase(options);
    const start = vi.spyOn(RxMigrationState.prototype, 'startMigration');
    try {
      const { logs, emptied } = await openLogCollection(database);
      expect((await getSingleDocument<RxMigrationStatusDocument>(database.internalStore, id))?.data.status).toBe('ERROR');
      expect(emptied).toBeUndefined();
      expect(start).toHaveBeenCalledTimes(1);
      expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
    } finally { start.mockRestore(); }
  });

  test('L-19: version 0 logs whose upgrade fails still open, and new rows survive reopening', async () => {
    const { actor, syncRecord, count, lastSeen, ...properties } = logRecordSchema.properties;
    const { logs: old } = await database.addCollections({ logs: { schema: { ...logRecordSchema, version: 0, properties } } });
    for (const row of rows) await old.insert(row);
    await database.close();
    database = await createRxDatabase(options);
    logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
    const { logs, emptied } = await openLogCollection(database);
    expect(emptied).toBe('Bad log row');
    expect(await logs.find().exec()).toEqual([]);
    await logs.insert(fresh);
    await database.close();
    logRecordMigrationStrategies[2] = upgrade;
    database = await createRxDatabase(options);
    const reopened = await openLogCollection(database);
    expect(reopened.emptied).toBeUndefined();
    expect((await reopened.logs.find().exec()).map(doc => doc.toJSON())).toEqual([fresh]);
  });

  describe('with version 1 logs', () => {
    beforeEach(async () => {
      const { count, lastSeen, ...properties } = logRecordSchema.properties;
      const { logs } = await database.addCollections({ logs: { schema: { ...logRecordSchema, version: 1, properties },
        migrationStrategies: { 1: (doc: any) => doc } } });
      for (const row of rows) await logs.insert(row);
      await database.close();
      database = await createRxDatabase(options);
    });

    test('L-1: upgrades both rows', async () => {
      const { logs, emptied } = await openLogCollection(database);
      expect(emptied).toBeUndefined();
      expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
    });

    test('L-2: a failed upgrade empties the log and only new rows survive reopening', async () => {
      logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
      const start = vi.spyOn(RxMigrationState.prototype, 'startMigration');
      try {
        const { logs, emptied } = await openLogCollection(database);
        expect(start).toHaveBeenCalledTimes(3);
        expect(emptied).toBe('Bad log row');
        expect(await logs.find().exec()).toEqual([]);
        await logs.insert(fresh);
      } finally { start.mockRestore(); }
      await database.close();
      logRecordMigrationStrategies[2] = upgrade;
      database = await createRxDatabase(options);
      const reopened = await openLogCollection(database);
      expect(reopened.emptied).toBeUndefined();
      expect((await reopened.logs.find().exec()).map(doc => doc.toJSON())).toEqual([fresh]);
    });

    test('L-11: rows that were all upgraded survive a failed clean-up of the old list', async () => {
      const create = database.storage.createStorageInstance.bind(database.storage);
      let remove: ReturnType<typeof vi.spyOn> | undefined;
      const instances = vi.spyOn(database.storage, 'createStorageInstance').mockImplementation(async params => {
        const instance = await create(params);
        if (!remove && params.collectionName === 'logs' && params.schema.version === 1) {
          remove = vi.spyOn(instance, 'remove').mockRejectedValueOnce(new Error('Drop failed'));
        }
        return instance;
      });
      let logs: LogCollection;
      try {
        const opened = await openLogCollection(database);
        logs = opened.logs;
        expect(remove).toHaveBeenCalledTimes(1);
        expect(opened.emptied).toBeUndefined();
        expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
      } finally { instances.mockRestore(); remove?.mockRestore(); }
      await logs.insert(fresh);
      await database.close();
      database = await createRxDatabase(options);
      const reopened = await openLogCollection(database);
      expect((await reopened.logs.find().exec()).map(doc => doc.toJSON())).toEqual([...rows, fresh]);
    });

    test('L-15: rows that were all upgraded survive a clean-up that fails twice', async () => {
      const create = database.storage.createStorageInstance.bind(database.storage);
      const removals: ReturnType<typeof vi.spyOn>[] = [];
      let rejections = 0;
      const instances = vi.spyOn(database.storage, 'createStorageInstance').mockImplementation(async params => {
        const instance = await create(params);
        if (params.collectionName === 'logs' && params.schema.version === 1) {
          const remove = instance.remove.bind(instance);
          removals.push(vi.spyOn(instance, 'remove').mockImplementationOnce(async () => {
            if (rejections >= 2) return remove();
            rejections++;
            throw new Error('Drop failed');
          }));
        }
        return instance;
      });
      try {
        const { logs, emptied } = await openLogCollection(database);
        expect(rejections).toBe(2);
        expect(emptied).toBe('Drop failed');
        expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
        await logs.insert(fresh);
        expect((await logs.findOne(fresh.id).exec())?.toJSON()).toEqual(fresh);
      } finally {
        instances.mockRestore();
        for (const removal of removals) removal.mockRestore();
      }
    });

    test('L-18: when the third try fails too, the reason is that of the second', async () => {
      const start = vi.spyOn(RxMigrationState.prototype, 'startMigration');
      logRecordMigrationStrategies[2] = () => { throw new Error(`Bad log row, try ${start.mock.calls.length}`); };
      const create = database.storage.createStorageInstance.bind(database.storage);
      const instances = vi.spyOn(database.storage, 'createStorageInstance').mockImplementation(async params => {
        const instance = await create(params);
        // Only the third try, which drops the rows, gets as far as the clean-up.
        if (params.collectionName === 'logs' && params.schema.version === 1) {
          vi.spyOn(instance, 'remove').mockRejectedValueOnce(new Error('Drop failed'));
        }
        return instance;
      });
      try {
        const { logs, emptied } = await openLogCollection(database);
        expect(start).toHaveBeenCalledTimes(3);
        const status = await getSingleDocument<RxMigrationStatusDocument>(database.internalStore, logs.getMigrationState().statusDocId);
        expect(status?.data).toMatchObject({ status: 'ERROR', error: { message: 'Drop failed' } });
        expect(emptied).toBe('Bad log row, try 2');
        await logs.insert(fresh);
        expect((await logs.findOne(fresh.id).exec())?.toJSON()).toEqual(fresh);
      } finally { instances.mockRestore(); start.mockRestore(); }
    });

    test('L-16: a failed upgrade that empties the log never removes a collection', async () => {
      logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
      const remove = vi.spyOn(RxCollectionBase.prototype, 'remove');
      try {
        const { logs, emptied } = await openLogCollection(database);
        expect(remove).not.toHaveBeenCalled();
        expect(emptied).toBe('Bad log row');
        expect(await logs.find().exec()).toEqual([]);
        await logs.insert(fresh);
        expect((await logs.findOne(fresh.id).exec())?.toJSON()).toEqual(fresh);
      } finally { remove.mockRestore(); }
    });

    test('L-12: a row that fails once is upgraded by the second try', async () => {
      logRecordMigrationStrategies[2] = vi.fn(upgrade).mockImplementationOnce(() => { throw new Error('Bad log row'); });
      const { logs, emptied } = await openLogCollection(database);
      expect(emptied).toBeUndefined();
      expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
    });

    test('L-3: an earlier ERROR does not empty a working upgrade or block writes', async () => {
      logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
      await expect(database.addCollections({
        logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies },
      })).rejects.toMatchObject({ code: 'DM4' });
      await database.close();
      logRecordMigrationStrategies[2] = upgrade;
      database = await createRxDatabase(options);
      const { logs, emptied } = await openLogCollection(database);
      expect(emptied).toBeUndefined();
      expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
      await logs.insert(fresh);
      expect((await logs.findOne(fresh.id).exec())?.toJSON()).toEqual(fresh);
    });

    test('L-5: a rejected startMigration leaves the stored rows intact', async () => {
      const error = new Error('Cannot start');
      const start = vi.spyOn(RxMigrationState.prototype, 'startMigration').mockRejectedValueOnce(error);
      try { await expect(openLogCollection(database)).rejects.toBe(error); }
      finally { start.mockRestore(); }
      await database.close();
      database = await createRxDatabase(options);
      const { logs } = await openLogCollection(database);
      expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
    });

    test('L-8: an upgrade that worked keeps its rows when the change events are late', async () => {
      logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
      await expect(database.addCollections({
        logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies },
      })).rejects.toMatchObject({ code: 'DM4' });
      await database.close();
      logRecordMigrationStrategies[2] = upgrade;
      database = await createRxDatabase(options);
      const changes = vi.spyOn(database.internalStore, 'changeStream').mockReturnValue(NEVER);
      try {
        const { logs, emptied } = await openLogCollection(database);
        expect(emptied).toBeUndefined();
        expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
      } finally { changes.mockRestore(); }
    });

    test('L-9: a failed upgrade is noticed when the change events are late', async () => {
      logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
      const changes = vi.spyOn(database.internalStore, 'changeStream').mockReturnValue(NEVER);
      try {
        const { logs, emptied } = await openLogCollection(database);
        expect(emptied).toBe('Bad log row');
        expect(await logs.find().exec()).toEqual([]);
      } finally { changes.mockRestore(); }
    });

    test('L-10: a status that cannot be read empties nothing', async () => {
      const error = new Error('Cannot read migration status');
      let finishedId: string | undefined;
      const migrate = RxMigrationState.prototype.startMigration;
      const start = vi.spyOn(RxMigrationState.prototype, 'startMigration').mockImplementationOnce(
        async function (this: RxMigrationState, batchSize) {
          await migrate.call(this, batchSize);
          finishedId = this.statusDocId;
        });
      const find = database.internalStore.findDocumentsById.bind(database.internalStore);
      const read = vi.spyOn(database.internalStore, 'findDocumentsById').mockImplementation(async (ids, deleted) => {
        if (finishedId && ids.includes(finishedId)) {
          finishedId = undefined;
          throw error;
        }
        return find(ids, deleted);
      });
      try { await expect(openLogCollection(database)).rejects.toBe(error); }
      finally { read.mockRestore(); start.mockRestore(); }
      await database.close();
      database = await createRxDatabase(options);
      const { logs } = await openLogCollection(database);
      expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual(rows);
    });
  });
});

test('a version 1 row opens unchanged in version 2', async () => {
  expect(logRecordSchema.version).toBe(2);
  const { count, lastSeen, ...properties } = logRecordSchema.properties;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: `logs_migration_${crypto.randomUUID()}`, multiInstance: false, storage };
  const old: LogRecord = { id: 'old', timestamp: 1, level: 'error', scope: 'outbox', message: 'Failed',
    actor: { id: '7' }, syncRecord: { collection: 'pos_orders', recordId: 'o1', outcome: 'failed' } };
  const oldDb = await createRxDatabase(options);
  try {
    const { logs } = await oldDb.addCollections({ logs: { schema: { ...logRecordSchema, version: 1, properties },
      migrationStrategies: { 1: (doc: any) => doc } } });
    await logs.insert(old);
  } finally { await oldDb.close(); }
  const newDb = await createRxDatabase(options);
  try {
    const { logs } = await newDb.addCollections<{ logs: LogCollection }>({
      logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies } });
    expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual([old]);
  } finally { await newDb.close(); }
});

test('a version 0 log row survives the move to version 1, which then stores actor and syncRecord', async () => {
  const v0Schema: RxJsonSchema<Omit<LogRecord, 'actor' | 'syncRecord' | 'count' | 'lastSeen'>> = {
    version: 0, primaryKey: 'id', type: 'object',
    properties: {
      id: { type: 'string', maxLength: 32 },
      timestamp: { type: 'integer', minimum: 0 },
      level: { type: 'string', enum: ['debug', 'info', 'warn', 'error'] },
      scope: { type: 'string' }, message: { type: 'string' },
      code: { type: 'string' }, outcome: { type: 'string' }, detail: { type: 'string' },
      durationMs: { type: 'number', minimum: 0 },
    },
    required: ['id', 'timestamp', 'level', 'scope', 'message'],
  };
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: `logs_migration_${crypto.randomUUID()}`, multiInstance: false, storage };
  const old: LogRecord = { id: 'old', timestamp: 1, level: 'error', scope: 'outbox', message: 'Refused',
    code: 'refused', durationMs: 12, detail: '{}' };
  const oldDb = await createRxDatabase(options);
  try {
    const { logs } = await oldDb.addCollections({ logs: { schema: v0Schema } });
    await logs.insert(old);
  } finally {
    await oldDb.close();
  }
  const newDb = await createRxDatabase(options);
  try {
    const { logs } = await newDb.addCollections<{ logs: LogCollection }>({
      logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies } });
    expect((await logs.find().exec()).map(doc => doc.toJSON())).toEqual([old]);
    const row: LogRecord = { id: 'new', timestamp: 2, level: 'info', scope: 'outbox', message: 'Sent',
      actor: { id: '7', name: 'Jane', role: 'cashier' },
      syncRecord: { collection: 'pos_orders', recordId: 'o1', outcome: 'pending', code: 'x', reason: 'Retrying' } };
    await logs.insert(row);
    expect((await logs.findOne('new').exec())?.toJSON()).toEqual(row);
  } finally {
    await newDb.close();
  }
});
