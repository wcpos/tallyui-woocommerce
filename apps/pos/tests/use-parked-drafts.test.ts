import { createElement, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { Observable } from 'rxjs';
import { addPosOrderCollection, addRegisterSessionCollection, createOrderBuilder, orderDraftSchema, reopenRefusedOrder, TaxProvider, useSale, type PosOrder } from '@tallyui/pos';
import { useRefusedOrders } from '../lib/orders/use-refused-orders';
import { loadOpenCartCounts, saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { provesFinished, useParkedDrafts, type DraftData, type OrdersRead } from '../lib/sale/use-parked-drafts';
import { memoryStorage } from './memory-storage';

addRxPlugin(RxDBMigrationSchemaPlugin);
let db: RxDatabase;
let drafts: RxCollection;
beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  db = await createRxDatabase({ name: `drafts_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  ({ drafts } = await db.addCollections({ drafts: { schema: orderDraftSchema } }));
});
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await db.close(); });
afterEach(() => { vi.unstubAllGlobals(); });

const at = '2026-12-20T10:00:00.000Z';
function draft(id: string, more: object = {}, parkedAt: string | undefined = at, amount = 300) {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  builder.addLine({ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount, currency: 'USD' } });
  return { id, data: JSON.stringify({ ...builder.getSnapshot(), id, ...more }), ...(parkedAt ? { parkedAt } : {}) };
}

test('lists parked drafts under their own id; live, discarded and unreadable ones are left out', async () => {
  await drafts.bulkInsert([draft('parked'), draft('live', { live: { sessionId: 's' } }), draft('discarded', { discarded: { at } }),
    { id: 'broken', data: '{', parkedAt: at }, { id: 'empty', data: 'null', parkedAt: at }]);
  const { result } = renderHook(() => useParkedDrafts(drafts));
  await waitFor(() => expect(result.current).toHaveLength(1));
  expect(result.current[0]).toMatchObject({ id: 'parked', parkedAt: at, itemCount: 2, totalMinor: 600, currency: 'USD',
    lines: [{ productId: '80', quantity: 2, name: 'Espresso' }] });
  await act(async () => { await drafts.insert(draft('later', { unfinished: { at: '2026-12-21T10:00:00.000Z' } }, '')); });
  await waitFor(() => expect(result.current.map(cart => [cart.id, cart.parkedAt])).toEqual(
    expect.arrayContaining([['parked', at], ['later', '2026-12-21T10:00:00.000Z']])));
});

test('stops watching on unmount, and lists nothing without an order store', async () => {
  const query = drafts.find();
  const watched = { active: 0 };
  vi.spyOn(drafts, 'find').mockReturnValue({ $: new Observable(subscriber => {
    const subscription = query.$.subscribe(subscriber);
    watched.active++;
    return () => { watched.active--; subscription.unsubscribe(); };
  }) } as never);
  const { result, rerender, unmount } = renderHook(({ from }) => useParkedDrafts(from), { initialProps: { from: undefined as RxCollection | undefined } });
  expect([result.current, watched.active]).toEqual([[], 0]);
  rerender({ from: drafts });
  expect(watched.active).toBe(2); // the list and the library's summaries
  unmount();
  expect(watched.active).toBe(0);
});

test("the number of parked drafts is saved under the order store's name", async () => {
  saveOpenCartCount('other', 3);
  await drafts.bulkInsert([draft('parked'), draft('live', { live: { sessionId: 's' } }),
    draft('discarded', { discarded: { at } }), { id: 'broken', data: '{', parkedAt: at }]);
  renderHook(() => useParkedDrafts(drafts));
  await waitFor(() => expect(loadOpenCartCounts()).toEqual({ other: 3, [db.name]: 1 }));
  await act(async () => { await drafts.insert(draft('later')); });
  await waitFor(() => expect(loadOpenCartCounts()).toEqual({ other: 3, [db.name]: 2 }));
  await act(async () => { await drafts.bulkRemove(['parked', 'later']); });
  await waitFor(() => expect(loadOpenCartCounts()).toEqual({ other: 3 }));
});

test('the number stays after an unmount', async () => {
  await drafts.insert(draft('parked'));
  const { unmount } = renderHook(() => useParkedDrafts(drafts));
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(1));
  unmount();
  expect(loadOpenCartCounts()[db.name]).toBe(1);
});

const paid = { id: 'four', method: 'cash', amountMinor: 400, tenderedMinor: 400, changeMinor: 0, currency: 'USD', takenAt: at };

test('a resumed draft that a mounted sale holds open is neither listed nor counted, until that sale goes away', async () => {
  // Only a sale with a payment of its own keeps its stored copy on a till without a session.
  await drafts.bulkInsert([draft('resumed', { payments: [paid] }), draft('waiting')]);
  const list = renderHook(() => useParkedDrafts(drafts));
  const listed = () => [list.result.current.map(cart => cart.id).sort(), loadOpenCartCounts()[db.name]];
  await waitFor(() => expect(listed()).toEqual([['resumed', 'waiting'], 2]));
  const till = renderHook(() => useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', drafts }),
    { wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, { ratesPpm: {}, pricesIncludeTax: false, children }) });
  await act(async () => { expect(await till.result.current.resume('resumed')).toBeNull(); });
  expect(till.result.current.order.id).toBe('resumed');
  await waitFor(() => expect(listed()).toEqual([['waiting'], 1]));
  expect(await drafts.findOne('resumed').exec()).not.toBeNull();
  till.unmount();
  await waitFor(() => expect(listed()).toEqual([['resumed', 'waiting'], 2]));
});

test('a change of a field the library does not summarise reaches the list', async () => {
  await drafts.bulkInsert([draft('parked'), draft('other')]);
  const { result } = renderHook(() => useParkedDrafts(drafts));
  await waitFor(() => expect(result.current).toHaveLength(2));
  const row = await drafts.findOne('parked').exec();
  await act(async () => { await row.incrementalPatch({ data: JSON.stringify({ ...JSON.parse(row.data), note: 'Collect Friday' }) }); });
  await waitFor(() => expect(result.current.map(cart => [cart.id, cart.note]).sort()).toEqual([['other', undefined], ['parked', 'Collect Friday']]));
});

const till = { sessionsOn: false, registerId: 'web', cartId: 'current' };
const live = { sessionId: 's', registerId: 'web', at: '2026-12-21T10:00:00.000Z' };
const held = { live, payments: [paid] };
const note = { paymentId: 'four', method: 'cash', amountMinor: 400, at };

test.each([false, true])('K-1 a sale left open on a till without a session is listed and marked (sessionsOn: %s)', async sessionsOn => {
  await drafts.bulkInsert([draft('open', { open: { at } }), draft('another', { open: { at }, parkedBy: '9' }), draft('parked')]);
  const { result } = renderHook(() => useParkedDrafts(drafts, { sessionsOn, registerId: 'web', cartId: 'other' }));
  await waitFor(() => expect(result.current.map(row => row.id).sort()).toEqual(['another', 'open', 'parked']));
  for (const row of result.current) {
    if (row.id === 'parked') expect('leftOpen' in row).toBe(false);
    else expect(row).toMatchObject({ leftOpen: true });
  }
});

test('K-2 an open copy is left out while it is the sale on screen', async () => {
  await drafts.bulkInsert([draft('open', { open: { at } }), draft('parked')]);
  const { result } = renderHook(() => useParkedDrafts(drafts, { ...till, cartId: 'open' }));
  await waitFor(() => expect(result.current.map(row => row.id)).toEqual(['parked']));
});

test('K-3 an unfinished sale of an earlier session is marked; a discarded open copy is not listed', async () => {
  await drafts.bulkInsert([draft('earlier', { unfinished: { sessionId: 's', at } }), draft('discarded', { open: { at }, discarded: { at } })]);
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  await waitFor(() => expect(result.current).toHaveLength(1));
  expect(result.current[0]).toMatchObject({ id: 'earlier', leftOpen: true });
});

test('K-4 a live copy shown while sessions are off is marked', async () => {
  await drafts.insert(draft('sale', held));
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  await waitFor(() => expect(result.current).toHaveLength(1));
  expect(result.current[0]).toMatchObject({ id: 'sale', leftOpen: true });
});

test('K-5 a sale parked again loses the mark', async () => {
  await drafts.insert(draft('sale', { open: { at } }));
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  await waitFor(() => expect(result.current).toMatchObject([{ id: 'sale', leftOpen: true }]));
  await act(async () => { await drafts.upsert(draft('sale')); });
  await waitFor(() => {
    expect(result.current.map(row => row.id)).toEqual(['sale']);
    expect('leftOpen' in result.current[0]).toBe(false);
  });
});

test('D-1 parked and live drafts list the stored paid and due amounts with sessions off', async () => {
  const amounts = { paidMinor: 400, balanceDueMinor: 600 };
  await drafts.bulkInsert([draft('parked', amounts, at, 500), draft('sale', { ...held, ...amounts }, at, 500)]);
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  await waitFor(() => expect(result.current).toHaveLength(2));
  expect(result.current.find(row => row.id === 'parked')).toMatchObject(amounts);
  expect(result.current.find(row => row.id === 'sale')).toMatchObject(amounts);
});

test.each<[string, object, typeof till, boolean]>([
  ['B in the cart', held, { ...till, cartId: 'sale' }, false],
  ['C sessions on', held, { ...till, sessionsOn: true }, false],
  ['C2 sessions on, draft names no register', { live: { sessionId: 's', at }, payments: [paid] }, { ...till, sessionsOn: true }, false],
  ['D cancelled', { live, payments: [{ ...paid, status: 'voided' }] }, till, true],
  ['D failed', { live, payments: [{ ...paid, status: 'failed' }] }, till, true],
  ['E entered', { live: { sessionId: 's', at }, enteredPayment: { paymentId: 'four', method: 'cash', amountMinor: 400, at } }, till, true],
  ['E2 entered is text', { live, enteredPayment: 'cash' }, till, false],
  ['E3 entered is a list', { live, enteredPayment: [1] }, till, false],
  ['F unpaid', { live }, till, false],
  ['G reopened', { live, payments: [{ ...paid, reopened: true }] }, till, false],
  ['H another register', { ...held, live: { ...live, registerId: 'other' } }, till, false],
  ['I discarded', { ...held, discarded: { at } }, till, false],
  ['T-9 mark with an empty register id', { ...held, live: { ...live, registerId: '' } }, till, false],
  ['T-9 mark with a number as register id', { ...held, live: { ...live, registerId: 5 } }, till, false],
  ['T-9 good note, all fields', { live, enteredPayment: { ...note, method: 'external', registerId: 'web', methodId: 'pos_card', reference: '12' } }, till, true],
  ['U-1 damaged note, a broken payment beside a taken one', { live, enteredPayment: {}, payments: [null, paid] }, till, true],
  ['U-2 a broken payment beside a taken one', { live, payments: [null, paid] }, till, true],
  ['U-3 a broken payment after a reopened one', { live, payments: [{ ...paid, reopened: true }, null] }, till, true],
  ['U-4 payments are text', { live, payments: 'text' }, till, true],
  ['U-4 payments are null', { live, payments: null }, till, true],
  ['U-4 payments are an object', { live, payments: {} }, till, true],
  ['U-5 damaged note, a taken payment', { live, enteredPayment: {}, payments: [paid] }, till, true],
  ['U-6 note is null, a taken payment', { live, enteredPayment: null, payments: [paid] }, till, true],
  ['U-7 damaged note, a reopened payment, as today', { live, enteredPayment: {}, payments: [{ ...paid, reopened: true }] }, till, true],
  ['U-9 a broken payment, another register', { live: { ...live, registerId: 'other' }, payments: [null, paid] }, till, false],
  ['U-10 a broken payment, sessions on', { live, payments: [null, paid] }, { ...till, sessionsOn: true }, false],
  ['T-9 damaged note, no payments, as today', { live, enteredPayment: {} }, till, true],
  ['U-8 note with an amount below 0, as today', { live, enteredPayment: { ...note, amountMinor: -400 } }, till, true],
  ['A-1 damaged note, a payment only in the copy kept before tax was taken off, as today', { live, enteredPayment: {}, payments: [], exemptedFrom: { payments: [paid] } }, till, true],
  ['A-2 note is a list, no payments, as today', { live, enteredPayment: [note] }, till, false],
])('#955 %s', async (_row, data, options, shown) => {
  await drafts.insert(draft('sale', data, at, 500));
  saveOpenCartCount(db.name, 3);
  const { result } = renderHook(() => useParkedDrafts(drafts, options));
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(shown ? 1 : undefined));
  expect(result.current.map(cart => cart.id)).toEqual(shown ? ['sale'] : []);
});

test('#955 J malformed live records leave the other rows visible', async () => {
  const broken = [{}, { sessionId: 's' }, { at }, { ...live, at: '' }, { ...live, sessionId: '' },
    { ...live, at: 1 }, { ...live, sessionId: 1 }];
  await drafts.bulkInsert([draft('parked'), ...broken.map((live, i) => draft(String(i), { ...held, live }))]);
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(1));
  expect(result.current.map(cart => cart.id)).toEqual(['parked']);
});

test('#955 K parked and paid live drafts appear once each, with their own times', async () => {
  await drafts.bulkInsert([draft('parked'), draft('sale', held, at, 500)]);
  saveOpenCartCount(db.name, 3);
  const writes = vi.spyOn(localStorage, 'setItem');
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  expect(loadOpenCartCounts()[db.name]).toBe(3);
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(2));
  expect(writes).toHaveBeenCalledOnce();
  expect(result.current.map(cart => [cart.id, cart.parkedAt, cart.totalMinor]).sort()).toEqual([
    ['parked', at, 600], ['sale', live.at, 1000],
  ]);
});

test('#955 changing cart, session setting or register keeps other rows on every render without another read', async () => {
  await drafts.bulkInsert([draft('parked'), draft('sale', held, at, 500)]);
  const find = vi.spyOn(drafts, 'find');
  const renders: string[][] = [];
  const { rerender, result } = renderHook(options => {
    const ids = useParkedDrafts(drafts, options).map(cart => cart.id).sort();
    renders.push(ids);
    return ids;
  }, { initialProps: { ...till, sessionsOn: true } });
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(1));
  const reads = find.mock.calls.length;
  renders.length = 0;
  for (const options of [till, { ...till, cartId: 'sale' }, till, { ...till, registerId: 'other' }, till]) {
    rerender(options);
    const expected = options === till ? ['parked', 'sale'] : ['parked'];
    expect(result.current).toEqual(expected);
    expect(loadOpenCartCounts()[db.name]).toBe(expected.length);
  }
  for (const ids of renders) expect(ids).toContain('parked');
  expect(find).toHaveBeenCalledTimes(reads);
});

test("#955 another store's drafts are never shown or counted under this store's name", async () => {
  const other = await createRxDatabase({ name: `drafts_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  try {
    const { drafts: empty } = await other.addCollections({ drafts: { schema: orderDraftSchema } });
    await drafts.insert(draft('parked'));
    saveOpenCartCount(other.name, 3);
    const renders: [RxCollection, string[]][] = [];
    const { rerender } = renderHook(({ from }) => {
      const ids = useParkedDrafts(from).map(cart => cart.id);
      renders.push([from, ids]);
      return ids;
    }, { initialProps: { from: drafts } });
    await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(1));
    rerender({ from: empty });
    expect(loadOpenCartCounts()[other.name]).toBe(3);
    await waitFor(() => expect(loadOpenCartCounts()[other.name]).toBeUndefined());
    for (const [from, ids] of renders) if (from === empty) expect(ids).toEqual([]);
  } finally {
    await other.close();
  }
});

const two = { ...paid, id: 'two' };
const later = '2026-12-20T11:00:00.000Z';
/** A stored order of the sale `saleId` with these payments, as far as the list reads it. */
const order = (id: string, saleId: string, payments: unknown) => ({ id, saleId, payments, createdAt: at, updatedAt: at, currency: 'USD', pricesIncludeTax: false,
  lines: [], subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 1000, customer: null, syncStatus: 'applied', commandId: id }) as unknown as PosOrder;
const finishing = (...payments: unknown[]) => order('o', 'sale', payments);

// The base case is proof: one payment, held by one order, read for just this sale. Each row differs from it in one thing.
const asked = { orders: {} as RxCollection<PosOrder>, sales: '["sale"]' };
type Case = { payments?: unknown; note?: unknown; found?: unknown[]; answer?: Partial<OrdersRead> | null; more?: object };
/** What a tax-exempt draft holds besides: the sale before tax was taken off, with its own list of payments. */
const exempt = (payments: unknown) => ({ taxExempt: true, exemptedFrom: { payments } });
const proves = ({ payments = [paid], note: enteredPayment, found = [finishing(paid)], answer = {}, more }: Case) => provesFinished(
  { live, payments, enteredPayment, ...more } as unknown as DraftData, 'sale', answer ? { ...asked, found: found as PosOrder[], ...answer } : undefined, asked);

test.each<[string, Case]>([
  ['matched payment', {}],
  ['a matched and a voided one', { payments: [paid, { ...two, status: 'voided' }] }],
  ["the note's payment held, no payment of the draft", { payments: [], note }],
  ['payments in two orders', { payments: [paid, two], found: [finishing(paid), order('p', 'sale', [two])] }],
  ["a reader's payment with another time", { payments: [{ ...paid, captureMode: 'server' }], found: [finishing({ ...paid, takenAt: later })] }],
  ['a draft payment without a time', { payments: [{ ...paid, takenAt: undefined }] }],
  ["an order under the sale's own id beside the one that finished it", { found: [order('sale', 'sale', null), finishing(paid)] }],
  ['an exempt sale, both lists held', { more: exempt([paid]) }],
  ['an exempt sale whose payment is only in the inner list, held', { payments: [], more: exempt([paid]) }],
])('#1085 P proof: %s', (_row, data) => { expect(proves(data)).toBe(true); });

test.each<[string, Case]>([
  ['no answer', { answer: null }],
  ['answer for another collection', { answer: { orders: {} as RxCollection<PosOrder> } }],
  ['answer for another set', { answer: { sales: '["other","sale"]' } }],
  ['no order', { found: [] }],
  ["only an order under the sale's own id", { found: [order('sale', 'sale', [paid])] }],
  ['an order of another sale', { found: [order('o', 'other', [paid])] }],
  ['other payment id', { found: [finishing(two)] }],
  ['same id, other time', { found: [finishing({ ...paid, takenAt: later })] }],
  ['one of two payments', { payments: [paid, two] }],
  ['stored payment voided', { found: [finishing({ ...paid, status: 'voided' })] }],
  ['stored payment pending', { found: [finishing({ ...paid, status: 'pending' })] }],
  ['a second payment pending, not held', { payments: [paid, { ...two, status: 'pending' }] }],
  ['a second payment authorized, not held', { payments: [paid, { ...two, status: 'authorized' }] }],
  ['a second payment failed, not held', { payments: [paid, { ...two, status: 'failed' }] }],
  ['note damaged though its payment is held', { note: { ...note, amountMinor: '400' } }],
  ['note null', { note: null }],
  ['note not held', { note: { ...note, paymentId: 'two' } }],
  ["the note's payment voided in the order", { payments: [], note, found: [finishing({ ...paid, status: 'voided' })] }],
  ['draft payments null', { payments: null, note }],
  ['draft payments [null]', { payments: [null], note }],
  ['draft payments not a list', { payments: {}, note }],
  ['neither payment has an id', { payments: [{ ...paid, id: undefined }], found: [finishing({ ...paid, id: undefined })] }],
  ['a payment with an empty id, and a stored one with an empty id', { payments: [{ ...paid, id: '' }], found: [finishing({ ...paid, id: '' })] }],
  ['stored payments null', { payments: [], found: [order('o', 'sale', null)] }],
  ['stored payments [null]', { payments: [], found: [finishing(null)] }],
  ['a damaged order beside a good one that holds everything', { found: [finishing(paid), order('p', 'sale', null)] }],
  ['an order with a damaged payment beside a good one', { found: [finishing(paid), order('p', 'sale', ['cash'])] }],
  ['stored order itself null', { found: [null, finishing(paid)] }],
  ['an exempt sale, money only in the inner list, not held', { payments: [], more: exempt([two]) }],
  ['an exempt sale, the inner list holds one payment more', { more: exempt([paid, two]) }],
  ['an exempt sale, the outer list holds one payment more', { payments: [paid, two], more: exempt([paid]) }],
  ['an exempt sale, the inner list null', { more: exempt(null) }],
  ['an exempt sale, the inner list [null]', { more: exempt([null]) }],
  ['an exempt sale without its inner copy', { more: { taxExempt: true } }],
  ['an inner copy of null', { more: { exemptedFrom: null } }],
  ['an inner copy on a sale not marked exempt, its money not held', { more: { exemptedFrom: { payments: [two] } } }],
  // Guards: the rule was right about these four before they were written down.
  ['no payment at all and no order', { payments: [], found: [] }],
  ['only a voided payment and no order', { payments: [{ ...paid, status: 'voided' }], found: [] }],
  ["the draft's payments stored as one voided payment, not a list", { payments: { ...paid, status: 'voided' } }],
  ['an exempt sale, its inner payments stored as one voided payment, not a list', { more: exempt({ ...two, status: 'voided' }) }],
])('#1085 P doubt: %s', (_row, data) => { expect(proves(data)).toBe(false); });

/** The real order collection with these orders, and the reads of its storage. */
async function orderStore(...stored: PosOrder[]) {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert(stored);
  const reads = vi.spyOn(orders.storageInstance, 'query');
  /** Waits for this many reads, and then until the list has taken their answers. */
  const asked = async (times = 1) => {
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(times));
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 50); }));
    expect(reads).toHaveBeenCalledTimes(times);
  };
  const hang = () => { reads.mockImplementationOnce(() => new Promise(() => {})); };
  return { orders, reads, asked, hang };
}
const list = (orders?: RxCollection<PosOrder> | null, more: object = {}) => {
  const { result, rerender, unmount } = renderHook(options => useParkedDrafts(drafts, options), { initialProps: { ...till, orders, ...more } });
  return { rerender, unmount, ids: () => result.current.map(cart => cart.id).sort() };
};
const add = (...rows: ReturnType<typeof draft>[]) => act(async () => { await drafts.bulkInsert(rows); });
const sale = draft('sale', held, at, 500);
const other = draft('other', held, at, 500);

