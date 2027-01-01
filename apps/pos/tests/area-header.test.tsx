import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import { PortalHost } from '@tallyui/primitives';
import { AppRailNavigate, AppRailShown } from '../components/app-rail';
import { AreaHeader, AreaToolbar } from '../components/area-header';
import { CouponsScreen } from '../components/coupons-screen';
import { loadSession, saveCashiers, saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { StoreMoneyContext, type StoreMoney } from '../lib/money/store-money';
import type { useRegister } from '../lib/register/register-context';
import { OutboxProvider } from '../lib/sale/outbox-context';
import { setPaymentInFlight } from '../lib/sale/payment-in-flight';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { classesOf } from './classes-of';
import { memoryStorage } from './memory-storage';

// The avatar's sheet reads a register given here; without one, the real context with no provider over it.
let fakeRegister: ReturnType<typeof useRegister> | null = null;
vi.mock('../lib/register/register-context', async original => {
  const real = await original<typeof import('../lib/register/register-context')>();
  return { ...real, useRegister: () => fakeRegister ?? real.useRegister() };
});

const connector = createWooCommerceConnector();
let db: Awaited<ReturnType<typeof createTallyDatabase>>;

beforeEach(async () => {
  db = await createTallyDatabase({ connector, name: `area_header_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});

const payment = {};
afterEach(async () => {
  cleanup();
  setPaymentInFlight(payment, false);
  dismissToast();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fakeRegister = null;
  await db.close();
});

test('without the rail the header shows the title and a Back button that calls onBack', () => {
  const onBack = vi.fn();
  render(<AreaHeader title="Orders" backTestID="orders-back" onBack={onBack} />);
  expect(screen.getByRole('heading', { name: 'Orders' })).not.toBeNull();
  fireEvent.click(screen.getByTestId('orders-back'));
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('area-header-gap')).toBeNull();
});

test('beside the rail the header draws only a top gap, and nothing with gap={false}', () => {
  const view = render(<AppRailShown.Provider value={true}><AreaHeader title="Orders" backTestID="orders-back" onBack={vi.fn()} /></AppRailShown.Provider>);
  expect(screen.queryByText('Orders')).toBeNull();
  expect(screen.queryByTestId('orders-back')).toBeNull();
  expect(screen.getByTestId('area-header-gap')).not.toBeNull();
  view.rerender(<AppRailShown.Provider value={true}><AreaHeader title="Orders" backTestID="orders-back" onBack={vi.fn()} gap={false} /></AppRailShown.Provider>);
  expect(screen.queryByTestId('area-header-gap')).toBeNull();
  expect(screen.queryByText('Orders')).toBeNull();
  expect(view.container.textContent).toBe('');
});

test('the Coupons screen beside the rail has no title or Back but keeps its search; without the rail the menu is there', async () => {
  const view = render(<AppRailShown.Provider value={true}><CouponsScreen coupons={db.coupons} currency="USD" locale="en_US" onBack={vi.fn()} /></AppRailShown.Provider>);
  expect(await screen.findByTestId('search-coupons')).not.toBeNull();
  expect(screen.queryByTestId('coupons-back')).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Coupons' })).toBeNull();
  expect(screen.queryByText('Coupons')).toBeNull();
  expect(classesOf('coupons-bar')).toContain('pt-4');
  view.unmount();
  render(<CouponsScreen coupons={db.coupons} currency="USD" locale="en_US" onBack={vi.fn()} />);
  expect(await screen.findByTestId('coupons-menu')).not.toBeNull();
  expect(screen.queryByTestId('coupons-back')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Coupons' })).not.toBeNull();
});

/** The Orders area at a signed-in till with Sam saved beside Paul, with the avatar's sheet open. */
function openAreaSheet({ navigate = null, storeMoney }: { navigate?: ((to: string) => void) | null; storeMoney?: StoreMoney } = {}) {
  vi.stubGlobal('localStorage', memoryStorage());
  const home = `https://shop.example/${crypto.randomUUID()}`;
  const signedIn = (id: number, uuid: string, displayName: string) => ({
    site: { name: 'Shop', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id, uuid, displayName } },
  });
  saveSession(signedIn(2, 'cashier', 'Paul'));
  saveCashiers({ [home]: [signedIn(3, 'b', 'Sam')] });
  render(<SessionProvider>
    <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
      <StoreMoneyContext.Provider value={storeMoney}><AppRailNavigate.Provider value={navigate}>
        <AppRailShown.Provider value={true}><AreaToolbar area="orders" title="Orders" onBack={vi.fn()} /></AppRailShown.Provider><PortalHost />
      </AppRailNavigate.Provider></StoreMoneyContext.Provider>
    </OutboxProvider>
  </SessionProvider>);
  fireEvent.click(within(screen.getByTestId('orders-bar-avatar')).getByTestId('register-bar-avatar'));
}

test('134: outside the till the sheet names the register and sends the cashier to the cart to switch', () => {
  const switchRegister = vi.fn();
  const refreshRegisters = vi.fn();
  fakeRegister = { enabled: true, boundRegisterId: 'r2', registerName: 'Bar', registers: [{ id: 'r1', name: 'Front' }, { id: 'r2', name: 'Bar' }],
    switchRegister, refreshRegisters } as unknown as ReturnType<typeof useRegister>;
  openAreaSheet();
  expect(screen.getByTestId('user-sheet-row-register').textContent).toBe('RegisterBarSwitch registers from the cart.Switch');
  expect(screen.getByTestId('user-sheet-register-blocked').textContent).toBe('Switch registers from the cart.');
  const button = screen.getByTestId('user-sheet-register-switch');
  expect(button.getAttribute('aria-disabled') === 'true' || button.hasAttribute('disabled')).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByTestId('user-sheet-register-band')).toBeNull();
  expect(refreshRegisters).not.toHaveBeenCalled();
  expect(switchRegister).not.toHaveBeenCalled();
});

test('134: with no register provider over the area the sheet opens without the row', () => {
  openAreaSheet();
  expect(screen.getByTestId('user-sheet-row-store')).not.toBeNull();
  expect(screen.queryByTestId('user-sheet-row-register')).toBeNull();
});

const USD: StoreMoney = { currency: 'USD', format: { position: 'left', thousandSeparator: ',', decimalSeparator: '.' } };
const startCounting = vi.fn(async () => {});
/** Bar, open with 50.00 in the drawer. */
function barRegister(over: object = {}) {
  startCounting.mockReset();
  fakeRegister = { enabled: true, loading: false, blind: false, registerName: 'Bar', session: { status: 'open' }, expected: { cash: 5000 },
    actions: { startCounting }, ...over } as unknown as ReturnType<typeof useRegister>;
}
const isDisabled = (testID: string) => {
  const node = screen.getByTestId(testID);
  return node.getAttribute('aria-disabled') === 'true' || node.hasAttribute('disabled');
};
/** Presses, and waits out what the press started. */
const press = (testID: string) => act(async () => { fireEvent.click(screen.getByTestId(testID)); await new Promise(resolve => setTimeout(resolve, 0)); });
const signedInStill = () => loadSession()?.tokens.user.uuid === 'cashier' && screen.queryByTestId('orders-bar-avatar') !== null;

test.each([
  ['A-1: with the figure', {}, USD, 'Bar is still open at $50.00. Close it first?'],
  ['A-2: a blind cashier, without the figure', { blind: true, salesCount: 3 }, USD, 'Bar is still open. Close it first?'],
  ["A-3: before the store's money is known, without the figure", {}, undefined, 'Bar is still open. Close it first?'],
])('signing out from an area asks about the open register, %s', async (_name, over, storeMoney, title) => {
  barRegister(over);
  openAreaSheet({ storeMoney });
  await press('user-sheet-sign-out');
  expect(within(screen.getByTestId('sign-out-confirm')).getByText(title)).not.toBeNull();
  expect(signedInStill()).toBe(true);
});

test('A-4: Close register from an area goes to the till only once the count has started', async () => {
  const navigate = vi.fn();
  let started!: () => void;
  barRegister();
  startCounting.mockReturnValue(new Promise<void>(resolve => { started = resolve; }));
  openAreaSheet({ navigate });
  await press('user-sheet-sign-out');
  await press('sign-out-confirm-close-register');
  expect(startCounting).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => { started(); });
  expect(navigate.mock.calls).toEqual([['pos']]);
  expect(signedInStill()).toBe(true);
});

test('A-6: Close register from an area goes to the count that runs', async () => {
  const navigate = vi.fn();
  barRegister({ session: { status: 'counting' } });
  openAreaSheet({ navigate });
  await press('user-sheet-sign-out');
  await press('sign-out-confirm-close-register');
  expect(startCounting).not.toHaveBeenCalled();
  expect(navigate.mock.calls).toEqual([['pos']]);
  expect(signedInStill()).toBe(true);
});

test('A-5: a count that cannot start stays in the area and says so', async () => {
  const navigate = vi.fn();
  barRegister();
  startCounting.mockRejectedValue(new Error('no'));
  openAreaSheet({ navigate });
  await press('user-sheet-sign-out');
  await press('sign-out-confirm-close-register');
  expect(startCounting).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();
  expect(signedInStill()).toBe(true);
  expect(getToasts().map(({ title }) => title)).toEqual(['The count could not start']);
});

test('A-7: Sign out anyway signs out', async () => {
  barRegister();
  openAreaSheet();
  await press('user-sheet-sign-out');
  await press('sign-out-confirm-anyway');
  await waitFor(() => expect(loadSession()).toBeNull());
  expect(startCounting).not.toHaveBeenCalled();
});

test.each([['no session', { session: null }], ['sessions off', { enabled: false }], ['sessions off and a read under way', { enabled: false, loading: true }]])(
  'A-8 (guard, passes without the change): %s, Sign out signs out at once', async (_name, over) => {
    barRegister(over);
    openAreaSheet({ storeMoney: USD });
    expect(isDisabled('user-sheet-sign-out')).toBe(false);
    await press('user-sheet-sign-out');
    expect(screen.queryByTestId('sign-out-confirm')).toBeNull();
    await waitFor(() => expect(loadSession()).toBeNull());
  });

test("A-9: while the register's session is read Sign out asks, and Sign out anyway signs out", async () => {
  barRegister({ session: null, loading: true });
  openAreaSheet();
  expect(isDisabled('user-sheet-user-b')).toBe(false);
  await press('user-sheet-sign-out');
  expect(within(screen.getByTestId('sign-out-confirm')).getByText('The register may still be open. Sign out anyway?')).not.toBeNull();
  expect(signedInStill()).toBe(true);
  await press('sign-out-confirm-anyway');
  await waitFor(() => expect(loadSession()).toBeNull());
});

test('A-10: the hand-over from an area says the drawer stays open on the register', () => {
  barRegister();
  openAreaSheet();
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  expect(within(screen.getByTestId('switch-confirm')).getByText('The POS reloads as Sam. The drawer stays open on Bar.')).not.toBeNull();
});

test('A-11, A-12: a count holds the cashier rows of an area, and a payment at the till holds Sign out too', async () => {
  barRegister({ session: { status: 'counting' } });
  openAreaSheet();
  expect(isDisabled('user-sheet-user-b')).toBe(true);
  expect(screen.getByTestId('user-sheet-count-hold').textContent).toBe('Finish the count first');
  expect(screen.queryByTestId('user-sheet-hold')).toBeNull();
  expect(isDisabled('user-sheet-sign-out')).toBe(false);
  act(() => setPaymentInFlight(payment, true));
  expect(screen.getByTestId('user-sheet-hold').textContent).toBe('Finish the payment first');
  expect(isDisabled('user-sheet-sign-out')).toBe(true);
  expect(isDisabled('user-sheet-user-b')).toBe(true);
  expect(screen.queryByTestId('user-sheet-count-hold')).toBeNull();
  await press('user-sheet-sign-out');
  expect(screen.queryByTestId('sign-out-confirm')).toBeNull();
  act(() => setPaymentInFlight(payment, false));
  expect(screen.queryByTestId('user-sheet-hold')).toBeNull();
  expect(isDisabled('user-sheet-sign-out')).toBe(false);
});

test('A-12: a payment at the till with the register open holds the cashier row and Sign out of an area', () => {
  barRegister();
  setPaymentInFlight(payment, true);
  openAreaSheet();
  expect(screen.getByTestId('user-sheet-hold')).not.toBeNull();
  expect(isDisabled('user-sheet-sign-out')).toBe(true);
  expect(isDisabled('user-sheet-user-b')).toBe(true);
});
