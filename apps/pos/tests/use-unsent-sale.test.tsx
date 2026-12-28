import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Subject } from 'rxjs';
import type { PosOrder } from '@tallyui/pos';
import { useUnsentSale } from '../lib/orders/use-unsent-sale';

const open = { enabled: true, orders: {} };
let outbox: { enabled: boolean; orders?: object | null };
let read: Subject<PosOrder[]>;
vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => outbox }));
vi.mock('@tallyui/pos', async importOriginal => ({
  ...await importOriginal<typeof import('@tallyui/pos')>(),
  watchFresh: () => read,
}));
beforeEach(() => {
  outbox = open;
  read = new Subject<PosOrder[]>();
});
afterEach(cleanup);

test.each([
  { box: { enabled: true, orders: null }, id: 'A', expected: 'unknown' },
  { box: open, id: undefined, expected: 'absent' },
  { box: { enabled: false }, id: 'A', expected: 'absent' },
])('sale $id with outbox $box gives $expected', ({ box, id, expected }) => {
  outbox = box;
  expect(renderHook(() => useUnsentSale(id)).result.current).toBe(expected);
});

const applied: PosOrder = {
  id: 'A', commandId: 'command', syncStatus: 'applied',
  createdAt: '2026-10-15T10:00:00.000Z', updatedAt: '2026-10-15T10:00:00.000Z',
  currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
  subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 0,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
};

test.each([
  { rows: [{ ...applied, syncStatus: 'pending' as const }], expected: 'unsent' },
  { rows: [{ ...applied, syncStatus: 'rejected' as const, error: { code: 'store_configuration', message: 'Not set up' } }], expected: 'refused' },
  { rows: [{ ...applied, syncStatus: 'rejected' as const, error: { code: 'underpaid', message: 'Underpaid' } }], expected: null },
  { rows: [applied], expected: null },
  { rows: [], expected: 'absent' },
])('sale read %# gives $expected', ({ rows, expected }) => {
  const { result } = renderHook(() => useUnsentSale('A'));
  act(() => read.next(rows));
  expect(result.current).toBe(expected);
});

test('a failed read replaces the previous answer with unknown', () => {
  const { result } = renderHook(() => useUnsentSale('A'));
  act(() => read.next([applied]));
  expect(result.current).toBeNull();
  act(() => read.error(new Error('storage fault')));
  expect(result.current).toBe('unknown');
});

test('the first render for B never uses the answer for A', () => {
  const renders: ReturnType<typeof useUnsentSale>[] = [];
  const { rerender } = renderHook((id: string) => renders.push(useUnsentSale(id)), { initialProps: 'A' });
  act(() => read.next([applied]));
  expect(renders.at(-1)).toBeNull();
  const firstB = renders.length;
  rerender('B');
  expect(renders[firstB]).toBe('unknown');
});
