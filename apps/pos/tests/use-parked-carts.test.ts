import { createElement, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { parkedCartSchema, parkedCartMigrationStrategies, type ParkedCart, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { useParkedCarts } from '../lib/sale/use-parked-carts';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { memoryStorage } from './memory-storage';

addRxPlugin(RxDBMigrationSchemaPlugin);
const a: ParkedCart = { id: 'a', parkedAt: '2026-11-15T10:00:00.000Z', lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0 };
const b: ParkedCart = { id: 'b', parkedAt: '2026-11-15T11:00:00.000Z', lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0 };
const c: ParkedCart = { id: 'c', parkedAt: '2026-11-15T12:00:00.000Z', lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0 };
let db: RxDatabase;
let collection: ParkedCartCollection;
let key: string;
let status: OnlineStatus;
const wrapper = ({ children }: { children: ReactNode }) => createElement(OnlineStatusContext.Provider, { value: { status } }, children);
const remove = vi.fn<() => Promise<void>>();
const query = { remove } as unknown as ReturnType<typeof collection.findOne>;

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  status = 'offline';
  remove.mockReset().mockRejectedValue(new Error('disk full'));
  db = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  const { parked_carts } = await db.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  collection = parked_carts;
  key = `tallywoo.parked-left-over.${db.name}`;
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.remove();
});

test('parks and discards carts without a collection', async () => {
  const { result } = renderHook(() => useParkedCarts());
  await act(() => result.current.park(a));
  await act(() => result.current.park(b));
  expect(result.current.parked.map(cart => cart.id)).toEqual(['b', 'a']);
  await act(() => result.current.park(c));
  await act(() => result.current.discard(a.id));
  expect(result.current.parked.map(cart => cart.id)).toEqual(['c', 'b']);
  await act(() => result.current.discard(c.id));
  expect(result.current.parked.map(cart => cart.id)).toEqual(['b']);
  await act(() => result.current.discard(b.id));
  expect(result.current.parked).toEqual([]);
});

test('follows collection order and persists parks and discards', async () => {
  const { result } = renderHook(() => useParkedCarts(collection));
  await act(() => result.current.park(b));
  await act(() => result.current.park(a));
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['b', 'a']));
  expect((await collection.find().exec()).map(doc => doc.id).sort()).toEqual(['a', 'b']);
  await act(() => result.current.park(c));
  await act(() => result.current.discard(a.id));
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['c', 'b']));
  expect((await collection.find().exec()).map(doc => doc.id).sort()).toEqual(['b', 'c']);
  await act(() => result.current.discard(b.id));
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['c']));
  expect((await collection.find().exec()).map(doc => doc.id)).toEqual(['c']);
});

function savedCount() {
  return JSON.parse(localStorage.getItem('tallywoo.open_carts.v1') ?? '{}')[collection.database.name];
}

test('P1: parking and discarding update the saved count for this database', async () => {
  const { result } = renderHook(() => useParkedCarts(collection));
  await act(() => result.current.park(a));
  await act(() => result.current.park(b));
  expect(savedCount()).toBe(2);
  await act(() => result.current.discard(a.id));
  await waitFor(() => expect(savedCount()).toBe(1));
});

test('P2: park saves the count before resolving even after unmount', async () => {
  await collection.insert(a);
  const { result, unmount } = renderHook(() => useParkedCarts(collection));
  const store = result.current;
  unmount();
  await store.park(b);
  expect(savedCount()).toBe(2);
});

test('P3: a rejected recount still leaves the cart parked', async () => {
  const { result, unmount } = renderHook(() => useParkedCarts(collection));
  const store = result.current;
  unmount();
  const recount = collection.find();
  const exec = vi.spyOn(recount, 'exec').mockRejectedValueOnce(new Error('read failed'));
  vi.spyOn(collection, 'find').mockReturnValueOnce(recount);
  await expect(store.park(a)).resolves.toBeUndefined();
  expect(exec).toHaveBeenCalledOnce();
  expect((await collection.find().exec()).map(doc => doc.id)).toEqual(['a']);
});

test('P4: mounting saves the count of carts already in the collection', async () => {
  await collection.insert(a);
  renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(savedCount()).toBe(1));
});

test('P5: a retired cart left in storage stays out of the count through remount and park', async () => {
  await collection.insert(a);
  await collection.insert(b);
  const first = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(first.result.current.parked).toEqual([b, a]));
  vi.spyOn(collection, 'findOne').mockReturnValue(query);
  await act(async () => { await expect(first.result.current.retire(a.id)).rejects.toThrow('disk full'); });
  expect(savedCount()).toBe(1);
  first.unmount();
  const next = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(next.result.current.parked).toEqual([b]));
  expect(savedCount()).toBe(1);
  const store = next.result.current;
  next.unmount();
  await store.park(c);
  expect(savedCount()).toBe(2);
});

test('P6: a cart retired right after it was parked leaves the count, without the subscription', async () => {
  await collection.insert(a);
  const { result, unmount } = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(result.current.parked).toEqual([a]));
  const store = result.current;
  unmount();
  await store.park(b);
  expect(savedCount()).toBe(2);
  await store.retire(b.id);
  expect(savedCount()).toBe(1);
});

