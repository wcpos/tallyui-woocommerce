import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import type { StoreOrder } from '@tallyui/core';
import type { PosOrder, StoreOrdersInRange } from '@tallyui/pos';
import type { Session } from '../lib/auth/session';
import { salesRoomOf } from '../lib/reports/sales-room';
import { storeRoom, useReportContext } from '../lib/reports/store-read';

afterEach(cleanup);

const storeBase: Omit<StoreOrder, 'id' | 'status' | 'placedAt' | 'totalMinor'> = {
  reference: 'store-order', pricesIncludeTax: false, customer: null, lines: [], fees: [], shipping: [],
  coupons: [], taxLines: [], discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, payments: [], refunds: [], currency: 'USD',
};

test('a complete read with nothing unreadable gives the merged room orders', () => {
  const read: StoreOrdersInRange = {
    orders: [{ ...storeBase, id: 'S', clientOrderId: 'L', status: 'completed', totalMinor: 1000, placedAt: '2026-10-06T13:00:00Z' }],
    progress: null, unreadable: 0, error: null, complete: true,
  };
  const room = storeRoom(read, []);
  expect(room.line).toBeNull();
  expect(room.orders).toHaveLength(1);
  expect(room.orders![0]).toMatchObject({ key: 'L', totalMinor: 1000 });
});

// Row 177: status, total, paid, refunded, then what each mode counts of it as [total, unpaid]; null is not counted.
const MONEY: [string, number, number, number, [number, number] | null, [number, number] | null][] = [
  ['completed', 1000, 1000, 0, [1000, 0], [1000, 0]],
  ['processing', 2000, 2000, 500, [2000, 0], [2000, 0]],
  ['pending', 3000, 0, 0, null, [3000, 3000]],
  ['on-hold', 4000, 1500, 0, null, [4000, 2500]],
  ['cancelled', 5000, 5000, 0, null, null],
  ['refunded', 6000, 6000, 6000, null, null],
  ['failed', 7000, 0, 0, null, null],
];
const at = new Date(2026, 9, 6, 10).toISOString();
const moneyOrders = MONEY.map(([status, totalMinor, paid, refunded]): StoreOrder => ({
  ...storeBase, id: status, status, placedAt: at, totalMinor,
  payments: paid ? [{ method: 'pos_cash', kind: 'cash', amountMinor: paid }] : [],
  refunds: refunded ? [{ id: `r-${status}`, amountMinor: refunded }] : [],
}));
const unsent: PosOrder = {
  id: 'L', createdAt: at, updatedAt: at, currency: 'USD', pricesIncludeTax: false, lines: [], subtotalMinor: 500, discountMinor: 0,
  taxMinor: 0, totalMinor: 500, customer: null, commandId: 'command', syncStatus: 'pending',
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, payments: [{ id: 'p', method: 'cash', amountMinor: 500 }],
};
function figures(orders: StoreOrder[], local: PosOrder[], ...mode: [] | ['done' | 'all']) {
  const room = storeRoom({ orders, progress: null, unreadable: 0, error: null, complete: true }, local, undefined, ...mode);
  const day = (key: string) => ({ from: key, to: key });
  const { today } = salesRoomOf(room.orders!, { now: new Date(2026, 9, 6, 14), currency: 'USD', range: day('2026-10-06'), comparison: day('2026-10-05') });
  return { total: today.totalMinor, count: today.count, refunded: today.refundedMinor,
    unpaid: today.byMethod.find(tile => tile.method === 'unpaid')?.totalMinor ?? 0 };
}

test.each(MONEY)('a %s order counts as the status mode says', (status, _total, _paid, refunded, done, all) => {
  const order = moneyOrders.filter(row => row.id === status);
  for (const [mode, want] of [['done', done], ['all', all]] as const) {
    expect(figures(order, [], mode), mode).toEqual({ total: want?.[0] ?? 0, unpaid: want?.[1] ?? 0, count: want ? 1 : 0, refunded });
  }
});

