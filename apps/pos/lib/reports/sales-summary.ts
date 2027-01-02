import { taxRowKey, type Period } from './sales-room';
import { refundBasis } from './sales-tables';

export type SummaryRow = { key: string; cells: [string, string, string] };
export type SummaryGroup = { key: string; label: string; rows: SummaryRow[]; subtotal: SummaryRow | null };
export type SalesSummary = { head: [string, string, string]; groups: SummaryGroup[]; total: SummaryRow; note?: string };

/** v2 packages/core/src/screens/main/reports/report/summary.ts; Shipping and Registers are omitted because Period has no such data. */
export function salesSummary(period: Period, fmt: { money(minor: number): string; number(n: number): string; cashierName(ref: string): string }): SalesSummary {
  const { money, number, cashierName } = fmt;
  const groups: SummaryGroup[] = [
    { key: 'sales', label: 'Sales', rows: [
      { key: 'orders', cells: ['Orders', number(period.count), ''] },
      { key: 'net', cells: ['Net sales', '', money(period.totalMinor - period.taxMinor)] },
      { key: 'tax', cells: ['Tax', '', money(period.taxMinor)] },
      ...(period.refundsUnknown !== undefined || period.refundedMinor > 0 ? [{ key: 'refunds',
        cells: ['Refunded', '', period.refundsUnknown !== undefined ? 'Not read' : money(-period.refundedMinor)] } satisfies SummaryRow] : []),
      ...(period.refundsNotCounted && period.refundsNotCounted > 0 ? [{ key: 'refunds-not-counted',
        cells: ['Refunds not counted', number(period.refundsNotCounted), ''] } satisfies SummaryRow] : []),
      { key: 'discounts', cells: ['Discounts', '', money(period.discountMinor)] },
    ], subtotal: { key: 'total', cells: ['Total sales', '', money(period.totalMinor)] } },
    { key: 'payments', label: 'Payment Methods',
      rows: period.byMethod.map(row => ({ key: row.method, cells: [row.label, '', money(row.totalMinor)] })),
      // v2 summary.ts:62-70: Taken is money taken; what an order still owes is not in it, nor an order whose payments
      // could not be read (`unknown`, room-orders.ts), as nobody knows that it was taken.
      subtotal: { key: 'total', cells: ['Taken', '', money(period.byMethod.filter(row => row.method !== 'unpaid' && row.method !== 'unknown').reduce((sum, row) => sum + row.totalMinor, 0))] } },
  ];
  if (period.taxMinor !== 0) groups.push({ key: 'taxes', label: 'Taxes',
    rows: period.taxRates.map(row => ({ key: taxRowKey(row), cells: [row.label || 'Tax', '', money(row.taxMinor)] })),
    subtotal: { key: 'total', cells: ['Tax collected', '', money(period.taxRates.reduce((sum, row) => sum + row.taxMinor, 0))] },
  });
  if (period.byCashier.length > 1) groups.push({ key: 'cashiers', label: 'Sales by cashier',
    rows: period.byCashier.map(row => ({ key: row.cashierRef || 'none', cells: [(row.cashierRef && cashierName(row.cashierRef)) || 'Unknown', number(row.count), money(row.totalMinor)] })),
    subtotal: { key: 'total', cells: ['Total', number(period.byCashier.reduce((sum, row) => sum + row.count, 0)), money(period.byCashier.reduce((sum, row) => sum + row.totalMinor, 0))] },
  });
  groups.push({ key: 'orders', label: 'Orders', rows: [
    { key: 'items', cells: ['Items sold', number(period.items), ''] },
    { key: 'average', cells: ['Average order', '', money(period.averageMinor)] },
  ], subtotal: null });
  const note = refundBasis(period);
  return { head: ['Line', 'Count', 'Amount'], groups, ...(note && { note }),
    total: { key: 'total', cells: ['Total sales', number(period.count), money(period.totalMinor)] } };
}
