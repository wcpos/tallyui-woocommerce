import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { PortalHost } from '@tallyui/primitives';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { StoreOrder } from '@tallyui/core';
import type { PosOrder } from '@tallyui/pos';
import { ORDERS_COLUMNS, OrdersTable } from '../components/orders-table';
import { CARD_CLASSES, classesOf } from './classes-of';
import { COARSE, FINE, stubMatchMedia } from './match-media';
import { dateTimeLabel, dayHeading, dayLabel, orderRowCells, orderTableItems, storeTone } from '../lib/orders/order-days';

// The store's time zone, which the app reads from its settings; undefined (the till's own) unless a test sets it.
const settings = vi.hoisted(() => ({ zone: undefined as string | undefined }));
vi.mock('../lib/sale/store-settings-context', async original => ({
  ...await original<typeof import('../lib/sale/store-settings-context')>(), useStoreZone: () => settings.zone }));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); settings.zone = undefined; });

const setWidth = (width: number) => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
// jsdom's window is narrower than NARROW_WIDTH, so every test starts on the wide table; the phone tests set 390.
beforeEach(() => { setWidth(1280); });

const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString();
const now = new Date(2026, 10, 10, 15, 0); // Tuesday 10 Nov 2026, 15:00 local
const storeOrder: StoreOrder = {
  id: '901', reference: '901', status: 'on-hold', placedAt: at(2026, 11, 10, 10, 0),
  currency: 'USD', pricesIncludeTax: false, customer: null,
  lines: [{ id: '1', name: 'Espresso', quantity: 2, subtotalMinor: 600, subtotalTaxMinor: 0, totalMinor: 600, taxMinor: 0 }],
  fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 600 }],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600,
};
const posOrder = (over: Partial<PosOrder>): PosOrder => ({
  id: 'abcdef0123456789', createdAt: at(2026, 11, 10, 14, 41), currency: 'USD', pricesIncludeTax: false, lines: [],
  subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300, payments: [], customer: null,
  syncStatus: 'pending', commandId: 'c1', ...over,
} as unknown as PosOrder);
const shape = (items: ReturnType<typeof orderTableItems>) =>
  items.map(item => (item.type === 'day' ? `day:${item.label}` : `${item.kind}:${item.order.id}`));

test("dayHeading says Today, Yesterday, then v2's long date", () => {
  expect(dayHeading('2026-11-10', now)).toBe('Today');
  expect(dayHeading('2026-11-09', now)).toBe('Yesterday');
  expect(dayHeading('2026-11-07', now)).toBe('Saturday, 7 Nov 2026');
  expect(dayHeading('2026-11-30', new Date(2026, 11, 1, 9, 0))).toBe('Yesterday');
});

test("dayLabel reads v2's day: Today, Yesterday, else EEE d MMM", () => {
  expect(dayLabel(at(2026, 11, 10, 14, 41), now)).toBe('Today');
  expect(dayLabel(at(2026, 11, 9, 9, 5), now)).toBe('Yesterday');
  expect(dayLabel(at(2026, 11, 7, 14, 41), now)).toBe('Sat 7 Nov');
  expect(dayLabel('nope', now)).toBe('');
});

test("dateTimeLabel reads day · HH:mm like v2's Date Created cell", () => {
  expect(dateTimeLabel(at(2026, 11, 10, 14, 41), now)).toBe('Today · 14:41');
  expect(dateTimeLabel(at(2026, 11, 9, 9, 5), now)).toBe('Yesterday · 09:05');
  expect(dateTimeLabel(at(2026, 11, 7, 14, 41), now)).toBe('Sat 7 Nov · 14:41');
  expect(dateTimeLabel('nope', now)).toBe('');
});

test('orders run newest first under one heading per local day', () => {
  const items = orderTableItems([posOrder({ id: 'local-1' })],
    [storeOrder, { ...storeOrder, id: '900', reference: '900', placedAt: at(2026, 11, 9, 18, 30) }], now);
  expect(shape(items)).toEqual(['day:Today', 'local:local-1', 'store:901', 'day:Yesterday', 'store:900']);
  expect(items.flatMap(item => (item.type === 'day' ? [item.day] : []))).toEqual(['2026-11-10', '2026-11-09']);
});

test("a till sale the store already lists shows once, as the store's row", () => {
  expect(shape(orderTableItems([posOrder({ id: 'local-1' })],
    [{ ...storeOrder, id: '950', reference: '950', clientOrderId: 'local-1' }], now))).toEqual(['day:Today', 'store:950']);
});

test('status tones follow v2', () => {
  expect(storeTone('completed')).toBe('ok');
  expect(storeTone('processing')).toBe('info');
  expect(storeTone('pos-open')).toBe('info');
  expect(storeTone('on-hold')).toBe('warning');
  expect(storeTone('pending')).toBe('warning');
  expect(storeTone('pos-partial')).toBe('warning');
  expect(storeTone('failed')).toBe('bad');
  expect(storeTone('cancelled')).toBe('muted');
  expect(storeTone('refunded')).toBe('muted');
  expect(storeTone('trash')).toBe('muted');
  expect(storeTone('checkout-draft')).toBe('default');
});

test('a store row fills Status, Order Number, Customer, Date Created, Payment Method and Total', () => {
  expect(orderRowCells({ kind: 'store', order: storeOrder }, now)).toEqual({
    statusLabel: 'On hold', tone: 'warning', number: '901', customer: 'Guest', date: 'Today · 10:00', day: 'Today', payment: 'Cash', total: '$6.00', refunds: '', datePaid: '',
  });
});

