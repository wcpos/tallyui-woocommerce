import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { Text } from '@tallyui/components';
import { PortalHost } from '@tallyui/primitives';
import { CashierSheet } from '../components/cashier-sheet';
import { RegisterBarShell, registerBarPill } from '../components/register-bar-shell';
import { getInitials } from '../lib/cashier/initials';
import { OnlineStatusContext } from '../lib/online/online-status';
import { useRegister } from '../lib/register/register-context';

// No provider by default: the shell reads a null register, as outside RegisterProvider.
vi.mock('../lib/register/register-context', () => ({ useRegister: vi.fn(() => null) }));

afterEach(() => { cleanup(); vi.mocked(useRegister).mockReturnValue(null as unknown as ReturnType<typeof useRegister>); });

const shell = (props: { onOpenMenu?: () => void } = {}) =>
  <RegisterBarShell storeName="Corner Café" avatar={<Text>Cashier: Paul</Text>} onOpenMenu={props.onOpenMenu ?? (() => {})} />;

test('shows the menu, the store as the place and the cashier entry, with no pill while the store answers', () => {
  render(shell());
  expect(screen.getByTestId('register-bar-place').textContent).toBe('Corner Café');
  expect(screen.getByRole('button', { name: 'Menu' }).getAttribute('data-testid')).toBe('pos-drawer-open-button');
  expect(screen.getByText('Cashier: Paul')).not.toBeNull();
  expect(screen.queryByTestId('register-bar-pill')).toBeNull();
});

test('bound to a named register, the place is still the store alone: one register, as v2 register-bar.helpers.ts', () => {
  vi.mocked(useRegister).mockReturnValue({ enabled: true, boundRegisterId: 'web', registerName: 'Front Counter', session: null, overdue: false, closing: false } as unknown as ReturnType<typeof useRegister>);
  render(shell());
  expect(screen.getByTestId('register-bar-place').textContent).toBe('Corner Café');
});

test.each(['offline', 'online-website-unavailable'] as const)('reads Offline in the pill for %s', status => {
  render(<OnlineStatusContext.Provider value={{ status }}>{shell()}</OnlineStatusContext.Provider>);
  expect(screen.getByTestId('register-bar-pill').textContent).toBe('Offline');
});

test('with sessions on the pill is the register\'s own state: the bar carries the window\'s one pill', () => {
  vi.mocked(useRegister).mockReturnValue({ enabled: true, boundRegisterId: 'web', session: null, overdue: false, closing: false } as unknown as ReturnType<typeof useRegister>);
  render(shell());
  expect(screen.getByTestId('register-bar-pill').textContent).toBe('Register closed');
});

test('the menu button opens the drawer', () => {
  const onOpenMenu = vi.fn();
  render(shell({ onOpenMenu }));
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  expect(onOpenMenu).toHaveBeenCalledOnce();
});

test('registerBarPill: sessions off reads Offline only when offline; sessions on follows the register pill', () => {
  const on = { enabled: true, boundRegisterId: 'web', session: null, overdue: false, closing: false };
  expect(registerBarPill(null, true)).toBeNull();
  expect(registerBarPill(null, false)).toBe('Offline');
  expect(registerBarPill({ ...on, enabled: false }, false)).toBe('Offline');
  expect(registerBarPill(on, true)).toBe('Register closed');
  expect(registerBarPill({ ...on, session: { status: 'counting' } }, true)).toBe('Counting');
  expect(registerBarPill({ ...on, session: { status: 'counting' } }, false)).toBe('Offline');
  expect(registerBarPill({ ...on, boundRegisterId: null }, false)).toBe('Choose a register');
});

test('registerBarPill: an unbound till asks for a register, reads Offline when the list cannot be read, and waits while it loads', () => {
  const unbound = { enabled: false, unbound: true, boundRegisterId: null, session: null, overdue: false, closing: false };
  expect(registerBarPill({ ...unbound, registerList: 'ready' }, true)).toBe('Choose a register');
  expect(registerBarPill({ ...unbound, registerList: 'unreachable' }, true)).toBe('Offline');
  expect(registerBarPill({ ...unbound, registerList: 'unreachable' }, false)).toBe('Offline');
  expect(registerBarPill({ ...unbound, registerList: 'loading' }, true)).toBeNull();
});

test('with two registers the place names the bound one, and an unbound till reads v2\'s Choose register', () => {
  const two = { registers: [{ id: 'a', name: 'Front Counter' }, { id: 'b', name: 'Back Counter' }], registerList: 'ready', session: null, overdue: false, closing: false };
  vi.mocked(useRegister).mockReturnValue({ ...two, enabled: true, boundRegisterId: 'a', registerName: 'Front Counter' } as unknown as ReturnType<typeof useRegister>);
  render(shell());
  expect(screen.getByTestId('register-bar-place').textContent).toBe('Corner Café · Front Counter');
  cleanup();
  vi.mocked(useRegister).mockReturnValue({ ...two, enabled: false, unbound: true, boundRegisterId: null, registerName: null } as unknown as ReturnType<typeof useRegister>);
  render(shell());
  expect(screen.getByTestId('register-bar-place').textContent).toBe('Corner Café');
  expect(screen.getByTestId('register-bar-pill').textContent).toBe('Choose register');
});

test('the bell opens the notifications sheet with its empty state, and Close shuts it', () => {
  render(<>{shell()}<PortalHost /></>);
  expect(screen.getByRole('button', { name: 'Notifications' }).getAttribute('data-testid')).toBe('register-bar-bell');
  expect(screen.queryByTestId('notifications-sheet')).toBeNull();
  fireEvent.click(screen.getByTestId('register-bar-bell'));
  const sheet = screen.getByTestId('notifications-sheet');
  expect(within(sheet).getByText('Notifications')).not.toBeNull();
  const empty = within(screen.getByTestId('notifications-empty'));
  expect(empty.getByTestId('no-data-message-title').textContent).toBe('No notifications');
  expect(empty.getByTestId('no-data-message-description').textContent).toBe('Plugin updates, license notices and announcements arrive here.');
  expect(empty.getByTestId('no-data-message-glyph').getAttribute('data-glyph')).toBe('notifications');
  fireEvent.click(screen.getByTestId('notifications-close'));
  expect(screen.queryByTestId('notifications-sheet')).toBeNull();
});

test('getInitials: first and last initials of a full name, the first two letters of one name, ? for none', () => {
  expect(getInitials('Bob Ross')).toBe('BR');
  expect(getInitials('Mary Jane Watson')).toBe('MW');
  expect(getInitials('paul')).toBe('PA');
  expect(getInitials('  ')).toBe('?');
  expect(getInitials(null)).toBe('?');
});

test('the cashier entry is an initials avatar named for the cashier, and opens the user sheet', () => {
  render(<><CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} onAddAnother={() => {}} onSignOut={() => {}} /><PortalHost /></>);
  const entry = screen.getByRole('button', { name: 'Bob Ross' });
  expect(entry.getAttribute('data-testid')).toBe('register-bar-avatar');
  expect(entry.textContent).toBe('BR');
  expect(screen.queryByText('Cashier: Bob Ross')).toBeNull();
  fireEvent.click(entry);
  expect(screen.queryByTestId('user-sheet')).not.toBeNull();
});
