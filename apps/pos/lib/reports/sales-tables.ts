import { orderReference } from '@tallyui/components';
import type { DayRange, PosOrder } from '@tallyui/pos';
import { cashierNameFor } from '../auth/cashier-name';
import { storeNumbers, type StoreNumbers } from '../money/store-number';
import { dayName } from '../orders/order-days';
import type { CategoryFigures, FigureGroup } from './category-figures';
import type { RefundRow } from './period-refunds';
import type { ProductFigure } from './product-figures';
import type { RoomOrder } from './room-orders';
import { zoneParts } from '../time/store-zone';
import { inStoreRange, taxRowKey, type Period } from './sales-room';

export type SalesTable = {
  title: string;
  head: string[];
  align: ('left' | 'right')[];
  rows: { key: string; cells: string[] }[];
  total: string[];
  /** A line under the total in the export: what the figures leave out. */
  note?: string;
  /** What dated refunds do not change (REFUND_BASIS): under the status on screen and in print, last in the export. */
  basis?: string;
  status: string;
  /** The empty line, from v2: orders-panel.tsx:86, cards/payments.tsx:44, cards/where-sold.tsx:80 (taxes has none, so the generic one). */
  empty: string;
};

export const REFUND_BASIS = 'Refunds count on the day they were given. Tax, items, payment methods and cashiers stay on the day of the sale and are not reduced by refunds.';
/** The sentence for a period with refunds counted on their own day, else nothing. A day with sales and no refunds
 *  needs it too: its sales may be refunded later, on another day, and its tax stays in full. */
export const refundBasis = (period: Period) => period.refundsByDay && (period.count > 0 || period.refundedMinor > 0)
  ? REFUND_BASIS : undefined;

/** A share of the total to one decimal, a dash when the total is nothing. */
const percentOf = (numbers: StoreNumbers, minor: number, totalMinor: number) =>
  totalMinor === 0 ? '—' : `${numbers.tenth(minor * 100 / totalMinor)}%`;
const statusOf = (numbers: StoreNumbers, count: number, total: string) => `${numbers.count(count)} ${count === 1 ? 'order' : 'orders'} · ${total}`;

export function paymentsTable(period: Period, money: (minor: number) => string | undefined, numbers: StoreNumbers = storeNumbers()): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  return {
    title: 'Sales by payment method',
    empty: 'No payments in this period',
    head: ['Method', 'Orders', 'Amount', 'Share'],
    align: ['left', 'right', 'right', 'right'],
    rows: [...period.byMethod].sort((a, b) => b.totalMinor - a.totalMinor || a.label.localeCompare(b.label)).map(row => ({
      key: row.method,
      cells: [row.label, numbers.count(row.count), format(row.totalMinor), percentOf(numbers, row.totalMinor, period.totalMinor)],
    })),
    total: ['Total', numbers.count(period.count), format(period.totalMinor), ''],
    status: statusOf(numbers, period.count, format(period.totalMinor)),
  };
}

// v2 panels/specs.ts:293-334 channels view: every Tally sale is in store.
export function whereSoldTable(period: Period, money: (minor: number) => string | undefined, numbers: StoreNumbers = storeNumbers()): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  const share = period.totalMinor === 0 ? '—' : `${numbers.tenth(100)}%`;
  return {
    title: 'Channels',
    empty: 'No sales in this period',
    head: ['Channel', 'Orders', 'Amount', 'Share'],
    align: ['left', 'right', 'right', 'right'],
    rows: period.count === 0 ? [] : [{
      key: 'store', cells: ['In store', numbers.count(period.count), format(period.totalMinor), share],
    }],
    total: ['Total', numbers.count(period.count), format(period.totalMinor), period.count === 0 ? '' : share],
    status: statusOf(numbers, period.count, format(period.totalMinor)),
  };
}

export function taxesTable(period: Period, money: (minor: number) => string | undefined, numbers: StoreNumbers = storeNumbers()): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  const basis = refundBasis(period);
  return {
    title: 'Taxes collected',
    empty: 'No sales in this period',
    head: ['Rate', 'Net', 'Tax', 'Gross'],
    align: ['left', 'right', 'right', 'right'],
    rows: [...period.taxRates].sort((a, b) => a.ratePpm - b.ratePpm).map(row => ({
      key: taxRowKey(row),
      cells: [row.label, row.netMinor === null ? '—' : format(row.netMinor), format(row.taxMinor), row.grossMinor === null ? '—' : format(row.grossMinor)],
    })),
    total: ['Total', format(period.totalMinor - period.taxMinor), format(period.taxMinor), format(period.totalMinor)],
    ...(basis && { basis }),
    status: statusOf(numbers, period.count, format(period.totalMinor)),
  };
}