test('a till row names its largest payment and its sync state', () => {
  expect(orderRowCells({ kind: 'local', order: posOrder({ syncStatus: 'rejected', customer: { name: 'Brenda Walsh' },
    payments: [{ id: 'p1', method: 'cash', amountMinor: 100 }, { id: 'p2', method: 'external', amountMinor: 200 }] as PosOrder['payments'] }) }, now))
    .toEqual({ statusLabel: 'Not accepted', tone: 'bad', number: '23456789', customer: 'Brenda Walsh', date: 'Today · 14:41', day: 'Today', payment: 'Card', total: '$3.00', refunds: '', datePaid: '' });
  expect(orderRowCells({ kind: 'local', order: posOrder({}) }, now).payment).toBe('');
});

test('orderRowCells names the customer as v2: email, then "ID: {id}", then Guest', () => {
  // v2 hooks/use-customer-name-format: the name, else the email, else Guest for a guest id, else common.id_2.
  const store = (customer: StoreOrder['customer']) => orderRowCells({ kind: 'store', order: { ...storeOrder, customer } }, now).customer;
  expect(store({ id: '8', email: 'jane.doe@shop.example' })).toBe('jane.doe@shop.example');
  expect(store({ id: '9' })).toBe('ID: 9');
  expect(store(null)).toBe('Guest');
  expect(orderRowCells({ kind: 'local', order: posOrder({ customer: { id: '12' } }) }, now).customer).toBe('ID: 12');
});

test('a till row names its customer as the receipt: billing name, shipping name, name, then email', () => {
  const till = (customer: PosOrder['customer']) => orderRowCells({ kind: 'local', order: posOrder({ customer }) }, now).customer;
  const email = 'vera@example.invalid', billing = { firstName: 'Vera', lastName: 'Vat' };
  expect(till({ email, billing })).toBe('Vera Vat');
  expect(till({ email, shipping: { firstName: 'Sam', lastName: 'Ship' } })).toBe('Sam Ship');
  expect(till({ name: 'Olga Other', email, billing })).toBe('Vera Vat');
  expect(till({ email })).toBe(email);
});

test("a till row's day comes from its createdAt", () => {
  const cells = orderRowCells({ kind: 'local', order: posOrder({ createdAt: at(2026, 11, 9, 9, 5) }) }, now);
  expect(cells.day).toBe('Yesterday');
  expect(cells.date).toBe('Yesterday · 09:05');
});

// v2 orders/cells/total.tsx:41-51: the refunds sum by absolute amount and show as a negative `text-bad` line under the total.
const refunded = (amounts: number[]): StoreOrder =>
  ({ ...storeOrder, id: '930', reference: '930', refunds: amounts.map((amountMinor, i) => ({ id: `r${i}`, amountMinor })) });
const REFUND_LINE = ['text-destructive', 'text-right', 'text-sm', 'tabular-nums'];

test('at 1280 an order with refunds of 4.50 shows -$4.50 under its Total in the destructive tone', () => {
  render(<OrdersTable local={[]} store={[refunded([450])]} onOpen={vi.fn()} now={() => now} />);
  const line = screen.getByTestId('order-total-refunds-930');
  expect(line.textContent).toBe('-$4.50');
  expect(classesOf('order-total-refunds-930')).toEqual(expect.arrayContaining(REFUND_LINE));
  const cell = screen.getByTestId('history-930-total');
  expect(cell.contains(line)).toBe(true);
  expect(cell.textContent).toBe('$6.00-$4.50');
});

test("at 390 the phone row's total shows the same refunds line", () => {
  setWidth(390);
  render(<OrdersTable local={[]} store={[refunded([450])]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.queryByTestId('orders-table')).toBeNull();
  const line = screen.getByTestId('order-total-refunds-930');
  expect(line.textContent).toBe('-$4.50');
  expect(classesOf('order-total-refunds-930')).toEqual(expect.arrayContaining(REFUND_LINE));
  expect(screen.getByTestId('history-930-total').textContent).toBe('$6.00');
  expect(screen.getByTestId('history-930-total').nextElementSibling).toBe(line);
});

test('an order with no refunds, absent or empty, draws no refunds line at 1280 or 390', () => {
  const absent = { ...storeOrder, id: '931', reference: '931', refunds: undefined } as unknown as StoreOrder;
  for (const width of [1280, 390]) {
    setWidth(width);
    render(<OrdersTable local={[posOrder({ id: 'local-1' })]} store={[storeOrder, absent, refunded([0])]} onOpen={vi.fn()} now={() => now} />);
    expect(screen.getByTestId('history-901-total').textContent).toBe('$6.00');
    for (const id of ['901', '931', '930', 'local-1']) expect(screen.queryByTestId(`order-total-refunds-${id}`)).toBeNull();
    cleanup();
  }
});

test("several refunds sum by absolute amount as v2's refundTotal: 1.00 and 2.50 show -$3.50", () => {
  expect(orderRowCells({ kind: 'store', order: refunded([100, 250]) }, now).refunds).toBe('-$3.50');
  expect(orderRowCells({ kind: 'store', order: refunded([-100, 250]) }, now).refunds).toBe('-$3.50');
});

test("the table shows v2's columns, a day band and a count, and the chevron opens the order", () => {
  const onOpen = vi.fn();
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={onOpen} now={() => now} />);
  for (const h of ['Status', 'Order Number', 'Customer', 'Date Created', 'Payment Method', 'Total']) {
    expect(screen.getByText(h)).not.toBeNull();
  }
  expect(screen.getByTestId('orders-day-heading-2026-11-10').textContent).toBe('Today');
  const row = within(screen.getByTestId('history-row-901'));
  for (const text of ['On hold', '901', 'Guest', 'Today · 10:00', 'Cash', '$6.00']) {
    expect(row.getByText(text)).not.toBeNull();
  }
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 1');
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: 'store', order: storeOrder }));
});