/** The list after a good answer that hides its one sale; `more` are orders of sales that are not listed. */
async function hidden(...more: PosOrder[]) {
  const store = await orderStore(finishing(paid), ...more);
  await add(sale);
  saveOpenCartCount(db.name, 3);
  const shown = list(store.orders);
  await store.asked();
  expect([shown.ids(), loadOpenCartCounts()[db.name]]).toEqual([[], undefined]);
  return { ...store, ...shown };
}

test('#1085 H a finished sale leaves the list and the count; an open one and a parked one stay', async () => {
  const { orders, asked } = await orderStore(finishing(paid), order('p', 'parked', [paid]));
  await add(sale, other, draft('parked', { payments: [paid] }));
  const { ids } = list(orders);
  await asked();
  expect([ids(), loadOpenCartCounts()[db.name]]).toEqual([['other', 'parked'], 2]);
});

test('#1085 H an exempt sale of the library: it goes once its order holds its money', async () => {
  const exemptDraft = (id: string) => {
    const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
    builder.addLine({ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 500, currency: 'USD' } });
    builder.addPayment({ id: paid.id, method: 'cash', amountMinor: paid.amountMinor, takenAt: paid.takenAt });
    builder.setTaxExempt(true);
    return { id, data: JSON.stringify({ ...builder.getSnapshot(), id, live }), parkedAt: at };
  };
  const taken = [expect.objectContaining({ id: paid.id, amountMinor: paid.amountMinor, takenAt: paid.takenAt })];
  expect(JSON.parse(exemptDraft('sale').data)).toMatchObject({ taxExempt: true, payments: taken, exemptedFrom: { payments: taken } });
  const { orders, asked } = await orderStore(finishing(paid));
  await add(exemptDraft('sale'));
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual([]);
  await add(exemptDraft('other'));
  await asked(2);
  expect(ids()).toEqual(['other']);
});

