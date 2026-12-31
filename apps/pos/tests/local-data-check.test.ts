import { afterEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { openSession, type PosOrder } from '@tallyui/pos';
import { CASHIERS_KEY, SESSION_KEY, type Session } from '../lib/auth/session';
import { checkLocalData, openOrdersForCheck, type OpenedOrders } from '../lib/local-data-check';
import { openOrderStore, ordersDatabaseName } from '../lib/sale/order-store';

const memory = getRxStorageMemory();
afterEach(() => vi.useRealTimers());

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
  };
}
// Memory databases outlive close() in this process, so every test gets its own store home.
function cashier(id: number, displayName: string, home = `https://${crypto.randomUUID()}.example/`): Session {
  return { site: { name: 'Corner Café', home, wpApiUrl: '', wcposApiUrl: '', authUrl: '' },
    tokens: { accessToken: 'secret-token', refreshToken: 'secret-refresh', expiresAt: 2000000000,
      user: { id, uuid: `cashier-${id}`, displayName } } };
}
function roster(active: Session, others: Session[]): Storage {
  const storage = memoryStorage();
  storage.setItem(SESSION_KEY, JSON.stringify(active));
  storage.setItem(CASHIERS_KEY, JSON.stringify({ [active.site.home]: others }));
  return storage;
}
function insertOrder(orders: RxCollection<PosOrder>, id: string, extra: Partial<PosOrder>) {
  return orders.insert({ id, createdAt: '2026-11-17T09:00:00.000Z', updatedAt: '2026-11-17T09:00:00.000Z',
    currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
    subtotalMinor: 100, discountMinor: 0, taxMinor: 0, totalMinor: 100,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
    syncStatus: 'pending', ...extra });
}
async function seed(session: Session, fill: (store: Awaited<ReturnType<typeof openOrderStore>>) => Promise<unknown>) {
  const store = await openOrderStore(ordersDatabaseName(session), memory);
  try { await fill(store); } finally { await store.close(); }
}
function spyOpen() {
  const opened: OpenedOrders[] = [];
  const open = vi.fn(async (name: string) => {
    const handle = await openOrdersForCheck(name, memory);
    opened.push(handle);
    return handle;
  });
  return { open, opened };
}

test('unsent sales under an inactive cashier are counted, and the active database is not opened again', async () => {
  const a = cashier(1, 'Ann');
  const b = cashier(2, 'Ben', a.site.home);
  await seed(b, async ({ orders }) => {
    await insertOrder(orders, 'p1', { syncStatus: 'pending' });
    await insertOrder(orders, 'p2', { syncStatus: 'pending' });
    await insertOrder(orders, 'r1', { syncStatus: 'rejected' });
    await insertOrder(orders, 'done', { syncStatus: 'applied' });
  });
  const active = await openOrderStore(ordersDatabaseName(a), memory);
  try {
    await insertOrder(active.orders, 'mine', { syncStatus: 'applied' });
    const { open, opened } = spyOpen();
    expect(await checkLocalData({ active: active.orders.database, storage: roster(a, [a, b]), open }))
      .toEqual({ unsent: 3, localOnly: 0, unchecked: [] });
    expect(open.mock.calls).toEqual([[ordersDatabaseName(b)]]);
    expect(open).not.toHaveBeenCalledWith(ordersDatabaseName(a));
    expect(opened.map(handle => handle.db.closed)).toEqual([true]);
    expect(active.orders.database.closed).toBe(false);
  } finally {
    await active.close();
  }
});

test('with no active database, the active cashier is opened like the others', async () => {
  const a = cashier(1, 'Ann');
  await seed(a, ({ orders }) => insertOrder(orders, 'p1', { syncStatus: 'pending' }));
  const { open, opened } = spyOpen();
  expect(await checkLocalData({ active: null, storage: roster(a, []), open })).toEqual({ unsent: 1, localOnly: 0, unchecked: [] });
  expect(open.mock.calls).toEqual([[ordersDatabaseName(a)]]);
  expect(opened.every(handle => handle.db.closed)).toBe(true);
});