const twenty = Array.from({ length: 20 }, (_, i) => ({ ...storeOrder, id: String(i + 1), reference: String(i + 1) }));

test("with the store's total of 40 and 20 rows the count reads v2's Showing 20 of 40", () => {
  render(<OrdersTable local={[]} store={twenty} total={40} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 20 of 40');
});

test('a local order on top counts in both numbers: Showing 21 of 41', () => {
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]} store={twenty} total={40} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 21 of 41');
});

test('with no total the count stays Showing N', () => {
  render(<OrdersTable local={[]} store={twenty} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 20');
});

test("at 1280 the orders table sits on the areas' shared card, with the count under it", () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  const surface = screen.getByTestId('orders-table-surface');
  expect(classesOf('orders-table-surface')).toEqual(expect.arrayContaining(CARD_CLASSES));
  expect(surface.contains(screen.getByTestId('orders-table'))).toBe(true);
  expect(surface.contains(screen.getByTestId('data-table-count'))).toBe(false);
});

test("v2's 32 px customer chip, a centred order number and Date Created's down chevron for newest first", () => {
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  // v2's Chip size="sm" (components chip/index.tsx:125, 158): h-8, px-2.5, a text-sm (13 px) label.
  expect(classesOf('history-901-customer-chip')).toEqual(expect.arrayContaining(['h-8', 'px-2.5']));
  expect(classesOf('history-901-customer-chip')).not.toContain('py-0.5');
  expect(screen.getByTestId('history-901-customer').textContent).toBe('Guest');
  expect(classesOf('history-901-customer')).toContain('text-sm');
  expect(classesOf('history-901-customer')).not.toContain('text-xs');
  expect(screen.getByTestId('history-901-number').textContent).toBe('901');
  expect(classesOf('history-901-number')).toContain('items-center');
  const sorted = screen.getByTestId('data-table-sort-date_created_gmt-desc');
  expect(sorted.textContent).toBe('Date Created');
  const chevron = screen.getByTestId('orders-sort-chevron');
  expect(sorted.contains(chevron)).toBe(true);
  expect(chevron.querySelector('path')?.getAttribute('d')).toBe('m6 9 6 6 6-6');
});

test("a body row is v2's 57 px order row with every cell centred on it; the day band keeps its 28 px", () => {
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(classesOf('history-row-901')).toContain('min-h-[57px]');
  for (const cell of ['status', 'number', 'date', 'payment', 'total']) {
    expect(classesOf(`history-901-${cell}`)).toEqual(expect.arrayContaining(['justify-center', 'py-1.5']));
    expect(classesOf(`history-901-${cell}`)).not.toContain('py-4');
  }
  expect(classesOf('orders-day-heading-2026-11-10')).toContain('h-7');
});

// v2 ui-settings/initial-settings.json:381: `{"key":"status","flex":1.6}`; Order Number has no flex, so it keeps 1.
test("at 1280 the Status head and a store row's status cell take v2's flex 1.6; Order Number keeps the default", () => {
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  for (const testID of ['orders-head-status', 'history-901-status']) {
    expect(classesOf(testID)).toContain('flex-[1.6]');
  }
  for (const testID of ['orders-head-number', 'history-901-number']) {
    expect(classesOf(testID)).not.toContain('flex-[1.6]');
  }
});

test("a till row's status cell takes the same flex 1.6", () => {
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]} store={[]} onOpen={vi.fn()} now={() => now} />);
  expect(classesOf('order-local-1-status')).toContain('flex-[1.6]');
});

test("at 390 each order is v2's two-line phone row: number and customer, then status, day and payment, and its total", () => {
  setWidth(390);
  render(<OrdersTable local={[]} store={[{ ...storeOrder, id: '1042', reference: '1042', customer: { name: 'Brenda Walsh' } as StoreOrder['customer'] }]}
    onOpen={vi.fn()} now={() => now} />);
  expect(screen.queryByTestId('orders-table')).toBeNull();
  expect(screen.queryByText('Order Number')).toBeNull();
  expect(screen.getByTestId('history-1042-number').textContent).toBe('#1042');
  expect(screen.getByTestId('history-1042-customer').textContent).toBe('· Brenda Walsh');
  expect(screen.getByTestId('history-1042-status').textContent).toContain('On hold');
  expect(screen.getByTestId('history-1042-date').textContent).toBe('· Today');
  expect(screen.getByTestId('history-1042-payment').textContent).toBe('· Cash');
  expect(screen.getByTestId('history-1042-total').textContent).toBe('$6.00');
  expect(classesOf('history-1042-total')).toContain('tabular-nums');
  expect(screen.getByTestId('orders-day-heading-2026-11-10').textContent).toBe('Today');
  expect(screen.queryByTestId('history-open-1042')).toBeNull();
  const line1 = screen.getByTestId('history-1042-number').parentElement;
  const line2 = screen.getByTestId('history-1042-status').parentElement;
  expect(screen.getByTestId('history-1042-customer').parentElement).toBe(line1);
  expect(screen.getByTestId('history-1042-date').parentElement).toBe(line2);
  expect(screen.getByTestId('history-1042-payment').parentElement).toBe(line2);
  expect(line1).not.toBe(line2);
});

