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
  { box: open, id: undefined, expected: null },
  { box: { enabled: false }, id: 'A', expected: null },
])('sale $id with outbox $box gives $expected', ({ box, id, expected }) => {
  outbox = box;
  expect(renderHook(() => useUnsentSale(id)).result.current).toBe(expected);
});

test('a failed read replaces the previous answer with unknown', () => {
  const { result } = renderHook(() => useUnsentSale('A'));
  act(() => read.next([]));
  expect(result.current).toBeNull();
  act(() => read.error(new Error('storage fault')));
  expect(result.current).toBe('unknown');
});

test('the first render for B never uses the answer for A', () => {
  const renders: ReturnType<typeof useUnsentSale>[] = [];
  const { rerender } = renderHook((id: string) => renders.push(useUnsentSale(id)), { initialProps: 'A' });
  act(() => read.next([]));
  expect(renders.at(-1)).toBeNull();
  const firstB = renders.length;
  rerender('B');
  expect(renders[firstB]).toBe('unknown');
});