function timeOfDay(at: Date, zone?: string, multiDay?: boolean) {
  const { key, hour, minute } = zoneParts(at, zone);
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return multiDay ? `${dayName(key)} · ${time}` : time;
}

export function ordersTable(
  orders: readonly PosOrder[],
  options: { range: DayRange; currency: string; money: (minor: number) => string | undefined; leftOut?: ReadonlySet<string>;
    zone?: string;
    cashiers?: readonly { id: string; name: string }[]; numbers?: StoreNumbers },
): SalesTable {
  const { range, currency, money, leftOut = new Set<string>(), cashiers = [], numbers = storeNumbers() } = options;
  const format = (minor: number) => money(minor) ?? '';
  // A refused order is no sale (sales-room.ts, sheet-figures.ts): not a row; the hero's "Not accepted" line counts it.
  const today = orders.filter(order => order.currency === currency && inStoreRange(new Date(order.createdAt), range, options.zone)
    && order.syncStatus !== 'rejected')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  // v2 panels/specs.ts:188-222: every order in range is a row with a Counted Yes/No; the footer sums the counted ones.
  // Head :190 and total :221; the Cashier cell is the Cashiers card's label, not v2's bare "Unknown" for an unnamed id.
  const counted = today.filter(order => !leftOut.has(order.id));
  const sum = counted.reduce((total, order) => total + order.totalMinor, 0);
  return {
    title: 'Orders',
    empty: 'No orders in this period',
    head: ['Order', 'Time', 'Cashier', 'Paid by', 'Total', 'Counted'],
    align: ['left', 'left', 'left', 'left', 'right', 'left'],
    rows: today.map(order => {
      const time = timeOfDay(new Date(order.createdAt), options.zone);
      const paidBy = [...new Set(order.payments.map(payment => payment.method))]
        .map(method => method === 'cash' ? 'Cash' : 'Card terminal').join(' + ');
      return { key: order.id, cells: [orderReference(order), time, cashierLabel(cashiers, order.cashierRef ?? ''), paidBy,
        format(order.totalMinor), leftOut.has(order.id) ? 'No' : 'Yes'] };
    }),
    total: ['Counted', '', '', '', format(sum), ''],
    // v2 panel.tsx:254-259 `reports.orders_counted`, and `reports.orders_counted_left_out` when any is left out.
    status: `${numbers.count(counted.length)} of ${numbers.count(today.length)} counted${counted.length < today.length ? ' · the numbers follow' : ''}`,
  };
}

const refundStatus = (numbers: StoreNumbers, count: number, sum: string) =>
  `${numbers.count(count)} ${count === 1 ? 'refund' : 'refunds'} · ${sum}`;

/** v2 panels/specs.ts:380 for a store without dated refunds: the order read does not say when a refund was made. */
export function refundsTable(orders: readonly RoomOrder[],
  { range, currency, money, zone, numbers = storeNumbers() }: { range: DayRange; currency: string; money: (minor: number) => string | undefined; zone?: string;
    numbers?: StoreNumbers }): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  const refunds = orders.filter(order => order.currency === currency && inStoreRange(order.at, range, zone))
    .sort((a, b) => b.at.getTime() - a.at.getTime() || a.key.localeCompare(b.key))
    .flatMap(({ key, refunds }) => refunds?.rows.map(row => ({ ...row, key: `${key}:${row.id}`, reference: refunds.reference })) ?? [])
    // A refund of nothing (to put stock back, say) is no refund to the card (sales-room.ts), so it is no row here.
    .filter(refund => refund.amountMinor !== 0);
  const sum = format(refunds.reduce((total, refund) => total + refund.amountMinor, 0));
  return {
    title: 'Refunds',
    empty: 'No refunds in this period',
    head: ['Order', 'Reason', 'Amount'],
    align: ['left', 'left', 'right'],
    rows: refunds.map(({ key, reference, reason, amountMinor }) => ({ key, cells: [`#${reference}`, reason || '—', format(amountMinor)] })),
    total: ['Refunded', '', sum],
    status: refundStatus(numbers, refunds.length, sum),
  };
}

export function refundsNotCountedText(count: number, numbers: StoreNumbers): string {
  return `Not counted: ${numbers.count(count)} ${count === 1 ? 'refund' : 'refunds'} the till could not read or match to a sale`;
}