test("at 390 pressing the row opens the order, a store order and a till sale each with its own kind", () => {
  setWidth(390);
  const onOpen = vi.fn();
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]} store={[storeOrder]} onOpen={onOpen} now={() => now} />);
  expect(screen.getByTestId('history-row-901').getAttribute('role')).toBe('button');
  fireEvent.click(screen.getByTestId('history-row-901'));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenNthCalledWith(1, expect.objectContaining({ kind: 'store', order: storeOrder }));
  fireEvent.click(screen.getByTestId('order-row-local-1'));
  expect(onOpen).toHaveBeenCalledTimes(2);
  expect(onOpen).toHaveBeenNthCalledWith(2, expect.objectContaining({ kind: 'local', order: expect.objectContaining({ id: 'local-1' }) }));
});

test("at 390 a row with no payment skips that part of line 2", () => {
  setWidth(390);
  render(<OrdersTable local={[]} store={[{ ...storeOrder, payments: [] }]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.queryByTestId('history-901-payment')).toBeNull();
  expect(screen.queryByTestId('history-901-date')).not.toBeNull();
});

test("at 1280 the Date Created cell keeps the day and time", () => {
  setWidth(1280);
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('history-901-date').textContent).toBe('Today · 10:00');
});

test("at 1280 the table and its head stay, and only the chevron opens the order", () => {
  setWidth(1280);
  const onOpen = vi.fn();
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={onOpen} now={() => now} />);
  expect(screen.getByTestId('orders-table')).not.toBeNull();
  expect(screen.getByText('Order Number')).not.toBeNull();
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: 'store' }));
  expect(screen.queryByTestId('orders-rows')).toBeNull();
});

test('at 1280 ArrowDown walks the order rows past the day heading, clamps, and Enter opens the focused order', () => {
  const onOpen = vi.fn();
  const ring = 'web:outline-2';
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]}
    store={[storeOrder, { ...storeOrder, id: '900', reference: '900', placedAt: at(2026, 11, 9, 18, 30) }]}
    onOpen={onOpen} now={() => now} />);
  fireEvent.keyDown(screen.getByTestId('orders-keyboard'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('order-keyrow-local-1'));
  expect(classesOf('order-keyrow-local-1')).toContain(ring);
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('history-keyrow-901'));
  expect(classesOf('history-keyrow-901')).toContain(ring);
  expect(classesOf('order-keyrow-local-1')).not.toContain(ring);
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('history-keyrow-900'));
  expect(classesOf('history-keyrow-900')).toContain(ring);
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('history-keyrow-900'));
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: 'store', order: expect.objectContaining({ id: '900' }) }));
});

test('at 390 the phone rows take the same keys, and a focused phone row counts as the row', () => {
  setWidth(390);
  const onOpen = vi.fn();
  const ring = 'web:outline-2';
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]}
    store={[storeOrder, { ...storeOrder, id: '900', reference: '900', placedAt: at(2026, 11, 9, 18, 30) }]}
    onOpen={onOpen} now={() => now} />);
  fireEvent.keyDown(screen.getByTestId('orders-keyboard'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('order-keyrow-local-1'));
  expect(classesOf('order-keyrow-local-1')).toContain(ring);
  act(() => screen.getByTestId('history-row-901').focus());
  fireEvent.keyDown(screen.getByTestId('history-row-901'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('history-keyrow-900'));
  expect(classesOf('history-keyrow-900')).toContain(ring);
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: 'store', order: expect.objectContaining({ id: '900' }) }));
});

test('a focus that is not a key move draws no ring', () => {
  const ring = 'web:outline-2';
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]}
    store={[storeOrder, { ...storeOrder, id: '900', reference: '900', placedAt: at(2026, 11, 9, 18, 30) }]}
    onOpen={vi.fn()} now={() => now} />);
  act(() => screen.getByTestId('history-keyrow-901').focus());
  for (const id of ['order-keyrow-local-1', 'history-keyrow-901', 'history-keyrow-900']) {
    expect(classesOf(id)).not.toContain(ring);
  }
  expect(screen.getByTestId('history-keyrow-901').getAttribute('tabindex')).toBe('0');
  expect(screen.getByTestId('order-keyrow-local-1').getAttribute('tabindex')).toBe('-1');
  fireEvent.keyDown(screen.getByTestId('history-keyrow-901'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('history-keyrow-900'));
  expect(classesOf('history-keyrow-900')).toContain(ring);
});

test('keys on the chevron button are left to the button', () => {
  const onOpen = vi.fn();
  const ring = 'web:outline-2';
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]}
    store={[storeOrder, { ...storeOrder, id: '900', reference: '900', placedAt: at(2026, 11, 9, 18, 30) }]}
    onOpen={onOpen} now={() => now} />);
  fireEvent.keyDown(screen.getByTestId('orders-keyboard'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('order-keyrow-local-1'));
  fireEvent.keyDown(screen.getByTestId('history-open-901'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('order-keyrow-local-1'));
  expect(classesOf('order-keyrow-local-1')).toContain(ring);
  fireEvent.keyDown(screen.getByTestId('order-open-local-1'), { key: 'Enter' });
  expect(onOpen).not.toHaveBeenCalled();
});

// v2 table/index.tsx:67 and pressable-surface WASH.accent: accent is the hover and press wash, not muted.
test("the phone row and the open button wash in v2's accent on hover, not muted", () => {
  setWidth(390);
  const { unmount } = render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(classesOf('history-row-901')).toEqual(expect.arrayContaining(['active:bg-accent', 'web:hover:bg-accent']));
  expect(classesOf('history-row-901')).not.toContain('web:hover:bg-muted');
  expect(classesOf('history-row-901')).not.toContain('active:bg-muted');
  unmount();
  setWidth(1280);
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(classesOf('history-open-901')).toContain('web:hover:bg-accent');
  expect(classesOf('history-open-901')).not.toContain('web:hover:bg-muted');
});

