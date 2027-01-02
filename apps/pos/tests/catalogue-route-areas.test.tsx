import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Catalogue from '../app/catalogue';
import { StoreSettingsProvider } from '../lib/sale/store-settings-context';
import type { SaleScreenProps } from '../components/sale-screen';

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), canGoBack: () => false, back: vi.fn() },
  props: {} as SaleScreenProps,
  pathname: '/catalogue',
}));

vi.mock('expo-router', () => ({ useRouter: () => mocks.router, usePathname: () => mocks.pathname, Redirect: () => <span data-testid="redirect" /> }));
vi.mock('../lib/auth/session-context', () => {
  // The app keeps one session object between renders.
  const value = {
    session: {
      site: {
        name: 'Store', home: 'https://shop.example', wpApiUrl: 'https://shop.example/wp-json',
        wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2', authUrl: 'https://shop.example/wcpos-auth/',
      },
      tokens: {
        accessToken: 'access', refreshToken: 'refresh', expiresAt: Math.floor(Date.now() / 1000) + 86400,
        user: { id: 2, uuid: '12345678-1234-1234-1234-123456789abc', displayName: 'Cashier' },
      },
    },
    ready: true, signOut: vi.fn(), cashiers: [], switchCashier: vi.fn(), removeCashier: vi.fn(), startAddCashier: vi.fn(),
  };
  return { useSession: () => value };
});
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({
    products: [], status: 'ready', notice: undefined,
    catalogue: {
      connector: {}, store: { name: 'Store', currency: 'USD', locale: 'en-US' },
      coupons: {}, db: { products: {} }, missing: { parkedCarts: false, receiptEmails: false, settings: [] }, parkedCameBack: 0, replication: {},
    },
  }),
}));
vi.mock('../lib/sale/use-till-store-settings', () => {
  const store = { state: 'ready', settings: {} };
  return { useTillStoreSettings: () => store };
});
vi.mock('../components/session-hold-banner', () => ({ SessionHoldBanner: () => null }));
vi.mock('../lib/auth/request-context', () => ({ useRequestContext: () => ({}) }));
vi.mock('../lib/customers/customer-source', () => ({ customerSource: () => null }));
vi.mock('../lib/receipts/receipt-mailer', () => ({ receiptMailer: () => null }));
vi.mock('../lib/customers/default-customer', () => ({
  useDefaultCustomerSetting: () => [undefined], useDefaultCustomer: () => undefined,
}));
vi.mock('../components/sale-screen', () => ({
  SaleScreen: (props: SaleScreenProps) => { mocks.props = props; return null; },
}));

afterEach(() => { cleanup(); mocks.pathname = '/catalogue'; });

test("the till's Alt+F and wedge claim are live only while the till is the shown route, not under a pushed screen", () => {
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect([mocks.props.searchChord, mocks.props.scanActive]).toEqual([true, true]);
  cleanup();
  mocks.pathname = '/orders';
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect([mocks.props.searchChord, mocks.props.scanActive]).toEqual([false, false]);
});

test("the till's drawer opens Products at /products and Coupons at /coupons", () => {
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  mocks.props.onOpenProducts!();
  mocks.props.onOpenCoupons!();
  mocks.props.onOpenOrders!();
  expect(mocks.router.push.mock.calls).toEqual([['/products'], ['/coupons'], ['/orders']]);
});

test('Store health in the rail and drawer opens the area index at /health', () => {
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  mocks.router.push.mockClear();
  mocks.props.onOpenHealth!();
  expect(mocks.router.push.mock.calls).toEqual([['/health']]);
});

test("the storage-outage notice's View status opens /health/database", () => {
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  mocks.router.push.mockClear();
  mocks.props.onOpenDatabaseHealth!();
  expect(mocks.router.push.mock.calls).toEqual([['/health/database']]);
});
