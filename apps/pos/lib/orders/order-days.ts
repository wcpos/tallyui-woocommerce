import type { CustomerAddress, OrderSort, StoreOrder } from '@tallyui/core';
import { addressLines, orderReference } from '@tallyui/components';
import type { PosOrder } from '@tallyui/pos';
import { formatStoreMoney, type StoreMoney } from '../money/store-money';
import type { TableSort } from '../table-sort';
import { zoneParts } from '../time/store-zone';
import { orderCustomerName } from './customer-name';
import { storeOrderSort, wooStatusLabel } from './order-history';

/** The columns v2 sorts its orders on (initial-settings.json `orders.columns`, those without `disableSort`), by their ids in ORDERS_COLUMNS. */
export type OrderSortField = 'status' | 'number' | 'customer_id' | 'date_created_gmt' | 'payment_method' | 'total';
export const ORDER_SORT_FIELDS: readonly OrderSortField[] = ['status', 'number', 'customer_id', 'date_created_gmt', 'payment_method', 'total'];
export type OrdersSort = TableSort<OrderSortField>;
/** v2's default (initial-settings.json:376-377), and the store's own order when it is asked for none. */
export const DEFAULT_ORDERS_SORT: OrdersSort = { field: 'date_created_gmt', direction: 'desc' };

/** The fields the store sorts in both directions: a head's second press turns the direction round. */
export function sortableOrderFields(sorts: readonly OrderSort[]): OrderSortField[] {
  return ORDER_SORT_FIELDS.filter(field => (['asc', 'desc'] as const).every(direction => {
    const { key } = storeOrderSort({ field, direction });
    return sorts.some(sort => sort.key === key && sort.direction === direction);
  }));
}

/** v2's status tones (packages/core/src/screens/main/orders/cells/status.tsx); any other status is 'default'. */
export type OrderTone = 'ok' | 'info' | 'warning' | 'bad' | 'muted' | 'default';
const STORE_TONES: Record<string, OrderTone> = {
  completed: 'ok', processing: 'info', 'pos-open': 'info', 'on-hold': 'warning', pending: 'warning',
  'pos-partial': 'warning', failed: 'bad', cancelled: 'muted', refunded: 'muted', trash: 'muted',
};
export function storeTone(status: string): OrderTone {
  return STORE_TONES[status] ?? 'default';
}

// This till's sales the store does not list yet, in the outbox's words (as OrdersList had them).
const LOCAL_STATUS: Record<PosOrder['syncStatus'], { label: string; tone: OrderTone }> = {
  pending: { label: 'Waiting to sync', tone: 'warning' },
  applied: { label: 'Synced', tone: 'ok' },
  rejected: { label: 'Not accepted', tone: 'bad' },
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

export function dayKey(date: Date, zone?: string): string {
  return zoneParts(date, zone).key;
}

function relative(key: string, now: Date, zone?: string): string | null {
  const today = dayKey(now, zone);
  if (key === today) return 'Today';
  const [y, m, d] = today.split('-').map(Number);
  return key === new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10) ? 'Yesterday' : null;
}

/** v2's day heading (hooks/use-store-day-label.ts `heading`): Today, Yesterday, else 'EEEE, d MMM yyyy'. */
export function dayHeading(key: string, now: Date, zone?: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const weekday = new Date(key).getUTCDay();
  if (Number.isNaN(weekday)) return '';
  return relative(key, now, zone) ?? `${WEEKDAYS[weekday]}, ${d} ${MONTHS[m - 1]} ${y}`;
}

/** v2's `day` (hooks/use-store-day-label.ts): 'Today', 'Yesterday', else 'EEE d MMM'; '' when the date is unreadable. */
export function dayLabel(iso: string, now: Date, zone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const key = dayKey(date, zone);
  return relative(key, now, zone) ?? dayName(key);
}

export function dayName(key: string): string {
  const [, m, d] = key.split('-').map(Number);
  return `${WEEKDAYS[new Date(key).getUTCDay()].slice(0, 3)} ${d} ${MONTHS[m - 1]}`;
}

export function timeLabel(iso: string, zone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const { hour, minute } = zoneParts(date, zone);
  return `${pad(hour)}:${pad(minute)}`;
}

/** v2's Date Created cell (`dateTime`): 'Today · 14:41', 'Yesterday · 09:05', else 'EEE d MMM · HH:mm'. */
export function dateTimeLabel(iso: string, now: Date, zone?: string): string {
  const time = timeLabel(iso, zone);
  return time ? `${dayLabel(iso, now, zone)} · ${time}` : '';
}

export type OrderTableRow = { kind: 'store'; order: StoreOrder } | { kind: 'local'; order: PosOrder };
export type OrderTableItem =
  | { type: 'day'; id: string; day: string; label: string }
  | ({ type: 'order'; id: string } & OrderTableRow);

const time = (row: OrderTableRow) => Date.parse(row.kind === 'store' ? row.order.placedAt : row.order.createdAt);

