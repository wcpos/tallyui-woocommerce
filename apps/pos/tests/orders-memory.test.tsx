import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Fragment, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import type { StoreOrder } from '@tallyui/core';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { AreaMemoryProvider } from '../lib/area-memory';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { saveCashiers, saveSession, type Session } from '../lib/auth/session';
import type { customerOptionPages } from '../lib/customers/use-customer-options';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import { dismissToast } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';

// v2 keeps Orders mounted, so a cashier who comes back finds the same search and filters, with the same names in the pills.
beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.stubGlobal('localStorage', memoryStorage());
  const home = `https://shop.example/${crypto.randomUUID()}`;
  const cashier = (id: number, displayName: string): Session => ({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id, uuid: `cashier-${id}`, displayName } },
  });
  saveSession(cashier(2, 'Paul'));
  saveCashiers({ [home]: [cashier(3, 'Ben')] });
});
afterEach(() => { cleanup(); act(() => dismissToast()); forgetPaymentMethods(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const order: StoreOrder = {
  id: '901', reference: '901', status: 'completed', placedAt: '2026-10-15T10:00:00Z',
  currency: 'USD', pricesIncludeTax: false, customer: null, cashierId: '2',
  lines: [{ id: '1', name: 'Espresso', quantity: 1, subtotalMinor: 300, subtotalTaxMinor: 0, totalMinor: 300, taxMinor: 0 }],
  fees: [], shipping: [], coupons: [], taxLines: [], refunds: [], payments: [],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 300,
};
const scope = { cashierId: '2', createdVia: 'woocommerce-pos' };

let session: ReturnType<typeof useSession>;
function Ready() {
  session = useSession();
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

/** The app round Orders: `leave` takes only the screen off the page, `back` puts it on again with what changed meanwhile. */
async function setup({ row = order, fields = ['status', 'customerId', 'cashierId', 'createdVia', 'dateRange'], Memory = AreaMemoryProvider, ...first }: {
  row?: StoreOrder; fields?: OrderHistorySource['fields']; Memory?: typeof AreaMemoryProvider | typeof Fragment;
} & Partial<ComponentProps<typeof OrdersScreen>> = {}) {
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [row], hasMore: false });
  const customerPages = vi.fn<ReturnType<typeof customerOptionPages>>(async () => ({ options: [{ value: '7', label: 'Ada Lovelace' }], more: false }));
  let props: ComponentProps<typeof OrdersScreen> = {
    onBack() {}, history: { fields, list }, storeName: 'Store', cashierId: '2', cashierName: 'Paul', customerPages, ...first };
  const storage = getRxStorageMemory();
  const transportFor = () => ({ send: async () => ({ kind: 'results' as const, results: [] }) });
  const ui = (on: boolean) => <SessionProvider><Memory><OutboxProvider storage={storage} transportFor={transportFor}>
    <Ready />{on && <OrdersScreen {...props} />}<PortalHost />
  </OutboxProvider></Memory></SessionProvider>;
  // As in the app, the screen waits for the session, and so for the memory of its cashier.
  const { rerender } = render(ui(false));
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  const leave = () => { rerender(ui(false)); expect(screen.queryByTestId('search-orders')).toBeNull(); list.mockClear(); customerPages.mockClear(); };
  const back = (changed: Partial<typeof props> = {}) => { props = { ...props, ...changed }; rerender(ui(true)); };
  back();
  await screen.findByTestId('history-row-901');
  return { list, customerPages, leave, back };
}

const click = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const pick = async (pill: string, value: string) => { click(`order-filter-${pill}`); fireEvent.click(await screen.findByTestId(`order-filter-${pill}-${value}`)); };
const pill = (id: string) => screen.getByTestId(`order-filter-${id}`).textContent;
const box = () => (screen.getByTestId('search-orders') as HTMLInputElement).value;
const typeIn = (value: string) => fireEvent.change(screen.getByTestId('search-orders'), { target: { value } });
const asked = (list: ReturnType<typeof vi.fn>, ...call: unknown[]) => vi.waitFor(() => expect(list).toHaveBeenLastCalledWith(1, ...call));
/** Every request since the screen came back, past the pause after typing. */
const requests = async (list: ReturnType<typeof vi.fn>) => {
  await vi.waitFor(() => expect(list).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  return list.mock.calls;
};

test('G-1 the search is in the box, and the first request carries it', async () => {
  const { list, leave, back } = await setup();
  typeIn('espresso');
  await asked(list, 'espresso', scope);
  leave();
  back();
  expect(box()).toBe('espresso');
  expect(await requests(list)).toEqual([[1, 'espresso', scope]]);
});

test('G-2 the status is in its pill, and the first request carries it with the scope', async () => {
  const { list, leave, back } = await setup();
  await pick('status', 'processing');
  await asked(list, undefined, { ...scope, status: 'processing' });
  leave();
  back();
  expect(pill('status')).toContain('Processing');
  expect(await requests(list)).toEqual([[1, undefined, { ...scope, status: 'processing' }]]);
});

test('G-3 the picked customer is named before the customer list was read again', async () => {
  const { list, customerPages, leave, back } = await setup();
  click('order-filter-customer');
  fireEvent.change(await screen.findByTestId('order-filter-customer-search'), { target: { value: 'ada' } });
  fireEvent.click(await screen.findByTestId('order-filter-customer-7'));
  await asked(list, undefined, { ...scope, customerId: '7' });
  leave();
  back();
  expect(pill('customer')).toContain('Ada Lovelace');
  expect(await requests(list)).toEqual([[1, undefined, { ...scope, customerId: '7' }]]);
  expect(pill('customer')).toContain('Ada Lovelace');
  expect(customerPages).not.toHaveBeenCalled();
});

// Mia is on this device when picked and off it when the screen comes back, so only the kept pick can name her.
const mias = { row: { ...order, cashierId: '7' }, cashiers: [{ id: '7', name: 'Mia Wong' }], canViewOthersSales: true };

test("G-4 another cashier picked from a row's chip is still named", async () => {
  const { list, leave, back } = await setup(mias);
  click('history-901-cashier-chip');
  await asked(list, undefined, { ...scope, cashierId: '7' });
  leave();
  back({ cashiers: [] });
  expect(pill('cashier')).toContain('Mia Wong');
  expect(await requests(list)).toEqual([[1, undefined, { ...scope, cashierId: '7' }]]);
});

test("G-5 another cashier's filter and name go when the right went while the screen was away, and do not return with it", async () => {
  const { list, leave, back } = await setup(mias);
  await pick('status', 'processing');
  await asked(list, undefined, { ...scope, status: 'processing' });
  fireEvent.click(await screen.findByTestId('history-901-cashier-chip'));
  await asked(list, undefined, { cashierId: '7', createdVia: 'woocommerce-pos', status: 'processing' });
  leave();
  list.mockResolvedValue({ orders: [order], hasMore: false });
  const nothingOfMia = async () => {
    expect(await requests(list)).toEqual([[1, undefined, { ...scope, status: 'processing' }]]);
    expect(pill('status')).toContain('Processing');
    expect(pill('cashier')).toContain('Paul');
    click('order-filter-cashier');
    expect(await screen.findByTestId('order-filter-cashier-2')).not.toBeNull();
    expect(screen.queryByTestId('order-filter-cashier-7')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Mia Wong|Cashier #7/);
  };
  back({ cashiers: [], canViewOthersSales: false });
  await nothingOfMia();
  leave();
  back({ canViewOthersSales: true });
  await nothingOfMia();
});

test('G-6 a payment method found only on an order keeps its label while the list is empty', async () => {
  const { list, leave, back } = await setup({ fields: ['cashierId', 'createdVia', 'paymentMethod'], paymentMethods: APP_PAYMENT_METHODS,
    row: { ...order, payments: [{ method: 'legacy', title: 'Gift voucher', amountMinor: 300 }] } });
  list.mockResolvedValue({ orders: [], hasMore: false });
  await pick('payment-method', 'legacy');
  await screen.findByText('No orders match these filters');
  leave();
  back();
  expect(await requests(list)).toEqual([[1, undefined, { ...scope, paymentMethod: 'legacy' }]]);
  expect(pill('payment-method')).toContain('Gift voucher');
});

test('G-7 the date range is in its pill, and the first request carries the same one', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: new Date('2026-10-15T12:00:00Z') });
  const { list, leave, back } = await setup();
  await pick('date', 'yesterday');
  click('order-filter-date-done');
  const filters = { ...scope, dateRange: { after: new Date(2026, 9, 14).toISOString(), before: new Date(2026, 9, 15).toISOString() } };
  await asked(list, undefined, filters);
  expect(pill('date')).toContain('Yesterday');
  leave();
  back();
  expect(pill('date')).toContain('Yesterday');
  expect(await requests(list)).toEqual([[1, undefined, filters]]);
});

test('G-8 after Clear filters the screen comes back at rest', async () => {
  const { list, leave, back } = await setup();
  list.mockResolvedValue({ orders: [], hasMore: false });
  typeIn('espresso');
  await pick('status', 'processing');
  await asked(list, 'espresso', { ...scope, status: 'processing' });
  fireEvent.click(await screen.findByText('Clear filters'));
  await asked(list, undefined, scope);
  leave();
  back();
  expect(box()).toBe('');
  expect(await requests(list)).toEqual([[1, undefined, scope]]);
  expect(screen.queryByTestId('orders-filter-clear-all')).toBeNull();
});

test('G-9 another cashier of the same store finds Orders at rest, in their own scope', async () => {
  const { list, leave, back } = await setup();
  typeIn('espresso');
  await pick('status', 'processing');
  await asked(list, 'espresso', { ...scope, status: 'processing' });
  leave();
  await act(async () => { await session.switchCashier('cashier-3'); });
  expect(session.session?.tokens.user.id).toBe(3);
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  back({ cashierId: '3', cashierName: 'Ben' });
  expect(await requests(list)).toEqual([[1, undefined, { ...scope, cashierId: '3' }]]);
  expect(box()).toBe('');
  expect(pill('status')).toBe('Status');
  expect(pill('cashier')).toContain('Ben');
});

test('G-10 without the provider the screen comes back at rest', async () => {
  const { list, leave, back } = await setup({ Memory: Fragment });
  typeIn('espresso');
  await pick('status', 'processing');
  await asked(list, 'espresso', { ...scope, status: 'processing' });
  leave();
  back();
  expect(box()).toBe('');
  expect(await requests(list)).toEqual([[1, undefined, scope]]);
  expect(pill('status')).toBe('Status');
});
