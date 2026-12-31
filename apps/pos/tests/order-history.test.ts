import { expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { Customer, StoreOrder, SyncContext, TallyConnector } from '@tallyui/core';
import { initialOrderFilters, laterCopy, matchesOrderFilters, matchesOrderSearch, orderHistorySource, storeOrderSort, toHistoryRow, wooStatusLabel, type SearchableOrder } from '../lib/orders/order-history';
import type { PosOrder } from '@tallyui/pos';
import { ORDER_SORT_FIELDS, orderTableItems } from '../lib/orders/order-days';

const order: StoreOrder = {
  id: '901', reference: '901', status: 'on-hold', placedAt: '2026-10-15T10:00:00Z',
  currency: 'USD', pricesIncludeTax: false, customer: null,
  lines: [
    { id: '1', name: 'Espresso', quantity: 2, subtotalMinor: 600, subtotalTaxMinor: 0, totalMinor: 600, taxMinor: 0 },
    { id: '2', name: 'Tea', quantity: 1, subtotalMinor: 300, subtotalTaxMinor: 0, totalMinor: 300, taxMinor: 0 },
  ],
  fees: [], shipping: [], coupons: [], taxLines: [], payments: [], refunds: [],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 900,
};
const context: SyncContext = { connectorId: 'woocommerce', baseUrl: 'https://shop.example', headers: {} };

test('orderHistorySource exposes fields and forwards filters without changing unfiltered queries', async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [order], hasMore: false }));
  const connector = { ...createWooCommerceConnector(), listOrders };
  const source = orderHistorySource(connector, () => context)!;
  expect(source.fields).toEqual(connector.orderFilters);
  expect(orderHistorySource({ ...connector, orderFilters: undefined }, () => context)!.fields).toEqual([]);
  await source.list(1, undefined, { cashierId: '2', createdVia: 'woocommerce-pos' });
  expect(listOrders).toHaveBeenLastCalledWith(context, { page: 1, perPage: 25, cashierId: '2', createdVia: 'woocommerce-pos' });
  for (const filters of [undefined, {}]) {
    await source.list(1, undefined, filters);
    expect(listOrders).toHaveBeenLastCalledWith(context, { page: 1, perPage: 25 });
  }
});

test('orderHistorySource get reads one order through getOrders and is absent without it', async () => {
  const getOrders = vi.fn<NonNullable<TallyConnector['getOrders']>>(async (_, ids) => ids.includes('901') ? [order] : []);
  const source = orderHistorySource({ ...createWooCommerceConnector(), getOrders }, () => context)!;
  expect(await source.get!('901')).toBe(order);
  expect(getOrders).toHaveBeenLastCalledWith(context, ['901']);
  expect(await source.get!('902')).toBeUndefined();
  expect(getOrders).toHaveBeenCalledTimes(2);
  expect(orderHistorySource({ ...createWooCommerceConnector(), getOrders: undefined }, () => context)!.get).toBeUndefined();
});

test('getMany asks getOrders once for all the ids with the present context, and is absent without it', async () => {
  const getOrders = vi.fn<NonNullable<TallyConnector['getOrders']>>(async () => [order]);
  let present = context;
  const source = orderHistorySource({ ...createWooCommerceConnector(), getOrders }, () => present)!;
  present = { ...context, headers: { Authorization: 'Bearer renewed' } };
  expect(await source.getMany!(['901', '902'])).toEqual([order]);
  expect(getOrders).toHaveBeenCalledExactlyOnceWith(present, ['901', '902']);
  expect(orderHistorySource({ ...createWooCommerceConnector(), getOrders: undefined }, () => context)!.getMany).toBeUndefined();
});

test('buyer reads the edit snapshot with the current context and is absent without orderEdit', async () => {
  const connector = createWooCommerceConnector();
  const snapshot = { billingAddress: { firstName: 'Tess' } };
  const read = vi.fn(async () => snapshot);
  const source = orderHistorySource({ ...connector, orderEdit: { ...connector.orderEdit!, read } }, () => context)!;
  expect(await source.buyer!('901')).toBe(snapshot);
  expect(read).toHaveBeenCalledExactlyOnceWith(context, '901');
  expect(orderHistorySource({ ...connector, orderEdit: undefined }, () => context)!.buyer).toBeUndefined();
});

test('account asks the connector for the customer by id and is absent without getCustomer', async () => {
  const connector = createWooCommerceConnector();
  const vera: Customer = { id: '7', name: 'Vera Vat' };
  const getCustomer = vi.fn<NonNullable<TallyConnector['getCustomer']>>(async () => vera);
  const source = orderHistorySource({ ...connector, getCustomer }, () => context)!;
  expect(await source.account!('7')).toBe(vera);
  expect(getCustomer).toHaveBeenCalledExactlyOnceWith(context, '7');
  expect(orderHistorySource({ ...connector, getCustomer: undefined }, () => context)!.account).toBeUndefined();
});

