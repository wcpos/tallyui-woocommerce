import type { Customer, ListOrdersQuery, OrderEditSnapshot, OrderFilterField, OrderSort, StoreOrder, StoreOrderPage, SyncContext, TallyConnector } from '@tallyui/core';
import type { OrderHistoryRow } from '@tallyui/components';
import { orderFiltersQuery, type OrderFilterValue, type PosOrder } from '@tallyui/pos';
import { storedBuyerName } from './customer-name';
import type { OrderSortField, OrdersSort } from './order-days';

export interface OrderHistorySource {
  /** The connector's orderFilters; absent or [] when it has none. */
  fields?: readonly OrderFilterField[];
  /** The connector's orderSorts; absent or [] when it has none. */
  sorts?: readonly OrderSort[];
  /** `search` is the platform's own order search; `filters` the bar's fields (orderFiltersQuery); without `sort`, newest first. */
  list(page: number, search?: string, filters?: Pick<ListOrdersQuery, OrderFilterField>, sort?: OrderSort): Promise<StoreOrderPage>;
  /** One order by store id, through the connector's getOrders; undefined when the store has no such order. */
  get?(id: string): Promise<StoreOrder | undefined>;
  /** Up to 100 orders in one request; those the store does not have are left out. */
  getMany?(ids: readonly string[]): Promise<StoreOrder[]>;
  buyer?(id: string): Promise<OrderEditSnapshot | null>;
  /** A customer's account, through the connector's getCustomer; null when the store has none. */
  account?(id: string): Promise<Customer | null>;
}

const STORE_SORT_KEY: Record<OrderSortField, OrderSort['key']> = {
  status: 'status', number: 'number', customer_id: 'customer', date_created_gmt: 'date', payment_method: 'paymentMethod', total: 'total',
};
/** The table's sort in core's words, as `list` takes it. */
export function storeOrderSort({ field, direction }: OrdersSort): OrderSort {
  return { key: STORE_SORT_KEY[field], direction };
}

export function orderHistorySource(connector: TallyConnector, context: () => SyncContext): OrderHistorySource | null {
  if (!connector.listOrders) return null;
  return { fields: connector.orderFilters ?? [], sorts: connector.orderSorts ?? [],
    list: (page, search, filters, sort) => connector.listOrders!(context(), { page, perPage: 25, ...(search ? { search } : {}), ...filters, ...(sort ? { sort } : {}) }),
    ...(connector.orderEdit ? { buyer: (id: string) => connector.orderEdit!.read(context(), id) } : {}),
    ...(connector.getCustomer ? { account: async (id: string) => connector.getCustomer!(context(), id) } : {}),
    ...(connector.getOrders ? { get: async (id: string) => (await connector.getOrders!(context(), [id])).find(order => order.id === id),
      getMany: async (ids: readonly string[]) => connector.getOrders!(context(), ids) } : {}) };
}

/** WooCommerce's created_via words for the store pill (v2 store-pill.tsx: POS, Online Store, WP Admin). */
export const WOO_CREATED_VIA_OPTIONS = [
  { value: 'woocommerce-pos', label: 'POS' }, { value: 'checkout', label: 'Online Store' }, { value: 'admin', label: 'WP Admin' },
];

/** v2's resting scope (orders/index.tsx:294-300): this cashier's POS orders. Only the fields the connector filters on. */
export function initialOrderFilters(fields: readonly OrderFilterField[], cashierId: string | undefined): OrderFilterValue {
  return { ...(fields.includes('cashierId') && cashierId !== undefined ? { cashierId } : {}),
    ...(fields.includes('createdVia') ? { createdVia: 'woocommerce-pos' } : {}) };
}

/** Whether one of this till's own sales passes the bar's filters, judged from what the till knows. */
export function matchesOrderFilters(order: Pick<PosOrder, 'createdAt' | 'customer' | 'payments'>, value: OrderFilterValue, cashierId: string | undefined, timezone: string): boolean {
  if (value.cashierId !== undefined && value.cashierId !== cashierId) return false;
  if (value.createdVia !== undefined && value.createdVia !== 'woocommerce-pos') return false;
  if (value.storeId !== undefined || value.registerId !== undefined) return false;
  // A sale matches if any payment has the method id the connector sends to the store.
  if (value.paymentMethod !== undefined && !order.payments.some(({ methodId, method }) =>
    (methodId ?? (method === 'cash' ? 'pos_cash' : 'pos_card')) === value.paymentMethod)) return false;
  if (value.status !== undefined && value.status !== 'completed') return false;
  if (value.customerId !== undefined && (value.customerId === '0' ? !!order.customer?.id : value.customerId !== order.customer?.id)) return false;
  const range = value.dateRange ? orderFiltersQuery({ dateRange: value.dateRange }, timezone).dateRange : undefined;
  const at = Date.parse(order.createdAt);
  return (range?.after === undefined || at >= Date.parse(range.after)) && (range?.before === undefined || at < Date.parse(range.before));
}

export interface SearchableOrder {
  id: string;
  lines: ReadonlyArray<{ name: string; sku?: string }>;
  customer: { name?: string; email?: string; billing?: { firstName?: string; lastName?: string };
    shipping?: { firstName?: string; lastName?: string } } | null;
  serverRefs?: { orderId: string; displayId?: string };
}
/** This till's own sales, matched by the same text as the store search: order id, store number, customer, line name or SKU. */
export function matchesOrderSearch(order: SearchableOrder, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [order.id, order.serverRefs?.orderId, order.serverRefs?.displayId,
    storedBuyerName(order.customer), order.customer?.name, order.customer?.email, ...order.lines.flatMap(line => [line.name, line.sku])]
    .some(value => value?.toLowerCase().includes(needle));
}

// WooCommerce's own status names, and WCPOS's two (v2's use-order-status-label.ts).
export const WOO_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending payment', processing: 'Processing', 'on-hold': 'On hold', completed: 'Completed',
  cancelled: 'Cancelled', refunded: 'Refunded', failed: 'Failed', 'checkout-draft': 'Draft',
  'pos-open': 'POS open', 'pos-partial': 'POS partial',
};

/** WooCommerce's own name for a status word, else the word capitalised. */
export function wooStatusLabel(status: string): string {
  return WOO_STATUS_LABELS[status] ?? status.charAt(0).toUpperCase() + status.slice(1);
}

// WooCommerce moves date_modified_gmt on every save of an order; a partial or full refund at the store moves its parent's too.
// The connector makes modifiedAt from it as an ISO string in UTC, or leaves it out, so two of them compare as text.
export function laterCopy(held: StoreOrder, incoming: StoreOrder): StoreOrder {
  return held.modifiedAt && incoming.modifiedAt && incoming.modifiedAt < held.modifiedAt ? held : incoming;
}

export function toHistoryRow(order: StoreOrder): OrderHistoryRow {
  return {
    id: order.id, ...(order.clientOrderId !== undefined ? { clientOrderId: order.clientOrderId } : {}),
    reference: order.reference, placedAt: order.placedAt, totalMinor: order.totalMinor, currency: order.currency,
    itemCount: order.lines.reduce((sum, line) => sum + line.quantity, 0),
    stateLabel: wooStatusLabel(order.status),
  };
}