// v2 orders/row.tsx:49.
test('at 390 a noted order has the note icon right after the name, and pressing it opens the order', () => {
  setWidth(390);
  const onOpen = vi.fn();
  render(<OrdersTable local={[]} store={[{ ...storeOrder, customerNote: 'Leave at the door' }]} onOpen={onOpen} now={() => now} />);
  const icon = screen.getByRole('img', { name: 'Customer note: Leave at the door' });
  expect(icon).toBe(screen.getByTestId('history-901-note'));
  expect(screen.getByTestId('history-901-customer').nextElementSibling).toBe(icon);
  expect(classesOf('history-901-note')).toContain('shrink-0');
  expect(icon.getAttribute('tabindex')).toBeNull();
  fireEvent.click(icon);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test.each([['no note', undefined], ['an empty note', ''], ['spaces', '  '], ['a zero-width character', '\u200b']])('at 390 %s draws no note icon', (_, customerNote) => {
  setWidth(390);
  render(<OrdersTable local={[]} store={[{ ...storeOrder, customerNote }]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('history-901-customer')).not.toBeNull();
  expect(screen.queryByTestId('history-901-note')).toBeNull();
});

test('at 390 a till sale with a note has the note icon', () => {
  setWidth(390);
  render(<OrdersTable local={[posOrder({ id: 'local-1', note: 'Ring twice' })]} store={[]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('order-local-1-customer').nextElementSibling).toBe(screen.getByRole('img', { name: 'Customer note: Ring twice' }));
});

// v2 orders/row.tsx:56.
test.each([[1024, '· Today · 10:00'], [390, '· Today']])('with a coarse pointer at %i the touch row dates the order "%s"', (width, date) => {
  setWidth(width);
  stubMatchMedia({ ...COARSE });
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('orders-rows')).not.toBeNull();
  expect(screen.getByTestId('history-901-date').textContent).toBe(date);
});

// v2 list-frame/index.tsx:158: the row follows the pointer, not the width.
test("a touch tablet at 1024 gets the touch rows; a mouse at 1024 keeps the table", () => {
  setWidth(1024);
  stubMatchMedia({ ...COARSE });
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('orders-rows')).not.toBeNull();
  expect(screen.queryByTestId('orders-table')).toBeNull();
  cleanup();
  stubMatchMedia({ ...FINE });
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('orders-table')).not.toBeNull();
  expect(screen.queryByTestId('orders-rows')).toBeNull();
});

// v2's Date paid, Created Via and Cashier columns (PARITY 143).
const cashiers = [{ id: '2', name: 'Paul' }];
const viaLabel = (row: string) => screen.getByTestId(`${row}-created-via`).querySelector('[aria-label]')?.getAttribute('aria-label');

test("Created Via is a muted icon labelled with the order's origin, in the Orders filter's words; a till sale is POS", () => {
  const vias = ['checkout', 'admin', 'woocommerce-pos', 'rest-api', undefined, 'constructor'];
  render(<><OrdersTable local={[posOrder({ id: 'local-1' })]} store={vias.map((createdVia, i) => ({ ...storeOrder, id: `v${i}`, createdVia }))}
    onOpen={vi.fn()} now={() => now} /><PortalHost /></>);
  expect(vias.map((_, i) => viaLabel(`history-v${i}`))).toEqual(['Online Store', 'WP Admin', 'POS', 'rest-api', 'Unknown', 'constructor']);
  expect(viaLabel('order-local-1')).toBe('POS');
  const cell = screen.getByTestId('history-v0-created-via');
  expect(cell.textContent).toBe('');
  expect(cell.querySelector('svg')).not.toBeNull();
  // An image, not a control: no button to press and no tab stop of its own.
  expect(cell.querySelector('[role="button"], button, [tabindex="0"]')).toBeNull();
  const icon = within(cell).getByRole('img', { name: 'Online Store' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fireEvent.pointerEnter(icon);
  act(() => { vi.advanceTimersByTime(150); });
  expect(screen.getByRole('tooltip').textContent).toBe('Online Store');
  for (const id of ['orders-head-created_via', 'history-v0-created-via']) {
    expect(classesOf(id), id).toEqual(expect.arrayContaining(['w-[46px]', 'flex-none']));
    expect(classesOf(id), id).not.toContain('flex-1');
  }
  expect(classesOf('history-v0-created-via')).toContain('items-center');
});

test('Cashier names the cashiers this till knows, gives any other its id, and draws no chip for none or 0', () => {
  const ids = ['2', '7', undefined, '0'];
  render(<OrdersTable local={[posOrder({ id: 'local-1', cashierRef: '2' })]} store={ids.map((cashierId, i) => ({ ...storeOrder, id: `c${i}`, cashierId }))}
    cashiers={cashiers} onOpen={vi.fn()} now={() => now} />);
  expect(ids.map((_, i) => screen.getByTestId(`history-c${i}-cashier`).textContent)).toEqual(['Paul', 'Cashier #7', '', '']);
  expect(ids.map((_, i) => screen.queryByTestId(`history-c${i}-cashier-chip`) !== null)).toEqual([true, true, false, false]);
  expect(screen.getByTestId('order-local-1-cashier-chip').textContent).toBe('Paul');
  expect(classesOf('history-c0-cashier-chip')).toEqual(classesOf('history-c0-customer-chip'));
  for (const id of ['orders-head-cashier', 'history-c0-cashier']) expect(classesOf(id), id).toContain('flex-[1.4]');
});

test('Date paid reads when the store was paid; an unpaid order and a till sale leave it empty', () => {
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]} store={[{ ...storeOrder, id: 'paid', paidAt: at(2026, 11, 10, 10, 5) }, storeOrder]}
    visible={['number', 'date_paid_gmt']} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('orders-head-date_paid_gmt').textContent).toBe('Date paid');
  expect(['history-paid', 'history-901', 'order-local-1'].map(row => screen.getByTestId(`${row}-date-paid`).textContent)).toEqual(['Today · 10:05', '', '']);
});