test('#1085 H the first read hangs: listed', async () => {
  const { orders, asked, hang } = await orderStore(finishing(paid));
  hang();
  await add(sale);
  const { ids } = list(orders);
  await asked();
  expect([ids(), loadOpenCartCounts()[db.name]]).toEqual([['sale'], 1]);
});

test.each(['rejects', 'throws'])('#1085 H the read %s: listed, and the next change of the set asks again', async how => {
  const { orders, reads, asked } = await orderStore(finishing(paid));
  if (how === 'rejects') reads.mockRejectedValueOnce(new Error('disk'));
  else reads.mockImplementationOnce(() => { throw new Error('disk'); });
  await add(sale);
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual(['sale']);
  await add(other);
  await asked(2);
  expect(ids()).toEqual(['other']);
});

test('#1085 H a later read fails: listed again', async () => {
  const { orders, reads, asked, ids } = await hidden();
  reads.mockRejectedValueOnce(new Error('disk'));
  await act(async () => { await orders.insert(order('p', 'another', [])); });
  await asked(2);
  expect(ids()).toEqual(['sale']);
});

test('#1085 H a second read hangs while the set changed: listed', async () => {
  const { asked, hang, ids } = await hidden();
  hang();
  await add(other);
  await asked(2);
  expect(ids()).toEqual(['other', 'sale']);
});

