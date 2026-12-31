import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { RxStorage } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { cashReturnId } from '@tallyui/pos';
import type { CashMovement, Closure, PosOrder, RegisterSession, TenderVoid } from '@tallyui/pos';
import { openOrderStore } from '../lib/sale/order-store';
import { useCorrectedOrders } from '../lib/sale/use-corrected-orders';
import { applyTenderVoids } from '../lib/sale/voided-drafts';

const TAKEN = '2026-12-26T10:00:00.000Z';
const SALE = 'sale-1';
const cash = { id: 'p-cash', method: 'cash', amountMinor: 400, tenderedMinor: 500, changeMinor: 100, status: 'captured', takenAt: TAKEN, sessionId: 'session-1' };
const external = { id: 'p-card', method: 'external', amountMinor: 300, reference: 'T-1', status: 'captured', takenAt: '2026-12-26T10:01:00.000Z', sessionId: 'session-1' };

type Leg = { id: string } & Record<string, unknown>;
type Row = { id: string; data: string } & Record<string, unknown>;
interface Seed { drafts: Row[]; voids?: TenderVoid[]; orders?: PosOrder[]; payouts?: CashMovement[]; sessions?: RegisterSession[]; closures?: Closure[] }

const sale = (payments: Leg[], more: Record<string, unknown> = {}) => ({ id: SALE, currency: 'USD', totalMinor: 1000,
  balanceDueMinor: 600, lineItems: [{ id: 'l1', name: 'Espresso', quantity: 1 }], payments, live: { sessionId: 'session-1', at: TAKEN }, ...more });
const row = (draft: { id: string }, columns: Record<string, unknown> = {}): Row => ({ id: draft.id, data: JSON.stringify(draft), ...columns });
const voidOf = (leg: Leg, more: Partial<TenderVoid> = {}): TenderVoid => ({ paymentId: leg.id, saleId: SALE, type: 'void',
  method: leg.method as TenderVoid['method'], amountMinor: leg.amountMinor as number, currency: 'USD', reason: 'cancelled',
  deviceTime: '2026-12-26T10:05:00.000Z', deviceTz: 'Europe/Madrid', registerId: 'web', sessionId: 'session-1', cashierRef: '2', ...more });
const orderWith = (payments: Array<Record<string, unknown>>): PosOrder => ({
  id: crypto.randomUUID(), saleId: SALE, commandId: crypto.randomUUID(), createdAt: TAKEN, updatedAt: TAKEN, syncStatus: 'applied',
  currency: 'USD', pricesIncludeTax: false, lines: [], payments: payments as unknown as PosOrder['payments'], customer: null,
  subtotalMinor: 1000, discountMinor: 0, taxMinor: 0, totalMinor: 1000, taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
});
const voided = (leg: Leg) => ({ ...leg, status: 'voided' });

afterEach(() => vi.restoreAllMocks());

const newName = () => `tallywoo_orders_${crypto.randomUUID()}`;
type Store = Awaited<ReturnType<typeof openOrderStore>>;
/** The stored drafts by id, with `_rev`, which moves on every write. */
async function draftRows(store: Store): Promise<Record<string, Row>> {
  const docs = await store.orders.database.collections.drafts.find().exec();
  return Object.fromEntries(docs.map(doc => [doc.primary, doc.toJSON(true) as unknown as Row]));
}
/** Writes `seed` into a new store and closes it: what a page leaves behind. */
async function leave(name: string, storage: RxStorage<any, any>, { drafts, voids = [], orders = [], payouts = [], sessions = [], closures = [] }: Seed) {
  const store = await openOrderStore(name, storage);
  const { collections } = store.orders.database;
  for (const [collection, rows] of [[collections.drafts, drafts], [collections.tender_voids, voids], [store.orders, orders],
    [collections.cash_movements, payouts], [collections.register_sessions, sessions], [collections.closures, closures]] as const) {
    expect((await collection.bulkInsert(rows as never[])).error).toEqual([]);
  }
  const before = await draftRows(store);
  await store.close();
  return before;
}
/** The drafts before the page went and after the store opened again. */
async function reopen(seed: Seed) {
  const [name, storage] = [newName(), wrappedValidateAjvStorage({ storage: getRxStorageMemory() })];
  const before = await leave(name, storage, seed);
  const store = await openOrderStore(name, storage);
  try { return { before, after: await draftRows(store) }; } finally { await store.close(); }
}
/** The one draft was written once: `data` holds `expected` and every other column is as before. */
async function expectCorrected(seed: Seed, expected: object) {
  const { before, after } = await reopen(seed);
  const { data, _rev, _meta, ...columns } = after[SALE];
  const { data: _data, _rev: oldRev, _meta: _oldMeta, ...oldColumns } = before[SALE];
  expect(JSON.parse(data)).toStrictEqual(JSON.parse(JSON.stringify(expected)));
  expect(columns).toEqual(oldColumns);
  expect([oldRev, _rev].map(rev => parseInt(String(rev), 10))).toEqual([1, 2]);
}
async function expectUntouched(seed: Seed) {
  const { before, after } = await reopen(seed);
  expect(Object.keys(after)).toHaveLength(seed.drafts.length);
  expect(after).toEqual(before);
}

