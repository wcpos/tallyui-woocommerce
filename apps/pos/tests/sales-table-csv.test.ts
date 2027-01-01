import { expect, test } from 'vitest';
import { csvCell, salesTableCsv } from '../lib/reports/sales-table-csv';
import { refundsTable, type SalesTable } from '../lib/reports/sales-tables';

test('csvCell quotes and doubles quotes', () => {
  expect(csvCell('Cash')).toBe('"Cash"');
  expect(csvCell('a"b')).toBe('"a""b"');
  expect(csvCell('')).toBe('""');
  expect(csvCell(undefined)).toBe('""');
  expect(csvCell(null)).toBe('""');
  expect(csvCell('$3.00')).toBe('"$3.00"');
  expect(csvCell('T3 · #115')).toBe('"T3 · #115"');
});

test('csvCell neutralises formula and control prefixes', () => {
  expect(csvCell('=SUM(A1)')).toBe('"\'=SUM(A1)"');
  expect(csvCell('+1')).toBe('"\'+1"');
  expect(csvCell('-5')).toBe('"\'-5"');
  expect(csvCell('@x')).toBe('"\'@x"');
  expect(csvCell(' =x')).toBe('"\' =x"');
  expect(csvCell('\tx')).toBe('"\'\tx"');
  expect(csvCell('\nx')).toBe('"\'\nx"');
  expect(csvCell('a=b')).toBe('"a=b"');
});

const table: SalesTable = {
  title: 'Payments',
  head: ['Method', 'Orders', 'Amount', 'Share'],
  align: ['left', 'right', 'right', 'right'],
  rows: [
    { key: 'external', cells: ['Card terminal', '2', '$7.00', '77.8%'] },
    { key: 'cash', cells: ['Cash', '1', '$2.00', '22.2%'] },
  ],
  total: ['Total', '2', '$9.00', ''],
  status: '2 orders',
  empty: 'No payments in this period',
};

test('salesTableCsv writes head, rows and total with CRLF', () => {
  expect(salesTableCsv(table)).toBe('"Method","Orders","Amount","Share"\r\n"Card terminal","2","$7.00","77.8%"\r\n"Cash","1","$2.00","22.2%"\r\n"Total","2","$9.00",""');
});

test('N-2 salesTableCsv writes a note as one cell after the total only when present', () => {
  const note = 'Not counted: 1 refund the till could not read or match to a sale';
  const csv = '"Method","Orders","Amount","Share"\r\n"Card terminal","2","$7.00","77.8%"\r\n"Cash","1","$2.00","22.2%"\r\n"Total","2","$9.00",""';
  expect(salesTableCsv(table)).toBe(csv);
  expect(salesTableCsv({ ...table, note })).toBe(`${csv}\r\n"${note}"`);
});

test('salesTableCsv of an empty table is head and total', () => {
  expect(salesTableCsv({ ...table, rows: [] })).toBe('"Method","Orders","Amount","Share"\r\n"Total","2","$9.00",""');
});

test("salesTableCsv writes the Refunds table, a reason that starts a formula made harmless", () => {
  const order = { key: 'store:101', at: new Date(2026, 9, 6, 10), currency: 'USD', totalMinor: 5000, taxMinor: 0, discountMinor: 0, items: 1,
    cashierRef: null, state: 'store' as const, counted: true, payments: [], taxRates: [], refundedMinor: 750,
    refunds: { reference: '101', rows: [{ id: 'r1', amountMinor: 500, reason: '=1+1' }, { id: 'r2', amountMinor: 250 }] } };
  expect(salesTableCsv(refundsTable([order], { range: { from: '2026-10-06', to: '2026-10-06' }, currency: 'USD', money: minor => `$${(minor / 100).toFixed(2)}` })))
    .toBe('"Order","Reason","Amount"\r\n"#101","\'=1+1","$5.00"\r\n"#101","—","$2.50"\r\n"Refunded","","$7.50"');
});