test('#1085 H the order arrives later: the row goes', async () => {
  const { orders, asked } = await orderStore();
  await add(sale);
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual(['sale']);
  await act(async () => { await orders.insert(finishing(paid)); });
  await asked(2);
  expect(ids()).toEqual([]);
});

test('#1085 H its stored order is removed while the next read hangs: listed again', async () => {
  const { orders, asked, hang, ids } = await hidden();
  hang();
  await act(async () => { await orders.bulkRemove(['o']); });
  await asked(2);
  expect([ids(), loadOpenCartCounts()[db.name]]).toEqual([['sale'], 1]);
});

// A guard: the list was right about this before it was written down.
test('#1085 H an order of another sale is removed while the next read hangs: the finished sale stays hidden', async () => {
  const { orders, asked, hang, ids } = await hidden(order('x', 'elsewhere', [two]));
  hang();
  await act(async () => { await orders.bulkRemove(['x']); });
  await asked(2);
  expect([ids(), loadOpenCartCounts()[db.name]]).toEqual([[], undefined]);
});

test('#1085 H sessions off, on, off with the last read hanging: listed', async () => {
  const { orders, asked, hang, ids, rerender } = await hidden();
  hang();
  rerender({ ...till, orders, sessionsOn: true });
  rerender({ ...till, orders });
  await asked(2);
  expect(ids()).toEqual(['sale']);
});