test('rejects failed inserts and keeps the stored carts', async () => {
  const { result } = renderHook(() => useParkedCarts(collection));
  await act(() => result.current.park(a));
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['a']));
  vi.spyOn(collection, 'insert').mockRejectedValue(new Error('disk full'));
  await expect(result.current.park(b)).rejects.toThrow('disk full');
  expect((await collection.find().exec()).map(doc => doc.id)).toEqual(['a']);
  expect(result.current.parked.map(cart => cart.id)).toEqual(['a']);
});

test('allows collection writes after unmount', async () => {
  const { unmount } = renderHook(() => useParkedCarts(collection));
  unmount();
  await collection.insert(a);
});

test('K1: retiring a cart removes its record and its mark', async () => {
  await collection.insert(a);
  const { result } = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(result.current.parked).toEqual([a]));
  await act(() => result.current.retire(a.id));
  expect(result.current.parked).toEqual([]);
  expect(await collection.find().exec()).toEqual([]);
  expect(localStorage.getItem(key)).toBeNull();
});

test('K2: a failed deletion stays hidden through a failed restart retry and succeeds on reconnect', async () => {
  await collection.insert(a);
  await collection.insert(b);
  const first = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(first.result.current.parked).toEqual([b, a]));
  const find = vi.spyOn(collection, 'findOne').mockReturnValue(query);
  await act(async () => { await expect(first.result.current.retire(a.id)).rejects.toThrow('disk full'); });
  expect(first.result.current.parked).toEqual([b]);
  expect(localStorage.getItem(key)).toBe('["a"]');
  first.unmount();

  const shown: string[] = [];
  const { result, rerender } = renderHook(() => {
    const store = useParkedCarts(collection);
    shown.push(...store.parked.map(cart => cart.id));
    return store;
  }, { wrapper });
  await waitFor(() => expect(result.current.parked).toEqual([b]));
  expect(remove).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(key)).toBe('["a"]');
  expect(await collection.find().exec()).toHaveLength(2);
  find.mockRestore();
  status = 'online-website-available';
  rerender();
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  expect((await collection.find().exec()).map(doc => doc.id)).toEqual(['b']);
  expect(shown).not.toContain('a');
});

test('K3: a restart deletes a cart whose first deletion never settled, without showing it', async () => {
  await collection.insert(a);
  const first = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(first.result.current.parked).toEqual([a]));
  remove.mockReturnValue(new Promise(() => {}));
  const find = vi.spyOn(collection, 'findOne').mockReturnValue(query);
  act(() => { void first.result.current.retire(a.id); });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(key)).toBe('["a"]');
  first.unmount();
  find.mockRestore();
  const shown: ParkedCart[] = [];
  renderHook(() => { shown.push(...useParkedCarts(collection).parked); });
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  expect(await collection.find().exec()).toEqual([]);
  expect(shown).toEqual([]);
});

test('K4: another database cannot clear the first till’s mark', async () => {
  await collection.insert(a);
  const first = renderHook(() => useParkedCarts(collection));
  vi.spyOn(collection, 'findOne').mockReturnValue(query);
  await act(async () => { await expect(first.result.current.retire(a.id)).rejects.toThrow('disk full'); });
  first.unmount();
  const second = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  const { parked_carts } = await second.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  await parked_carts.insert(b);
  const { result, unmount } = renderHook(() => useParkedCarts(parked_carts));
  await waitFor(() => expect(result.current.parked).toEqual([b]));
  expect(localStorage.getItem(key)).toBe('["a"]');
  unmount();
  await second.remove();
});

test('K5: a failed cashier discard leaves the cart available and writes no retirement mark', async () => {
  await collection.insert(a);
  const { result } = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(result.current.parked).toEqual([a]));
  vi.spyOn(collection, 'findOne').mockReturnValue(query);
  await expect(result.current.discard(a.id)).rejects.toThrow('disk full');
  expect(result.current.parked).toEqual([a]);
  expect(await collection.find().exec()).toHaveLength(1);
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  expect(keys.some(k => k?.startsWith('tallywoo.parked-left-over.'))).toBe(false);
  expect(savedCount()).toBe(1);
});

test('K6: without storage a retirement still deletes, and a failure stays hidden until unmount', async () => {
  const denied = () => { throw new Error('denied'); };
  vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied });
  await collection.insert(a);
  await collection.insert(b);
  const { result, unmount } = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(result.current.parked).toEqual([b, a]));
  await act(() => result.current.retire(b.id));
  expect((await collection.find().exec()).map(doc => doc.id)).toEqual(['a']);
  vi.spyOn(collection, 'findOne').mockReturnValue(query);
  await act(async () => { await expect(result.current.retire(a.id)).rejects.toThrow('disk full'); });
  expect(result.current.parked).toEqual([]);
  unmount();
  const next = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(next.result.current.parked).toEqual([a]));
});

test.each(['{"a":1}', 'not json', '["a",1]'])('K7: ignores broken marks %s', async value => {
  localStorage.setItem(key, value);
  await collection.insert(a);
  const { result } = renderHook(() => useParkedCarts(collection));
  await waitFor(() => expect(result.current.parked).toEqual([a]));
});

test('K8: reconnecting during a deletion does not ask for it twice', async () => {
  await collection.insert(a);
  const { result, rerender } = renderHook(() => useParkedCarts(collection), { wrapper });
  await waitFor(() => expect(result.current.parked).toEqual([a]));
  remove.mockReturnValue(new Promise(() => {}));
  vi.spyOn(collection, 'findOne').mockReturnValue(query);
  act(() => { void result.current.retire(a.id); });
  status = 'online-website-available';
  rerender();
  expect(remove).toHaveBeenCalledTimes(1);
});
