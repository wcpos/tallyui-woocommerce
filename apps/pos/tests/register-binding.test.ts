import { expect, test } from 'vitest';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { advancePerpetual, mintClosureNumber, type Closure, type RegisterSession } from '@tallyui/pos';
import { chooseRegister, unfinishedOutside } from '../lib/register/register-binding';
import { openOrderStore } from '../lib/sale/order-store';

const front = { id: 'front', name: 'Front Counter' };
const back = { id: 'back', name: 'Back Counter' };
const own = { id: 'own', name: 'This till' };

test('rule 1: a register with an unfinished session keeps the till, or takes it back', () => {
  expect(chooseRegister({ bound: own, registers: [front], unfinished: own })).toBe('keep');
  expect(chooseRegister({ bound: front, registers: [front, back], unfinished: own })).toEqual({ bind: own });
  expect(chooseRegister({ bound: null, registers: [front, back], unfinished: own })).toEqual({ bind: own });
  expect(chooseRegister({ bound: front, registers: [], unfinished: own })).toEqual({ bind: own });
});

test('rule 2: an empty list keeps what is bound', () => {
  expect(chooseRegister({ bound: own, registers: [], unfinished: null })).toBe('keep');
  expect(chooseRegister({ bound: null, registers: [], unfinished: null })).toBe('keep');
});

test('rule 3: a bound register in the list stays, with the name the list gives it', () => {
  expect(chooseRegister({ bound: back, registers: [front, back], unfinished: null })).toBe('keep');
  expect(chooseRegister({ bound: { id: 'back', name: 'Old name' }, registers: [front, back], unfinished: null })).toEqual({ bind: back });
});

test('rule 4: the only register is bound without asking', () => {
  expect(chooseRegister({ bound: null, registers: [front], unfinished: null })).toEqual({ bind: front });
  expect(chooseRegister({ bound: own, registers: [front], unfinished: null })).toEqual({ bind: front });
});

test('a register in another currency is not bound for being the only one; one whose currency is unknown is', () => {
  expect(chooseRegister({ bound: null, registers: [{ ...back, currencyMismatch: 'other' }], unfinished: null })).toBe('choose');
  expect(chooseRegister({ bound: own, registers: [{ ...back, currencyMismatch: 'other' }], unfinished: null })).toBe('choose');
  expect(chooseRegister({ bound: null, registers: [{ ...front, currencyMismatch: 'unknown' }], unfinished: null })).toStrictEqual({ bind: front });
});

test('a till bound to a listed register in another currency keeps it, with the name the list gives it', () => {
  const registers = [front, { ...back, currencyMismatch: 'other' as const }];
  expect(chooseRegister({ bound: back, registers, unfinished: null })).toBe('keep');
  expect(chooseRegister({ bound: { id: 'back', name: 'Old name' }, registers, unfinished: null })).toStrictEqual({ bind: back });
});

test('rule 5: several registers and none of them bound asks the cashier', () => {
  expect(chooseRegister({ bound: null, registers: [front, back], unfinished: null })).toBe('choose');
  expect(chooseRegister({ bound: own, registers: [front, back], unfinished: null })).toBe('choose');
});