const { status: _status, takenAt: _takenAt, ...untimed } = cash;
const old = { ...untimed, captureMode: 'manual' };
const [atCancel, afterCancel, unreadable] = ['2026-12-26T10:05:00.000Z', '2026-12-26T10:09:00.000Z', 'x']
  .map(takenAt => ({ ...cash, amountMinor: 1000, takenAt }));
const parked = { live: undefined, parkedBy: '2' };
test.each<[string, Leg[], Leg[], Leg[], Seed['orders']?, Partial<TenderVoid>?]>([
  ['S1 cash', [cash], [cash], [voided(cash)]],
  ['S2 external', [external], [external], [voided(external)]],
  ['S3 cash without status and time', [old], [old], [voided(old)]],
  ['S4 cash of two payments', [cash, external], [cash], [voided(cash), external]],
  ['S5 both payments', [cash, external], [cash, external], [voided(cash), voided(external)]],
  ['S6 cash of an earlier session', [{ ...cash, sessionId: 'earlier' }], [cash], [voided({ ...cash, sessionId: 'earlier' })], [], { sessionId: 'session-2' }],
  ['S14 cash that the stored order lacks', [cash], [cash], [voided(cash)], [orderWith([
    { id: 'p-other', method: 'cash', amountMinor: 400, takenAt: '2026-12-26T10:09:00.000Z' }, { id: 'p-ext', method: 'external', amountMinor: 600, takenAt: TAKEN }])]],
  ['S20 cash taken at the time of the cancel', [atCancel], [atCancel], [voided(atCancel)]],
  ['S21 cash with an unreadable time', [unreadable], [unreadable], [voided(unreadable)]],
  ['S23 external beside cash the stored order holds', [cash, external], [cash, external], [cash, voided(external)],
    [orderWith([{ id: cash.id, method: 'cash', amountMinor: 400 }])]],
])('%s is voided when the store opens again', async (_row, payments, cancelled, expected, orders = [], more = {}) => {
  await expectCorrected({ drafts: [row(sale(payments))], voids: cancelled.map(leg => voidOf(leg, more)), orders }, sale(expected));
});

test('S7 a parked draft is corrected and its other columns stay', async () => {
  await expectCorrected({ drafts: [row(sale([cash], parked), { parkedAt: TAKEN, customerName: 'Jamie', itemCount: 1, total: 1000 })],
    voids: [voidOf(cash)] }, sale([voided(cash)], parked));
});

test('S8 an exempt sale is corrected in its taxed copy too', async () => {
  const exempt = (leg: Leg) => sale([leg], { taxExempt: true, exemptedFrom: sale([leg], { totalMinor: 1100 }) });
  await expectCorrected({ drafts: [row(exempt(cash))], voids: [voidOf(cash)] }, exempt(voided(cash)));
});

