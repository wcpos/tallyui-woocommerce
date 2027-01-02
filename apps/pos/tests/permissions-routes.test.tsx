// The wiring of #687: each route hands its screen the cashier's permissions of now, not those of the catalogue's start.
import type { ComponentType } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Catalogue from '../app/catalogue';
import Customers from '../app/customers';
import Orders from '../app/orders';
import Products from '../app/products';
import GeneralSettings from '../app/settings/general';
import type { CustomersScreen } from '../components/customers-screen';
import type { OrdersScreen } from '../components/orders-screen';
import type { SaleScreenProps } from '../components/sale-screen';
import type { GeneralSettings as GeneralSettingsPage } from '../components/settings/general-settings';
import { CREATE_CUSTOMERS_DENIED, EDIT_CUSTOMERS_DENIED, type CashierCapabilities } from '../lib/auth/capabilities';
import type { useStockEdit } from '../lib/products/use-stock-edit';
import { StoreSettingsProvider } from '../lib/sale/store-settings-context';

type Props<Screen extends (props: never) => unknown> = Parameters<Screen>[0];
interface Seen {
  till?: SaleScreenProps;
  customers?: Props<typeof CustomersScreen>;
  orders?: Props<typeof OrdersScreen>;
  stock?: Parameters<typeof useStockEdit>;
  general?: Props<typeof GeneralSettingsPage>;
}

const START: CashierCapabilities = { known: true, registry: true, granted: [] };
const NOW: CashierCapabilities = { known: true, registry: true, granted: [
  'edit_users', 'create_customers', 'reopen_woocommerce_pos_sales', 'edit_woocommerce_pos_order_status', 'view_others_woocommerce_pos_sales',
] };

const mocks = vi.hoisted(() => ({
  seen: {} as Seen,
  // The context's permissions of now; the catalogue keeps those of the start.
  cashier: undefined as CashierCapabilities | undefined,
  catalogue: {
    connector: { id: 'woocommerce', orderEdit: {}, auth: { getHeaders: () => ({}) } },
    cashier: undefined as CashierCapabilities | undefined,
    store: { id: 1, name: 'Store', currency: 'USD', locale: 'en-US' },
    coupons: {}, db: { products: {} }, missing: { parkedCarts: false, receiptEmails: false, settings: [] }, parkedCameBack: 0, parkedCarts: {}, receiptEmails: {}, replication: {},
  },
}));

vi.mock('expo-router', () => {
  const router = { push: vi.fn(), replace: vi.fn(), canGoBack: () => false, back: vi.fn() };
  return { Redirect: () => null, useRouter: () => router, usePathname: () => '/catalogue' };
});
vi.mock('../lib/auth/session-context', () => {
  // The app keeps one session object between renders.
  const value = {
    ready: true, cashiers: [],
    session: {
      site: { name: 'Store', home: 'https://shop.example', wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2' },
      tokens: { accessToken: 'access', user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
    },
  };
  return { useSession: () => value };
});
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, products: [], status: 'ready', ...(mocks.cashier && { cashier: mocks.cashier }) }),
}));
vi.mock('../lib/auth/request-context', () => {
  const context = () => ({ headers: {} });
  return { useRequestContext: () => context };
});
vi.mock('../lib/sale/use-till-store-settings', () => {
  const store = { state: 'ready', settings: {} };
  return { useTillStoreSettings: () => store };
});
vi.mock('../lib/customers/customer-source', () => ({ customerSource: () => null }));
vi.mock('../lib/customers/default-customer', () => {
  const setting = [{ customerId: 0, isCashier: false }, vi.fn()];
  return { useDefaultCustomerSetting: () => setting, useDefaultCustomer: () => undefined };
});
vi.mock('../lib/orders/order-history', () => ({ orderHistorySource: () => null }));
vi.mock('../lib/receipts/receipt-mailer', () => ({ receiptMailer: () => null }));
vi.mock('../lib/products/use-stock-edit', () => ({
  useStockEdit: (...args: Seen['stock'] & {}) => { mocks.seen.stock = args; return { edit: null }; },
}));
vi.mock('../components/session-hold-banner', () => ({ SessionHoldBanner: () => null }));
vi.mock('../components/sale-screen', () => ({ SaleScreen: (props: Seen['till']) => { mocks.seen.till = props; return null; } }));
vi.mock('../components/customers-screen', () => ({ CustomersScreen: (props: Seen['customers']) => { mocks.seen.customers = props; return null; } }));
vi.mock('../components/orders-screen', () => ({ OrdersScreen: (props: Seen['orders']) => { mocks.seen.orders = props; return null; } }));
vi.mock('../components/products-screen', () => ({ ProductsScreen: () => null }));
vi.mock('../components/settings/general-settings', () => ({ GeneralSettings: (props: Seen['general']) => { mocks.seen.general = props; return null; } }));

beforeEach(() => { mocks.seen = {}; mocks.cashier = undefined; mocks.catalogue.cashier = START; });
afterEach(cleanup);

// What the screen got: without permissions of now in the context, then with them.
test.each<[string, ComponentType, (seen: Seen) => unknown[], unknown[], unknown[]]>([
  ['R1: the till', Catalogue, ({ till }) => [till!.cashier], [START], [NOW]],
  ['R2: Customers', Customers, ({ customers }) => [customers!.canEditCustomers, customers!.editBlockedReason, customers!.createBlockedReason],
    [false, EDIT_CUSTOMERS_DENIED, CREATE_CUSTOMERS_DENIED], [true, undefined, undefined]],
  ['R3: Orders', Orders, ({ orders }) => [orders!.orderEdit !== undefined, orders!.orderEdit?.canEditOrderStatus, orders!.canViewOthersSales],
    [false, undefined, false], [true, true, true]],
  ['R4: Products', Products, ({ stock }) => [stock![0] === mocks.catalogue as unknown, stock![2]], [true, undefined], [true, NOW]],
  ['R5: General settings', GeneralSettings, ({ general }) => [general!.defaultCustomer!.createBlockedReason], [CREATE_CUSTOMERS_DENIED], [undefined]],
])('%s follows the permissions of now while it is open', (_, Route, got, atStart, after) => {
  const { rerender } = render(<Route />, { wrapper: StoreSettingsProvider });
  expect(got(mocks.seen)).toEqual(atStart);
  mocks.cashier = NOW;
  rerender(<Route />);
  expect(got(mocks.seen)).toEqual(after);
});
