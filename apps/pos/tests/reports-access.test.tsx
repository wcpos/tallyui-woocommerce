// #1008, PARITY row 7: the Reports route draws v2's sentence in place of the screen for a cashier without the reports right.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { PortalHost } from '@tallyui/primitives';
import Reports from '../app/reports';
import { AppFrame } from '../components/app-rail';
import { REPORTS_DENIED, type CashierCapabilities } from '../lib/auth/capabilities';

const RIGHT = 'view_woocommerce_pos_reports';
const HOLDS: CashierCapabilities = { known: true, granted: [RIGHT], registry: false, reports: true };
const LACKS: CashierCapabilities = { known: true, granted: ['create_customers'], registry: false, reports: true };
const UNREAD: CashierCapabilities = { known: false, reason: 'Could not read your permissions from the store.', registry: false, reports: true };

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), canGoBack: () => false, back: vi.fn() },
  // The context's permissions of now; the catalogue keeps those of the start.
  cashier: undefined as CashierCapabilities | undefined,
  catalogue: { store: { name: 'Store', currency: 'USD', locale: 'en-US' }, cashier: undefined as CashierCapabilities | undefined },
}));

vi.mock('expo-router', () => ({ Redirect: () => null, useRouter: () => mocks.router, usePathname: () => '/reports' }));
vi.mock('../lib/auth/session-context', () => {
  const value = {
    ready: true, cashiers: [],
    session: { site: { name: 'Store', home: 'https://shop.example' }, tokens: { user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } } },
  };
  return { useSession: () => value };
});
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, products: [], status: 'ready', ...(mocks.cashier && { cashier: mocks.cashier }) }),
}));
vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => ({ enabled: false }) }));
vi.mock('../components/session-hold-banner', () => ({ SessionHoldBanner: () => <span data-testid="hold-stub" /> }));
vi.mock('../components/reports-screen', () => ({ ReportsScreen: () => <span data-testid="reports-marker" /> }));

function windowOf(width: number, height: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
}
beforeEach(() => { mocks.cashier = undefined; onNavigate.mockClear(); windowOf(1280, 800); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const onNavigate = vi.fn();
const route = (wide = true) => <><AppFrame wide={wide} pathname="/reports" onNavigate={onNavigate}><Reports /></AppFrame><PortalHost /></>;
function open(cashier: CashierCapabilities, wide = true) {
  mocks.catalogue.cashier = cashier;
  return render(route(wide));
}
function expectDenied(reason: string) {
  expect(screen.getByTestId('reports-denied').textContent).toBe(reason);
  expect(screen.queryByTestId('reports-marker')).toBeNull();
  expect(screen.getByTestId('reports-bar')).not.toBeNull();
  expect(screen.getAllByTestId('hold-stub')).toHaveLength(1);
}
function expectReports() {
  expect(screen.getByTestId('reports-marker')).not.toBeNull();
  expect(screen.queryByTestId('reports-denied')).toBeNull();
}

test('A-1: without the right the bar and the sentence stand in place of Reports', () => {
  open(LACKS);
  expectDenied(REPORTS_DENIED);
});

test('A-2: a list that was not read keeps Reports closed and says why', () => {
  open(UNREAD);
  expectDenied('Could not read your permissions from the store. Reload the app to try again.');
});

test.each<[string, CashierCapabilities]>([
  ['the right is held', HOLDS],
  ['the plugin has no reports permission', { known: true, granted: ['create_customers'], registry: false }],
  ['the plugin is not known to have it and the list was not read', { known: false, reason: 'Unavailable', registry: true }],
])('A-3: Reports is open when %s', (_, cashier) => {
  open(cashier);
  expectReports();
});

test('A-4: the right taken away closes the open screen, and given back opens it', () => {
  const { rerender } = open(HOLDS);
  expectReports();
  mocks.cashier = LACKS;
  rerender(route());
  expectDenied(REPORTS_DENIED);
  mocks.cashier = HOLDS;
  rerender(route());
  expectReports();
});

// With no rail the toolbar has no Back: its Menu opens the drawer, which leads out.
test('A-5: on a phone the Menu of the denied page leads to another area', () => {
  windowOf(390, 844);
  open(LACKS, false);
  expectDenied(REPORTS_DENIED);
  expect(screen.queryByTestId('reports-back')).toBeNull();
  fireEvent.click(screen.getByTestId('reports-menu'));
  fireEvent.click(screen.getByTestId('drawer-item-orders'));
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith('reports', 'orders');
});

test('A-6: beside the rail the denied page has its title in the bar, gone when Reports opens', () => {
  const { rerender } = open(LACKS);
  expect(screen.getAllByTestId('reports-title')).toHaveLength(1);
  expect(within(screen.getByTestId('reports-bar')).getByTestId('reports-title').textContent).toBe('Reports');
  mocks.cashier = HOLDS;
  rerender(route());
  expectReports();
  expect(screen.queryByTestId('reports-title')).toBeNull();
});

test('A-7: on a phone the denied page has one title, the bar\'s own', () => {
  windowOf(390, 844);
  open(LACKS, false);
  expect(screen.queryByTestId('reports-title')).toBeNull();
  expect(screen.queryByTestId('reports-bar-slot-row')).toBeNull();
  expect(within(screen.getByTestId('reports-bar')).getAllByText('Reports')).toHaveLength(1);
});

test('N-8: on a wide window the rail stands beside the denied page, and its POS item leaves for the till', () => {
  onNavigate.mockClear();
  open(LACKS);
  expectDenied(REPORTS_DENIED);
  fireEvent.click(within(screen.getByTestId('drawer-panel-permanent')).getByTestId('drawer-item-pos'));
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith('reports', 'pos');
});