const server = { ...external, captureMode: 'server' };
test.each<[string, object, Leg[], PosOrder[]?]>([
  ['S9 already voided', sale([voided(cash)]), [cash]],
  ['S10 locked', sale([{ ...cash, locked: true }]), [cash]],
  ['S10 reopened', sale([{ ...cash, reopened: true }]), [cash]],
  ['S10 counted after the close', sale([cash], { afterClose: { sessionId: 's0', createdAt: TAKEN, payments: [{ id: cash.id, method: 'cash', amountMinor: 400 }] } }), [cash]],
  ['S10 server capture', sale([server]), [server]],
  ['S10 pending', sale([{ ...external, status: 'pending' }]), [external]],
  ['S10 another method', sale([{ ...cash, method: 'gateway' }]), [cash]],
  ['S12 in the stored order by id', sale([old]), [old], [orderWith([{ id: cash.id, method: 'cash', amountMinor: 400 }])]],
  ['S13 in the stored order under a new id', sale([cash]), [cash], [orderWith([{ id: 'p-new', method: 'cash', amountMinor: 400, takenAt: TAKEN }])]],
  ['S16 without a void row', sale([cash]), []],
  ['S19 taken again after the cancel', sale([afterCancel]), [afterCancel]],
])('%s: the draft is not written', async (_row, draft, cancelled, orders) => {
  await expectUntouched({ drafts: [row(draft as { id: string })], voids: cancelled.map(leg => voidOf(leg)), orders });
});

test('S11 a void row of another sale: the draft is not written', async () => {
  await expectUntouched({ drafts: [row(sale([cash]))], voids: [voidOf(cash, { saleId: 'sale-2' })] });
});

test('S15 an unreadable and a discarded draft are left alone and do not stop the third', async () => {
  const [gone, third] = [{ ...cash, id: 'p-gone' }, { ...cash, id: 'p-third' }];
  const { before, after } = await reopen({
    drafts: [{ id: 'a-unreadable', data: '{"payments":[' },
      row({ ...sale([gone], { discarded: { at: TAKEN, sessionId: 'session-1', approvedBy: '2' } }), id: 'b-discarded' }), row({ ...sale([third]), id: 'c-third' })],
    voids: [voidOf(gone, { saleId: 'b-discarded' }), voidOf(third, { saleId: 'c-third' })],
  });
  expect(after['a-unreadable']).toEqual(before['a-unreadable']);
  expect(after['b-discarded']).toEqual(before['b-discarded']);
  expect(JSON.parse(after['c-third'].data).payments).toEqual([voided(third)]);
});

test('S17 without a candidate payment the voids and the orders are not read', async () => {
  const store = await openOrderStore(newName(), getRxStorageMemory());
  try {
    const books = store.orders.database.collections as any;
    const { drafts, tender_voids: tenderVoids } = books;
    const reads = [vi.spyOn(tenderVoids, 'findByIds'), vi.spyOn(store.orders, 'find')];
    const { payments: _payments, ...noPayments } = sale([]);
    await drafts.bulkInsert([row(sale([voided(cash)])), row({ ...noPayments, id: 'sale-2' })]);
    await applyTenderVoids(drafts, tenderVoids, store.orders, books);
    expect(reads.map(read => read.mock.calls.length)).toEqual([0, 0]);
    // The spy does see a read once there is a candidate.
    await drafts.insert(row({ ...sale([external]), id: 'sale-3' }));
    await applyTenderVoids(drafts, tenderVoids, store.orders, books);
    expect(reads.map(read => read.mock.calls.length)).toEqual([1, 0]);
  } finally { await store.close(); }
});

test.each([['S18', 'fails', false], ['S22', 'throws', true]] as const)(
  '%s a draft write that %s rejects the open; the next open corrects the draft', async (_row, _how, throws) => {
  const [name, storage] = [newName(), getRxStorageMemory()];
  let failing = false;
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async params => {
    const instance = await create(params);
    if (params.collectionName !== 'drafts') return instance;
    const write = instance.bulkWrite.bind(instance);
    instance.bulkWrite = async (rows, context) => {
      if (failing && throws) throw new Error('storage gone');
      return failing ? { error: rows.map(writeRow => ({ status: 510, isError: true,
      documentId: (writeRow.document as unknown as Row).id, writeRow, validationErrors: [] })) } as never : write(rows, context);
    };
    return instance;
  };
  await leave(name, storage, { drafts: [row(sale([cash]))], voids: [voidOf(cash)] });
  failing = true;
  await expect(openOrderStore(name, storage)).rejects.toThrow();
  failing = false;
  const store = await openOrderStore(name, storage);
  try { expect(JSON.parse((await draftRows(store))[SALE].data)).toEqual(sale([voided(cash)])); } finally { await store.close(); }
}, 5_000);