test('by default the table has no Date paid, and the Created Via head is named but draws no text', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(screen.queryByTestId('orders-head-date_paid_gmt')).toBeNull();
  const head = screen.getByTestId('orders-head-created_via');
  expect(head.textContent).toBe('');
  expect(head.getAttribute('aria-label')).toBe('Created Via');
});

test('at 390 the phone row shows no date paid, created via or cashier', () => {
  setWidth(390);
  render(<OrdersTable local={[]} store={[{ ...storeOrder, createdVia: 'checkout', cashierId: '2', paidAt: at(2026, 11, 10, 10, 5) }]}
    cashiers={cashiers} onOpen={vi.fn()} now={() => now} />);
  for (const cell of ['date-paid', 'created-via', 'cashier', 'cashier-chip']) expect(screen.queryByTestId(`history-901-${cell}`), cell).toBeNull();
  expect(screen.getByTestId('history-row-901').textContent).not.toMatch(/10:05|Online Store|Paul/);
});

// v2 sorts on six columns, and draws the day headings only while the list is sorted by Date Created (PARITY 144).
const sorts = createWooCommerceConnector().orderSorts!;

test("sorted by total: the store's order is kept, this till's own sales stand first and there are no day headings", () => {
  const store = [[500, 8], [900, 10], [100, 9]].map(([totalMinor, day]) => ({ ...storeOrder, id: `s${totalMinor}`, totalMinor, placedAt: at(2026, 11, day, 10, 0) }));
  render(<OrdersTable local={[posOrder({ id: 'older', createdAt: at(2026, 11, 7, 9, 0) }), posOrder({ id: 'newer' })]} store={store}
    sort={{ field: 'total', direction: 'asc' }} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getAllByTestId(/^(history|order)-row-/).map(row => row.dataset.testid))
    .toEqual(['order-row-newer', 'order-row-older', 'history-row-s500', 'history-row-s900', 'history-row-s100']);
  expect(screen.queryAllByTestId(/^orders-day-heading-/)).toEqual([]);
});

test('oldest first: days ascend and an unreadable date stays last', () => {
  const store = [['bad', 'nope'], ['today', at(2026, 11, 10, 10, 0)], ['saturday', at(2026, 11, 7, 10, 0)]].map(([id, placedAt]) => ({ ...storeOrder, id, placedAt }));
  const local = [posOrder({ id: 'yesterday', createdAt: at(2026, 11, 9, 9, 5) })];
  expect(shape(orderTableItems(local, store, now, undefined, { field: 'date_created_gmt', direction: 'asc' })))
    .toEqual(['day:Saturday, 7 Nov 2026', 'store:saturday', 'day:Yesterday', 'local:yesterday', 'day:Today', 'store:today', 'store:bad']);
});

const pressable = () => screen.queryAllByTestId(/^data-table-header-/).map(head => head.dataset.testid!.replace('data-table-header-', ''));

test('six heads can be pressed, Date Paid cannot', () => {
  const onSort = vi.fn();
  render(<OrdersTable local={[]} store={[storeOrder]} sorts={sorts} onSort={onSort} onOpen={vi.fn()} now={() => now}
    visible={['status', 'number', 'customer_id', 'date_created_gmt', 'date_paid_gmt', 'created_via', 'cashier', 'payment_method', 'total']} />);
  const six = ['status', 'number', 'customer_id', 'date_created_gmt', 'payment_method', 'total'];
  expect(pressable()).toEqual(six);
  for (const id of six) fireEvent.click(screen.getByTestId(`data-table-header-${id}`));
  expect(onSort.mock.calls).toEqual(six.map(id => [id]));
  expect(screen.getByTestId('orders-head-date_paid_gmt').textContent).toBe('Date paid');
  // The one chevron is on the sorted head, and the resize handles stay.
  expect(screen.getByTestId('data-table-sort-date_created_gmt-desc').contains(screen.getByTestId('orders-sort-chevron'))).toBe(true);
  expect(screen.getByTestId('orders-head-date_created_gmt').contains(screen.getByTestId('orders-resize-date_created_gmt'))).toBe(true);
});

// Each head by its label with its own attribute; the last one, over the open button, has no label.
const headSorts = () => screen.getAllByRole('columnheader').map(head => [head.getAttribute('aria-label') ?? head.textContent, head.getAttribute('aria-sort')]);

test('each head that can be pressed tells its sort, and no other head has aria-sort', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} sorts={sorts} sort={{ field: 'total', direction: 'desc' }} onSort={vi.fn()} onOpen={vi.fn()}
    now={() => now} visible={['status', 'number', 'customer_id', 'date_created_gmt', 'date_paid_gmt', 'created_via', 'cashier', 'payment_method', 'total']} />);
  expect(headSorts()).toEqual([['Status', 'none'], ['Order Number', 'none'], ['Customer', 'none'], ['Date Created', 'none'], ['Date paid', null],
    ['Created Via', null], ['Cashier', null], ['Payment Method', 'none'], ['Total', 'descending'], ['', null]]);
});