test('initialOrderFilters scopes only supported fields and a given cashier', () => {
  expect(initialOrderFilters(['status', 'cashierId', 'createdVia'], '2')).toEqual({ cashierId: '2', createdVia: 'woocommerce-pos' });
  expect(initialOrderFilters(['status'], '2')).toEqual({});
  expect(initialOrderFilters(['cashierId', 'createdVia'], undefined)).toEqual({ createdVia: 'woocommerce-pos' });
});

test('matchesOrderFilters judges local sales from the fields the till knows', () => {
  const local = { createdAt: '2026-10-15T00:00:00Z', customer: null, payments: [{ id: '1', method: 'cash' as const, amountMinor: 300 }] };
  expect(matchesOrderFilters(local, {}, undefined, 'UTC')).toBe(true);
  expect(matchesOrderFilters(local, { cashierId: '3' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { cashierId: '2', createdVia: 'woocommerce-pos', status: 'completed' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters(local, { createdVia: 'checkout' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { storeId: '1' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { registerId: '1' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { paymentMethod: 'cash' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { status: 'processing' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { customerId: '0' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, customer: {} }, { customerId: '0' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, customer: { id: '7' } }, { customerId: '0' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters({ ...local, customer: { id: '7' } }, { customerId: '7' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters(local, { customerId: '7' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { dateRange: { from: '2026-10-15', to: '2026-10-15' } }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters(local, { dateRange: { from: '2026-10-16', to: '2026-10-16' } }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters(local, { dateRange: { from: '2026-10-14', to: '2026-10-14' } }, '2', 'UTC')).toBe(false);
});

test('matchesOrderFilters matches any payment on a local sale by its store method id', () => {
  const local = { createdAt: '2026-10-15T00:00:00Z', customer: null };
  const cash = { id: '1', method: 'cash' as const, amountMinor: 300 };
  const card = { id: '2', method: 'external' as const, amountMinor: 200 };
  const terminal = { ...card, methodId: 'stripe_terminal' };
  expect(matchesOrderFilters({ ...local, payments: [cash] }, { paymentMethod: 'pos_cash' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, payments: [cash] }, { paymentMethod: 'pos_card' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters({ ...local, payments: [card] }, { paymentMethod: 'pos_card' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, payments: [terminal] }, { paymentMethod: 'stripe_terminal' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, payments: [terminal] }, { paymentMethod: 'pos_card' }, '2', 'UTC')).toBe(false);
  expect(matchesOrderFilters({ ...local, payments: [cash, card] }, { paymentMethod: 'pos_cash' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, payments: [cash, card] }, { paymentMethod: 'pos_card' }, '2', 'UTC')).toBe(true);
  expect(matchesOrderFilters({ ...local, payments: [] }, { paymentMethod: 'pos_cash' }, '2', 'UTC')).toBe(false);
});

test("wooStatusLabel names WCPOS's two statuses as v2", () => {
  expect(wooStatusLabel('pos-open')).toBe('POS open');
  expect(wooStatusLabel('pos-partial')).toBe('POS partial');
});

test('toHistoryRow counts items and labels Woo statuses', () => {
  expect(toHistoryRow(order)).toEqual({ id: '901', reference: '901', placedAt: order.placedAt,
    totalMinor: 900, currency: 'USD', itemCount: 3, stateLabel: 'On hold' });
  expect(toHistoryRow({ ...order, status: 'wc-custom', clientOrderId: 'till-order' }))
    .toMatchObject({ stateLabel: 'Wc-custom', clientOrderId: 'till-order' });
});

test('orderHistorySource is null without listOrders', () => {
  expect(orderHistorySource({ ...createWooCommerceConnector(), listOrders: undefined }, () => context)).toBeNull();
});

test('orderHistorySource asks for 25 a page', async () => {
  const page = { orders: [order], hasMore: false };
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => page);
  const source = orderHistorySource({ ...createWooCommerceConnector(), listOrders }, () => context)!;
  await expect(source.list(2)).resolves.toEqual(page);
  expect(listOrders).toHaveBeenCalledWith(context, { page: 2, perPage: 25 });
});

test('orderHistorySource passes a search to listOrders', async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [order], hasMore: false }));
  const source = orderHistorySource({ ...createWooCommerceConnector(), listOrders }, () => context)!;
  await source.list(1, 'ada');
  expect(listOrders).toHaveBeenLastCalledWith(context, { page: 1, perPage: 25, search: 'ada' });
  await source.list(1, '');
  expect(listOrders).toHaveBeenLastCalledWith(context, { page: 1, perPage: 25 });
});

test('matchesOrderSearch matches the id, store number, customer, line name and SKU', () => {
  const local: SearchableOrder = {
    id: 'till-0001-abcd1234', lines: [{ name: 'Flat White', sku: 'FW-1' }],
    customer: { name: 'Ada Lovelace', email: 'ada@example.com' }, serverRefs: { orderId: '305', displayId: '305' },
  };
  for (const search of ['abcd1234', '305', 'ada', 'EXAMPLE.COM', 'flat', 'fw-1', '  ']) {
    expect(matchesOrderSearch(local, search)).toBe(true);
  }
  expect(matchesOrderSearch(local, 'latte')).toBe(false);
  expect(matchesOrderSearch({ ...local, customer: null, serverRefs: undefined }, '305')).toBe(false);
});

test('matchesOrderSearch finds a guest by the billing name, else by the shipping name', () => {
  const billing = { firstName: 'Vera', lastName: 'Vat' }, shipping = { firstName: 'Sam', lastName: 'Ship' };
  const local = (customer: SearchableOrder['customer']): SearchableOrder => ({ id: 'till-1', lines: [], customer });
  expect(matchesOrderSearch(local({ billing }), 'vera vat')).toBe(true);
  expect(matchesOrderSearch(local({ shipping }), 'sam ship')).toBe(true);
  expect(matchesOrderSearch(local({ billing, shipping }), 'olga')).toBe(false);
});

test('laterCopy drops the incoming copy only when both are dated and it is strictly older', () => {
  const [early, late] = ['2026-10-15T10:00:00.000Z', '2026-10-15T10:05:00.000Z'];
  for (const [held, incoming, kept] of [
    [early, late, 'incoming'], [early, early, 'incoming'], [late, early, 'held'],
    [undefined, early, 'incoming'], [late, undefined, 'incoming'], [undefined, undefined, 'incoming'],
  ] as const) {
    const copies = { held: { ...order, modifiedAt: held }, incoming: { ...order, modifiedAt: incoming } };
    expect(laterCopy(copies.held, copies.incoming)).toBe(copies[kept]);
  }
});

test("the source passes a sort, and offers the connector's", async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [order], hasMore: false }));
  const connector = { ...createWooCommerceConnector(), listOrders };
  const source = orderHistorySource(connector, () => context)!;
  expect(source.sorts).toHaveLength(14);
  expect(source.sorts).toEqual(connector.orderSorts);
  expect(orderHistorySource({ ...connector, orderSorts: undefined }, () => context)!.sorts).toEqual([]);
  await source.list(2, 'ada', { cashierId: '2' }, { key: 'total', direction: 'asc' });
  expect(listOrders.mock.lastCall).toStrictEqual([context, { page: 2, perPage: 25, search: 'ada', cashierId: '2', sort: { key: 'total', direction: 'asc' } }]);
  await source.list(2, 'ada', { cashierId: '2' });
  expect(listOrders.mock.lastCall).toStrictEqual([context, { page: 2, perPage: 25, search: 'ada', cashierId: '2' }]);
  expect(ORDER_SORT_FIELDS.map(field => [field, storeOrderSort({ field, direction: 'desc' })])).toEqual([
    ['status', { key: 'status', direction: 'desc' }], ['number', { key: 'number', direction: 'desc' }],
    ['customer_id', { key: 'customer', direction: 'desc' }], ['date_created_gmt', { key: 'date', direction: 'desc' }],
    ['payment_method', { key: 'paymentMethod', direction: 'desc' }], ['total', { key: 'total', direction: 'desc' }],
  ]);
});

test("orderTableItems puts `last` after the store's rows, newest first, without a sale the store lists", () => {
  const sale = (id: string, createdAt: string) => ({ id, createdAt, syncStatus: 'applied' }) as PosOrder;
  const last = [sale('older', '2026-10-14T10:00:00Z'), sale('newer', '2026-10-16T10:00:00Z'), sale('listed', '2026-10-15T10:00:00Z')];
  const items = orderTableItems([sale('top', '2026-10-13T10:00:00Z')], [order, { ...order, id: '902', clientOrderId: 'listed' }],
    new Date('2026-10-17T10:00:00Z'), 'UTC', { field: 'total', direction: 'desc' }, last);
  expect(items.map(item => item.id)).toEqual(['local-top', 'store-901', 'store-902', 'local-newer', 'local-older']);
});