// An unreadable date stands last in both directions.
const byTime = (direction: OrdersSort['direction']) => (a: OrderTableRow, b: OrderTableRow) => {
  const at = time(a);
  const bt = time(b);
  if (Number.isNaN(at)) return Number.isNaN(bt) ? 0 : 1;
  if (Number.isNaN(bt)) return -1;
  return direction === 'asc' ? at - bt : bt - at;
};

/**
 * v2's groupOrders (orders/day-heading.tsx): the store's orders and this till's sales the store does not
 * list yet (no store order's clientOrderId is theirs). By date they are merged in the sort's direction, with a day
 * item before each new day. By anything else there are no days: the till's sales stand first, newest first, then the
 * store's orders as the store ordered them, then `last`, the till's sales the store's whole list did not bring.
 */
export function orderTableItems(local: readonly PosOrder[], store: readonly StoreOrder[], now: Date, zone?: string, sort: OrdersSort = DEFAULT_ORDERS_SORT, last: readonly PosOrder[] = []): OrderTableItem[] {
  const listed = store.map((order): OrderTableRow => ({ kind: 'store', order }));
  const own = (sales: readonly PosOrder[]) => sales.filter(order => !store.some(({ clientOrderId }) => clientOrderId === order.id))
    .map((order): OrderTableRow => ({ kind: 'local', order })).sort(byTime('desc'));
  const byDate = sort.field === 'date_created_gmt';
  const rows = byDate ? [...listed, ...own(local), ...own(last)].sort(byTime(sort.direction)) : [...own(local), ...listed, ...own(last)];
  const items: OrderTableItem[] = [];
  let previous: string | undefined;
  for (const row of rows) {
    const at = time(row);
    const day = Number.isNaN(at) ? undefined : dayKey(new Date(at), zone);
    if (byDate && day && day !== previous) items.push({ type: 'day', id: `day-${day}`, day, label: dayHeading(day, now, zone) });
    items.push({ type: 'order', id: `${row.kind}-${row.order.id}`, ...row });
    previous = day;
  }
  return items;
}

export interface OrderRowCells {
  statusLabel: string; tone: OrderTone; number: string; customer: string; date: string; day: string; payment: string; total: string;
  /** v2's refundTotal (orders/cells/total.tsx:41-44) as a negative amount, e.g. "-$4.50"; '' when there is none. */
  refunds: string;
  /** When the store was paid, as `date`; '' for an unpaid order and for a till sale, which has no store paid date. */
  datePaid: string;
  /** As `date`; absent when the store gives none, and for a till sale. */
  dateModified?: string; dateCompleted?: string;
  /** The addresses' lines without the name; absent when the order has none. */
  billing?: string[]; shipping?: string[];
  /** The order's note for its customer, as written. */
  note?: string;
}

const address = (of: CustomerAddress | undefined) => of && addressLines(of, { showName: false });

/** The texts of an order's cells; money in the store's format when given and the order is in the store's currency (else the order's own, as v2). */
export function orderRowCells(row: OrderTableRow, now: Date, store?: StoreMoney, zone?: string): OrderRowCells {
  // v2 orders/row.tsx:47 names the customer with the same fallback as the order detail.
  const customer = orderCustomerName(row.order.customer);
  const total = formatStoreMoney({ amount: row.order.totalMinor, currency: row.order.currency }, store) ?? '';
  if (row.kind === 'store') {
    const refunded = (row.order.refunds ?? []).reduce((sum, refund) => sum + Math.abs(refund.amountMinor), 0);
    const refunds = refunded > 0 ? `-${formatStoreMoney({ amount: refunded, currency: row.order.currency }, store) ?? ''}` : '';
    return { statusLabel: wooStatusLabel(row.order.status), tone: storeTone(row.order.status), number: row.order.reference,
      day: dayLabel(row.order.placedAt, now, zone),
      datePaid: row.order.paidAt ? dateTimeLabel(row.order.paidAt, now, zone) : '',
      dateModified: row.order.modifiedAt && dateTimeLabel(row.order.modifiedAt, now, zone),
      dateCompleted: row.order.completedAt && dateTimeLabel(row.order.completedAt, now, zone),
      billing: address(row.order.billingAddress), shipping: address(row.order.shippingAddress), note: row.order.customerNote,
      customer, date: dateTimeLabel(row.order.placedAt, now, zone), payment: row.order.payments[0]?.title ?? '', total, refunds };
  }
  const status = LOCAL_STATUS[row.order.syncStatus];
  // The connector's rule for the order it sends: the largest payment names the method, Cash or Card.
  const primary = row.order.payments.reduce<PosOrder['payments'][number] | undefined>(
    (largest, payment) => (!largest || payment.amountMinor > largest.amountMinor ? payment : largest), undefined);
  return { statusLabel: status.label, tone: status.tone, number: orderReference(row.order), customer,
    day: dayLabel(row.order.createdAt, now, zone),
    datePaid: '',
    billing: address(row.order.customer?.billing), shipping: address(row.order.customer?.shipping), note: row.order.note,
    date: dateTimeLabel(row.order.createdAt, now, zone), payment: primary ? (primary.method === 'cash' ? 'Cash' : 'Card') : '', total, refunds: '' };
}
