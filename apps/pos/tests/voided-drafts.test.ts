import { afterEach, expect, test, vi } from 'vitest';
import type { RxStorage } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import type { PosOrder, TenderVoid } from '@tallyui/pos';
import { openOrderStore } from '../lib/sale/order-store';
import { applyTenderVoids } from '../lib/sale/voided-drafts';

const TAKEN = '2026-12-26T10:00:00.000Z';
const SALE = 'sale-1';
const cash = { id: 'p-cash', method: 'cash', amountMinor: 400, tenderedMinor: 500, changeMinor: 100, status: 'captured', takenAt: TAKEN, sessionId: 'session-1' };
const external = { id: 'p-card', method: 'external', amountMinor: 300, reference: 'T-1', status: 'captured', takenAt: '2026-12-26T10:01:00.000Z', sessionId: 'session-1' };

type Leg = { id: string } & Record<string, unknown>;
type Row = { id: string; data: string } & Record<string, unknown>;
interface Seed { drafts: Row[]; voids?: TenderVoid[]; orders?: PosOrder[] }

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
async function leave(name: string, storage: RxStorage<any, any>, { drafts, voids = [], orders = [] }: Seed) {
  const store = await openOrderStore(name, storage);
  const { collections } = store.orders.database;
  for (const [collection, rows] of [[collections.drafts, drafts], [collections.tender_voids, voids], [store.orders, orders]] as const) {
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
    const { drafts, tender_voids: tenderVoids } = store.orders.database.collections;
    const reads = [vi.spyOn(tenderVoids, 'findByIds'), vi.spyOn(store.orders, 'find')];
    const { payments: _payments, ...noPayments } = sale([]);
    await drafts.bulkInsert([row(sale([voided(cash)])), row({ ...noPayments, id: 'sale-2' })]);
    await applyTenderVoids(drafts, tenderVoids, store.orders);
    expect(reads.map(read => read.mock.calls.length)).toEqual([0, 0]);
    // The spy does see a read once there is a candidate.
    await drafts.insert(row({ ...sale([external]), id: 'sale-3' }));
    await applyTenderVoids(drafts, tenderVoids, store.orders);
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
