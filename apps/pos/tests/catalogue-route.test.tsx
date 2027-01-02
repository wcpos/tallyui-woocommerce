// The catalogue route's wiring of CatalogueUnavailable: Sign out only on a failed start, never while connecting.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Catalogue, { ErrorBoundary } from '../app/catalogue';
import { SessionExpiredError, type Session } from '../lib/auth/session';
import { databaseName } from '../lib/catalogue/start-catalogue';
import { saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { StoreSettingsProvider } from '../lib/sale/store-settings-context';
import { RouteErrorScreen } from '../components/route-error-screen';
import type { SaleScreenProps } from '../components/sale-screen';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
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
    cashiers: [] as Session[],
    till: {} as SaleScreenProps,
    leaveAndSignOut: vi.fn(async () => null),
    switchCashier: vi.fn(async (_uuid: string): Promise<string | null> => null),
    catalogueState: {} as { catalogue: object | null; error: string | undefined; productsLoaded?: boolean; productsDownloaded?: boolean },
    signOut: vi.fn(() => { calls.push('signOut'); }),
    router: {
      replace: vi.fn((href: string) => { calls.push(`replace:${href}`); }),
      push: vi.fn(),
      canGoBack: () => false,
      back: vi.fn(),
    },
  };
});

vi.mock('expo-router', () => ({
  useRouter: () => mocks.router,
  usePathname: () => '/catalogue',
  Redirect: () => <span data-testid="redirect" />,
}));

vi.mock('../lib/auth/session-context', () => {
  // The app keeps one session object between renders.
  const value = {
    session: mocks.session,
    ready: true,
    signOut: mocks.signOut,
    cashiers: mocks.cashiers,
    leaveAndSignOut: mocks.leaveAndSignOut,
    switchCashier: mocks.switchCashier,
    removeCashier: vi.fn(),
    startAddCashier: vi.fn(),
  };
  return { useSession: () => value };
});

vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ products: [], status: undefined, notice: undefined, ...mocks.catalogueState }),
}));

vi.mock('../lib/sale/use-till-store-settings', () => {
  const store = { state: 'ready', settings: {} };
  return { useTillStoreSettings: () => store };
});
vi.mock('../components/sale-screen', () => ({
  SaleScreen: (props: SaleScreenProps) => { mocks.till = props; return null; },
}));
vi.mock('../lib/auth/request-context', () => {
  const context = {};
  return { useRequestContext: () => context };
});
vi.mock('../lib/customers/customer-source', () => ({ customerSource: () => null }));
vi.mock('../lib/receipts/receipt-mailer', () => ({ receiptMailer: () => null }));

vi.mock('../components/session-hold-banner', () => ({
  SessionHoldBanner: () => null,
}));

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.signOut.mockClear();
  mocks.router.replace.mockClear();
});

afterEach(() => {
  cleanup();
  mocks.cashiers.length = 0;
  vi.unstubAllGlobals();
});

test('a failed start shows the error with Sign out, which signs out then goes to /connect', async () => {
  const message = 'This user cannot use the POS on this store. Ask the store owner for access.';
  mocks.catalogueState = { catalogue: null, error: message };
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect(screen.getByText(message)).not.toBeNull();
  const button = screen.getByTestId('catalogue-error-sign-out');
  await act(async () => { fireEvent.click(button); });
  expect(mocks.signOut).toHaveBeenCalledTimes(1);
  expect(mocks.router.replace).toHaveBeenCalledTimes(1);
  expect(mocks.router.replace).toHaveBeenCalledWith('/connect');
  expect(mocks.calls).toEqual(['signOut', 'replace:/connect']);
});

test('while connecting the notice shows with no Sign out button', () => {
  mocks.catalogueState = { catalogue: null, error: undefined };
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect(screen.getByText('Connecting to Store…')).not.toBeNull();
  expect(screen.queryByTestId('catalogue-error-sign-out')).toBeNull();
});

