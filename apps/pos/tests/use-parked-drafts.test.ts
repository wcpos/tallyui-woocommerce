import { createElement, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { Observable } from 'rxjs';
import { addPosOrderCollection, createOrderBuilder, orderDraftSchema, TaxProvider, useSale, type PosOrder } from '@tallyui/pos';
import { loadOpenCartCounts, saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { useParkedDrafts } from '../lib/sale/use-parked-drafts';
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
  ...([
    ['empty', {}], ['a list', [note]], ['no paymentId', { ...note, paymentId: undefined }], ['method', { ...note, method: 'bank' }],
    ['amount 0', { ...note, amountMinor: 0 }], ['amount 1.5', { ...note, amountMinor: 1.5 }], ['amount as text', { ...note, amountMinor: '400' }],
    ['no at', { ...note, at: undefined }], ['registerId', { ...note, registerId: 5 }], ['methodId', { ...note, methodId: 5 }], ['reference', { ...note, reference: 5 }],
    ['A-12 empty paymentId', { ...note, paymentId: '' }], ['A-12 paymentId', { ...note, paymentId: 4 }], ['A-12 empty at', { ...note, at: '' }], ['A-12 at', { ...note, at: 5 }],
  ] as [string, object][]).map(([name, enteredPayment]): [string, object, typeof till, boolean] => [`T-9 damaged note: ${name}`, { live, enteredPayment }, till, false]),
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

/** A stored order of the sale `saleId` with these payments, as far as the list reads it. */
const order = (id: string, saleId: string, ...payments: object[]) => ({ id, saleId, payments, createdAt: at, updatedAt: at, currency: 'USD', pricesIncludeTax: false,
  lines: [], subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 1000, customer: null, syncStatus: 'applied', commandId: id }) as unknown as PosOrder;
/** The real order collection with these orders, the reads of its storage, and a wait until they have all been answered. */
async function orderStore(...stored: PosOrder[]) {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert(stored);
  const reads = vi.spyOn(orders.storageInstance, 'query');
  const answered = async (times = 1) => {
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(times));
    await act(async () => {
      await Promise.allSettled(reads.mock.results.map(({ value }) => value));
      await new Promise(resolve => { setTimeout(resolve, 0); });
    });
  };
  return { orders, reads, answered };
}
const list = (orders?: RxCollection<PosOrder> | null, more: object = {}) => {
  const { result, rerender, unmount } = renderHook(options => useParkedDrafts(drafts, options), { initialProps: { ...till, orders, ...more } });
  return { rerender, unmount, ids: () => result.current.map(cart => cart.id).sort() };
};
const two = { ...paid, id: 'two' };
const later = '2026-12-20T11:00:00.000Z';

test.each<[string, object, PosOrder[], boolean]>([
  ['T-1 the stored order holds the payment', held, [order('o', 'sale', paid)], false],
  ['T-2 the stored order holds another payment', held, [order('o', 'sale', two)], true],
  ['T-3 the payment is voided in the stored order', held, [order('o', 'sale', { ...paid, status: 'voided' })], true],
  ["T-4 an order under the sale's own id does not count", held, [order('sale', 'sale', paid)], true],
  ['T-4 with a second order that holds the payment it is finished', held, [order('sale', 'sale', paid), order('o', 'sale', paid)], false],
  ['N-1 the order holds the payment of the note', { live, enteredPayment: note }, [order('o', 'sale', paid)], false],
  ['N-2 the order holds another payment than the note', { live, enteredPayment: note }, [order('o', 'sale', two)], true],
  ['N-3 a note the order lacks beside the matched payment', { ...held, enteredPayment: { ...note, paymentId: 'two' } }, [order('o', 'sale', paid)], true],
  ['N-4 the order holds the payment and the note', { ...held, enteredPayment: { ...note, paymentId: 'two' } }, [order('o', 'sale', paid, two)], false],
  ['N-5 a damaged note whose payment the order holds', { ...held, enteredPayment: { ...note, amountMinor: '600' } }, [order('o', 'sale', paid)], true],
  ['N-6 the payment of the note is voided in the order', { live, enteredPayment: note }, [order('o', 'sale', { ...paid, status: 'voided' })], true],
  ['T-5 a damaged note beside the matched payment', { ...held, enteredPayment: {} }, [order('o', 'sale', paid)], true],
  ['T-6 one of two payments', { live, payments: [paid, two] }, [order('o', 'sale', paid)], true],
  ['T-6 a matched and a voided payment', { live, payments: [paid, { ...two, status: 'voided' }] }, [order('o', 'sale', paid)], false],
  ['A-2 the order holds that id, taken at another time', held, [order('o', 'sale', { ...paid, takenAt: later })], true],
  ['A-3 the payment of the draft has no time', { live, payments: [{ ...paid, takenAt: undefined }] }, [order('o', 'sale', paid)], false],
  ['A-4 a reader payment, stored with another time', { live, payments: [{ ...paid, captureMode: 'server' }] }, [order('o', 'sale', { ...paid, captureMode: 'server', takenAt: later })], false],
  ['A-5 two payments, each in an order of its own', { live, payments: [paid, two] }, [order('o', 'sale', paid), order('p', 'sale', two)], false],
  ['A-6 the payment is pending in the stored order', held, [order('o', 'sale', { ...paid, status: 'pending' })], true],
  ['a payment that cannot be read', { live, payments: [paid, null] }, [order('o', 'sale', paid)], true],
])('#1085 %s', async (_row, data, stored, shown) => {
  const { orders, answered } = await orderStore(...stored);
  await drafts.insert(draft('sale', data, at, 500));
  saveOpenCartCount(db.name, 3);
  const { ids } = list(orders);
  await answered();
  expect([ids(), loadOpenCartCounts()[db.name]]).toEqual(shown ? [['sale'], 1] : [[], undefined]);
});

test.each(['rejects', 'throws'])('#1085 T-7 the read of the orders %s: the sale stays, until the next change of the sales asks again', async how => {
  const { orders, reads, answered } = await orderStore(order('o', 'sale', paid));
  const failure = new Error('disk');
  if (how === 'rejects') reads.mockRejectedValueOnce(failure);
  else reads.mockImplementationOnce(() => { throw failure; });
  await drafts.insert(draft('sale', held, at, 500));
  const { ids } = list(orders);
  await answered();
  expect(ids()).toEqual(['sale']);
  await act(async () => { await drafts.insert(draft('other', held, at, 500)); });
  await answered(2);
  expect(ids()).toEqual(['other']);
});

test.each([undefined, null])('#1085 T-7 without an order collection (%s) the sale stays', async orders => {
  await drafts.insert(draft('sale', held, at, 500));
  const { ids } = list(orders);
  await waitFor(() => expect(ids()).toEqual(['sale']));
});

test('#1085 T-8 only the finished one of two sales goes, and a change of a draft reads nothing again', async () => {
  const { orders, answered } = await orderStore(order('o', 'sale', paid));
  await drafts.bulkInsert([draft('sale', held, at, 500), draft('other', held, at, 500)]);
  const { ids } = list(orders);
  await answered();
  expect(ids()).toEqual(['other']);
  const row = await drafts.findOne('sale').exec();
  await act(async () => { await row.incrementalPatch({ data: JSON.stringify({ ...JSON.parse(row.data), payments: [paid, two] }) }); });
  await waitFor(() => expect(ids()).toEqual(['other', 'sale'])); // it now holds a payment the order lacks
  await answered();
});

test('#1085 T-8 no read for the sale in the cart alone, nor with sessions on', async () => {
  const { orders, reads } = await orderStore(order('o', 'sale', paid));
  await drafts.bulkInsert([draft('sale', held, at, 500), draft('parked')]);
  for (const more of [{ cartId: 'sale' }, { sessionsOn: true }]) {
    const { ids, unmount } = list(orders, more);
    await waitFor(() => expect(ids()).toEqual(['parked']));
    unmount();
  }
  expect(reads).not.toHaveBeenCalled();
});

test('#1085 a late answer for an earlier set of sales is ignored', async () => {
  const { orders, reads, answered } = await orderStore(order('o', 'sale', paid));
  let late!: () => void;
  reads.mockImplementationOnce(() => new Promise(resolve => { late = () => resolve({ documents: [] }); }));
  await drafts.insert(draft('sale', held, at, 500));
  const { ids } = list(orders);
  await waitFor(() => expect(reads).toHaveBeenCalledOnce());
  expect(ids()).toEqual(['sale']);
  await act(async () => { await drafts.insert(draft('other', held, at, 500)); });
  await waitFor(() => expect(ids()).toEqual(['other']));
  late();
  await answered(2);
  expect(ids()).toEqual(['other']);
});

test.each([['null', null], ['missing', undefined], ['no list', {}]])('#1085 A-1 payments %s beside a note the order holds: the sale stays and the list is drawn', async (_row, payments) => {
  const { orders, answered } = await orderStore(order('o', 'sale', paid));
  const damaged = draft('sale', { live, enteredPayment: note, payments }, at, 500);
  expect(JSON.parse(damaged.data).payments).toEqual(payments);
  await drafts.bulkInsert([damaged, draft('other', held, at, 500)]);
  const { ids } = list(orders);
  await answered();
  expect(ids()).toEqual(['other', 'sale']);
});

test('#1085 A-7 an order stored after the first answer takes the sale off the list, and its removal brings it back', async () => {
  const { orders, answered } = await orderStore();
  await drafts.insert(draft('sale', held, at, 500));
  const { ids } = list(orders);
  await answered();
  expect(ids()).toEqual(['sale']);
  await act(async () => { await orders.insert(order('o', 'sale', paid)); });
  await waitFor(() => expect(ids()).toEqual([]));
  await act(async () => { await orders.bulkRemove(['o']); });
  await waitFor(() => expect(ids()).toEqual(['sale']));
});

/** The list after a good answer that hides its one sale. */
async function hidden() {
  const store = await orderStore(order('o', 'sale', paid));
  await drafts.insert(draft('sale', held, at, 500));
  const shown = list(store.orders);
  await store.answered();
  expect(shown.ids()).toEqual([]);
  return { ...store, ...shown };
}

test('#1085 A-8 the answer for an earlier set of sales hides nothing while the next read hangs', async () => {
  const { reads, ids } = await hidden();
  reads.mockImplementationOnce(() => new Promise(() => {}));
  await act(async () => { await drafts.insert(draft('other', held, at, 500)); });
  await waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(ids()).toEqual(['other', 'sale']));
});

test('#1085 A-9 a later read that fails brings the sale back', async () => {
  const { orders, reads, answered, ids } = await hidden();
  reads.mockRejectedValueOnce(new Error('disk'));
  await act(async () => { await orders.insert(order('p', 'another')); });
  await answered(2);
  expect(ids()).toEqual(['sale']);
});

test('#1085 A-10 without the order collection the sale is listed again', async () => {
  const { rerender, ids } = await hidden();
  rerender({ ...till, orders: undefined });
  expect(ids()).toEqual(['sale']);
});

test('#1085 A-11 a parked sale stays, whatever the stored orders hold', async () => {
  const { orders, answered } = await orderStore(order('o', 'sale', paid), order('p', 'parked', paid));
  await drafts.bulkInsert([draft('sale', held, at, 500), draft('parked', { payments: [paid] })]);
  const { ids } = list(orders);
  await answered();
  expect(ids()).toEqual(['parked']);
});