// #939: the payout of an earlier session's cash cancels its payment too.
const PAID_OUT = '2026-12-26T10:05:00.000Z';
const payout = (leg: Leg, more: Partial<CashMovement> = {}, attempt = 0): CashMovement => ({ id: cashReturnId(leg.id, attempt), session_id: 'session-b',
  type: 'paid_out', amountMinor: leg.amountMinor as number, reason: `Cash given back, sale ${SALE}`, created_at_gmt: PAID_OUT, created_by: '2', ...more });
const session = (id: string, status: RegisterSession['status']) => ({ id, register_id: 'web', status, opened_at_gmt: TAKEN, counted_float_minor: 10000 }) as RegisterSession;
const closureOf = (id: string, movements: string[]): Closure => ({ id, session_id: id, register_id: 'web', number: 1, opened_at: TAKEN, closed_at: PAID_OUT,
  till_expected: {}, expected: {}, counted: {}, variance: {}, period_sales_total_minor: 0, period_refunds_total_minor: 0, perpetual_sales_total_minor: 0,
  perpetual_refunds_total_minor: 0, unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test', breakdowns: {}, order_ids: [],
  movement_ids: movements, print_count: 0 });
const [openB, closedB] = [session('session-b', 'open'), session('session-b', 'closed')];
const two = { ...cash, id: 'p-two', amountMinor: 200, tenderedMinor: 200, changeMinor: 0 };
const card = { ...external, amountMinor: 400 };
const [paidLater, paidSame] = ['2026-12-26T10:05:01.000Z', PAID_OUT].map(takenAt => ({ ...cash, takenAt }));
// $20.00 taken for $12.00 by an old till that kept no tendered amount: with $8.00 change given, the library pays back $12.00.
const { tenderedMinor: _tendered, changeMinor: _change, ...untendered } = cash;
const gross = { ...untendered, amountMinor: 2000 };

test.each<[string, Leg[], Leg[], Omit<Seed, 'drafts'>, Record<string, unknown>?]>([
  ['P1 payout in the open session', [cash], [voided(cash)], { payouts: [payout(cash)] }],
  ['P2 payout in the closure of its session', [cash], [voided(cash)],
    { payouts: [payout(cash)], sessions: [closedB], closures: [closureOf('session-b', [payout(cash).id])] }],
  ['P8 taken at the time of the payout', [paidSame], [voided(paidSame)], { payouts: [payout(cash)] }],
  ['P8 without a time', [old], [voided(old)], { payouts: [payout(cash)] }],
  ['P10 payout for one of two', [cash, two], [cash, voided(two)], { payouts: [payout(two)] }],
  ['P13 payout and void row', [cash], [voided(cash)], { payouts: [payout(cash)], voids: [voidOf(cash)] }],
  ['P14 payout of a parked sale being discarded', [cash], [voided(cash)],
    { payouts: [payout(cash, { reason: `Cash given back, parked sale discarded, sale ${SALE}` })] }],
  ['P15 second payout after one no closure lists', [cash], [voided(cash)],
    { payouts: [payout(cash), payout(cash, { session_id: 'session-c' }, 1)], sessions: [closedB, session('session-c', 'open')], closures: [closureOf('session-b', [])] }],
  ['P18 payout smaller than the payment, its change netted', [gross], [voided(gross)], { payouts: [payout(gross, { amountMinor: 1200 })] },
    { totalMinor: 1200, balanceDueMinor: 0, changeDueMinor: 800 }],
])('#939 %s: the payment is voided when the store opens again', async (_row, payments, expected, seed, totals = {}) => {
  await expectCorrected({ sessions: [openB], ...seed, drafts: [row(sale(payments, totals), { parkedAt: TAKEN, customerName: 'Jamie', itemCount: 1, total: 1000 })] }, sale(expected, totals));
});

