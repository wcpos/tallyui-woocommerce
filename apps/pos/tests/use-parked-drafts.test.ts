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
function draft(id: string, more: object = {}, parkedAt: string | undefined = at) {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  builder.addLine({ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' } });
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

test('a resumed draft that a mounted sale holds open is neither listed nor counted, until that sale goes away', async () => {
  // Only a sale with a payment of its own keeps its stored copy on a till without a session.
  const paid = { id: 'four', method: 'cash', amountMinor: 400, tenderedMinor: 400, changeMinor: 0, currency: 'USD', takenAt: at };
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
