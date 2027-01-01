import { expect, test } from 'vitest';
import type { Period } from '../lib/reports/sales-room';
import { salesSummary } from '../lib/reports/sales-summary';

const period: Period = {
  count: 2, totalMinor: 600, taxMinor: 0, averageMinor: 300, items: 3,
  medianMinor: 300, largestMinor: 300, discountMinor: 0, pending: 0, rejected: 0, splitCount: 0,
  rejectedCashMinor: 0,
  refundedMinor: 0, refundedOrders: 0, uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0,
  byMethod: [{ method: 'cash', label: 'Cash', count: 2, totalMinor: 600 }], taxRates: [],
  byCashier: [{ cashierRef: '2', count: 2, totalMinor: 600 }],
};
const fmt = { money: (m: number) => '$' + (m / 100).toFixed(2), number: String, cashierName: (ref: string) => ref === '2' ? 'Paul' : '' };

test('group order and labels, head and final total', () => {
  const summary = salesSummary(period, fmt);
  expect(summary.groups.map(group => group.key)).toEqual(['sales', 'payments', 'orders']);
  expect(summary.groups.map(group => group.label)).toEqual(['Sales', 'Payment Methods', 'Orders']);
  expect(summary.head).toEqual(['Line', 'Count', 'Amount']);
  expect(summary.total).toEqual({ key: 'total', cells: ['Total sales', '2', '$6.00'] });
});

test('sales rows show net sales, tax, discounts and the total sales subtotal', () => {
  const summary = salesSummary({ ...period, totalMinor: 330, taxMinor: 30, discountMinor: 20 }, fmt);
  expect(summary.groups[0]).toEqual({ key: 'sales', label: 'Sales', rows: [
    { key: 'orders', cells: ['Orders', '2', ''] },
    { key: 'net', cells: ['Net sales', '', '$3.00'] },
    { key: 'tax', cells: ['Tax', '', '$0.30'] },
    { key: 'discounts', cells: ['Discounts', '', '$0.20'] },
  ], subtotal: { key: 'total', cells: ['Total sales', '', '$3.30'] } });
});

test('payments show amounts without counts and sum the amounts taken', () => {
  const summary = salesSummary({ ...period, byMethod: [
    { method: 'cash', label: 'Cash', count: 1, totalMinor: 200 },
    { method: 'external', label: 'Card terminal', count: 1, totalMinor: 130 },
  ] }, fmt);
  expect(summary.groups[1]).toEqual({ key: 'payments', label: 'Payment Methods', rows: [
    { key: 'cash', cells: ['Cash', '', '$2.00'] },
    { key: 'external', cells: ['Card terminal', '', '$1.30'] },
  ], subtotal: { key: 'total', cells: ['Taken', '', '$3.30'] } });
});

test('taxes appear only with tax, use a label fallback and sum tax collected by rate', () => {
  const taxRates = [
    { ratePpm: 100000, label: 'Tax 10%', netMinor: 300, taxMinor: 30, grossMinor: 330 },
    { ratePpm: 50000, label: '', netMinor: 200, taxMinor: 10, grossMinor: 210 },
  ];
  expect(salesSummary({ ...period, taxRates }, fmt).groups.some(group => group.key === 'taxes')).toBe(false);
  const summary = salesSummary({ ...period, taxMinor: 50, taxRates }, fmt);
  expect(summary.groups.map(group => group.key)).toEqual(['sales', 'payments', 'taxes', 'orders']);
  expect(summary.groups[2]).toEqual({ key: 'taxes', label: 'Taxes', rows: [
    { key: '100000', cells: ['Tax 10%', '', '$0.30'] },
    { key: '50000', cells: ['Tax', '', '$0.10'] },
  ], subtotal: { key: 'total', cells: ['Tax collected', '', '$0.40'] } });
});

test('two taxes of one percentage are two summary rows with their own keys, summed in Tax collected (#981)', () => {
  const summary = salesSummary({ ...period, taxMinor: 700, taxRates: [
    { ratePpm: 50000, code: 'CA-BC-PST-2', label: 'PST', netMinor: 4000, taxMinor: 200, grossMinor: 4200 },
    { ratePpm: 50000, code: 'CA-GST-1', label: 'GST', netMinor: 10000, taxMinor: 500, grossMinor: 10500 },
  ] }, fmt);
  expect(summary.groups[2]).toEqual({ key: 'taxes', label: 'Taxes', rows: [
    { key: '50000-CA-BC-PST-2', cells: ['PST', '', '$2.00'] },
    { key: '50000-CA-GST-1', cells: ['GST', '', '$5.00'] },
  ], subtotal: { key: 'total', cells: ['Tax collected', '', '$7.00'] } });
});

test('cashiers appear only when more than one sold, with names, counts and summed amounts', () => {
  expect(salesSummary(period, fmt).groups.some(group => group.key === 'cashiers')).toBe(false);
  const summary = salesSummary({ ...period, taxMinor: 30, byCashier: [
    { cashierRef: '2', count: 1, totalMinor: 300 },
    { cashierRef: '', count: 2, totalMinor: 400 },
  ] }, fmt);
  expect(summary.groups.map(group => group.key)).toEqual(['sales', 'payments', 'taxes', 'cashiers', 'orders']);
  expect(summary.groups[3]).toEqual({ key: 'cashiers', label: 'Sales by cashier', rows: [
    { key: '2', cells: ['Paul', '1', '$3.00'] },
    { key: 'none', cells: ['Unknown', '2', '$4.00'] },
  ], subtotal: { key: 'total', cells: ['Total', '3', '$7.00'] } });
});