test.each<[string, Leg, Omit<Seed, 'drafts'>]>([
  ['P3 not in the closure of its session', cash, { payouts: [payout(cash)], sessions: [closedB], closures: [closureOf('session-b', [])] }],
  ['P4 closed session without a closure', cash, { payouts: [payout(cash)], sessions: [closedB] }],
  ['P5 the same amount and text under an ordinary id', cash, { payouts: [payout(cash, { id: crypto.randomUUID() })] }],
  ['P6 names another payment', cash, { payouts: [payout(two, { amountMinor: 400 })] }],
  ['P7 names another sale', cash, { payouts: [payout(cash, { reason: 'Cash given back, sale sale-2' })] }],
  ['P8 taken one second after the payout', paidLater, { payouts: [payout(cash)] }],
  ['P9 held by a stored order', cash, { payouts: [payout(cash)], orders: [orderWith([{ id: cash.id, method: 'cash', amountMinor: 400 }])] }],
  ['P11 external', card, { payouts: [payout(card)] }],
])('#939 %s: the draft is not written', async (_row, payment, seed) => {
  await expectUntouched({ sessions: [openB], ...seed, drafts: [row(sale([payment]))] });
});

test('#939 P12 an exempt sale is corrected in its taxed copy too', async () => {
  const exempt = (leg: Leg) => sale([leg], { taxExempt: true, exemptedFrom: sale([leg], { totalMinor: 1100 }) });
  await expectCorrected({ drafts: [row(exempt(cash))], payouts: [payout(cash)], sessions: [openB] }, exempt(voided(cash)));
});

test('#939 P16 payouts are read only for a cash candidate that no void row decides', async () => {
  const store = await openOrderStore(newName(), getRxStorageMemory());
  try {
    const books = store.orders.database.collections as any;
    const read = vi.spyOn(books.cash_movements.storageInstance, 'findDocumentsById');
    const apply = async () => { await applyTenderVoids(books.drafts, books.tender_voids, store.orders, books); return read.mock.calls.length; };
    await books.cash_movements.insert(payout(cash));
    await books.drafts.insert(row(sale([voided(cash)])));
    read.mockClear();
    expect(await apply()).toBe(0);
    // A void row that decides needs no payout.
    await books.tender_voids.insert(voidOf(two, { saleId: 'sale-2' }));
    await books.drafts.insert(row({ ...sale([two]), id: 'sale-2' }));
    expect(await apply()).toBe(0);
    // The spy does see a read once a payout can decide.
    await books.drafts.insert(row({ ...sale([{ ...cash, id: 'p-three' }]), id: 'sale-3' }));
    expect(await apply()).toBe(1);
  } finally { await store.close(); }
});

test('#939 P17 a payout read that throws rejects the open; the next open voids the payment', async () => {
  const [name, storage] = [newName(), getRxStorageMemory()];
  let failing = false;
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async params => {
    const instance = await create(params);
    if (params.collectionName !== 'cash_movements') return instance;
    const read = instance.findDocumentsById.bind(instance);
    instance.findDocumentsById = async (ids, deleted) => {
      if (failing) throw new Error('storage gone');
      return read(ids, deleted);
    };
    return instance;
  };
  await leave(name, storage, { drafts: [row(sale([cash]))], payouts: [payout(cash)], sessions: [openB] });
  failing = true;
  await expect(openOrderStore(name, storage)).rejects.toThrow('storage gone');
  failing = false;
  const store = await openOrderStore(name, storage);
  try { expect(JSON.parse((await draftRows(store))[SALE].data)).toEqual(sale([voided(cash)])); } finally { await store.close(); }
}, 5_000);

// #965: the sessions tell whether a payment was taken again after its cancel; the clock only where they do not.
const takenIn = (leg: Leg, sessionId: string | undefined, clock: 'before' | 'after'): Leg =>
  ({ ...leg, sessionId, takenAt: clock === 'before' ? TAKEN : '2026-12-26T10:09:00.000Z' });
const closed = (letter: string, number: number, movements: string[] = [], register = 'web'): Closure =>
  ({ ...closureOf(`session-${letter}`, movements), number, register_id: register });