test('#1085 H set A, B, A with the later reads hanging: listed', async () => {
  const { asked, hang, ids } = await hidden();
  hang();
  await add(other);
  await asked(2);
  hang();
  await act(async () => { await drafts.bulkRemove(['other']); });
  await asked(3);
  expect(ids()).toEqual(['sale']);
});

test.each([undefined, null])('#1085 H no order collection (%s): listed, also after a good answer', async none => {
  const { ids, rerender } = await hidden();
  rerender({ ...till, orders: none });
  expect(ids()).toEqual(['sale']);
  cleanup();
  const fresh = list(none);
  await waitFor(() => expect(fresh.ids()).toEqual(['sale']));
});

test('#1085 H sessions on, and the sale in the cart: no read', async () => {
  const { orders, reads } = await orderStore(finishing(paid));
  await add(sale, draft('parked'));
  for (const more of [{ cartId: 'sale' }, { sessionsOn: true }]) {
    const { ids, unmount } = list(orders, more);
    await waitFor(() => expect(ids()).toEqual(['parked']));
    unmount();
  }
  expect(reads).not.toHaveBeenCalled();
});

test("#1085 H a draft's change inside the same set is judged without a new read", async () => {
  const { asked, ids } = await hidden();
  const row = await drafts.findOne('sale').exec();
  await act(async () => { await row.incrementalPatch({ data: JSON.stringify({ ...JSON.parse(row.data), payments: [paid, two] }) }); });
  await waitFor(() => expect(ids()).toEqual(['sale'])); // it now holds a payment the order lacks
  await asked(1);
});

