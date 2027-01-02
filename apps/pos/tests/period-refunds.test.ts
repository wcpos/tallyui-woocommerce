import { expect, test } from 'vitest';
import type { StoreOrder } from '@tallyui/core';
import type { StoreRefundsInRange } from '@tallyui/pos';
import { periodRefunds } from '../lib/reports/period-refunds';
import { mergeRoomOrders } from '../lib/reports/room-orders';
import { salesRoomOf } from '../lib/reports/sales-room';

const at = '2026-10-06T12:00:00Z';
const before = '2026-10-05T10:00:00Z';
const options = { now: new Date(at), currency: 'USD', zone: 'UTC',
  range: { from: '2026-10-06', to: '2026-10-06' }, comparison: { from: '2026-10-05', to: '2026-10-05' } };
const sale: StoreOrder = {
  id: '900', reference: '1042', pricesIncludeTax: false, customer: null, lines: [], fees: [], shipping: [],
  coupons: [], taxLines: [], discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, payments: [], refunds: [],
  currency: 'USD', placedAt: at, status: 'completed', totalMinor: 10000,
};
const embedded = { ...sale, refunds: [{ id: 'r1', amountMinor: 2000 }] };
const first = { id: 'r1', orderId: sale.id, at, amountMinor: 2000, orderReference: sale.reference, reason: 'Broken' };
const second = { id: 'r2', orderId: sale.id, at, amountMinor: 8000 };
const read: StoreRefundsInRange = {
  refunds: [first, second], orphans: [], unscoped: [], otherCurrency: [], unreadable: 0, progress: null, error: null, complete: true,
};
const none = { refundedMinor: 0, refundedOrders: 0, uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0 };
const room = (orders: StoreOrder[], changes: Partial<StoreRefundsInRange> = {}, dates: Pick<typeof options, 'range' | 'comparison'> = options) =>
  salesRoomOf(mergeRoomOrders(orders, [], 'done'), { ...options, ...dates, refunds: periodRefunds({ ...read, ...changes }, new Set()) });

test('P-1 a refund of an earlier sale counts beside the period’s sale without adding the earlier total', () => {
  const { today } = room([sale], { refunds: [{ ...first, orderId: 'earlier' }] });
  expect(today).toMatchObject({ count: 1, totalMinor: 10000, refundedMinor: 2000, refundedOrders: 1, refundedOutside: 1,
    uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0, refundsByDay: true });
});

test('P-2 a sale refunded later contributes no refund today', () => {
  expect(room([embedded], { refunds: [] }).today).toMatchObject(none);
});

test('P-3 two refunds keep their order and amounts and count one sale', () => {
  expect(periodRefunds(read, new Set())).toEqual({ state: 'day', notCounted: 0, rows: [
    { id: 'r1', orderId: '900', at: new Date(at), amountMinor: 2000, reference: '1042', reason: 'Broken' },
    { id: 'r2', orderId: '900', at: new Date(at), amountMinor: 8000 },
  ] });
  expect(room([embedded]).today).toMatchObject({ refundedMinor: 10000, refundedOrders: 1, refundedOutside: 0 });
});

test.each([
  ['today', at, 'USD', 1, 10000, 0, 0, 0],
  ['earlier', before, 'USD', 0, 0, 0, 0, 1],
  ['in another currency', at, 'EUR', 0, 0, 0, 0, 1],
] as const)('P-4 a fully refunded order sold %s counts as a sale only in its own period and currency',
  (_, placedAt, currency, count, totalMinor, uncountedRefundedTotalMinor, uncountedRefundedOrders, refundedOutside) => {
    const { today } = room([{ ...embedded, status: 'refunded', placedAt, currency }]);
    expect(today).toMatchObject({ count, totalMinor, refundedMinor: 10000, refundedOrders: 1,
      uncountedRefundedTotalMinor, uncountedRefundedOrders, refundedOutside });
  });

