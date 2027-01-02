import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { addPosOrderCollection, createOrderBuilder, orderDraftSchema, saleLogger, type Order, type PosOrder } from '@tallyui/pos';
import { REGISTER_ID } from '../lib/register/register-id';
import { leftOverKey, oneCopyAtStart, START_PASS_LIMIT_MS, startPass } from '../lib/sale/one-copy-at-start';
import { loadOpenCartCounts, saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { parkCart, parkedCartMigrationStrategies, parkedCartSchema, type ParkedCart, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { useParkedCarts } from '../lib/sale/use-parked-carts';
import { useParkedDrafts } from '../lib/sale/use-parked-drafts';
import { memoryStorage } from './memory-storage';

addRxPlugin(RxDBMigrationSchemaPlugin);
const ORDER = '1767250000000-1';
const [NOON, EARLIER] = ['2027-01-01T12:00:00.000Z', '2027-01-01T11:00:00.000Z'];
const address = { firstName: 'Gee', address1: '1 High St', city: 'London', postcode: 'N1 1AA', country: 'GB' };

let db: RxDatabase;
let parked: ParkedCartCollection;
let drafts: RxCollection<{ id: string; data: string }>;
let orders: RxCollection<PosOrder>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  startPass.runs.clear();
  startPass.storedHere.clear();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = await createRxDatabase({ name: `start_${crypto.randomUUID()}`, multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  const made = await db.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies }, drafts: { schema: orderDraftSchema },
  });
  [parked, drafts] = [made.parked_carts, made.drafts as unknown as typeof drafts];
  orders = await addPosOrderCollection(db);
});
afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.remove();
});

