import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createOrderBuilder, orderDraftSchema, type Order, type PosOrder } from '@tallyui/pos';
import { leftOverKey, oneCopyAtStart, START_PASS_LIMIT_MS, startPass } from '../lib/sale/one-copy-at-start';
import { parkCart, parkedCartMigrationStrategies, parkedCartSchema, type ParkedCart, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { useParkedCarts } from '../lib/sale/use-parked-carts';
import { memoryStorage } from './memory-storage';

addRxPlugin(RxDBMigrationSchemaPlugin);
const ORDER = '1767250000000-1';
const [NOON, EARLIER] = ['2027-01-01T12:00:00.000Z', '2027-01-01T11:00:00.000Z'];
const address = { firstName: 'Gee', address1: '1 High St', city: 'London', postcode: 'N1 1AA', country: 'GB' };

let db: RxDatabase;
let parked: ParkedCartCollection;
let drafts: RxCollection<{ id: string; data: string }>;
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
  oneCopyAtStart({ database: { name, collections: { drafts } } } as unknown as RxCollection<PosOrder>, carts ?? undefined, sessionsOn);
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
  ['with a voided payment', changed(order => { order.payments = [{ id: 'p', method: 'cash', amountMinor: 400, status: 'voided' }]; })],
  ['with an entered payment', changed(order => { order.enteredPayment = { paymentId: 'p', method: 'cash', amountMinor: 1000, at: NOON }; })],
  ['that is discarded', changed(order => { order.discarded = true; })], ['that cannot be read', '{"id":'], ['without a payments list', changed(order => { delete order.payments; })],
])('S-4 a draft %s: both stay', async (_name, data) => {
  await keep(copy('a'), copy('b'));
  await draft(data);
  await expectLeft([A, B]);
  expect(warn).not.toHaveBeenCalled();
});

test.each([
  ['a live draft is not shown, so the copy stays', true, [A]], ['a parked draft is listed, so the copy goes', false, []],
])('S-5 register sessions off: %s', async (_name, live, left) => {
  await keep(copy('a'));
  await draft(changed(order => { if (!live) delete order.live; }));
  await expectLeft(left, () => start(false));
});

test('S-6 two copies beside the draft: only the one that is the same goes', async () => {
  await keep(copy('a'), copy('b', two));
  await draft();
  await expectLeft([B]);
});

test('S-7 no draft, three copies: the newest and the different one stay', async () => {
  await keep(copy('b'), copy('c', undefined, EARLIER), copy('a', two, EARLIER));
  await expectLeft([A, B]);
});

test.each([['a', 'b'], ['b', 'a']])('S-8 no draft, the same parking time, %s stored before %s: the higher id stays', async (...order) => {
  for (const suffix of order) await keep(copy(suffix));
  await expectLeft([B]);
});

test('S-9 a copy whose removal is not confirmed is left alone, and is not the one that stays', async () => {
  localStorage.setItem(leftOverKey(parked.database.name), JSON.stringify([B, 'other~b']));
  await keep(copy('a', undefined, EARLIER), copy('b'), copy('b', undefined, NOON, 'other'));
  await draft(changed(), 'other');
  await expectLeft([A, B, 'other~b']);
});

test('S-10 a copy this page stored is left alone, and is not the one that stays', async () => {
  const marked: boolean[] = [];
  const insert = parked.insert.bind(parked);
  vi.spyOn(parked, 'insert').mockImplementation(cart => { marked.push(startPass.storedHere.has((cart as ParkedCart).id)); return insert(cart); });
  const { result } = renderHook(() => useParkedCarts(parked));
  for (const order of [ORDER, 'other']) await act(() => result.current.park(copy('b', undefined, NOON, order)));
  expect(marked).toEqual([true, true]);
  await keep(copy('a', undefined, EARLIER));
  await draft(changed(), 'other');
  await expectLeft([A, B, 'other~b']);
});

test.each([
  ['left alone', true, [B]], ['not the one that stays', false, [A, B]],
])('S-10 a copy this page stores while the read is held is %s', async (_name, stored, left) => {
  await keep(copy('a'), copy('b'));
  if (stored) await draft();
  const { asked, open } = hold(parked);
  const pass = start();
  expect(asked).toHaveBeenCalledOnce();
  startPass.storedHere.add(B);
  open();
  await pass;
  expect(await ids()).toEqual(left);
});

test('S-10 a copy this page stores while an earlier removal is held is left alone', async () => {
  await keep(copy('a'), copy('b'));
  await draft();
  const { asked, open } = hold('removal');
  const pass = start();
  await vi.waitFor(() => expect(asked).toHaveBeenCalledExactlyOnceWith(B));
  startPass.storedHere.add(A);
  open();
  await pass;
  expect(await ids()).toEqual([A]);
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
  ['a removal', [A]], ['the read of the parked carts', [A, B]], ['the read of the drafts', [A, B]],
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