test('the whole room: completed and processing unless every status is asked for, the refunds the same in both', () => {
  const done = { total: 3500, count: 3, unpaid: 0, refunded: 6500 };
  expect(figures(moneyOrders, [unsent])).toEqual(done);
  expect(figures(moneyOrders, [unsent], 'done')).toEqual(done);
  expect(figures(moneyOrders, [unsent], 'all')).toEqual({ total: 10500, count: 5, unpaid: 5500, refunded: 6500 });
  for (const mode of ['done', 'all'] as const) expect(figures([], [unsent], mode)).toEqual({ total: 500, count: 1, unpaid: 0, refunded: 0 });
});

test('a read in progress gives the progress line and no orders', () => {
  expect(storeRoom({ orders: [], progress: { downloaded: 3, total: 10 }, unreadable: 0, error: null, complete: false }, [])).toEqual({
    orders: null, line: 'Reading store orders 3 of 10',
  });
  expect(storeRoom({ orders: [], progress: { downloaded: 0, total: null }, unreadable: 0, error: null, complete: false }, [])).toEqual({
    orders: null, line: 'Reading store orders 0',
  });
});

test('an error, an unreadable order or an idle read gives the till line', () => {
  const reads: StoreOrdersInRange[] = [
    { orders: [], progress: null, unreadable: 0, error: new Error('x'), complete: false },
    { orders: [], progress: null, unreadable: 1, error: null, complete: true },
    { orders: [], progress: null, unreadable: 0, error: null, complete: false },
  ];
  for (const read of reads) {
    expect(storeRoom(read, [])).toEqual({ orders: null, line: "Store unreachable: this till's sales only" });
  }
});

test('useReportContext keeps one object across renders and reads the latest token', () => {
  const connector = { id: 'woo', auth: { getHeaders: ({ token }: { token: string }) => ({ Authorization: 'Bearer ' + token }) } } as never;
  const url = 'https://shop.example/wp-json/wcpos/v2';
  const session = { site: { wcposApiUrl: url }, tokens: { accessToken: 'one' } } as never;
  const { result, rerender } = renderHook(({ session }: { session: Session | null }) => useReportContext(connector, session), {
    initialProps: { session } as { session: Session | null },
  });
  const first = result.current;
  rerender({ session: { site: { wcposApiUrl: url }, tokens: { accessToken: 'two' } } as never });
  expect(result.current).toBe(first);
  expect(result.current!.headers).toEqual({ Authorization: 'Bearer two' });
  expect(result.current!.baseUrl).toBe(url);
  rerender({ session: null });
  expect(result.current).toBeNull();
});

test.each([
  ['a sign-in at another site', false],
  ['a sign-out and a sign-in at another site', true],
])('useReportContext: after %s the old object keeps the last token of its own site', (_name, signOut) => {
  const connector = { id: 'woo', auth: { getHeaders: ({ token }: { token: string }) => ({ Authorization: 'Bearer ' + token }) } } as never;
  const at = (url: string, accessToken: string) => ({ session: { site: { wcposApiUrl: url }, tokens: { accessToken } } as never });
  const { result, rerender } = renderHook(({ session }: { session: Session | null }) => useReportContext(connector, session), {
    initialProps: at('https://one.example/wp-json/wcpos/v2', 'one') as { session: Session | null },
  });
  const old = result.current!;
  rerender(at('https://one.example/wp-json/wcpos/v2', 'one renewed'));
  expect(result.current).toBe(old);
  if (signOut) {
    rerender({ session: null });
    expect(result.current).toBeNull();
    expect(old.headers).toEqual({ Authorization: 'Bearer one renewed' });
  }
  rerender(at('https://two.example/wp-json/wcpos/v2', 'two'));
  expect(result.current).not.toBe(old);
  expect(result.current!.baseUrl).toBe('https://two.example/wp-json/wcpos/v2');
  expect(result.current!.headers).toEqual({ Authorization: 'Bearer two' });
  expect(old.baseUrl).toBe('https://one.example/wp-json/wcpos/v2');
  expect(old.headers).toEqual({ Authorization: 'Bearer one renewed' });
});
