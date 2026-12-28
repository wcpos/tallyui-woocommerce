import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import { PortalHost } from '@tallyui/primitives';
import { AppRailShown } from '../components/app-rail';
import { AreaHeader, AreaToolbar } from '../components/area-header';
import { CouponsScreen } from '../components/coupons-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import type { useRegister } from '../lib/register/register-context';
import { OutboxProvider } from '../lib/sale/outbox-context';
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

afterEach(async () => {
  cleanup();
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

/** The Orders area at a signed-in till, with the avatar's sheet open. */
function openAreaSheet() {
  vi.stubGlobal('localStorage', memoryStorage());
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Shop', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  render(<SessionProvider>
    <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
      <AppRailShown.Provider value={true}><AreaToolbar area="orders" title="Orders" onBack={vi.fn()} /></AppRailShown.Provider><PortalHost />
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