test("the till's Sign out parks first, and a switch to a cashier no longer in the list says so instead of throwing", async () => {
  mocks.catalogueState = { catalogue: {
    connector: {}, store: { name: 'Store', currency: 'USD', locale: 'en-US' }, coupons: {}, db: { products: {} }, missing: { parkedCarts: false, receiptEmails: false, settings: [] }, parkedCameBack: 0, replication: {},
  }, error: undefined };
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect(mocks.till.onSignOut).toBe(mocks.leaveAndSignOut);
  mocks.switchCashier.mockRejectedValueOnce(new Error('No such cashier'));
  expect(await mocks.till.onSwitchCashier!('gone')).toBe('Could not switch cashier. Check the connection and try again.');
  mocks.switchCashier.mockRejectedValueOnce(new SessionExpiredError());
  expect(await mocks.till.onSwitchCashier!('gone')).toBe("This cashier's sign-in has expired. Use Another account to sign them in again.");
});

test("the till gets the products' own signals", () => {
  mocks.catalogueState = { catalogue: {
    connector: {}, store: { name: 'Store', currency: 'USD', locale: 'en-US' }, coupons: {}, db: { products: {} }, missing: { parkedCarts: false, receiptEmails: false, settings: [] }, parkedCameBack: 0, replication: {},
  }, error: undefined, productsLoaded: true, productsDownloaded: false };
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect([mocks.till.productsLoaded, mocks.till.productsDownloaded]).toEqual([true, false]);
});

test("the till lists each cashier's open carts", () => {
  vi.stubGlobal('localStorage', memoryStorage());
  const first = mocks.session;
  const second = {
    site: first.site,
    tokens: { ...first.tokens, user: { id: 7, uuid: '12345678-1234-1234-1234-123456789def', displayName: 'Sam' } },
  };
  mocks.cashiers.push(first, second);
  saveOpenCartCount(databaseName(second), 2);
  mocks.catalogueState = { catalogue: {
    connector: {}, store: { name: 'Store', currency: 'USD', locale: 'en-US' }, coupons: {}, db: { products: {} }, missing: { parkedCarts: false, receiptEmails: false, settings: [] }, parkedCameBack: 0, replication: {},
  }, error: undefined };
  render(<Catalogue />, { wrapper: StoreSettingsProvider });
  expect(mocks.till.cashiers).toStrictEqual([
    { uuid: first.tokens.user.uuid, name: 'Cashier', openCarts: undefined },
    { uuid: second.tokens.user.uuid, name: 'Sam', openCarts: 2 },
  ]);
});

// v2 (pos)/_layout.tsx:8: the register route's own boundary is the error gate.
test('the register route exports the error gate as its ErrorBoundary', () => {
  expect(ErrorBoundary).toBe(RouteErrorScreen);
});

test('#1076: the till is told which lists this start runs without, and the notice stands above it', () => {
  vi.stubGlobal('localStorage', memoryStorage());
  const draw = (parkedCarts: boolean, receiptEmails: boolean) => {
    mocks.catalogueState = { catalogue: {
      connector: {}, store: { name: 'Store', currency: 'USD', locale: 'en-US' }, coupons: {}, db: { products: {} }, replication: {},
      missing: { parkedCarts, receiptEmails, settings: [] }, parkedCameBack: 0,
    }, error: undefined };
    render(<Catalogue />, { wrapper: StoreSettingsProvider });
    const drawn = [mocks.till.parkedCartsMissing, mocks.till.receiptEmailsMissing,
      !!screen.queryByTestId('missing-parked'), !!screen.queryByTestId('missing-emails')];
    cleanup();
    return drawn;
  };
  expect(draw(true, false)).toEqual([true, false, true, false]);
  expect(draw(false, true)).toEqual([false, true, false, true]);
  expect(draw(false, false)).toEqual([false, false, false, false]);
});