export function refundsByDayTable(rows: readonly RefundRow[], notCounted: number,
  { money, zone, numbers = storeNumbers(), multiDay }: { money: (minor: number) => string | undefined; zone?: string; numbers?: StoreNumbers; multiDay?: boolean }): SalesTable {
  const sum = money(rows.reduce((total, row) => total + row.amountMinor, 0)) ?? '';
  return {
    title: 'Refunds',
    empty: 'No refunds in this period',
    head: ['Order', 'Time', 'Reason', 'Amount'],
    align: ['left', 'left', 'left', 'right'],
    rows: rows.map(({ id, orderId, reference, at, reason, amountMinor }) => ({
      key: id, cells: [`#${reference ?? orderId}`, timeOfDay(at, zone, multiDay), reason || '—', money(amountMinor) ?? ''],
    })),
    total: ['Refunded', '', '', sum],
    ...(notCounted > 0 && { note: refundsNotCountedText(notCounted, numbers) }),
    ...(rows.length > 0 && { basis: REFUND_BASIS }),
    status: refundStatus(numbers, rows.length, sum) + (notCounted > 0 ? ` · ${numbers.count(notCounted)} not counted` : ''),
  };
}

/** v2 panels/specs.ts:235-256: every product in the card's figures; the total sums the lines, not the orders. */
export function productsTable(period: Period, products: readonly ProductFigure[], money: (minor: number) => string | undefined,
  filtered = false, numbers: StoreNumbers = storeNumbers()): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  const amount = format(products.reduce((sum, row) => sum + row.amountMinor, 0));
  return {
    title: 'Top products',
    empty: 'No sales in this period',
    head: ['Product', 'Qty', 'Amount'],
    align: ['left', 'right', 'right'],
    rows: products.map(row => ({ key: row.key, cells: [row.name || 'Unknown', numbers.count(row.quantity), format(row.amountMinor)] })),
    total: ['All products', numbers.count(products.reduce((sum, row) => sum + row.quantity, 0)), amount],
    // v2 reports.products_status while a category narrows the rows: the rows shown and their amount.
    status: filtered ? `${numbers.count(products.length)} products · ${amount}` : statusOf(numbers, period.count, format(period.totalMinor)),
  };
}

/** v2 panels/specs.ts:257-291: the card's category parts, each sharing the period total as the card's donut does. */
export function categoriesTable(period: Period, categories: CategoryFigures, money: (minor: number) => string | undefined, group: FigureGroup = 'categories',
  numbers: StoreNumbers = storeNumbers()): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  const { parts } = categories;
  return {
    title: group === 'brands' ? 'Sales by brand' : 'Sales by category',
    empty: 'No sales in this period',
    head: [group === 'brands' ? 'Brand' : 'Category', 'Qty', 'Amount', 'Share'],
    align: ['left', 'right', 'right', 'right'],
    rows: parts.map(row => ({
      key: row.key, cells: [row.label, numbers.count(row.quantity), format(row.amountMinor), percentOf(numbers, row.amountMinor, period.totalMinor)],
    })),
    total: ['Total', numbers.count(parts.reduce((sum, row) => sum + row.quantity, 0)),
      format(parts.reduce((sum, row) => sum + row.amountMinor, 0)), ''],
    status: statusOf(numbers, period.count, format(period.totalMinor)),
  };
}

/** A cashier's name on this device, else "Cashier #id" (`cashierNameFor`), else Unknown for an order with none: the
 *  Cashiers card's and table's. */
export const cashierLabel = (cashiers: readonly { id: string; name: string }[], ref: string) =>
  ref ? cashierNameFor(cashiers, ref) : 'Unknown';

/** v2 panels/specs.ts:335-355: each cashier's orders, average order and takings; the total row is the period's. */
export function cashiersTable(period: Period, cashiers: readonly { id: string; name: string }[],
  money: (minor: number) => string | undefined, numbers: StoreNumbers = storeNumbers()): SalesTable {
  const format = (minor: number) => money(minor) ?? '';
  return {
    title: 'Sales by cashier',
    empty: 'No sales in this period',
    head: ['Cashier', 'Orders', 'Avg order', 'Amount'],
    align: ['left', 'right', 'right', 'right'],
    rows: period.byCashier.map(row => ({
      key: row.cashierRef || 'unknown',
      cells: [cashierLabel(cashiers, row.cashierRef), numbers.count(row.count),
        format(row.count ? Math.round(row.totalMinor / row.count) : 0), format(row.totalMinor)],
    })),
    total: ['Total', numbers.count(period.count), format(period.averageMinor), format(period.totalMinor)],
    status: statusOf(numbers, period.count, format(period.totalMinor)),
  };
}