test('a fresh register document alone stays out of localOnly; opened sessions, cash movements and closures count', async () => {
  const a = cashier(1, 'Ann');
  const b = cashier(2, 'Ben', a.site.home);
  await seed(a, async () => {});
  expect(await checkLocalData({ active: null, storage: roster(a, []), open: spyOpen().open }))
    .toEqual({ unsent: 0, localOnly: 0, unchecked: [] });
  await seed(b, async store => {
    const db = store.orders.database;
    const session = await openSession(db.register_sessions, { registerId: 'register-1', expectedFloatMinor: null,
      countedFloatMinor: 0, openedBy: '2', businessDay: { year: 2026, month: 11, day: 17 },
      storeKey: ordersDatabaseName(b) });
    await db.cash_movements.insert({ id: 'm1', session_id: session.id, type: 'paid_in', amountMinor: 500,
      reason: 'Float', created_at_gmt: '2026-11-17T09:00:00.000Z' });
    await db.closures.insert({ id: 'c1', session_id: session.id, register_id: 'register-1', number: 1 });
  });
  const { open, opened } = spyOpen();
  expect(await checkLocalData({ active: null, storage: roster(a, [b]), open })).toEqual({ unsent: 0, localOnly: 3, unchecked: [] });
  expect(opened.map(handle => handle.db.closed)).toEqual([true, true]);
});

test('a database that will not open is named by store and cashier, and the others are still counted', async () => {
  const a = cashier(1, 'Ann');
  const b = cashier(2, 'Ben', a.site.home);
  const c = cashier(3, '', a.site.home);
  await seed(a, ({ orders }) => insertOrder(orders, 'p1', { syncStatus: 'pending' }));
  await seed(c, ({ orders }) => insertOrder(orders, 'p2', { syncStatus: 'rejected' }));
  const { open: real, opened } = spyOpen();
  const open = vi.fn((name: string) => name === ordersDatabaseName(b) ? Promise.reject(new Error('locked')) : real(name));
  const check = await checkLocalData({ active: null, storage: roster(a, [b, c]), open });
  expect(check).toEqual({ unsent: 2, localOnly: 0, unchecked: ['Corner Café · Ben'] });
  expect(JSON.stringify(check)).not.toContain('secret');
  expect(open).toHaveBeenCalledTimes(3);
  expect(opened).toHaveLength(2);
  expect(opened.every(handle => handle.db.closed)).toBe(true);
});

test('a database whose count fails is closed and named', async () => {
  const a = cashier(1, 'Ann');
  await seed(a, async () => {});
  const { open: real, opened } = spyOpen();
  const open = vi.fn(async (name: string) => {
    const handle = await real(name);
    vi.spyOn(handle.db.collections.closures, 'find').mockImplementation(() => { throw new Error('broken'); });
    return handle;
  });
  expect(await checkLocalData({ active: null, storage: roster(a, []), open }))
    .toEqual({ unsent: 0, localOnly: 0, unchecked: ['Corner Café · Ann'] });
  expect(opened.map(handle => handle.db.closed)).toEqual([true]);
});

test('a register session row with no opened_at_gmt stays out of localOnly; once one is opened it counts', async () => {
  const a = cashier(1, 'Ann');
  const row = (id: string, opened_at_gmt: string) => ({ id, register_id: 'register-1', status: 'open', opened_at_gmt, counted_float_minor: 0 });
  await seed(a, ({ orders }) => orders.database.register_sessions.insert(row('s1', '')));
  expect(await checkLocalData({ active: null, storage: roster(a, []), open: spyOpen().open }))
    .toEqual({ unsent: 0, localOnly: 0, unchecked: [] });
  await seed(a, ({ orders }) => orders.database.register_sessions.insert(row('s2', '2026-11-17T09:00:00.000Z')));
  expect(await checkLocalData({ active: null, storage: roster(a, []), open: spyOpen().open }))
    .toEqual({ unsent: 0, localOnly: 1, unchecked: [] });
});