/** An open sale with something in every field that a parked cart has. */
function sale(): any {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  const line = builder.addLine({ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' } });
  builder.addLine({ productId: '84', variantId: '84', name: 'Cold Brew', quantity: 1, unitPrice: { amount: 400, currency: 'USD' } });
  builder.applyLineDiscount(line, { type: 'fixed', value: 50, label: 'Staff' });
  builder.applyOrderDiscount({ type: 'percentage', value: 10, label: 'Ten' });
  return { ...JSON.parse(JSON.stringify(builder.getSnapshot())), id: ORDER, live: { sessionId: 'session', at: NOON },
    customer: { id: '7', name: 'Gee', taxIds: [{ type: 'eu_vat', value: 'DE1' }] }, addresses: { billing: address }, addressSource: 'entered',
    fees: [{ name: 'Service', amountMinor: 500, taxStatus: 'none' }], shipping: [{ name: 'Courier', amountMinor: 700, taxStatus: 'none' }],
    coupons: [{ code: 'ten' }], note: 'Call first', meta: [{ key: 'table', value: '4' }], taxExempt: true };
}
type Change = (order: any) => void;
const changed = (change: Change = () => {}): Order => { const order = sale(); change(order); return order; };
const copy = (suffix: string, change?: Change, at = NOON, order = ORDER): ParkedCart => ({ ...parkCart(changed(change), undefined, at), id: `${order}~${suffix}` });
const keep = (...carts: ParkedCart[]) => parked.bulkInsert(carts);
const draft = (data: unknown = changed(), id = ORDER) => drafts.insert({ id, data: typeof data === 'string' ? data : JSON.stringify(data) });
const two: Change = order => { order.lineItems[0].quantity = 5; };

const start = (sessionsOn = true, name = 'orders', carts: ParkedCartCollection | null = parked) =>
  oneCopyAtStart({ database: { name, collections: { drafts } }, find: orders.find.bind(orders), storageInstance: orders.storageInstance } as unknown as RxCollection<PosOrder>,
    carts ?? undefined, sessionsOn);
const rows = async () => (await parked.find().exec()).map(doc => doc.toJSON()).sort((a, b) => a.id < b.id ? -1 : 1);
const ids = async () => (await rows()).map(({ id }) => id);
const draftRows = async () => (await drafts.find().exec()).map(doc => doc.toMutableJSON());
/** Runs the pass: only the parked carts with these ids are left, each as it was, and no draft has changed. */
async function expectLeft(left: string[], pass: () => Promise<void> = start) {
  const [carts, stored] = [await rows(), await draftRows()];
  await pass();
  expect(await ids()).toEqual([...left].sort());
  expect(await rows()).toEqual(carts.filter(({ id }) => left.includes(id)));
  expect(await draftRows()).toEqual(stored);
}
const [A, B, C] = ['a', 'b', 'c'].map(suffix => `${ORDER}~${suffix}`);

/** Holds the next removal of a parked cart, or the next read of a collection, until `open`. */
function hold(what: 'removal' | { storageInstance: any }) {
  let open!: () => void;
  const shut = new Promise<void>(resolve => { open = resolve; });
  if (what === 'removal') {
    const findOne = parked.findOne.bind(parked);
    return { open, asked: vi.spyOn(parked, 'findOne').mockImplementationOnce(((id: string) => ({ remove: () => shut.then(() => findOne(id).remove()) })) as any) };
  }
  const query = what.storageInstance.query.bind(what.storageInstance);
  return { open, asked: vi.spyOn(what.storageInstance, 'query').mockImplementationOnce((...args: unknown[]) => shut.then(() => query(...args))) };
}

test.each([
  ['S-1 the sale is open in its draft too', copy('a')],
  ['S-3 only the parking time, the total and the item count differ', { ...copy('a', undefined, EARLIER), totalMinor: 1, itemCount: 99 }],
])('%s: the copy goes, the draft stays as it is', async (_name, cart) => {
  await keep(cart);
  await draft();
  await expectLeft([]);
  expect(warn).not.toHaveBeenCalled();
});

test.each<[string, Change]>([
  ['quantity', two], ['number of lines', order => { order.lineItems.push({ ...order.lineItems[1], id: 'more' }); }],
  ['line order', order => { order.lineItems.reverse(); }], ['unit price', order => { order.lineItems[0].unitPriceMinor = 310; }],
  ['typed mark', order => { order.lineItems[0].typedPrice = true; }], ['regular price', order => { order.lineItems[0].regularUnitPriceMinor = 350; }],
  ['line discount', order => { order.lineItems[0].discounts = []; }], ['order discount', order => { order.discounts[0].value = 11; }],
  ['coupon', order => { order.coupons.push({ code: 'five' }); }], ['customer', order => { order.customer.id = '8'; }],
  ['tax ID', order => { order.customer.taxIds[0].value = 'DE2'; }], ['address', order => { order.addresses.billing.postcode = 'N1 1AB'; }],
  ['fee', order => { order.fees[0].amountMinor = 501; }], ['shipping line', order => { order.shipping[0].name = 'Pickup'; }],
  ['exemption', order => { delete order.taxExempt; }], ['note', order => { order.note = 'Call later'; }],
  ['meta', order => { order.meta[0].value = '5'; }], ['currency', order => { order.currency = 'EUR'; }],
])('S-2 the draft has another %s: both stay', async (_field, change) => {
  await keep(copy('a'));
  await draft(changed(change));
  await expectLeft([A]);
});

test.each<[string, unknown]>([
  ['with an entered payment', changed(order => { order.enteredPayment = { paymentId: 'p', method: 'cash', amountMinor: 1000, at: NOON }; })],
  ['that is discarded', changed(order => { order.discarded = true; })], ['that cannot be read', '{"id":'], ['without a payments list', changed(order => { delete order.payments; })],
])('S-4 a draft %s: both stay', async (_name, data) => {
  await keep(copy('a'), copy('b'));
  await draft(data);
  await expectLeft([A, B]);
  expect(warn).not.toHaveBeenCalled();
});

test.each([
  ['a live draft with register sessions off', true, false],
  ['a parked draft with register sessions off', false, false],
  ['a parked draft with register sessions on', false, true],
])('S-5 %s: the copy stays', async (_name, live, sessionsOn) => {
  await keep(copy('a'));
  await draft(changed(order => { if (!live) delete order.live; }));
  await expectLeft([A], () => start(sessionsOn));
});

test('S-6 two copies beside the draft: only the one that is the same goes', async () => {
  await keep(copy('a'), copy('b', two));
  await draft();
  await expectLeft([B]);
});

test('S-7 no draft, three copies: all stay', async () => {
  await keep(copy('b'), copy('c', undefined, EARLIER), copy('a', two, EARLIER));
  await expectLeft([A, B, C]);
});

test('S-9 a copy whose removal is not confirmed is left alone', async () => {
  localStorage.setItem(leftOverKey(parked.database.name), JSON.stringify([B, 'other~b']));
  await keep(copy('a', undefined, EARLIER), copy('b'), copy('b', undefined, NOON, 'other'));
  await draft();
  await draft(changed(), 'other');
  await expectLeft([B, 'other~b']);
});

test('S-10 a copy this page stored is left alone', async () => {
  const marked: boolean[] = [];
  const insert = parked.insert.bind(parked);
  vi.spyOn(parked, 'insert').mockImplementation(cart => { marked.push(startPass.storedHere.has((cart as ParkedCart).id)); return insert(cart); });
  const { result } = renderHook(() => useParkedCarts(parked));
  for (const order of [ORDER, 'other']) await act(() => result.current.park(copy('b', undefined, NOON, order)));
  expect(marked).toEqual([true, true]);
  await keep(copy('a', undefined, EARLIER));
  await draft();
  await draft(changed(), 'other');
  await expectLeft([B, 'other~b']);
});

test('S-10 a copy this page stores while the read is held is left alone', async () => {
  await keep(copy('a'), copy('b'));
  await draft();
  const { asked, open } = hold(parked);
  const pass = start();
  expect(asked).toHaveBeenCalledOnce();
  startPass.storedHere.add(B);
  open();
  await pass;
  expect(await ids()).toEqual([B]);
});

test('S-10 a copy this page stores while an earlier removal is held is left alone', async () => {
  await keep(copy('a'), copy('b'));
  await draft();
  const { asked, open } = hold('removal');
  const pass = start();
  await vi.waitFor(() => expect(asked).toHaveBeenCalledExactlyOnceWith(A));
  startPass.storedHere.add(B);
  open();
  await pass;
  expect(await ids()).toEqual([B]);
});

test('S-11 copies that name no order, and the copy of another order, are left alone', async () => {
  await keep({ ...copy('a'), id: 'plain' }, { ...copy('a'), id: 'older' }, { ...copy('a'), id: ORDER }, copy('b', undefined, NOON, 'other'));
  await draft();
  await expectLeft(['plain', 'older', ORDER, 'other~b']);
});

test.each(['read of the parked carts', 'read of the drafts', 'first of two removals'])('S-12 the %s fails: nothing more is tried, one warning', async what => {
  await keep(copy('a'), copy('b'));
  await draft();
  const [failure, asked] = [new Error('disk'), vi.spyOn(parked, 'findOne')];
  if (what === 'first of two removals') asked.mockImplementationOnce((() => ({ remove: () => Promise.reject(failure) })) as any);
  else vi.spyOn((what === 'read of the drafts' ? drafts : parked).storageInstance as any, 'query').mockRejectedValueOnce(failure);
  await start();
  expect([await ids(), asked.mock.calls.length]).toEqual([[A, B], what === 'first of two removals' ? 1 : 0]);
  expect(warn.mock.calls).toEqual([[expect.any(String), failure]]);
});

test.each([
  ['a removal', [B]], ['the read of the parked carts', [A, B]], ['the read of the drafts', [A, B]],
])('S-13 %s hangs: the pass ends after two seconds and then starts no removal', async (what, left) => {
  await keep(copy('a'), copy('b'));
  await draft();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { asked, open } = hold(what === 'a removal' ? 'removal' : what === 'the read of the drafts' ? drafts : parked);
  const ended = vi.fn();
  void start().then(ended);
  while (!asked.mock.calls.length) await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(START_PASS_LIMIT_MS - 1);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledOnce();
  vi.useRealTimers();
  open();
  await new Promise(resolve => { setTimeout(resolve, 50); });
  expect(await ids()).toEqual(left); // the removal that was under way still ends
  expect(warn).not.toHaveBeenCalled();
});

test('S-14 once per page load and order database: a second call waits for the first, a later one reads nothing', async () => {
  await keep(copy('a'));
  await draft();
  const { asked, open } = hold(parked);
  const first = start();
  expect(start()).toBe(first);
  open();
  await first;
  expect(await ids()).toEqual([]);
  await keep(copy('b'));
  const readDrafts = vi.spyOn(drafts.storageInstance, 'query');
  asked.mockClear();
  await start();
  expect([asked.mock.calls.length, readDrafts.mock.calls.length]).toEqual([0, 0]);
  await expectLeft([B]);
  await expectLeft([], () => start(true, 'orders of another cashier'));
});

test('S-14 a till without a parked-carts collection has had its pass', async () => {
  await keep(copy('a'));
  await draft();
  await start(true, 'orders', null);
  await expectLeft([A]);
});

const voided = { id: 'p', method: 'cash', amountMinor: 400, status: 'voided' };
test.each([
  [true, REGISTER_ID, [voided]],
  [true, 'other', [voided, { ...voided, id: 'q' }]],
  [false, REGISTER_ID, [voided]],
  [false, undefined, [voided]],
])('S-15 sessionsOn=%s, register=%s: all payments voided, the copy goes', async (sessionsOn, registerId, payments) => {
  await keep(copy('a'));
  await draft(changed(order => { order.live.registerId = registerId; order.payments = payments; }));
  await expectLeft([], () => start(sessionsOn));
});

const guards: [string, Change][] = [
  ['missing live mark', order => { delete order.live; }],
  ['missing at', order => { delete order.live.at; }],
  ['empty session id', order => { order.live.sessionId = ''; }],
  ['empty register id', order => { order.live.registerId = ''; }],
  ['a number as register id', order => { order.live.registerId = 5; }],
  ['voided and captured', order => { order.payments.push({ ...voided, id: 'q', status: 'captured' }); }],
  ['failed', order => { order.payments[0].status = 'failed'; }],
  ['pending', order => { order.payments[0].status = 'pending'; }],
  ['no payment status', order => { delete order.payments[0].status; }],
  ['entered payment', order => { order.enteredPayment = { paymentId: 'q', method: 'cash', amountMinor: 1000, at: NOON }; }],
  ['different quantity', two],
  ['discarded', order => { order.discarded = true; }],
];
test.each<[boolean, string, Change]>([
  ...[true, false].flatMap(on => guards.map(([name, change]): [boolean, string, Change] => [on, name, change])),
  [false, 'another register', order => { order.live.registerId = 'other'; }],
  [false, 'all reopened', order => { order.payments[0].reopened = true; }],
])('S-16 guard sessionsOn=%s, %s: the copy stays', async (sessionsOn, _name, change) => {
  await keep(copy('a'));
  await draft(changed(order => {
    order.live.registerId = REGISTER_ID;
    order.payments = [{ ...voided }];
    change(order);
  }));
  await expectLeft([A], () => start(sessionsOn));
});

test.each([
  [REGISTER_ID, [], [ORDER]],
  ['other', [A], []],
])('S-17 sessions off, register=%s: only the listed draft loses its copy', async (registerId, left, listed) => {
  await keep(copy('a'));
  await draft(changed(order => { order.live.registerId = registerId; order.payments = [voided]; }));
  await expectLeft(left, () => start(false));
  saveOpenCartCount(db.name, 3);
  const { result } = renderHook(() => useParkedDrafts(drafts, { sessionsOn: false, registerId: REGISTER_ID, cartId: 'none' }));
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(listed.length || undefined));
  expect(result.current.map(cart => cart.id)).toEqual(listed);
});

const taken = { id: 'p', method: 'cash', amountMinor: 400 };
/** The stored order that finished the sale. It was made at the time of parking, the earliest time that counts. */
const sold = (change: object = {}) => ({ id: 'finished', saleId: ORDER, payments: [taken], createdAt: NOON, updatedAt: NOON, currency: 'USD', pricesIncludeTax: false, lines: [],
  subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 400, customer: null, syncStatus: 'applied', commandId: 'c', taxRounding: { granularity: 'per_order' }, ...change }) as unknown as PosOrder;
const OTHER = 'other~a';

test.each<[string, Change | undefined, object]>([
  ['with the same content', undefined, {}], ['that was changed after parking', two, {}], ['whose order is refused', undefined, { syncStatus: 'rejected' }],
])('F-1 no draft, a stored order finished the sale %s: the copy goes', async (_name, change, order) => {
  await keep(copy('a', change));
  await orders.insert(sold(order));
  await expectLeft([]);
  expect(warn).not.toHaveBeenCalled();
});

test('F-2 two copies of the sold sale and one of another sale: only the two go', async () => {
  await keep(copy('a'), copy('b', two, EARLIER), copy('a', undefined, NOON, 'other'));
  await orders.insert(sold());
  await expectLeft([OTHER]);
});

test.each<[string, object | undefined]>([
  ['no order', undefined], ['an order of another sale', { saleId: 'other' }], ["an order under the sale's own id only", { id: ORDER }],
  ['an order with payments all voided', { payments: [{ ...taken, status: 'voided' }, { ...taken, id: 'q', status: 'voided' }] }],
  ['an order with no payments', { payments: [] }], ['an order with only a declined payment', { payments: [{ ...taken, status: 'failed' }] }],
  ['an order made before the sale was parked', { createdAt: EARLIER }],
])('F-3 %s: the copy stays', async (_name, change) => {
  await keep(copy('a'));
  if (change) await orders.insert(sold(change));
  await expectLeft([A]);
  expect(warn).not.toHaveBeenCalled();
});

test('F-3 an order made between two parking times: only the copy parked before it goes', async () => {
  await keep(copy('a'), copy('b', undefined, EARLIER));
  await orders.insert(sold({ createdAt: EARLIER }));
  await expectLeft([A]);
});

// The schema refuses such an order, so the storage answers with it.
test.each<[string, unknown]>([['no list', null], ['a null beside a good one', [taken, null]], ['a text', ['cash']]])('F-3 the payments cannot be read (%s): the copy stays', async (_name, payments) => {
  await keep(copy('a'));
  const asked = vi.spyOn(orders.storageInstance as any, 'query').mockResolvedValueOnce({ documents: [sold({ payments })] });
  await expectLeft([A]);
  expect([asked.mock.calls.length, warn.mock.calls.length]).toEqual([1, 0]);
});

test('F-4 a start without the parked sales, then the draft is sold: the next start with them removes the copy', async () => {
  await keep(copy('a'));
  await draft();
  await start(true, 'orders', null);
  expect(await ids()).toEqual([A]);
  await orders.insert(sold());
  await drafts.findOne(ORDER).remove();
  startPass.runs.clear();
  await expectLeft([]);
});

test('F-5 the draft is still stored and differs, and an order finished the sale: the copy goes, the draft stays', async () => {
  await keep(copy('a'));
  await draft(changed(two));
  await orders.insert(sold());
  await expectLeft([]);
  expect(await draftRows()).toHaveLength(1);
});

test('F-6 the read of the orders fails: the copy stays, one warning', async () => {
  await keep(copy('a'));
  await orders.insert(sold());
  const failure = new Error('disk');
  vi.spyOn(orders.storageInstance as any, 'query').mockRejectedValueOnce(failure);
  await expectLeft([A]);
  expect(warn.mock.calls).toEqual([[expect.any(String), failure]]);
});

test('F-7 the read of the orders hangs: the start goes on after two seconds, and the copy stays after the answer too', async () => {
  await keep(copy('a'));
  await orders.insert(sold());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { asked, open } = hold(orders);
  const ended = vi.fn();
  void start().then(ended);
  while (!asked.mock.calls.length) await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(START_PASS_LIMIT_MS);
  expect(ended).toHaveBeenCalledOnce();
  vi.useRealTimers();
  open();
  await new Promise(resolve => { setTimeout(resolve, 50); });
  expect(await ids()).toEqual([A]);
});

test('F-8 a copy this page stores while the read of the orders is held is left alone', async () => {
  await keep(copy('a'), copy('b'));
  await orders.insert(sold());
  const { asked, open } = hold(orders);
  const pass = start();
  await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
  startPass.storedHere.add(B);
  open();
  await pass;
  expect(await ids()).toEqual([B]);
});

test('F-9 (guard) a copy removed by its draft needs no read of the orders', async () => {
  await keep(copy('a'));
  await draft();
  const asked = vi.spyOn(orders.storageInstance, 'query');
  await expectLeft([]);
  expect(asked).not.toHaveBeenCalled();
});

test('F-10 (guard) a copy whose removal is not confirmed is not touched, although an order finished the sale', async () => {
  localStorage.setItem(leftOverKey(parked.database.name), JSON.stringify([A]));
  await keep(copy('a'), copy('b'));
  await orders.insert(sold());
  await expectLeft([A]);
});

test('F-11 (guard) copies of two sales, both sold: both go', async () => {
  await keep(copy('a'), copy('a', undefined, NOON, 'other'));
  await orders.bulkInsert([sold(), sold({ id: 'finished-2', saleId: 'other' })]);
  await expectLeft([]);
});

test('F-12 (guard) a copy of an unsold sale stands before the copy of a sold one: only the second goes', async () => {
  await keep(copy('a'), copy('a', undefined, NOON, 'other'));
  await orders.insert(sold({ id: 'finished-2', saleId: 'other' }));
  await expectLeft([A]);
});

/** Starts the pass while a call is held, lets the limit pass, and then lets the call go on. */
async function runOutOfTime(what: Parameters<typeof hold>[0], beforeLimit = () => {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { asked, open } = hold(what);
  const ended = vi.fn();
  void start().then(ended);
  while (!asked.mock.calls.length) await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(START_PASS_LIMIT_MS - 1);
  expect(ended).not.toHaveBeenCalled();
  beforeLimit();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledOnce();
  vi.useRealTimers();
  open();
  await new Promise(resolve => { setTimeout(resolve, 50); });
}

test.each(['fails', 'hangs'])('F-13 (guard) the first removal of a sold sale %s: the second copy stays', async how => {
  await keep(copy('a'), copy('b'));
  await orders.insert(sold());
  if (how === 'hangs') {
    await runOutOfTime('removal');
    expect(await ids()).toEqual([B]); // the removal that was under way still ends
    return;
  }
  const [failure, log] = [new Error('disk'), vi.spyOn(saleLogger, 'warn')];
  const asked = vi.spyOn(parked, 'findOne').mockImplementationOnce((() => ({ remove: () => Promise.reject(failure) })) as any);
  await expectLeft([A, B]);
  expect(warn.mock.calls).toEqual([[expect.any(String), failure]]);
  expect(asked).toHaveBeenCalledOnce();
  expect(log).not.toHaveBeenCalled();
});

test('F-14 the time runs out while a copy goes by its draft: the orders are not read, and the copy of a sold sale stays', async () => {
  await keep(copy('a'), copy('a', undefined, NOON, 'other'));
  await draft();
  await orders.insert(sold({ saleId: 'other' }));
  const read = vi.spyOn(orders.storageInstance, 'query');
  await runOutOfTime('removal');
  expect(await ids()).toEqual([OTHER]);
  expect(read).not.toHaveBeenCalled();
});

test('F-15 the time runs out: the log says so once', async () => {
  await keep(copy('a'));
  await orders.insert(sold());
  const log = vi.spyOn(saleLogger, 'warn');
  await runOutOfTime(orders, () => expect(log).not.toHaveBeenCalled());
  await start();
  expect(log.mock.calls).toEqual([['The check for copies of paid sales ran out of time, so such a copy may still be parked', { limitMs: START_PASS_LIMIT_MS }]]);
});

test('F-16 (guard) a check that ends in time writes nothing to the log, also after the limit', async () => {
  await keep(copy('a'));
  await orders.insert(sold());
  const log = vi.spyOn(saleLogger, 'warn');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const ended = vi.fn();
  void start().then(ended);
  while (!ended.mock.calls.length) await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(START_PASS_LIMIT_MS);
  expect(await ids()).toEqual([]);
  expect(log).not.toHaveBeenCalled();
});
