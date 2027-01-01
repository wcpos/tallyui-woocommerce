import { act, cleanup, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LogRecord } from '../lib/logs/log-store';
import { useRecordNames } from '../lib/logs/use-record-names';

type Read = { ids: string[]; subject: Subject<PosOrder[]> };
const reads = vi.hoisted((): Read[] => []);
vi.mock('@tallyui/pos', async importOriginal => ({
  ...await importOriginal<typeof import('@tallyui/pos')>(),
  watchFresh: (_orders: unknown, query: { selector: { id: { $in: string[] } } }) => {
    const subject = new Subject<PosOrder[]>();
    reads.push({ ids: query.selector.id.$in, subject });
    return subject;
  },
}));

const orders = { eventBulks$: new Subject() } as unknown as RxCollection<PosOrder>;
const order = (id: string, totalMinor: number) =>
  ({ id, totalMinor, currency: 'USD', serverRefs: { displayId: id } }) as unknown as PosOrder;
const row = (recordId: string): LogRecord => ({ id: `row-${recordId}`, timestamp: 0, level: 'info', scope: 'outbox',
  message: 'Order sent', syncRecord: { collection: 'pos_orders', recordId, outcome: 'ok' } });
const [a, b] = [row('A'), row('B')];
const usd = (amount: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(amount);
let committed: { A?: string; B?: string }[] = [];

// `inLayout` runs once, after a commit and before the effects of that commit end the last read.
function renderNames() {
  const initialProps: { rows: LogRecord[]; inLayout?: () => void } = { rows: [a, b] };
  const hook = renderHook(({ rows, inLayout }: typeof initialProps) => {
    const nameOf = useRecordNames(orders, rows);
    const names = { A: nameOf(a), B: nameOf(b) };
    useLayoutEffect(() => { committed.push(names); });
    useLayoutEffect(() => inLayout?.(), [inLayout]);
    return names;
  }, { initialProps });
  act(() => reads[0].subject.next([order('A', 4500), order('B', 700)]));
  expect(hook.result.current).toEqual({ A: `Order: #A · ${usd(45)}`, B: `Order: #B · ${usd(7)}` });
  committed.length = 0;
  return hook;
}

beforeEach(() => { reads.length = 0; committed = []; });
afterEach(cleanup);

test('an answer that arrives after its order left the log never names that order again', () => {
  const { result, rerender } = renderNames();
  const late = vi.fn(() => {
    expect(reads).toHaveLength(1);
    expect(reads[0].subject.observed).toBe(true);
    reads[0].subject.next([order('A', 4500), order('B', 700)]);
  });
  rerender({ rows: [b], inLayout: late });
  expect(late).toHaveBeenCalledTimes(1);
  expect(reads[0].subject.observed).toBe(false);

  rerender({ rows: [a, b] });
  expect(reads.map(read => read.ids)).toEqual([['A', 'B'], ['B'], ['A', 'B']]);
  expect(result.current.A).toBe('Order');
  expect(committed.map(names => names.A)).not.toContain(`Order: #A · ${usd(45)}`);

  act(() => reads[2].subject.next([order('A', 9900), order('B', 700)]));
  expect(result.current).toEqual({ A: `Order: #A · ${usd(99)}`, B: `Order: #B · ${usd(7)}` });
});

test('an order that stays in the log keeps its name without a gap when another leaves', () => {
  const { rerender } = renderNames();
  rerender({ rows: [b] });
  act(() => reads[1].subject.next([order('B', 700)]));
  expect(reads.map(read => read.ids)).toEqual([['A', 'B'], ['B']]);
  expect(new Set(committed.map(names => names.B))).toEqual(new Set([`Order: #B · ${usd(7)}`]));
});

test('an order whose currency Intl cannot format keeps its number and plain amount', () => {
  const { result } = renderNames();
  act(() => reads[0].subject.next([{ ...order('A', 4575), currency: '??' }]));
  expect(result.current.A).toBe('Order: #A · 45.75');
});