const macrotask = () => new Promise(resolve => setTimeout(resolve, 0));
type Store = Awaited<ReturnType<typeof openOrderStore>>;
/** The store's database closes only once the returned function has been called. */
function holdClose({ orders: { database } }: Store) {
  let letGo!: () => void;
  const held = new Promise<void>(resolve => { letGo = resolve; });
  const close = database.close.bind(database);
  vi.spyOn(database, 'close').mockImplementation(async () => { await held; return close(); });
  return letGo;
}
/** Ann's order store stays open and her database is checked, with the clock for the wait held. */
async function checkWhileOpen() {
  const a = cashier(1, 'Ann');
  const store = await openOrderStore(ordersDatabaseName(a), memory);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const done = vi.fn();
  const check = checkLocalData({ active: null, storage: roster(a, []), open: spyOpen().open }).finally(done);
  return { a, store, check, done };
}

test('L-1 (#779): an order store that opens while the check has its database open waits until the check has closed it', async () => {
  const name = ordersDatabaseName(cashier(1, 'Ann'));
  const checked = await openOrdersForCheck(name, memory);
  const settled = vi.fn();
  const opening = openOrderStore(name, memory).finally(settled);
  opening.catch(() => {});
  await macrotask();
  expect(settled).not.toHaveBeenCalled();
  await checked.close();
  const store = await opening;
  expect(checked.db.closed).toBe(true);
  expect(store.orders.database.closed).toBe(false);
  await store.close();
});

test('L-2 (#779): the check waits for an order store that is closing, then counts it', async () => {
  const a = cashier(1, 'Ann');
  const store = await openOrderStore(ordersDatabaseName(a), memory);
  await insertOrder(store.orders, 'p1', { syncStatus: 'pending' });
  const letGo = holdClose(store);
  const closing = store.close();
  const check = checkLocalData({ active: null, storage: roster(a, []), open: spyOpen().open });
  await macrotask();
  letGo();
  await closing;
  expect(await check).toEqual({ unsent: 1, localOnly: 0, unchecked: [] });
});

test('L-3 (#779): the check of a database that stays open gives up after 5 seconds and names it as not checked', async () => {
  const { store, check, done } = await checkWhileOpen();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await check).toEqual({ unsent: 0, localOnly: 0, unchecked: ['Corner Café · Ann'] });
  vi.useRealTimers();
  await store.close();
});

test('G-2 (#779): after a check that gave up, RxDB still refuses a second database of that name', async () => {
  const { a, store, check } = await checkWhileOpen();
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await check).unchecked).toEqual(['Corner Café · Ann']);
  vi.useRealTimers();
  const second = createRxDatabase({ name: ordersDatabaseName(a), storage: memory, multiInstance: false });
  // One that does open is closed first, so nothing leaks into the next test.
  await second.then(db => db.close(), () => {});
  await expect(second).rejects.toMatchObject({ code: 'DB8' });
  await store.close();
});

test('L-4 (#779): after a check that gave up, the order store still opens only once its own slow close has ended', async () => {
  const { a, store, check } = await checkWhileOpen();
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await check).unchecked).toEqual(['Corner Café · Ann']);
  vi.useRealTimers();
  const letGo = holdClose(store);
  const closing = store.close();
  const settled = vi.fn();
  const opening = openOrderStore(ordersDatabaseName(a), memory).finally(settled);
  opening.catch(() => {});
  // Longer than an opening takes, which needs more than one task.
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(settled).not.toHaveBeenCalled();
  letGo();
  await closing;
  const again = await opening;
  expect(store.orders.database.closed).toBe(true);
  expect(again.orders.database.closed).toBe(false);
  await again.close();
});

test('the hand-over to another tab closes a database the check holds open', async () => {
  // The hand-over closes the storage for good, so this test has the modules to itself.
  vi.resetModules();
  const { closeAppStorage } = await import('../lib/app-storage');
  const check = await import('../lib/local-data-check');
  const { db, close } = await check.openOrdersForCheck(ordersDatabaseName(cashier(1, 'Ann')), memory);
  expect(db.closed).toBe(false);
  await closeAppStorage();
  expect(db.closed).toBe(true);
  await close();
});
