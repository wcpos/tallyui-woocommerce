import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { useCorrectedDrafts } from '../lib/sale/use-corrected-drafts';
import { applyTenderVoids } from '../lib/sale/voided-drafts';

vi.mock('../lib/sale/voided-drafts', () => ({ applyTenderVoids: vi.fn() }));

const correct = vi.mocked(applyTenderVoids);
let warn: ReturnType<typeof vi.spyOn>;
/** The runs in order, each open until the test ends it. */
let runs: Array<{ orders: unknown; end(): void; fail(error: Error): void }>;
beforeEach(() => {
  runs = [];
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  correct.mockReset().mockImplementation((_drafts, _voids, orders) => new Promise<void>((end, fail) => { runs.push({ orders, end, fail }); }));
});
afterEach(() => vi.restoreAllMocks());

const store = () => ({ database: { collections: { drafts: {}, tender_voids: {} } } }) as unknown as RxCollection<PosOrder>;
const draftsOf = (orders: RxCollection<PosOrder>) => orders.database.collections.drafts;
/** Mounts the hook; `drawn` holds what every render gave. */
function mount(first: RxCollection<PosOrder> | null) {
  const drawn: unknown[] = [];
  return { drawn, ...renderHook(({ orders }) => { drawn.push(useCorrectedDrafts(orders)); }, { initialProps: { orders: first } }) };
}
/** Ends or fails a run and lets everything that waits for it go on. */
const settle = (step: () => void) => act(async () => { step(); await new Promise(resolve => setTimeout(resolve, 0)); });

test('H-1 without an order store nothing is read', async () => {
  const { drawn } = mount(null);
  await settle(() => {});
  expect([drawn.every(given => given === undefined), runs.length]).toEqual([true, 0]);
});

test('H-2 a run that fails is tried once more; then the drafts are there', async () => {
  const orders = store();
  const { drawn } = mount(orders);
  const { drafts, tender_voids: voids } = orders.database.collections;
  expect(correct.mock.calls).toEqual([[drafts, voids, orders, orders.database.collections]]);
  await settle(() => runs[0].fail(new Error('conflict')));
  expect([runs.length, drawn.at(-1)]).toEqual([2, undefined]);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(draftsOf(orders));
  expect([runs.length, warn.mock.calls.length]).toEqual([2, 0]);
});

test('H-3 after two failures the drafts are there all the same, with one warning', async () => {
  const orders = store();
  const { drawn } = mount(orders);
  await settle(() => runs[0].fail(new Error('first')));
  const second = new Error('second');
  await settle(() => runs[1].fail(second));
  await settle(() => {});
  expect(drawn.at(-1)).toBe(draftsOf(orders));
  expect(runs).toHaveLength(2);
  expect(warn.mock.calls).toEqual([[expect.any(String), second]]);
});

test('H-4 another store while the first run is pending: only its own run gives its drafts', async () => {
  const [first, second] = [store(), store()];
  const { drawn, rerender } = mount(first);
  rerender({ orders: second });
  expect(runs.map(run => run.orders)).toEqual([first, second]);
  await settle(() => runs[0].end());
  expect(drawn.every(given => given === undefined)).toBe(true);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(draftsOf(second));
  expect(drawn).not.toContain(draftsOf(first));
});

test('H-5 another store after the first run: its first render gives no drafts', async () => {
  const [first, second] = [store(), store()];
  const { drawn, rerender } = mount(first);
  await settle(() => runs[0].end());
  expect(drawn.at(-1)).toBe(draftsOf(first));
  const before = drawn.length;
  rerender({ orders: second });
  expect(drawn.slice(before).map(given => given === undefined)).not.toContain(false);
  await settle(() => runs[1].end());
  expect(drawn.at(-1)).toBe(draftsOf(second));
});

test.each(['ends', 'fails'])('H-6 a run that %s after the unmount changes nothing', async how => {
  const { drawn, unmount } = mount(store());
  const before = drawn.length;
  unmount();
  await settle(() => how === 'ends' ? runs[0].end() : runs[0].fail(new Error('closed')));
  expect([drawn.length, runs.length, warn.mock.calls.length]).toEqual([before, 1, 0]);
});