test('P-5 an unticked order is in neither count', () => {
  expect(periodRefunds(read, new Set([sale.id]))).toEqual({ state: 'day', rows: [], notCounted: 0 });
});

test('P-6 zero is neither a row nor a missed refund', () => {
  const zero = { refunds: [{ ...first, amountMinor: 0 }] };
  expect(periodRefunds({ ...read, ...zero }, new Set())).toEqual({ state: 'day', rows: [], notCounted: 0 });
  expect(room([sale], zero).today).toMatchObject(none);
});

test('P-7 only orphaned, unscoped, unreadable and invalid refunds are reported as not counted', () => {
  const orphan = { id: 'orphan', orderId: 'missing', refundedAt: at };
  const unscoped = ['a', 'b'].map(id => ({ ...orphan, id, amountMinor: 500, currency: 'USD' }));
  const bad = { orphans: [orphan], unscoped, unreadable: 3, refunds: [{ ...first, amountMinor: -500 }],
    otherCurrency: [{ currency: 'EUR', count: 1, amountMinor: 300 }] };
  expect(periodRefunds({ ...read, ...bad }, new Set())).toEqual({ state: 'day', rows: [], notCounted: 7 });
  expect(room([sale], bad).today.refundsNotCounted).toBe(7);
});

test('P-8 an unticked order contributes neither orphaned nor unscoped refunds to not counted', () => {
  const orphans = ['900', '901'].map(orderId => ({ id: 'o-' + orderId, orderId, refundedAt: at }));
  const unscoped = orphans.map(row => ({ ...row, id: 'r-' + row.orderId, amountMinor: 500, currency: 'USD' }));
  expect(periodRefunds({ ...read, refunds: [], orphans, unscoped, unreadable: 1 }, new Set(['900'])))
    .toEqual({ state: 'day', rows: [], notCounted: 3 });
});

test.each([
  ["The store's refunds could not be read", new Error('offline'), null],
  ['Reading refunds', null, null],
  ['Reading refunds 3', null, { downloaded: 3, total: null }],
  ['Reading refunds 3 of 10', null, { downloaded: 3, total: 10 }],
] as const)('P-8 %s suppresses both embedded and partial amounts', (line, error, progress) => {
  const partial = { complete: false, error, progress };
  expect(periodRefunds({ ...read, ...partial }, new Set())).toEqual({ state: 'unknown', line });
  expect(room([embedded], partial).today).toMatchObject({ ...none, refundsUnknown: line });
});

test('P-9 a store without dated refunds keeps the order-day room', () => {
  const unsupported = { refunds: undefined };
  expect(periodRefunds({ ...read, ...unsupported }, new Set())).toEqual({ state: 'order-day' });
  expect(room([embedded], unsupported)).toEqual(salesRoomOf(mergeRoomOrders([embedded], [], 'done'), options));
});

test('P-10 dated refunds count in the period and the comparison ignores embedded refunds', () => {
  const { today, yesterday } = room([{ ...embedded, placedAt: before, status: 'refunded' }], { refunds: [first] });
  expect(today).toMatchObject({ count: 0, refundedMinor: 2000, refundedOrders: 1, refundedOutside: 1,
    uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0 });
  expect(yesterday).toMatchObject({ ...none, count: 1, totalMinor: 10000 });
});

