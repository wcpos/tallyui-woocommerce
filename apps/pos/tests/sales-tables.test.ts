const savedTimezone = process.env.TZ;
process.env.TZ = 'America/Los_Angeles';

import { afterAll, expect, test } from 'vitest';
import { formatMoney, type StoreOrder } from '@tallyui/core';
import type { PosOrder } from '@tallyui/pos';
import { mergeRoomOrders } from '../lib/reports/room-orders';
import { inStoreRange, salesRoom, salesRoomOf, type Period } from '../lib/reports/sales-room';
import { productFigures } from '../lib/reports/product-figures';
import { cashierLabel, cashiersTable, categoriesTable, ordersTable, paymentsTable, productsTable, refundsTable, taxesTable, whereSoldTable } from '../lib/reports/sales-tables';
import { storeNumbers } from '../lib/money/store-number';
import { refundsByDayTable } from '../lib/reports/sales-tables';
import { salesTableCsv } from '../lib/reports/sales-table-csv';

afterAll(() => {
  if (savedTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = savedTimezone;
});

const now = new Date(2026, 9, 6, 14, 30);
/** Today, 6 Oct, against yesterday. */
const day = { range: { from: '2026-10-06', to: '2026-10-06' }, preset: 'today' as const, comparison: { from: '2026-10-05', to: '2026-10-05' } };
const base: Omit<PosOrder, 'id' | 'totalMinor' | 'payments' | 'syncStatus'> = {
  createdAt: new Date(2026, 9, 6, 9, 15).toISOString(), updatedAt: now.toISOString(),
  currency: 'USD', pricesIncludeTax: false, lines: [], subtotalMinor: 0, discountMinor: 0,
  taxMinor: 0, customer: null, commandId: 'command', taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
};
const orders: PosOrder[] = [
  { ...base, id: 'T1', createdAt: new Date(2026, 9, 6, 9, 15).toISOString(),
    subtotalMinor: 300, totalMinor: 300, syncStatus: 'applied',
    payments: [{ id: 'p1', method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 }] },
  { ...base, id: 'T2', createdAt: new Date(2026, 9, 6, 9, 40).toISOString(),
    subtotalMinor: 800, totalMinor: 858, taxMinor: 58, syncStatus: 'pending',
    lines: [{ id: 'l2', productId: 'product2', name: 'Item 2', sku: 'sku2', quantity: 1,
      unitPriceMinor: 800, discountMinor: 0, netMinor: 800,
      taxLines: [{ ratePpm: 72500, taxMicros: '58000000' }] }],
    payments: [{ id: 'p2', method: 'cash', amountMinor: 358 }, { id: 'p3', method: 'external', amountMinor: 500 }] },
  { ...base, id: 'T3', createdAt: new Date(2026, 9, 6, 13, 5).toISOString(),
    subtotalMinor: 1600, totalMinor: 1738, taxMinor: 138, syncStatus: 'applied',
    lines: [{ id: 'l3', productId: 'product3', name: 'Item 3', sku: 'sku3', quantity: 1,
      unitPriceMinor: 1600, discountMinor: 0, netMinor: 1600,
      taxLines: [{ ratePpm: 72500, taxMicros: '116000000' }, { ratePpm: 13750, taxMicros: '22000000' }] }],
    payments: [{ id: 'p4', method: 'external', amountMinor: 1738 }] },
  { ...base, id: 'T4', createdAt: new Date(2026, 9, 6, 13, 50).toISOString(),
    subtotalMinor: 100, totalMinor: 100, syncStatus: 'rejected',
    payments: [{ id: 'p5', method: 'cash', amountMinor: 100 }] },
  { ...base, id: 'Y1', createdAt: new Date(2026, 9, 5, 11, 20).toISOString(),
    subtotalMinor: 400, totalMinor: 400, syncStatus: 'applied',
    payments: [{ id: 'p6', method: 'cash', amountMinor: 400 }] },
  { ...base, id: 'Y2', createdAt: new Date(2026, 9, 5, 16, 45).toISOString(),
    subtotalMinor: 600, totalMinor: 600, syncStatus: 'applied',
    payments: [{ id: 'p7', method: 'external', amountMinor: 600 }] },
  { ...base, id: 'X1', createdAt: new Date(2026, 9, 6, 10, 0).toISOString(), currency: 'EUR',
    subtotalMinor: 999, totalMinor: 999, syncStatus: 'applied',
    payments: [{ id: 'p8', method: 'cash', amountMinor: 999 }] },
  { ...base, id: 'X2', createdAt: new Date(2026, 9, 4, 23, 59).toISOString(),
    subtotalMinor: 5000, totalMinor: 5000, syncStatus: 'applied',
    payments: [{ id: 'p9', method: 'cash', amountMinor: 5000 }] },
  { ...base, id: 'X3', createdAt: new Date(2026, 9, 7, 0, 0).toISOString(),
    subtotalMinor: 7000, totalMinor: 7000, syncStatus: 'applied',
    payments: [{ id: 'p10', method: 'cash', amountMinor: 7000 }] },
];

const money = (n: number) => formatMoney({ amount: n, currency: 'USD' }, 'en-US');
const today = salesRoom(orders, { now, currency: 'USD', ...day }).today;

test('payments table sorts by amount and shares the period total', () => {
  const table = paymentsTable(today, money);
  expect(table.rows.map(row => row.cells)).toEqual([
    ['Card terminal', '2', '$22.38', '77.3%'], ['Cash', '2', '$6.58', '22.7%'],
  ]);
  expect(table.total).toEqual(['Total', '3', '$28.96', '']);
  expect(table.status).toBe('3 orders · $28.96');
  expect(table.title).toBe('Sales by payment method');
}, 20_000);

test("where sold table is one In store row with the period's orders and total", () => {
  const table = whereSoldTable(today, money);
  expect(table.rows.map(row => row.cells)).toEqual([['In store', '3', '$28.96', '100.0%']]);
  expect(table.rows[0].key).toBe('store');
  expect(table.total).toEqual(['Total', '3', '$28.96', '100.0%']);
  expect(table.head).toEqual(['Channel', 'Orders', 'Amount', 'Share']);
  expect(table.title).toBe('Channels');
  expect(table.status).toBe('3 orders · $28.96');
}, 20_000);

test('where sold table has no rows in an empty period', () => {
  const empty = salesRoom([], { now, currency: 'USD', ...day }).today;
  const table = whereSoldTable(empty, money);
  expect(table.rows).toEqual([]);
  expect(table.total).toEqual(['Total', '0', '$0.00', '']);
  expect(table.status).toBe('0 orders · $0.00');
}, 20_000);

test('where sold share is a dash when the orders total nothing', () => {
  const period: Period = { ...today, count: 1, totalMinor: 0 };
  const table = whereSoldTable(period, money);
  expect(table.rows.map(row => row.cells)).toEqual([['In store', '1', '$0.00', '—']]);
  expect(table.total[3]).toBe('—');
}, 20_000);

test('taxes table lists rates ascending and totals the period, not the rows', () => {
  const table = taxesTable(today, money);
  expect(table.rows.map(row => row.cells)).toEqual([
    ['Tax 1.375%', '$16.00', '$0.22', '$16.22'], ['Tax 7.25%', '$24.00', '$1.74', '$25.74'],
  ]);
  expect(table.total).toEqual(['Total', '$27.00', '$1.96', '$28.96']);
  expect(table.title).toBe('Taxes collected');
}, 20_000);

test('an empty period has no rows and a zero total', () => {
  const empty = salesRoom([], { now, currency: 'USD', ...day }).today;
  const payments = paymentsTable(empty, money);
  expect(payments.rows).toEqual([]);
  expect(payments.total).toEqual(['Total', '0', '$0.00', '']);
  expect(payments.status).toBe('0 orders · $0.00');
  expect(taxesTable(empty, money).rows).toEqual([]);
}, 20_000);

test('each table has its own empty line, from v2, with no full stop', () => {
  const empty = salesRoom([], { now, currency: 'USD', ...day }).today;
  expect(paymentsTable(empty, money).empty).toBe('No payments in this period');
  expect(whereSoldTable(empty, money).empty).toBe('No sales in this period');
  expect(taxesTable(empty, money).empty).toBe('No sales in this period');
  expect(ordersTable([], { range: day.range, currency: 'USD', money }).empty).toBe('No orders in this period');
});

test('heads and alignment', () => {
  const payments = paymentsTable(today, money);
  const taxes = taxesTable(today, money);
  expect(payments.head).toEqual(['Method', 'Orders', 'Amount', 'Share']);
  expect(taxes.head).toEqual(['Rate', 'Net', 'Tax', 'Gross']);
  expect(payments.align).toEqual(['left', 'right', 'right', 'right']);
  expect(taxes.align).toEqual(['left', 'right', 'right', 'right']);
}, 20_000);

test("orders table lists today's orders newest first in the store currency", () => {
  const table = ordersTable(orders, { range: day.range, currency: 'USD', money });
  expect(table.rows.map(row => row.cells)).toEqual([
    ['T3', '13:05', 'Unknown', 'Card terminal', '$17.38', 'Yes'],
    ['T2', '09:40', 'Unknown', 'Cash + Card terminal', '$8.58', 'Yes'],
    ['T1', '09:15', 'Unknown', 'Cash', '$3.00', 'Yes'],
  ]);
  expect(table.total).toEqual(['Counted', '', '', '', '$28.96', '']);
  expect(table.status).toBe('3 of 3 counted');
  expect(table.title).toBe('Orders');
}, 20_000);

// v2 panels/specs.ts:190 `[col.order, col.time, col.cashier, col.paidBy, total, col.counted]`, aligned by :134-136.
test("orders table head reads v2's Order, Time, Cashier, Paid by, Total, Counted", () => {
  const table = ordersTable(orders, { range: day.range, currency: 'USD', money });
  expect(table.head).toEqual(['Order', 'Time', 'Cashier', 'Paid by', 'Total', 'Counted']);
  expect(table.align).toEqual(['left', 'left', 'left', 'left', 'right', 'left']);
}, 20_000);

test("orders table names each order's cashier as the Cashiers table does", () => {
  const cashiers = [{ id: '2', name: 'Paul' }];
  const named = orders.map(order => order.id === 'T2' ? { ...order, cashierRef: '2' } : order.id === 'T3' ? { ...order, cashierRef: '9' } : order);
  const table = ordersTable(named, { range: day.range, currency: 'USD', money, cashiers });
  const cashier = table.head.indexOf('Cashier');
  expect(table.rows.map(row => [row.key, row.cells[cashier]])).toEqual([['T3', 'Cashier #9'], ['T2', 'Paul'], ['T1', 'Unknown']]);
  for (const row of table.rows) {
    expect(row.cells[cashier]).toBe(cashierLabel(cashiers, named.find(order => order.id === row.key)?.cashierRef ?? ''));
  }
}, 20_000);

// v2 panels/specs.ts:221: the footer's amount sits under Total; Counted stays last so the ticks replace it on screen.
test('orders table total keeps Total under Total and Counted last', () => {
  const table = ordersTable(orders, { range: day.range, currency: 'USD', money });
  expect(table.total).toEqual(['Counted', '', '', '', '$28.96', '']);
  expect(table.total).toHaveLength(table.head.length);
  expect(table.total.indexOf('$28.96')).toBe(table.head.indexOf('Total'));
  expect(table.head.at(-1)).toBe('Counted');
}, 20_000);

// v2 panels/specs.ts:188-222 and panel.tsx:254-259: a left-out order stays a row, Counted "No", out of the footer sum.
test('orders table keeps a left-out order as a row with Counted No and sums only the counted ones', () => {
  const table = ordersTable(orders, { range: day.range, currency: 'USD', money, leftOut: new Set(['T3', 'elsewhere']) });
  expect(table.rows.map(row => [row.key, row.cells[5]])).toEqual([['T3', 'No'], ['T2', 'Yes'], ['T1', 'Yes']]);
  expect(table.total).toEqual(['Counted', '', '', '', '$11.58', '']);
  expect(table.status).toBe('2 of 3 counted · the numbers follow');
  const csv = salesTableCsv(table).split('\r\n');
  expect(csv[0]).toBe('"Order","Time","Cashier","Paid by","Total","Counted"');
  expect(csv[1]).toBe('"T3","13:05","Unknown","Card terminal","$17.38","No"');
}, 20_000);

test('orders table names a method once however many legs it has', () => {
  const extra: PosOrder = { ...base, id: 'C1', createdAt: new Date(2026, 9, 6, 11, 0).toISOString(),
    totalMinor: 500, syncStatus: 'applied',
    payments: [{ id: 'cash-1', method: 'cash', amountMinor: 300 }, { id: 'cash-2', method: 'cash', amountMinor: 200 }] };
  const table = ordersTable([...orders, extra], { range: day.range, currency: 'USD', money });
  expect(table.rows.find(row => row.key === 'C1')?.cells[3]).toBe('Cash');
}, 20_000);

test("orders table shows the store's display id once synced", () => {
  const synced = orders.map(order => order.id === 'T3'
    ? { ...order, serverRefs: { orderId: '115', displayId: '115', totalMinor: 1738 } } : order);
  const table = ordersTable(synced, { range: day.range, currency: 'USD', money });
  expect(table.rows.find(row => row.key === 'T3')?.cells[0]).toBe('T3 · #115');
}, 20_000);

test('orders table with no orders today', () => {
  const table = ordersTable([], { range: day.range, currency: 'USD', money });
  expect(table.rows).toEqual([]);
  expect(table.total).toEqual(['Counted', '', '', '', '$0.00', '']);
  expect(table.status).toBe('0 of 0 counted');
}, 20_000);

// A refused order is not a sale (sales-room.ts, sheet-figures.ts): not a row; the hero's "Not accepted" line counts it.
test('orders table leaves a refused order out of its rows and its footer', () => {
  const pay = (id: string, amountMinor: number) => [{ id, method: 'cash' as const, amountMinor }];
  const refused: PosOrder = { ...base, id: 'R1', createdAt: new Date(2026, 9, 6, 12, 0).toISOString(),
    totalMinor: 1000, syncStatus: 'rejected', payments: pay('r1', 1000) };
  const sent: PosOrder = { ...base, id: 'S1', createdAt: new Date(2026, 9, 6, 11, 0).toISOString(),
    totalMinor: 500, syncStatus: 'applied', payments: pay('s1', 500) };
  const table = ordersTable([refused, sent], { range: day.range, currency: 'USD', money });
  expect(table.rows.map(row => [row.key, row.cells[5]])).toEqual([['S1', 'Yes']]);
  expect(table.total).toEqual(['Counted', '', '', '', '$5.00', '']);
  expect(table.status).toBe('1 of 1 counted');
}, 20_000);

test('products table lists every product with its units and an All products total', () => {
  const table = productsTable(today, productFigures(orders, { currency: 'USD', range: day.range }), money);
  expect(table.title).toBe('Top products');
  expect(table.head).toEqual(['Product', 'Qty', 'Amount']);
  expect(table.align).toEqual(['left', 'right', 'right']);
  expect(table.rows.map(row => [row.key, ...row.cells])).toEqual([
    ['product3', 'Item 3', '1', '$17.38'], ['product2', 'Item 2', '1', '$8.58'],
  ]);
  // v2 specs.ts:244: the rows carry line totals, so the total is theirs, not the orders'.
  expect(table.total).toEqual(['All products', '2', '$25.96']);
  expect(table.status).toBe('3 orders · $28.96');
  expect(table.empty).toBe('No sales in this period');
}, 20_000);

test('categories table shares the period total and totals the parts', () => {
  const categories = { unknownLines: 1, totalLines: 3, parts: [
    { key: '25', label: 'Coffee', amountMinor: 1738, quantity: 2 },
    { key: 'unknown', label: 'Unknown product', amountMinor: 858, quantity: 1 },
  ] };
  const table = categoriesTable(today, categories, money);
  expect(table.title).toBe('Sales by category');
  expect(table.head).toEqual(['Category', 'Qty', 'Amount', 'Share']);
  expect(table.align).toEqual(['left', 'right', 'right', 'right']);
  // v2 cards/aggregate.ts categories: a part's share is of the period's total ($28.96), as on the card's donut.
  expect(table.rows.map(row => [row.key, ...row.cells])).toEqual([
    ['25', 'Coffee', '2', '$17.38', '60.0%'], ['unknown', 'Unknown product', '1', '$8.58', '29.6%'],
  ]);
  expect(table.total).toEqual(['Total', '3', '$25.96', '']);
  expect(table.status).toBe('3 orders · $28.96');
  expect(categoriesTable({ ...today, totalMinor: 0 }, categories, money).rows[0].cells[3]).toBe('—');
}, 20_000);

test('brands table is the categories table by brand', () => {
  const brands = { unknownLines: 1, totalLines: 3, parts: [
    { key: '51', label: 'Acme', amountMinor: 1738, quantity: 2 },
    { key: 'nobrand', label: 'No brand', amountMinor: 858, quantity: 1 },
  ] };
  const table = categoriesTable(today, brands, money, 'brands');
  expect(table.title).toBe('Sales by brand');
  expect(table.head).toEqual(['Brand', 'Qty', 'Amount', 'Share']);
  expect(table.rows.map(row => [row.key, ...row.cells])).toEqual([
    ['51', 'Acme', '2', '$17.38', '60.0%'], ['nobrand', 'No brand', '1', '$8.58', '29.6%'],
  ]);
  expect(table.total).toEqual(['Total', '3', '$25.96', '']);
  expect(table.status).toBe('3 orders · $28.96');
}, 20_000);

test('cashiers table averages each cashier and totals the period', () => {
  const period: Period = { ...today, count: 4, totalMinor: 1100, averageMinor: 275, byCashier: [
    { cashierRef: '7', count: 2, totalMinor: 701 },
    { cashierRef: '', count: 1, totalMinor: 299 },
    { cashierRef: '42', count: 1, totalMinor: 100 },
  ] };
  const table = cashiersTable(period, [{ id: '7', name: 'Alex' }], money);
  expect(table.title).toBe('Sales by cashier');
  expect(table.head).toEqual(['Cashier', 'Orders', 'Avg order', 'Amount']);
  expect(table.align).toEqual(['left', 'right', 'right', 'right']);
  // v2 specs.ts:349: a row's average is its amount over its orders, to the minor unit.
  expect(table.rows.map(row => [row.key, ...row.cells])).toEqual([
    ['7', 'Alex', '2', '$3.51', '$7.01'],
    ['unknown', 'Unknown', '1', '$2.99', '$2.99'],
    ['42', 'Cashier #42', '1', '$1.00', '$1.00'],
  ]);
  expect(table.total).toEqual(['Total', '4', '$2.75', '$11.00']);
  expect(table.status).toBe('4 orders · $11.00');
  expect(table.empty).toBe('No sales in this period');
}, 20_000);

test('taxes table reads a dash for the net and gross a store rate does not carry', () => {
  expect(taxesTable({ ...today, taxRates: [
    { ratePpm: 100000, label: 'State', netMinor: null, taxMinor: 2000, grossMinor: null },
  ] }, money).rows.map(row => row.cells)).toEqual([['State', '—', '$20.00', '—']]);
});

test('two taxes of one percentage are two table rows with their own keys and cells (#981)', () => {
  expect(taxesTable({ ...today, taxRates: [
    { ratePpm: 50000, code: 'CA-BC-PST-2', label: 'PST', netMinor: 4000, taxMinor: 200, grossMinor: 4200 },
    { ratePpm: 50000, code: 'CA-GST-1', label: 'GST', netMinor: 10000, taxMinor: 500, grossMinor: 10500 },
  ] }, money).rows).toEqual([
    { key: '50000-CA-BC-PST-2', cells: ['PST', '$40.00', '$2.00', '$42.00'] },
    { key: '50000-CA-GST-1', cells: ['GST', '$100.00', '$5.00', '$105.00'] },
  ]);
});

const storeOrder = (over: Partial<StoreOrder>): StoreOrder => ({
  id: '101', reference: '101', status: 'completed', placedAt: new Date(2026, 9, 6, 10).toISOString(), currency: 'USD', totalMinor: 5000,
  pricesIncludeTax: false, customer: null, lines: [], fees: [], shipping: [], coupons: [], taxLines: [], discountMinor: 0,
  discountTaxMinor: 0, taxMinor: 0, payments: [], refunds: [], ...over,
});
const broken = { id: 'r1', amountMinor: 500, reason: 'Broken' };
/** The Refunds table and the card's figure (`salesRoomOf`) over one read; the two must agree. */
const refundsOf = (store: StoreOrder[], local: PosOrder[] = [], zone?: string) => {
  const read = mergeRoomOrders(store, local, 'done');
  const table = refundsTable(read, { range: day.range, currency: 'USD', money, zone });
  expect(table.total).toEqual(['Refunded', '', money(salesRoomOf(read, { now, currency: 'USD', ...day, zone }).today.refundedMinor)]);
  return table;
};
const cells = (table: ReturnType<typeof refundsTable>) => table.rows.map(row => row.cells);

const BASIS = 'Refunds count on the day they were given. Tax, items, payment methods and cashiers stay on the day of the sale and are not reduced by refunds.';
const dated = { id: 'r1', orderId: '900', at: new Date('2026-10-06T02:05:00Z'), amountMinor: 500 };
const refundOptions = { money, zone: 'Europe/Madrid', numbers: storeNumbers() };

test('T-1 dated refunds keep their order and show store time and the order reference', () => {
  const table = refundsByDayTable([
    { ...dated, reference: '1042' },
    { ...dated, id: 'r2', reference: '1042', at: new Date('2026-10-06T17:28:00Z'), reason: 'Broken', amountMinor: 250 },
  ], 0, refundOptions);
  expect(table).toEqual({
    title: 'Refunds', empty: 'No refunds in this period',
    head: ['Order', 'Time', 'Reason', 'Amount'], align: ['left', 'left', 'left', 'right'],
    rows: [
      { key: 'r1', cells: ['#1042', '04:05', '—', '$5.00'] },
      { key: 'r2', cells: ['#1042', '19:28', 'Broken', '$2.50'] },
    ],
    total: ['Refunded', '', '', '$7.50'], status: '2 refunds · $7.50', basis: BASIS,
  });
});

test('T-2 a dated refund without a reference shows its order id', () => {
  expect(refundsByDayTable([dated], 0, refundOptions).rows[0].cells[0]).toBe('#900');
});

test('T-3 the status includes refunds not counted', () => {
  expect(refundsByDayTable([dated], 2, refundOptions).status).toBe('1 refund · $5.00 · 2 not counted');
});

test('T-4 a multi-day refund shows the store’s day and time across midnight', () => {
  const row = { ...dated, at: new Date('2026-10-05T23:30:00Z') };
  expect(refundsByDayTable([row], 0, { ...refundOptions, multiDay: true }).rows[0].cells[1]).toBe('Tue 6 Oct · 01:30');
});

test('N-1 only a dated refund table with refunds left out has an export note', () => {
  expect(refundsByDayTable([dated], 2, refundOptions).note).toBe('Not counted: 2 refunds the till could not read or match to a sale');
  expect(refundsByDayTable([dated], 1, refundOptions).note).toBe('Not counted: 1 refund the till could not read or match to a sale');
  expect(refundsByDayTable([dated], 0, refundOptions)).not.toHaveProperty('note');
});

test.each<[string, Partial<Period>, string | undefined]>([
  ['by day with refunds', { refundsByDay: true, refundedMinor: 500 }, BASIS],
  ['not by day', { refundedMinor: 500 }, undefined],
  ['by day, sales but nothing refunded', { refundsByDay: true, refundedMinor: 0 }, BASIS],
  ['by day, no sales and nothing refunded', { refundsByDay: true, count: 0, refundedMinor: 0 }, undefined],
  ['by day, no sales but a refund', { refundsByDay: true, count: 0, refundedMinor: 500 }, BASIS],
  ['refunds not read', { refundsUnknown: 'Reading refunds' }, undefined],
])('W-3 the Taxes table and the last line of its CSV, %s', (_, figures, basis) => {
  const table = taxesTable({ ...today, ...figures }, money);
  expect(table.basis).toBe(basis);
  expect(salesTableCsv(table).split('\r\n').at(-1)).toBe(basis ? `"${BASIS}"` : '"Total","$27.00","$1.96","$28.96"');
});

test('W-4 the Refunds table by day has the basis with a row, after the note in the CSV', () => {
  expect(refundsByDayTable([dated], 0, refundOptions).basis).toBe(BASIS);
  const note = 'Not counted: 2 refunds the till could not read or match to a sale';
  expect(salesTableCsv(refundsByDayTable([dated], 2, refundOptions)).split('\r\n').slice(-2)).toEqual([`"${note}"`, `"${BASIS}"`]);
  const none = refundsByDayTable([], 2, refundOptions);
  expect(none).not.toHaveProperty('basis');
  expect(none.note).toBe(note);
});

test('refunds table 1: one refund is one row with its reason', () => {
  const table = refundsOf([storeOrder({ refunds: [broken] })]);
  expect(table.title).toBe('Refunds');
  expect(table.head).toEqual(['Order', 'Reason', 'Amount']);
  expect(table.align).toEqual(['left', 'left', 'right']);
  expect(table.rows).toEqual([{ key: 'store:101:r1', cells: ['#101', 'Broken', '$5.00'] }]);
  expect(table.total).toEqual(['Refunded', '', '$5.00']);
  expect(table.status).toBe('1 refund · $5.00');
});

test('refunds table 2: two refunds of one order are two rows in the store\'s order, a dash for no reason', () => {
  const table = refundsOf([storeOrder({ refunds: [broken, { id: 'r2', amountMinor: 250 }] })]);
  expect(cells(table)).toEqual([['#101', 'Broken', '$5.00'], ['#101', '—', '$2.50']]);
  expect(table.total[2]).toBe('$7.50');
  expect(table.status).toBe('2 refunds · $7.50');
});

test('refunds table 3: a later order given back whole comes first', () => {
  // Both refunds carry one id, as only a broken store would: the keys still differ.
  const table = refundsOf([storeOrder({ refunds: [broken] }), storeOrder({ id: '102', reference: '102', status: 'refunded',
    placedAt: new Date(2026, 9, 6, 12).toISOString(), totalMinor: 4000, refunds: [{ id: 'r1', amountMinor: 4000 }] })]);
  expect(table.rows).toEqual([
    { key: 'store:102:r1', cells: ['#102', '—', '$40.00'] }, { key: 'store:101:r1', cells: ['#101', 'Broken', '$5.00'] },
  ]);
  expect(table.total[2]).toBe('$45.00');
});

test('refunds table 4: orders on hold and cancelled are listed too', () => {
  const table = refundsOf([
    storeOrder({ id: '103', reference: '103', status: 'on-hold', placedAt: new Date(2026, 9, 6, 11).toISOString(), refunds: [{ id: 'rh', amountMinor: 300 }] }),
    storeOrder({ id: '104', reference: '104', status: 'cancelled', refunds: [{ id: 'rc', amountMinor: 700 }] }),
  ]);
  expect(cells(table)).toEqual([['#103', '—', '$3.00'], ['#104', '—', '$7.00']]);
  expect(table.total[2]).toBe('$10.00');
});

test('refunds table 5: another currency and the day before are not listed, the day read in the store\'s zone', () => {
  const table = refundsOf([storeOrder({ currency: 'EUR', refunds: [broken] }),
    storeOrder({ id: '105', placedAt: new Date(2026, 9, 5, 12).toISOString(), refunds: [broken] })]);
  expect(table.rows).toEqual([]);
  expect(table.total[2]).toBe('$0.00');
  expect(table.empty).toBe('No refunds in this period');
  // 22:30 on 6 Oct on this device is 01:30 on 7 Oct in New York.
  const late = storeOrder({ placedAt: new Date(2026, 9, 6, 22, 30).toISOString(), refunds: [broken] });
  expect(refundsOf([late]).rows).toHaveLength(1);
  expect(refundsOf([late], [], 'America/New_York').rows).toEqual([]);
});

test('refunds table 6: no refund anywhere is the empty line', () => {
  const table = refundsOf([storeOrder({})], orders);
  expect(table.rows).toEqual([]);
  expect(table.empty).toBe('No refunds in this period');
  expect(table.total[2]).toBe('$0.00');
  expect(table.status).toBe('0 refunds · $0.00');
});

test('refunds table 7: a single refund of nothing is no row, as the card counts none', () => {
  const table = refundsOf([storeOrder({ refunds: [{ id: 'r0', amountMinor: 0, reason: 'Back in stock' }] })]);
  expect(table.rows).toEqual([]);
  expect(table.empty).toBe('No refunds in this period');
  expect(table.total[2]).toBe('$0.00');
  expect(table.status).toBe('0 refunds · $0.00');
});

test('refunds table 8: a refund of nothing beside a real one leaves the real one alone', () => {
  const table = refundsOf([storeOrder({ refunds: [{ id: 'r0', amountMinor: 0 }, broken] })]);
  expect(table.rows).toEqual([{ key: 'store:101:r1', cells: ['#101', 'Broken', '$5.00'] }]);
  expect(table.total[2]).toBe('$5.00');
  expect(table.status).toBe('1 refund · $5.00');
});

test("refunds table 9: one order's refunds keep the store's order, sorted by neither id nor amount", () => {
  const table = refundsOf([storeOrder({ refunds: [{ id: 'r2', amountMinor: 500 }, { id: 'r9', amountMinor: 700 }, { id: 'r1', amountMinor: 250 }] })]);
  expect(table.rows.map(row => [row.key, row.cells[2]])).toEqual([['store:101:r2', '$5.00'], ['store:101:r9', '$7.00'], ['store:101:r1', '$2.50']]);
  expect(table.total[2]).toBe('$14.50');
  expect(table.status).toBe('3 refunds · $14.50');
});

test("refunds table lists a store order joined to the till's own sale once, on the sale's day", () => {
  const sale = orders.find(order => order.id === 'T1')!;
  const dayBefore = storeOrder({ clientOrderId: 'T1', placedAt: new Date(2026, 9, 5, 10).toISOString(), refunds: [broken] });
  expect(inStoreRange(new Date(sale.createdAt), day.range)).toBe(true);
  expect(inStoreRange(new Date(dayBefore.placedAt), day.range)).toBe(false);
  const table = refundsOf([dayBefore], orders);
  expect(table.rows).toEqual([{ key: 'T1:r1', cells: ['#101', 'Broken', '$5.00'] }]);
  expect(table.total[2]).toBe('$5.00');
  const alone = refundsOf([dayBefore]);
  expect(alone.rows).toEqual([]);
  expect(alone.total[2]).toBe('$0.00');
});

const eu = storeNumbers({ thousandSeparator: '.', decimalSeparator: ',' });
const busy: Period = { ...today, count: 1234, totalMinor: 160000,
  byMethod: [{ method: 'cash', label: 'Cash', count: 1233, totalMinor: 100000 }, { method: 'external', label: 'Card terminal', count: 1, totalMinor: 60000 }],
  byCashier: [{ cashierRef: '7', count: 1233, totalMinor: 123300 }, { cashierRef: '9', count: 1, totalMinor: 36700 }] };
const cellsOf = (table: ReturnType<typeof paymentsTable>) => table.rows.map(row => row.cells);

test("the payments, where sold, taxes and cashiers tables read counts and shares in the store's number format", () => {
  const status = '1.234 orders · $1,600.00';
  const payments = paymentsTable(busy, money, eu);
  expect(cellsOf(payments)).toEqual([['Cash', '1.233', '$1,000.00', '62,5%'], ['Card terminal', '1', '$600.00', '37,5%']]);
  expect(payments.total[1]).toBe('1.234');
  const whereSold = whereSoldTable(busy, money, eu);
  expect(cellsOf(whereSold)).toEqual([['In store', '1.234', '$1,600.00', '100,0%']]);
  expect(whereSold.total).toEqual(['Total', '1.234', '$1,600.00', '100,0%']);
  const cashiers = cashiersTable(busy, [{ id: '7', name: 'Alex' }], money, eu);
  expect(cellsOf(cashiers).map(row => row[1])).toEqual(['1.233', '1']);
  expect(cashiers.total[1]).toBe('1.234');
  expect([payments, whereSold, cashiers, taxesTable(busy, money, eu)].map(table => table.status)).toEqual([status, status, status, status]);
  expect(whereSoldTable({ ...busy, totalMinor: 0 }, money, eu).total[3]).toBe('—');
});

test("the products and categories tables read quantities and shares in the store's number format", () => {
  const many = Array.from({ length: 1000 }, (_, index) => ({ key: `p${index}`, productId: `p${index}`, name: 'Item', quantity: index ? 1 : 1234.5, amountMinor: 1 }));
  const products = productsTable(busy, many, money, false, eu);
  expect(products.rows[0].cells).toEqual(['Item', '1.234,5', '$0.01']);
  expect(products.total[1]).toBe('2.233,5');
  expect(products.status).toBe('1.234 orders · $1,600.00');
  expect(productsTable(busy, many, money, true, eu).status).toBe('1.000 products · $10.00');
  const parts = [{ key: '25', label: 'Coffee', amountMinor: 100000, quantity: 1234 }, { key: '26', label: 'Tea', amountMinor: 60000, quantity: 1 }];
  for (const group of ['categories', 'brands'] as const) {
    const table = categoriesTable(busy, { unknownLines: 0, totalLines: 2, parts }, money, group, eu);
    expect(cellsOf(table)).toEqual([['Coffee', '1.234', '$1,000.00', '62,5%'], ['Tea', '1', '$600.00', '37,5%']]);
    expect(table.total[1]).toBe('1.235');
    expect(table.status).toBe('1.234 orders · $1,600.00');
  }
});

test("the orders and refunds statuses count in the store's number format", () => {
  const many = Array.from({ length: 1234 }, (_, index): PosOrder => ({ ...base, id: `N${index}`, totalMinor: 100, syncStatus: 'applied', payments: [] }));
  const options = { range: day.range, currency: 'USD', money, numbers: eu };
  expect(ordersTable(many, options).status).toBe('1.234 of 1.234 counted');
  expect(ordersTable(many, { ...options, leftOut: new Set(['N0']) }).status).toBe('1.233 of 1.234 counted · the numbers follow');
  const refunds = many.map(({ id }) => ({ id, amountMinor: 100 }));
  expect(refundsTable(mergeRoomOrders([storeOrder({ refunds })], [], 'done'), options).status).toBe('1.234 refunds · $1,234.00');
});