test('an order with no cashier reads Unknown even when the resolver answers "Cashier #" for it', () => {
  const summary = salesSummary({ ...period, byCashier: [
    { cashierRef: '7', count: 1, totalMinor: 300 },
    { cashierRef: '', count: 1, totalMinor: 300 },
  ] }, { ...fmt, cashierName: ref => `Cashier #${ref}` });
  expect(summary.groups[2].rows.map(row => row.cells[0])).toEqual(['Cashier #7', 'Unknown']);
});

test('orders show items sold as a count and average order as an amount without a subtotal', () => {
  expect(salesSummary(period, fmt).groups[2]).toEqual({ key: 'orders', label: 'Orders', rows: [
    { key: 'items', cells: ['Items sold', '3', ''] },
    { key: 'average', cells: ['Average order', '', '$3.00'] },
  ], subtotal: null });
});

test('M-1 dated refunds have the same negative Refunded row', () => {
  const rows = salesSummary({ ...period, refundsByDay: true, refundedMinor: 250, refundedOrders: 1 }, fmt).groups[0].rows;
  expect(rows[3]).toEqual({ key: 'refunds', cells: ['Refunded', '', '$-2.50'] });
});

test.each(['Reading refunds', "The store's refunds could not be read"])('M-2 prints Not read for %s', refundsUnknown => {
  const rows = salesSummary({ ...period, refundsUnknown }, fmt).groups[0].rows;
  expect(rows[3]).toEqual({ key: 'refunds', cells: ['Refunded', '', 'Not read'] });
});

test.each([250, 0])('M-3 the number not counted prints with %i refunded', refundedMinor => {
  const rows = salesSummary({ ...period, refundsByDay: true, refundedMinor, refundsNotCounted: 2 }, fmt).groups[0].rows;
  expect(rows.slice(3, -1)).toEqual([
    ...(refundedMinor ? [{ key: 'refunds', cells: ['Refunded', '', '$-2.50'] }] : []),
    { key: 'refunds-not-counted', cells: ['Refunds not counted', '2', ''] },
  ]);
});

test('the Refunded row shows a refund as a negative between tax and discounts', () => {
  const rows = salesSummary({ ...period, refundedMinor: 250, refundedOrders: 1 }, fmt).groups[0].rows;
  expect(rows.map(row => row.key)).toEqual(['orders', 'net', 'tax', 'refunds', 'discounts']);
  expect(rows.find(row => row.key === 'refunds')?.cells).toEqual(['Refunded', '', '$-2.50']);
  expect(salesSummary({ ...period, refundedMinor: 0 }, fmt).groups[0].rows.some(row => row.key === 'refunds')).toBe(false);
});

const BASIS = 'Refunds count on the day they were given. Tax, items, payment methods and cashiers stay on the day of the sale and are not reduced by refunds.';
test.each<[string, Partial<Period>, string | undefined]>([
  ['by day with refunds', { refundsByDay: true, refundedMinor: 500 }, BASIS],
  ['not by day', { refundedMinor: 500 }, undefined],
  ['by day, sales but nothing refunded', { refundsByDay: true, refundedMinor: 0 }, BASIS],
  ['by day, no sales and nothing refunded', { refundsByDay: true, count: 0, refundedMinor: 0 }, undefined],
  ['refunds not read', { refundsUnknown: 'Reading refunds' }, undefined],
])('W-5 the summary note, %s', (_, figures, note) => {
  expect(salesSummary({ ...period, ...figures }, fmt).note).toBe(note);
});

test('Taken leaves out what orders still owe', () => {
  const payments = salesSummary({ ...period, byMethod: [
    { method: 'cash', label: 'Cash', count: 1, totalMinor: 400 },
    { method: 'unpaid', label: 'Unpaid', count: 1, totalMinor: 200 },
  ] }, fmt).groups[1];
  expect(payments.rows).toEqual([
    { key: 'cash', cells: ['Cash', '', '$4.00'] },
    { key: 'unpaid', cells: ['Unpaid', '', '$2.00'] },
  ]);
  expect(payments.subtotal?.cells).toEqual(['Taken', '', '$4.00']);
});

test('Taken leaves out an order whose payments could not be read, and still lists it', () => {
  const unread = { method: 'unknown', label: 'Not read', count: 1, totalMinor: 300 };
  const payments = salesSummary({ ...period, byMethod: [
    { method: 'cash', label: 'Cash', count: 1, totalMinor: 400 }, unread,
    { method: 'unpaid', label: 'Unpaid', count: 1, totalMinor: 200 },
  ] }, fmt).groups[1];
  expect(payments.rows).toEqual([
    { key: 'cash', cells: ['Cash', '', '$4.00'] },
    { key: 'unknown', cells: ['Not read', '', '$3.00'] },
    { key: 'unpaid', cells: ['Unpaid', '', '$2.00'] },
  ]);
  expect(payments.subtotal?.cells).toEqual(['Taken', '', '$4.00']);
  const alone = salesSummary({ ...period, byMethod: [unread] }, fmt).groups[1];
  expect(alone.rows).toEqual([{ key: 'unknown', cells: ['Not read', '', '$3.00'] }]);
  expect(alone.subtotal?.cells).toEqual(['Taken', '', '$0.00']);
});