test('P-11 a fully refunded sale and its refund count on their own days and together leave nothing kept', () => {
  const order: StoreOrder = {
    ...sale, placedAt: before, status: 'refunded', cashierId: '7', taxMinor: 900, discountMinor: 500,
    payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 10000 }],
    taxLines: [{ label: 'State', ratePpm: 100000, amountMinor: 900 }],
    lines: [{ id: 's1', name: 'Item 1', quantity: 2, subtotalMinor: 9600, subtotalTaxMinor: 950, totalMinor: 9100, taxMinor: 900 }],
    refunds: [{ id: first.id, amountMinor: 10000 }],
  };
  const a = room([order], { refunds: [] }, {
    range: options.comparison, comparison: { from: '2026-10-04', to: '2026-10-04' },
  });
  const b = room([order], { refunds: [{ ...first, amountMinor: 10000 }] });
  expect(a.today).toMatchObject({
    count: 1, totalMinor: 10000, averageMinor: 10000, medianMinor: 10000, largestMinor: 10000,
    taxMinor: 900, discountMinor: 500, items: 2, splitCount: 0,
    taxRates: [{ ratePpm: 100000, label: 'State', netMinor: null, taxMinor: 900, grossMinor: null }],
    byMethod: [{ method: 'cash', label: 'Cash', count: 1, totalMinor: 10000 }],
    byCashier: [{ cashierRef: '7', count: 1, totalMinor: 10000 }],
    ...none, refundedOutside: 0,
  });
  expect(a.hours.filter(bucket => bucket.today.count)).toMatchObject([{ minute: 600, today: { count: 1, totalMinor: 10000 } }]);
  expect(b.today).toMatchObject({
    count: 0, totalMinor: 0, averageMinor: 0, medianMinor: 0, largestMinor: null,
    taxMinor: 0, discountMinor: 0, items: 0, splitCount: 0, taxRates: [], byMethod: [], byCashier: [],
    refundedMinor: 10000, refundedOrders: 1, uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0, refundedOutside: 1,
  });
  expect(b.hours.every(bucket => bucket.today.count === 0 && bucket.today.totalMinor === 0)).toBe(true);
  expect(b.yesterdaySoFar).toMatchObject({ count: 1, totalMinor: 10000 });
  const keptA = a.today.totalMinor + a.today.uncountedRefundedTotalMinor - a.today.refundedMinor;
  const keptB = b.today.totalMinor + b.today.uncountedRefundedTotalMinor - b.today.refundedMinor;
  expect(keptA).toBe(10000);
  expect(keptB).toBe(-10000);
  expect(keptA + keptB).toBe(0);
});

test('P-12 a same-day refund leaves both sales counted once', () => {
  const { today } = room([{ ...sale, status: 'refunded' }, { ...sale, id: '901', totalMinor: 5000 }]);
  expect(today).toMatchObject({ count: 2, totalMinor: 15000, refundedMinor: 10000, refundedOrders: 1,
    uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0, refundedOutside: 0 });
});

test.each(['cancelled', 'failed', 'on-hold', 'pending'])('P-13 a same-day refund leaves a %s order uncounted in done mode', status => {
  const { today } = room([{ ...sale, status }]);
  expect(today).toMatchObject({ count: 0, totalMinor: 0, uncountedRefundedTotalMinor: 10000, uncountedRefundedOrders: 1 });
});

test('P-14 without dated refunds a refunded order stays uncounted and keeps its embedded refund', () => {
  const { today } = room([{ ...embedded, status: 'refunded' }], { refunds: undefined });
  expect(today).toMatchObject({ count: 0, totalMinor: 0, refundedMinor: 2000, refundedOrders: 1,
    uncountedRefundedTotalMinor: 10000, uncountedRefundedOrders: 1 });
});

test('P-15 unknown refunds leave refunded orders uncounted in both ranges', () => {
  const order = { ...embedded, status: 'refunded' };
  const { today, yesterday } = room([order, { ...order, id: '901', placedAt: before }], { complete: false, error: new Error('offline') });
  expect(today).toMatchObject({ count: 0, totalMinor: 0, refundsUnknown: "The store's refunds could not be read" });
  expect(yesterday).toMatchObject({ count: 0, totalMinor: 0 });
});

test('P-16 a part refund leaves the completed sale counted in full', () => {
  const { today } = room([embedded], { refunds: [first] });
  expect(today).toMatchObject({ count: 1, totalMinor: 10000, refundedMinor: 2000,
    uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0 });
});