test('where the store does not sort by date, the Date Created head reads descending', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} onOpen={vi.fn()} now={() => now} visible={['number', 'date_created_gmt', 'total']} />);
  expect(headSorts()).toEqual([['Order Number', null], ['Date Created', 'descending'], ['Total', null], ['', null]]);
});

test('where the store sorts by every field but date, the Date Created head reads descending and is no button', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} sorts={sorts.filter(({ key }) => key !== 'date')} onSort={vi.fn()} onOpen={vi.fn()}
    now={() => now} visible={['number', 'date_created_gmt', 'cashier', 'total']} />);
  expect(headSorts()).toEqual([['Order Number', 'none'], ['Date Created', 'descending'], ['Cashier', null], ['Total', 'none'], ['', null]]);
  expect(pressable()).toEqual(['number', 'total']);
});

test.each(['asc', 'desc'])('a head with only one direction stays plain (%s)', only => {
  render(<OrdersTable local={[]} store={[storeOrder]} sorts={sorts.filter(({ key, direction }) => key !== 'total' || direction === only)}
    onSort={vi.fn()} onOpen={vi.fn()} now={() => now} />);
  expect(pressable()).toEqual(['status', 'number', 'customer_id', 'date_created_gmt', 'payment_method']);
  expect(screen.getByTestId('orders-head-total').textContent).toBe('Total');
  expect(screen.getByTestId('orders-head-total').getAttribute('aria-sort')).toBeNull();
});

test("`last` sales stand after the store's rows, `local` ones before them, and no count is below its rows", () => {
  const last = [posOrder({ id: 'after-old', syncStatus: 'applied', createdAt: at(2026, 11, 7, 9, 0) }), posOrder({ id: 'after-new', syncStatus: 'applied' })];
  const table = (total: number, local: PosOrder[]) => <OrdersTable local={local} store={[storeOrder]} last={last} total={total}
    sort={{ field: 'total', direction: 'asc' }} onOpen={vi.fn()} now={() => now} />;
  const view = render(table(2, []));
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 3 of 3');
  view.rerender(table(40, [posOrder({ id: 'before' }), posOrder({ id: 'reached', syncStatus: 'applied', createdAt: at(2026, 11, 8, 9, 0) })]));
  expect(screen.getAllByTestId(/^(history|order)-row-/).map(row => row.dataset.testid))
    .toEqual(['order-row-before', 'order-row-reached', 'history-row-901', 'order-row-after-new', 'order-row-after-old']);
  // Only the sale that is not synced is missing from the store's 40.
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 5 of 41');
});

// v2's Billing Address, Shipping Address, Customer note, Date Modified, Date Completed and Receipt columns (PARITY 143).
const ALL = ORDERS_COLUMNS.map(column => column.id);
const drawn = (testID: string) => Array.from(screen.getByTestId(testID).children).map(node => node.textContent);
const damrak = { firstName: 'Vera', lastName: 'Vat', company: 'Tulip BV', address1: 'Damrak 1', address2: 'Unit 4', city: 'Amsterdam', postcode: '1012 LG', country: 'NL' };
const DAMRAK = ['Tulip BV', 'Damrak 1', 'Unit 4', '1012 LG Amsterdam', 'NL'];

test("the columns are v2's fifteen, in its order, with its defaults", () => {
  expect(ORDERS_COLUMNS.map(({ id, visible }) => [id, visible])).toEqual([['status', true], ['number', true], ['customer_id', true], ['billing', true],
    ['shipping', false], ['customer_note', true], ['date_created_gmt', true], ['date_modified_gmt', false], ['date_completed_gmt', false],
    ['date_paid_gmt', false], ['created_via', true], ['cashier', true], ['payment_method', true], ['total', true], ['receipt', false]]);
});

test('Billing Address draws the address a line each, without the name, the phone or the e-mail; no address is an empty cell', () => {
  const billingAddress = { ...damrak, phone: '020 555 0100', email: 'vera@example.invalid' };
  render(<OrdersTable local={[]} store={[{ ...storeOrder, id: 'billed', billingAddress }, storeOrder]} onOpen={vi.fn()} now={() => now} />);
  expect(drawn('history-billed-billing')).toEqual(DAMRAK);
  expect(screen.getByTestId('history-901-billing').textContent).toBe('');
  for (const id of ['orders-head-billing', 'history-billed-billing']) expect(classesOf(id), id).toContain('flex-[2]');
});

test('Shipping Address draws its own address beside the billing one', () => {
  const shippingAddress = { firstName: 'Sam', lastName: 'Ship', address1: 'Torstr. 9', city: 'Berlin', postcode: '10115', country: 'DE' };
  render(<OrdersTable local={[]} store={[{ ...storeOrder, billingAddress: damrak, shippingAddress }]} visible={ALL} onOpen={vi.fn()} now={() => now} />);
  expect(drawn('history-901-billing')).toEqual(DAMRAK);
  expect(drawn('history-901-shipping')).toEqual(['Torstr. 9', '10115 Berlin', 'DE']);
});

test('an address with only a state draws that line, and one whose every part is blank draws nothing', () => {
  const blank = { firstName: '', lastName: '', company: '', address1: ' ', address2: '', city: '', state: '', postcode: '', country: '', phone: '' };
  render(<OrdersTable local={[]} store={[{ ...storeOrder, id: 'state', billingAddress: { ...blank, state: 'NSW' } }, { ...storeOrder, id: 'blank', billingAddress: blank }]}
    onOpen={vi.fn()} now={() => now} />);
  expect(drawn('history-state-billing')).toEqual(['NSW']);
  expect(drawn('history-blank-billing')).toEqual([]);
});