const listed = [payout(cash).id];
const inB = { sessionId: 'session-b' };
const openC = session('session-c', 'open');
const [aBefore, aAfter, bBefore, cBefore] = [takenIn(cash, 'session-a', 'before'), takenIn(cash, 'session-a', 'after'),
  takenIn(cash, 'session-b', 'before'), takenIn(cash, 'session-c', 'before')];
const [cardA, cardC] = [takenIn(external, 'session-a', 'after'), takenIn(external, 'session-c', 'before')];
const [cardBefore, cardAfter] = [takenIn(external, 'session-b', 'before'), takenIn(external, 'session-b', 'after')];
const [noneBefore, noneAfter] = [takenIn(cash, undefined, 'before'), takenIn(cash, undefined, 'after')];
const twoA = takenIn(two, 'session-a', 'before');

test.each<[string, Leg[], Leg[], Omit<Seed, 'drafts'>]>([
  ['B-2 closure 1, payout in the open session, clock after', [aAfter], [voided(aAfter)], { payouts: [payout(cash)], closures: [closed('a', 1)] }],
  ['B-2 the same while that session is counted', [aAfter], [voided(aAfter)],
    { payouts: [payout(cash)], sessions: [session('session-b', 'counting')], closures: [closed('a', 1)] }],
  ['B-3 closure 1, payout in closure 2, clock after', [aAfter], [voided(aAfter)],
    { payouts: [payout(cash)], sessions: [closedB], closures: [closed('a', 1), closed('b', 2, listed)] }],
  ['B-7 no session, clock before', [noneBefore], [voided(noneBefore)], { payouts: [payout(cash)] }],
  ['B-9 external of closure 1, void row in the open session, clock after', [cardA], [voided(cardA)], { voids: [voidOf(external, inB)], closures: [closed('a', 1)] }],
  ['B-11 void row of its own session, clock before', [cardBefore], [voided(cardBefore)], { voids: [voidOf(external, inB)] }],
  ['B-12 of two paid out, the one taken again in that session stays', [bBefore, twoA], [bBefore, voided(twoA)],
    { payouts: [payout(cash), payout(two)], closures: [closed('a', 1)] }],
  ['B-14 closed without a closure, payout in closure 2, clock before', [aBefore], [voided(aBefore)],
    { payouts: [payout(cash)], sessions: [closedB, session('session-a', 'closed')], closures: [closed('b', 2, listed)] }],
])('#965 %s: the payment is voided', async (_row, payments, expected, seed) => {
  await expectCorrected({ sessions: [openB], ...seed, drafts: [row(sale(payments))] }, sale(expected));
});

test.each<[string, Leg, Omit<Seed, 'drafts'>]>([
  ['B-1 payout in the session of the payment, clock before', bBefore, { payouts: [payout(cash)] }],
  ['B-4 open session, payout in closure 2, clock before', cBefore, { payouts: [payout(cash)], sessions: [closedB, openC], closures: [closed('b', 2, listed)] }],
  ['B-5 closure 3, payout in closure 2, clock before', cBefore,
    { payouts: [payout(cash)], sessions: [closedB], closures: [closed('b', 2, listed), closed('c', 3)] }],
  ['B-6 closure 1 of another register, clock after', aAfter, { payouts: [payout(cash)], closures: [closed('a', 1, [], 'other')] }],
  ['B-7 no session, clock after', noneAfter, { payouts: [payout(cash)] }],
  ['B-8 closed without a closure, clock after', aAfter, { payouts: [payout(cash)], sessions: [openB, session('session-a', 'closed')] }],
  ['B-10 external of the open session, void row in closure 2, clock before', cardC,
    { voids: [voidOf(external, inB)], sessions: [closedB, openC], closures: [closed('b', 2)] }],
  ['B-11 void row of its own session, clock after', cardAfter, { voids: [voidOf(external, inB)] }],
  ['B-13 closure 10, payout in closure 9, clock before', aBefore,
    { payouts: [payout(cash)], sessions: [closedB], closures: [closed('a', 10), closed('b', 9, listed)] }],
])('#965 %s: the draft is not written', async (_row, payment, seed) => {
  await expectUntouched({ sessions: [openB], ...seed, drafts: [row(sale([payment]))] });
});

