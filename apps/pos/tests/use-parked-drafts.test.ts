import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createOrderBuilder, orderDraftSchema } from '@tallyui/pos';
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
  const subscribe = query.$.subscribe.bind(query.$);
  vi.spyOn(drafts, 'find').mockReturnValue({ $: { subscribe: (next: never) => {
    const subscription = subscribe(next);
    watched.active++;
    return { unsubscribe: () => { watched.active--; subscription.unsubscribe(); } };
  } } } as never);
  const { result, rerender, unmount } = renderHook(({ from }) => useParkedDrafts(from), { initialProps: { from: undefined as RxCollection | undefined } });
  expect([result.current, watched.active]).toEqual([[], 0]);
  rerender({ from: drafts });
  expect(watched.active).toBe(1);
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