test('Customer note is an icon named with the note; a note that shows nothing has none', () => {
  const notes = ['Leave at the door', '  ', undefined, '\u200b\u2060\u0007'];
  render(<OrdersTable local={[]} store={notes.map((customerNote, i) => ({ ...storeOrder, id: `n${i}`, customerNote }))} onOpen={vi.fn()} now={() => now} />);
  expect(within(screen.getByTestId('history-n0-note')).getByRole('img', { name: 'Customer note: Leave at the door' })).not.toBeNull();
  expect(notes.map((_, i) => screen.getByTestId(`history-n${i}-note`).childElementCount)).toEqual([1, 0, 0, 0]);
});

test("Date Modified and Date Completed read in the store's zone; an order without them and a till sale leave them empty", () => {
  settings.zone = 'Asia/Tokyo'; // 01:40 on the 11th there, still the 10th in UTC.
  render(<OrdersTable local={[posOrder({ id: 'local-1' })]} visible={ALL} onOpen={vi.fn()} now={() => new Date('2026-11-10T16:40:00Z')}
    store={[{ ...storeOrder, id: 'done', modifiedAt: '2026-11-10T16:30:00Z', completedAt: '2026-11-10T14:30:00Z' }, storeOrder]} />);
  const texts = (cell: string) => ['history-done', 'history-901', 'order-local-1'].map(row => screen.getByTestId(`${row}-${cell}`).textContent);
  expect(texts('date-modified')).toEqual(['Today · 01:30', '', '']);
  expect(texts('date-completed')).toEqual(['Yesterday · 23:30', '', '']);
});

test("a till row draws its customer's billing address and its note", () => {
  render(<OrdersTable local={[posOrder({ id: 'local-1', customer: { billing: damrak }, note: 'Ring twice' })]} store={[]} onOpen={vi.fn()} now={() => now} />);
  expect(drawn('order-local-1-billing')).toEqual(DAMRAK);
  expect(within(screen.getByTestId('order-local-1-note')).getByRole('img', { name: 'Customer note: Ring twice' })).not.toBeNull();
});

test('a press on Receipt hands over its row once and does not open the order', () => {
  const onOpen = vi.fn(), onReceipt = vi.fn();
  render(<OrdersTable local={[]} store={[{ ...storeOrder, id: '902' }, storeOrder]} visible={ALL} onReceipt={onReceipt} onOpen={onOpen} now={() => now} />);
  fireEvent.click(within(screen.getByTestId('history-901-receipt')).getByRole('button', { name: 'Receipt' }));
  expect(onReceipt.mock.calls).toEqual([[{ type: 'order', id: 'store-901', kind: 'store', order: storeOrder }]]);
  expect(onOpen).not.toHaveBeenCalled();
});

test("Enter on the Receipt button of the focused row does not open the order; the row's own Enter does", () => {
  const onOpen = vi.fn();
  render(<OrdersTable local={[]} store={[storeOrder]} visible={ALL} onReceipt={vi.fn()} onOpen={onOpen} now={() => now} />);
  fireEvent.keyDown(screen.getByTestId('orders-keyboard'), { key: 'ArrowDown' });
  const button = screen.getByTestId('history-901-receipt-open');
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
  fireEvent.keyDown(button, { key: 'Enter' });
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId('history-keyrow-901'), { key: 'Enter' });
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test('a till row has a Receipt button only once the store has the order', () => {
  render(<OrdersTable local={[posOrder({ id: 'new' }), posOrder({ id: 'sent', serverRefs: { orderId: '305' } as PosOrder['serverRefs'] })]} store={[]}
    visible={ALL} onReceipt={vi.fn()} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('order-new-receipt').childElementCount).toBe(0);
  expect(within(screen.getByTestId('order-sent-receipt')).getByRole('button', { name: 'Receipt' })).not.toBeNull();
});

test('without onReceipt the Receipt cell is there and empty', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} visible={ALL} onOpen={vi.fn()} now={() => now} />);
  expect(screen.getByTestId('history-901-receipt').childElementCount).toBe(0);
});

test('none of the six new heads can be pressed, whatever the store sorts by', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} sorts={sorts} onSort={vi.fn()} visible={ALL} onOpen={vi.fn()} now={() => now} />);
  expect(pressable()).toEqual(['status', 'number', 'customer_id', 'date_created_gmt', 'payment_method', 'total']);
  expect(headSorts().filter(([, sort]) => sort === null).map(([name]) => name)).toEqual(['Billing Address', 'Shipping Address', 'Customer note',
    'Date Modified', 'Date Completed', 'Date paid', 'Created Via', 'Cashier', 'Receipt', '']);
});

test('the heads of the three icon columns are named, draw no text and are not resized', () => {
  render(<OrdersTable local={[]} store={[storeOrder]} visible={ALL} onOpen={vi.fn()} now={() => now} />);
  const icons = [['customer_note', 'Customer note', 'note'], ['created_via', 'Created Via', 'created-via'], ['receipt', 'Receipt', 'receipt']];
  for (const [id, label, cell] of icons) {
    const head = screen.getByTestId(`orders-head-${id}`);
    expect([head.getAttribute('aria-label'), head.textContent]).toEqual([label, '']);
    expect(screen.queryByTestId(`orders-resize-${id}`), id).toBeNull();
    for (const testID of [`orders-head-${id}`, `history-901-${cell}`]) expect(classesOf(testID), testID).toEqual(expect.arrayContaining(['w-[46px]', 'flex-none']));
  }
  expect(screen.getByTestId('orders-resize-billing')).not.toBeNull();
});
