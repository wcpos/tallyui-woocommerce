import { act, cleanup, render } from '@testing-library/react';
import type { SyncContext } from '@tallyui/core';
import { getStorageHealth, type StorageHealth } from '@tallyui/database';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Orders from '../app/orders';
import { dismissToast, getToasts } from '../lib/toast/toast';

const mocks = vi.hoisted(() => ({
  session: {} as unknown,
  catalogue: {} as unknown,
  customers: { search: vi.fn(), create: vi.fn() },
  pathname: '/orders', shown: undefined as boolean | undefined,
  orderEdit: undefined as { context: SyncContext; customers: unknown; storageDegraded: boolean } | undefined,
  storageRefuses: undefined as (() => boolean) | undefined,
  canChangePayment: undefined as boolean | undefined,
}));

vi.mock('@tallyui/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@tallyui/database')>()),
  getStorageHealth: vi.fn(),
}));

vi.mock('../components/session-hold-banner', () => ({ SessionHoldBanner: () => null }));
vi.mock('expo-router', () => ({
  Redirect: () => null,
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), canGoBack: () => false, back: vi.fn() }),
}));
vi.mock('../lib/auth/session-context', () => ({ useSession: () => ({ ready: true, session: mocks.session }) }));
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, error: null }),
}));
vi.mock('../lib/customers/customer-source', () => ({ customerSource: () => mocks.customers }));
vi.mock('../lib/orders/order-history', () => ({ orderHistorySource: () => null }));
vi.mock('../components/orders-screen', () => ({
  OrdersScreen: ({ orderEdit, shown, storageRefuses, canChangePayment }: Partial<typeof mocks>) => { Object.assign(mocks, { orderEdit, shown, storageRefuses, canChangePayment }); return null; },
}));

const connector = {
  id: 'woocommerce', orderEdit: {},
  auth: { getHeaders: ({ token }: { token: string }) => ({ Authorization: `Bearer ${token}` }) },
};
const mayReopen = { known: true, granted: ['reopen_woocommerce_pos_sales'], registry: true };

const signIn = (accessToken: string, id = 2) => {
  mocks.session = {
    site: { name: 'Store', home: 'https://shop.example', wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2' },
    tokens: { accessToken, user: { id, displayName: 'Cashier' } },
  };
};
const open = (cashier: unknown, withConnector: unknown = connector) => {
  mocks.catalogue = {
    connector: withConnector, cashier, store: { id: 1, name: 'Store' }, db: { products: {} }, missing: { parkedCarts: false, receiptEmails: false, settings: [] }, parkedCameBack: 0, receiptEmails: {},
  };
};

beforeEach(() => { mocks.orderEdit = undefined; mocks.pathname = '/orders'; signIn('first'); open(mayReopen); });
afterEach(cleanup);

test('the screen is shown on /orders and not under a pushed route', () => {
  const { rerender } = render(<Orders />);
  expect(mocks.shown).toBe(true);
  mocks.pathname = '/health/database';
  rerender(<Orders />);
  expect(mocks.shown).toBe(false);
});

test('the customer source reaches the order edit', () => {
  render(<Orders />);
  expect(mocks.orderEdit!.customers).toBe(mocks.customers);
});

test('a renewed token keeps the edit context and is used', () => {
  const { rerender } = render(<Orders />);
  const before = mocks.orderEdit!.context;
  expect(before).toMatchObject({ connectorId: 'woocommerce', baseUrl: 'https://shop.example/wp-json/wcpos/v2' });
  expect(before.headers).toEqual({ Authorization: 'Bearer first' });
  signIn('second');
  rerender(<Orders />);
  expect(mocks.orderEdit!.context).toBe(before);
  expect(before.headers).toEqual({ Authorization: 'Bearer second' });
});

test('another cashier gets a context of their own', () => {
  const { rerender } = render(<Orders />);
  const before = mocks.orderEdit!.context;
  signIn('first', 3);
  rerender(<Orders />);
  expect(mocks.orderEdit!.context).toBeDefined();
  expect(mocks.orderEdit!.context).not.toBe(before);
});

test('only a cashier who may reopen sales gets the edit', () => {
  const { rerender } = render(<Orders />);
  expect(mocks.orderEdit).toBeDefined();
  expect(mocks.orderEdit).toMatchObject({ canEditOrderStatus: false });
  open({ ...mayReopen, granted: [...mayReopen.granted, 'edit_woocommerce_pos_order_status'] });
  rerender(<Orders />);
  expect(mocks.orderEdit).toMatchObject({ canEditOrderStatus: true });
  for (const [cashier, withConnector] of [
    [{ known: true, granted: [], registry: true }, connector],
    [{ known: false, reason: 'Unavailable', registry: true }, connector],
    [mayReopen, { ...connector, orderEdit: undefined }],
  ]) {
    open(cashier, withConnector);
    rerender(<Orders />);
    expect(mocks.orderEdit).toBeUndefined();
  }
  // A plugin before 2.1.0 has no such permission.
  open({ known: true, granted: [], registry: false });
  rerender(<Orders />);
  expect(mocks.orderEdit).toBeDefined();
  expect(mocks.orderEdit).toMatchObject({ canEditOrderStatus: true });
});

test('S-7: the health of the catalogue database reaches the resend and the edit form', () => {
  const health = new BehaviorSubject<StorageHealth>({ status: 'ok', stalledWrites: 0 });
  const { db } = mocks.catalogue as { db: unknown };
  vi.mocked(getStorageHealth).mockImplementation(asked => asked === db ? health : undefined);
  render(<Orders />);
  expect([mocks.storageRefuses!(), mocks.orderEdit!.storageDegraded, getToasts()]).toEqual([false, false, []]);
  act(() => health.next({ status: 'dead', stalledWrites: 1 }));
  expect([mocks.storageRefuses!(), mocks.orderEdit!.storageDegraded]).toEqual([true, true]);
  expect(getToasts()).toMatchObject([{ type: 'error', title: 'Local database unavailable — reload the app before sending a sale to the store.' }]);
  act(() => dismissToast());
});

test('R-1, R-2: a cashier who may reopen sales may change a payment method, another may not', () => {
  const { rerender } = render(<Orders />);
  expect(mocks.canChangePayment).toBe(true);
  // The change is the cashier's right, whether or not this store's orders can be edited.
  open(mayReopen, { ...connector, orderEdit: undefined });
  rerender(<Orders />);
  expect(mocks.canChangePayment).toBe(true);
  open({ known: true, granted: [], registry: true });
  rerender(<Orders />);
  expect(mocks.canChangePayment).toBe(false);
});

test('R-3: a database that takes no writes takes no change of a payment method', () => {
  const health = new BehaviorSubject<StorageHealth>({ status: 'ok', stalledWrites: 0 });
  vi.mocked(getStorageHealth).mockImplementation(() => health);
  render(<Orders />);
  expect(mocks.canChangePayment).toBe(true);
  act(() => health.next({ status: 'dead', stalledWrites: 1 }));
  expect(mocks.canChangePayment).toBe(false);
});