test('#1085 H a damaged stored order and a damaged draft break nothing, and the other rows are right', async () => {
  const { orders, asked } = await orderStore(finishing(paid), order('p', 'other', null), order('q', 'noted', [paid]));
  await add(sale, other, draft('noted', { live, enteredPayment: note, payments: null }), draft('parked'));
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual(['noted', 'other', 'parked']);
});

/** The order `o` of `sale` as the store refused it. The library reopens it as a draft under the order's own id, `o`. */
const refused = { ...finishing(paid), syncStatus: 'rejected', error: { code: 'total_mismatch', message: 'x' } } as PosOrder;
/** That draft once it holds money of its own: only then does the library give it its `live` mark. */
const corrected = (more: object) => draft('o', { live, payments: [{ ...paid, reopened: true }], ...more }, at, 500);
const withTwo = { payments: [{ ...paid, reopened: true }, two] };

test('#1113 R-1 a refused sale reopened by the library is listed', async () => {
  const line = { id: 'l', productId: '80', variantId: '80', name: 'Espresso', sku: '', quantity: 2, unitPriceMinor: 200, discountMinor: 0, netMinor: 400, taxLines: [] };
  const { orders, reads, asked } = await orderStore({ ...refused, lines: [line], subtotalMinor: 400, totalMinor: 400 });
  await reopenRefusedOrder('o', { orders, drafts, sessions: await addRegisterSessionCollection(db), taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  const reopened = JSON.parse((await drafts.findOne('o').exec()).data);
  expect(reopened).toMatchObject({ id: 'o', totalMinor: 400, payments: [{ amountMinor: 400, takenAt: at, reopened: true }] });
  expect(reopened.live).toBeUndefined();
  await add(sale); // the orders are read only for a sale with a live mark
  reads.mockClear(); // the library's own reads
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual(['o']);
  expect((await orders.findOne('o').exec())!.toJSON()).toMatchObject({ saleId: 'sale', syncStatus: 'rejected' });
});

test.each<[string, object]>([
  ['a payment', withTwo],
  ['a pending payment', { payments: [{ ...paid, reopened: true }, { ...two, status: 'pending' }] }],
  ['an entered payment', { enteredPayment: { ...note, paymentId: 'two' } }],
])('#1113 R-2 a refused sale open again stays listed once it holds money of its own: %s', async (_row, more) => {
  const { orders, asked } = await orderStore(refused);
  await add(corrected(more));
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual(['o']);
});

test('#1113 R-3 the sale it was made from stays hidden beside it', async () => {
  const { orders, asked } = await orderStore(refused);
  await add(sale, corrected(withTwo));
  const { ids } = list(orders);
  await asked();
  expect(ids()).toEqual(['o']);
  // Only until the library marks the order `reopenedAt`, its last step: from then on the draft alone stands for it.
  const { result } = renderHook(() => useRefusedOrders(orders));
  await waitFor(() => expect(result.current.map(({ id }) => id)).toEqual(['o']));
});

test('#1113 R-4 it goes once the corrected sale is finished', async () => {
  const { orders, asked } = await orderStore(refused, order('n', 'o', [paid, two]));
  await add(corrected(withTwo));
  const { ids } = list(orders);
  await asked();
  expect([ids(), loadOpenCartCounts()[db.name]]).toEqual([[], undefined]);
});

const [espresso] = JSON.parse(draft('sale').data).lineItems;
const { discounts: _discounts, ...noDiscounts } = espresso;
/** The list as it stands once it has `count` rows. */
async function listedRows(rows: { id: string; data: string }[], count = 1) {
  await drafts.bulkInsert(rows);
  const { result } = renderHook(() => useParkedDrafts(drafts, till));
  await waitFor(() => expect(result.current).toHaveLength(count));
  return result.current;
}

test.each<[string, object]>([
  ['missing lines', { lineItems: undefined }],
  ['lines that are no list', { lineItems: 'x' }],
  ['an empty line', { lineItems: [null] }],
  ['a line without discounts', { lineItems: [noDiscounts] }],
  ['missing discounts', { discounts: undefined }],
  ['an empty fee', { fees: [null] }],
])('#1112 a parked sale is listed though %s cannot be read', async (_why, damage) => {
  expect(await listedRows([draft('sale', damage)])).toMatchObject([
    { id: 'sale', parkedAt: at, totalMinor: 600, currency: 'USD', itemCount: 0, lines: [], damaged: true }]);
});

test('#1112 a sale left open with a payment is listed with its time and the amount taken', async () => {
  expect(await listedRows([draft('sale', { ...held, paidMinor: 400, balanceDueMinor: 200, lineItems: undefined }, '')])).toMatchObject([
    { id: 'sale', parkedAt: live.at, paidMinor: 400, balanceDueMinor: 200, leftOpen: true, damaged: true }]);
});

test('#1112 only readable parts reach the list', async () => {
  const [row] = await listedRows([draft('sale', { totalMinor: '600', currency: 7, customer: { id: 5, name: null }, paidMinor: 'x',
    balanceDueMinor: null, lineItems: undefined, createdAt: 3 }, '')]);
  expect(row).toEqual({ id: 'sale', parkedAt: '', lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0, damaged: true });
});

test("#1112 a readable customer's name is kept", async () => {
  const [row] = await listedRows([draft('sale', { customer: { id: '4', name: 'Vera Vat', email: 7 }, lineItems: undefined })]);
  expect(row.customer).toEqual({ id: '4', name: 'Vera Vat' });
});

test('#1112 a discarded sale with unreadable lines stays out', async () => {
  const rows = await listedRows([draft('approved', { discarded: { at, sessionId: 's', approvedBy: '2' }, lineItems: undefined }),
    draft('discarded', { discarded: { at }, lineItems: undefined }), draft('readable')]);
  expect(rows.map(row => row.id)).toEqual(['readable']);
});

test('#1112 a list, a number and a text in the place of a sale stay out', async () => {
  const rows = await listedRows([...['[]', '3', '"x"'].map((data, index) => ({ id: `odd${index}`, data, parkedAt: at })), draft('readable')]);
  expect(rows.map(row => row.id)).toEqual(['readable']);
});

test('#1112 a readable sale is not marked', async () => {
  const [row] = await listedRows([draft('sale')]);
  expect('damaged' in row).toBe(false);
});

test('#1112 a damaged sale counts', async () => {
  await listedRows([draft('readable'), draft('damaged', { lineItems: undefined })], 2);
  await waitFor(() => expect(loadOpenCartCounts()[db.name]).toBe(2));
});
