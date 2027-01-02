import { createElement, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { Observable } from 'rxjs';
import { createOrderBuilder, orderDraftSchema, TaxProvider, useSale } from '@tallyui/pos';
import { loadOpenCartCounts, saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { useParkedDrafts } from '../lib/sale/use-parked-drafts';
import { memoryStorage } from './memory-storage';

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