test.each([['after', 'stays'], ['before', 'is voided']] as const)('#965 B-15 two live sessions have no order: with the clock %s the payment %s', async (clock, _result) => {
  const seed = { drafts: [row(sale([clock === 'after' ? aAfter : aBefore]))], payouts: [payout(cash)], sessions: [openB, session('session-a', 'counting')] };
  if (clock === 'after') await expectUntouched(seed);
  else await expectCorrected(seed, sale([voided(aBefore)]));
});

/** An open store with a draft for each of `ids`, whose cash was cancelled after the store had opened. */
async function openWith(ids: string[], storage: RxStorage<any, any> = getRxStorageMemory()) {
  const store = await openOrderStore(newName(), storage);
  const books = store.orders.database.collections as any;
  const legs = ids.map(id => ({ ...cash, id: `p-${id}` }));
  await books.drafts.bulkInsert(ids.map((id, i) => row({ ...sale([legs[i]]), id })));
  await books.tender_voids.bulkInsert(ids.map((saleId, i) => voidOf(legs[i], { saleId })));
  return { store, check: (wanted: () => boolean) => applyTenderVoids(books.drafts, books.tender_voids, store.orders, books, wanted),
    /** Each draft's payments by status, and how often it was written. */
    written: async () => Object.values(await draftRows(store)).map(({ data, _rev }) =>
      [JSON.parse(data).payments.map((payment: Leg) => payment.status), parseInt(String(_rev), 10)]) };
}

test('#964 V-1 a check that is no longer wanted writes nothing and ends', async () => {
  const { store, check, written } = await openWith(['a']);
  try {
    await check(() => false);
    expect(await written()).toEqual([[['captured'], 1]]);
  } finally { await store.close(); }
});

test('#964 V-2 a check left between two drafts corrects the first alone', async () => {
  const { store, check, written } = await openWith(['a', 'b']);
  try {
    let asked = 0;
    await check(() => ++asked === 1);
    expect([asked, await written()]).toEqual([2, [[['voided'], 2], [['captured'], 1]]]);
  } finally { await store.close(); }
});

test('#964 V-3 a check left while it waits for its last read writes nothing', async () => {
  const { store, check, written } = await openWith(['a']);
  try {
    let [wanted, release] = [true, () => {}];
    const gate = new Promise<void>(resolve => { release = resolve; });
    const read = vi.spyOn(store.orders, 'find').mockImplementationOnce(() => ({ exec: () => gate.then(() => []) }) as any);
    const ended = check(() => wanted);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    wanted = false;
    release();
    await ended;
    expect(await written()).toEqual([[['captured'], 1]]);
  } finally { await store.close(); }
});

test('#964 V-4 a patch still on its way when the screen was left lands before the next check hands the orders over', async () => {
  const storage = getRxStorageMemory();
  const create = storage.createStorageInstance.bind(storage);
  // As in a browser's storage the writes keep their order: while the first is held, a later one waits behind it.
  let [gate, release, sent, landed] = [Promise.resolve(), () => {}, 0, 0];
  storage.createStorageInstance = async params => {
    const instance = await create(params);
    if (params.collectionName !== 'drafts') return instance;
    const write = instance.bulkWrite.bind(instance);
    instance.bulkWrite = async (rows, context) => {
      sent++;
      await gate;
      const result = await write(rows, context);
      landed += result.error.length ? 0 : 1;
      return result;
    };
    return instance;
  };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { store, written } = await openWith(['a'], storage);
  try {
    [sent, landed] = [0, 0];
    gate = new Promise<void>(resolve => { release = resolve; });
    const first = renderHook(() => useCorrectedOrders(store.orders));
    await waitFor(() => expect(sent).toBe(1));
    first.unmount();
    const landedWhenGiven: number[] = [];
    const second = renderHook(() => {
      const { orders } = useCorrectedOrders(store.orders);
      if (orders) landedWhenGiven.push(landed);
    });
    await waitFor(() => expect(sent).toBe(2));
    expect(landedWhenGiven).toEqual([]);
    release();
    await waitFor(() => expect(landedWhenGiven).toEqual([1]));
    expect([await written(), sent, warn.mock.calls]).toEqual([[[['voided'], 2]], 2, []]);
    second.unmount();
  } finally { release(); await store.close(); }
});
