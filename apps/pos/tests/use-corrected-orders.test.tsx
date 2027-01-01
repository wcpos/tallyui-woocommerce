import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { oneCopyAtStart, startPass } from '../lib/sale/one-copy-at-start';
import { ORDER_STORE_OPEN_LIMIT_MS } from '../lib/sale/outbox-context';
import type { ParkedCartCollection } from '../lib/sale/parked-carts';
import { useCorrectedOrders } from '../lib/sale/use-corrected-orders';
import { applyTenderVoids } from '../lib/sale/voided-drafts';

vi.mock('../lib/sale/voided-drafts', () => ({ applyTenderVoids: vi.fn() }));
vi.mock('../lib/sale/one-copy-at-start', async original => {
  const real = await original<typeof import('../lib/sale/one-copy-at-start')>();
  return { ...real, oneCopyAtStart: vi.fn(real.oneCopyAtStart) };
});

const correct = vi.mocked(applyTenderVoids);
let warn: ReturnType<typeof vi.spyOn>;
/** The runs in order, each open until the test ends it. */
let runs: Array<{ orders: unknown; wanted?: () => boolean; end(): void; fail(error: Error): void }>;
beforeEach(() => {
  runs = [];
  startPass.runs.clear();
  vi.mocked(oneCopyAtStart).mockClear();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  correct.mockReset().mockImplementation((_drafts, _voids, orders, _books, wanted) => new Promise<void>((end, fail) => { runs.push({ orders, wanted, end, fail }); }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const store = (name = 'orders') => ({ database: { name, collections: { drafts: {}, tender_voids: {} } } }) as unknown as RxCollection<PosOrder>;
/** Mounts the hook; `drawn` holds the store every render gave, `failed` what it said beside it. */
function mount(first: RxCollection<PosOrder> | null, parkedCarts?: ParkedCartCollection, sessionsOn?: boolean) {
  const drawn: unknown[] = [];
  const failed: boolean[] = [];
  return { drawn, failed, ...renderHook(props => {
    const given = useCorrectedOrders(props.orders, props.parkedCarts, props.sessionsOn);
    drawn.push(given.orders);
    failed.push(given.failed);
  }, { initialProps: { orders: first, parkedCarts, sessionsOn } as { orders: typeof first; parkedCarts?: ParkedCartCollection; sessionsOn?: boolean } }) };
}
/** Ends or fails a run and lets everything that waits for it go on. */
const settle = (step: () => void) => act(async () => { step(); await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise(resolve => setTimeout(resolve, 0))); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

test('H-1 without an order store nothing is read', async () => {
  const { drawn } = mount(null);
  await settle(() => {});
  expect([drawn.every(given => given === undefined), runs.length]).toEqual([true, 0]);
});

test('H-2 a run that fails is tried once more; then the store is there', async () => {
  const orders = store();
  const { drawn } = mount(orders);
  const { drafts, tender_voids: voids } = orders.database.collections;
  expect(correct.mock.calls).toEqual([[drafts, voids, orders, orders.database.collections, expect.any(Function)]]);
  await settle(() => runs[0].fail(new Error('conflict')));
  expect([runs.length, drawn.at(-1)]).toEqual([2, undefined]);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(orders);
  expect([runs.length, warn.mock.calls.length]).toEqual([2, 0]);
});

test('H-3 after two failures the store is there all the same, with one warning', async () => {
  const orders = store();
  const { drawn } = mount(orders);
  await settle(() => runs[0].fail(new Error('first')));
  const second = new Error('second');
  await settle(() => runs[1].fail(second));
  await settle(() => {});
  expect(drawn.at(-1)).toBe(orders);
  expect(runs).toHaveLength(2);
  expect(warn.mock.calls).toEqual([[expect.any(String), second]]);
});

test('H-4 another store while the first run is pending: only its own run gives it', async () => {
  const [first, second] = [store(), store()];
  const { drawn, rerender } = mount(first);
  rerender({ orders: second });
  expect(runs.map(run => run.orders)).toEqual([first, second]);
  await settle(() => runs[0].end());
  expect(drawn.every(given => given === undefined)).toBe(true);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(second);
  expect(drawn).not.toContain(first);
});

test('H-5 another store after the first run: its first render gives no store', async () => {
  const [first, second] = [store(), store()];
  const { drawn, rerender } = mount(first);
  await settle(() => runs[0].end());
  expect(drawn.at(-1)).toBe(first);
  const before = drawn.length;
  rerender({ orders: second });
  expect(drawn.slice(before).map(given => given === undefined)).not.toContain(false);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(second);
});

test.each(['ends', 'fails'])('H-6 a run that %s after the unmount changes nothing', async how => {
  const { drawn, unmount } = mount(store());
  const before = drawn.length;
  unmount();
  await settle(() => how === 'ends' ? runs[0].end() : runs[0].fail(new Error('closed')));
  expect([drawn.length, runs.length, warn.mock.calls.length]).toEqual([before, 1, 0]);
});

test('H-7 the first store again after another: it waits for a new run', async () => {
  const [first, second] = [store(), store()];
  const { drawn, rerender } = mount(first);
  await settle(() => runs[0].end());
  rerender({ orders: second });
  const before = drawn.length;
  rerender({ orders: first });
  await settle(() => runs[1].end());
  expect(drawn.slice(before).every(given => given === undefined)).toBe(true);
  expect(runs.map(run => run.orders)).toEqual([first, second, first]);
  await settle(() => runs[2].end());
  expect(drawn.at(-1)).toBe(first);
});

test('H-8 the same store again after none: it waits for a new run', async () => {
  const orders = store();
  const { drawn, rerender } = mount(orders);
  await settle(() => runs[0].end());
  rerender({ orders: null });
  const before = drawn.length;
  rerender({ orders });
  await settle(() => {});
  expect([drawn.slice(before).every(given => given === undefined), runs.length]).toEqual([true, 2]);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(orders);
});

const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

test('H-9 a run that has not ended at the limit, both tries together, has failed; when it ends the store is there', async () => {
  fakeTimers();
  const orders = store();
  const { drawn, failed } = mount(orders);
  await pass(ORDER_STORE_OPEN_LIMIT_MS - 5_000);
  await settle(() => runs[0].fail(new Error('conflict')));
  await pass(4_999);
  expect([runs.length, failed.includes(true)]).toEqual([2, false]);
  await pass(1);
  expect([drawn.at(-1), failed.at(-1)]).toEqual([undefined, true]);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(orders);
  expect(failed.at(-1)).toBe(false);
});

test('H-10 another store after a run past the limit has not failed, and has its own limit', async () => {
  fakeTimers();
  const { failed, rerender } = mount(store());
  await pass(ORDER_STORE_OPEN_LIMIT_MS);
  expect(failed.at(-1)).toBe(true);
  const before = failed.length;
  rerender({ orders: store() });
  await pass(ORDER_STORE_OPEN_LIMIT_MS - 1);
  expect(failed.slice(before)).not.toContain(true);
  await pass(1);
  expect(failed.at(-1)).toBe(true);
});

test('H-11 the limit of a run that has ended changes nothing', async () => {
  fakeTimers();
  const orders = store();
  const { drawn, failed } = mount(orders);
  await settle(() => runs[0].end());
  await pass(ORDER_STORE_OPEN_LIMIT_MS);
  expect(drawn.at(-1)).toBe(orders);
  expect(failed).not.toContain(true);
});

test('H-12 a run is wanted until its screen is left', async () => {
  const wanted = () => runs.map(run => run.wanted?.());
  const { rerender, unmount } = mount(store());
  expect(wanted()).toEqual([true]);
  rerender({ orders: store() });
  expect(wanted()).toEqual([false, true]);
  unmount();
  expect(wanted()).toEqual([false, false]);
});

test('H-13 both tries fail, the second after the screen was left: nothing is said', async () => {
  const { unmount } = mount(store());
  await settle(() => runs[0].fail(new Error('first')));
  unmount();
  await settle(() => runs[1].fail(new Error('closed')));
  expect([runs.length, warn.mock.calls]).toEqual([2, []]);
});

test('H-14 a run that ends after its store was left does not take the next store away', async () => {
  const [first, second] = [store(), store()];
  const { drawn, failed, rerender } = mount(first);
  rerender({ orders: second });
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(second);
  await settle(() => runs[0].end());
  expect(drawn.at(-1)).toBe(second);
  expect(failed.at(-1)).toBe(false);
});

test('H-15 the limit of a store that was left does not take the next store away', async () => {
  fakeTimers();
  const [first, second] = [store(), store()];
  const { drawn, failed, rerender } = mount(first);
  rerender({ orders: second });
  await settle(() => runs[1].end());
  await pass(ORDER_STORE_OPEN_LIMIT_MS);
  expect(drawn.at(-1)).toBe(second);
  expect(failed).not.toContain(true);
});

/** An empty parked-carts collection whose reads wait for `open`. */
function heldCarts() {
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const query = vi.fn(() => gate.then(() => ({ documents: [] })));
  const carts = { database: { name: 'parked' }, find: () => ({ getPreparedQuery: () => ({}) }), storageInstance: { query } };
  return { carts: carts as unknown as ParkedCartCollection, query, open };
}

test.each([false, true])('#1052 H-10 the store is there only after the copies were checked (both corrections failed: %s)', async fails => {
  const [orders, { carts, query, open }] = [store(), heldCarts()];
  const { drawn } = mount(orders, carts, true);
  await settle(() => {});
  expect(query).not.toHaveBeenCalled();
  if (fails) await settle(() => runs[0].fail(new Error('first')));
  await settle(() => fails ? runs[1].fail(new Error('second')) : runs[0].end());
  expect([query.mock.calls.length, drawn.at(-1)]).toEqual([1, undefined]);
  await settle(open);
  expect(drawn.at(-1)).toBe(orders);
});

test('#1052 H-11 a screen left during the correction starts no check; the next one waits for the check of a screen that was left', async () => {
  const [orders, { carts, query, open }] = [store(), heldCarts()];
  const first = mount(orders, carts);
  first.unmount();
  await settle(() => runs[0].end());
  expect(oneCopyAtStart).not.toHaveBeenCalled();
  const second = mount(orders, carts);
  await settle(() => runs[1].end());
  second.unmount();
  const third = mount(orders, carts);
  await settle(() => runs[2].end());
  expect([query.mock.calls.length, second.drawn.at(-1), third.drawn.at(-1)]).toEqual([1, undefined, undefined]);
  await settle(open);
  expect([query.mock.calls.length, second.drawn.at(-1), third.drawn.at(-1)]).toEqual([1, undefined, orders]);
});

test('#1052 a late copy check for the store that was left does not take the next store away', async () => {
  const [first, second] = [store('A'), store('B')];
  const [a, b] = [heldCarts(), heldCarts()];
  const { drawn, rerender } = mount(first, a.carts);
  await settle(() => runs[0].end());
  expect(a.query).toHaveBeenCalledTimes(1);
  rerender({ orders: second, parkedCarts: b.carts });
  await settle(() => runs[1].end());
  expect(b.query).toHaveBeenCalledTimes(1);
  await settle(b.open);
  expect(drawn.at(-1)).toBe(second);
  await settle(a.open);
  expect(drawn.at(-1)).toBe(second);
});

test('#1052 H-12 the carts and sessions at the start of the check count; a later change neither checks again nor takes the store away', async () => {
  const [orders, early, late] = [store(), heldCarts(), heldCarts()];
  const { drawn, rerender } = mount(orders, early.carts, false);
  rerender({ orders, parkedCarts: late.carts, sessionsOn: true });
  late.open();
  await settle(() => runs[0].end());
  expect(vi.mocked(oneCopyAtStart).mock.calls).toEqual([[orders, late.carts, true]]);
  expect(drawn.at(-1)).toBe(orders);
  const before = drawn.length;
  rerender({ orders, parkedCarts: early.carts, sessionsOn: false });
  await settle(() => {});
  expect(drawn.slice(before).every(given => given === orders)).toBe(true);
  expect([runs.length, vi.mocked(oneCopyAtStart).mock.calls.length, early.query.mock.calls.length]).toEqual([1, 1, 0]);
});