test('unfinishedOutside finds the newest unfinished session at a register the store does not list', async () => {
  const store = await openOrderStore(`tallywoo_orders_${crypto.randomUUID()}`, getRxStorageMemory());
  try {
    const { register_sessions: sessions, closures } = store.orders.database.collections;
    const find = (ids: string[] = [], boundId: string | null = null) => unfinishedOutside(sessions, closures, 'store', ids, boundId);
    const session = (id: string, register_id: string, status: RegisterSession['status'], hour: string) => sessions.insert({
      id, register_id, status, opened_at_gmt: `2026-12-01T${hour}:00:00Z`, counted_float_minor: 0,
    });
    expect(await find()).toBeNull();

    // Closed with its closure written: finished, however new it is.
    await session('done', 'r-done', 'closed', '20');
    const closure = {
      id: 'closure-1', session_id: 'done', register_id: 'r-done', number: 1,
      opened_at: '2026-12-01T20:00:00Z', closed_at: '2026-12-01T21:00:00Z',
      till_expected: {}, expected: {}, counted: {}, variance: {},
      period_sales_total_minor: 0, period_refunds_total_minor: 0, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0,
      unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test',
      breakdowns: {}, order_ids: [], movement_ids: [], print_count: 0,
    } as unknown as Closure;
    await closures.insert(closure);
    expect(await find()).toBeNull();

    // Its closure is written but still reserved: the close is finished once the reservation is applied.
    await mintClosureNumber(sessions, 'store', 'r-done', closure);
    expect(await find()).toBe('r-done');
    await advancePerpetual(sessions, 'store', 'r-done', { salesMinor: 0, refundsMinor: 0, closureId: 'closure-1' });
    expect(await find()).toBeNull();

    await session('half-closed', 'r-half', 'closed', '08');
    expect(await find()).toBe('r-half');
    await session('counting', 'r-counting', 'counting', '09');
    expect(await find()).toBe('r-counting');
    await session('open', 'r-open', 'open', '10');
    expect(await find()).toBe('r-open');

    // A register the store lists is not outside.
    expect(await find(['r-open'])).toBe('r-counting');
    expect(await find(['r-open', 'r-counting'])).toBe('r-half');
    expect(await find(['r-open', 'r-counting', 'r-half'])).toBeNull();

    // The bound register's own unfinished session comes before a newer one elsewhere, whether the store lists it or not.
    expect(await find(['r-counting'], 'r-counting')).toBeNull();
    expect(await find([], 'r-counting')).toBe('r-counting');
    expect(await find([], 'r-half')).toBe('r-half');
    // Finished there: as with nothing bound.
    expect(await find([], 'r-done')).toBe('r-open');
  } finally {
    await store.close();
  }
});

/** `unfinishedOutside` over a store of its own, whose sessions sit each at a register named after them. */
async function withSessions(work: (till: {
  find: (boundId?: string) => Promise<string | null>;
  session: (id: string, status: string, hour: string) => Promise<unknown>;
  reserve: (id: string) => Promise<unknown>;
}) => Promise<void>) {
  const store = await openOrderStore(`tallywoo_orders_${crypto.randomUUID()}`, getRxStorageMemory());
  try {
    const { register_sessions: sessions, closures } = store.orders.database.collections;
    await work({
      find: (boundId) => unfinishedOutside(sessions, closures, 'store', [], boundId ?? null),
      session: (id, status, hour) => sessions.insert({
        id, register_id: `r-${id}`, status: status as RegisterSession['status'], opened_at_gmt: `2026-12-01T${hour}:00:00Z`, counted_float_minor: 0,
      }),
      reserve: id => mintClosureNumber(sessions, 'store', `r-${id}`, {
        id, session_id: id, register_id: `r-${id}`, period_sales_total_minor: 0, period_refunds_total_minor: 0,
      } as unknown as Closure),
    });
  } finally {
    await store.close();
  }
}

test.each(['superseded', 'abandoned'])('#797: a session that is %s holds no register, unless its closure is reserved', status => withSessions(async ({ find, session, reserve }) => {
  await session('over', status, '20');
  expect(await find()).toBeNull();
  expect(await find('r-over')).toBeNull();
  await session('older', 'open', '08');
  expect(await find()).toBe('r-older');
  expect(await find('r-over')).toBe('r-older');
  await reserve('over');
  expect(await find()).toBe('r-over');
  expect(await find('r-over')).toBe('r-over');
}));

test.each(['conflict', 'a later status'])('#797: a session whose status is %s holds its register', status => withSessions(async ({ find, session }) => {
  await session('held', status, '20');
  await session('older', 'open', '08');
  expect(await find()).toBe('r-held');
  expect(await find('r-held')).toBe('r-held');
}));
