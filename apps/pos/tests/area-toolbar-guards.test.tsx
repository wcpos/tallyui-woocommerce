import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PortalHost } from '@tallyui/primitives';
import { AppRailShown } from '../components/app-rail';
import { AreaToolbar } from '../components/area-header';
import { TableCount, useCatalogueSync } from '../components/table-surface';
import type { Session } from '../lib/auth/session';
import { databaseName } from '../lib/catalogue/start-catalogue';
import { clearBeforeLeave, setBeforeLeave } from '../lib/sale/before-leave';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';

// The session and the catalogue are mocked here so the avatar's switch and the sync state can be driven directly.
const state = vi.hoisted(() => ({ switchCashier: vi.fn(), startAddCashier: vi.fn(), leaveAndSignOut: vi.fn(), signOut: vi.fn(), status: 'idle' as string }));
const ana = { site: { home: 'https://shop.example' }, tokens: { user: { id: 2, uuid: 'ana', displayName: 'Ana' } } } as Session;
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({
    session: { site: { name: 'Shop', home: 'https://shop.example' }, tokens: { user: { uuid: 'paul', displayName: 'Paul' } } },
    cashiers: [ana],
    switchCashier: state.switchCashier, startAddCashier: state.startAddCashier, removeCashier: vi.fn(),
    signOut: state.signOut, leaveAndSignOut: state.leaveAndSignOut,
  }),
}));
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: null, products: [], status: state.status }),
}));

const REFUSAL = 'Finish or cancel the payment first.';

beforeEach(() => { state.switchCashier.mockReset().mockResolvedValue(null); });
afterEach(() => { vi.useRealTimers(); cleanup(); dismissToast(); vi.unstubAllGlobals(); });

function openAvatar() {
  render(<AppRailShown.Provider value={true}><AreaToolbar area="orders" title="Orders" onBack={vi.fn()} /><PortalHost /></AppRailShown.Provider>);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
}
async function switchToAna() {
  openAvatar();
  fireEvent.click(await screen.findByTestId('user-sheet-user-ana'));
  await act(async () => { fireEvent.click(screen.getByTestId('switch-confirm-confirm')); });
}

test("A1: the area avatar shows the count from the other cashier's database", async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem('tallywoo.open_carts.v1', JSON.stringify({ [databaseName(ana)]: 3 }));
  openAvatar();
  expect((await screen.findByTestId('user-sheet-user-ana-open-carts')).textContent).toBe('3 open carts');
});

test("the till's refusal of the area avatar's switch is toasted", async () => {
  state.switchCashier.mockResolvedValue(REFUSAL);
  await switchToAna();
  await waitFor(() => expect(getToasts().map(t => t.title)).toEqual([REFUSAL]));
});

// The tender stays open under the area page: the session provider asks the till, and its refusal keeps the cashier.
test.each([
  ['S6: Sign out', 'user-sheet-sign-out', 'leaveAndSignOut'],
  ['Another account', 'user-sheet-another-account', 'startAddCashier'],
] as const)("%s on the area avatar toasts the till's refusal", async (_name, testID, asks) => {
  state[asks].mockReset().mockResolvedValue(REFUSAL);
  state.signOut.mockReset();
  openAvatar();
  await act(async () => { fireEvent.click(await screen.findByTestId(testID)); });
  await waitFor(() => expect(getToasts().map(t => t.title)).toEqual([REFUSAL]));
  expect(state[asks]).toHaveBeenCalledTimes(1);
  expect(state.signOut).not.toHaveBeenCalled();
});

test('two asks on the area avatar refused with the same text give one toast', async () => {
  state.leaveAndSignOut.mockReset().mockResolvedValue(REFUSAL);
  state.startAddCashier.mockReset().mockResolvedValue(REFUSAL);
  openAvatar();
  await act(async () => { fireEvent.click(await screen.findByTestId('user-sheet-sign-out')); });
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  await act(async () => { fireEvent.click(await screen.findByTestId('user-sheet-another-account')); });
  expect(state.leaveAndSignOut).toHaveBeenCalledTimes(1);
  expect(state.startAddCashier).toHaveBeenCalledTimes(1);
  expect(getToasts().map(t => t.title)).toEqual([REFUSAL]);
});

// switchCashier runs the before-leave handler itself, once the sign-in is renewed: a run here would park the sale too early.
test.each([
  ['works', null, []],
  ['fails', new Error('offline'), ['Could not switch cashier. Check the connection and try again.']],
])('the area avatar parks nothing itself when the switch %s', async (_name, failure, said) => {
  if (failure) state.switchCashier.mockRejectedValue(failure);
  state.leaveAndSignOut.mockReset();
  const handler = vi.fn(async () => null);
  setBeforeLeave(handler);
  try {
    await switchToAna();
    await waitFor(() => expect(getToasts().map(t => t.title)).toEqual(said));
    expect(state.switchCashier).toHaveBeenCalledExactlyOnceWith('ana');
    expect(handler).not.toHaveBeenCalled();
    expect(state.leaveAndSignOut).not.toHaveBeenCalled();
  } finally { clearBeforeLeave(handler); }
});

function SyncedCount() {
  const sync = useCatalogueSync('products');
  return <TableCount shown={1} total={1} active={sync.active} onSync={sync.sync} />;
}

test.each(['starting', 'syncing'])("the catalogue's %s status turns the footer's sync button", status => {
  state.status = status;
  render(<SyncedCount />);
  expect(screen.queryByTestId('data-table-sync-active')).not.toBeNull();
});

// v2 sync-button.tsx:39-53: the button is never disabled while it turns; a press then does nothing.
const syncDisabled = () => screen.getByTestId('data-table-sync').getAttribute('aria-disabled');

test('the turning sync button stays at full strength: not disabled while active', () => {
  render(<TableCount shown={1} total={1} active onSync={vi.fn()} />);
  expect(screen.queryByTestId('data-table-sync-active')).not.toBeNull();
  expect(syncDisabled()).not.toBe('true');
});

test('a press while the sync button turns does not sync again', () => {
  const onSync = vi.fn();
  render(<TableCount shown={1} total={1} active onSync={onSync} />);
  fireEvent.click(screen.getByTestId('data-table-sync'));
  expect(onSync).not.toHaveBeenCalled();
});

test('a press at rest syncs once', () => {
  const onSync = vi.fn();
  render(<TableCount shown={1} total={1} active={false} onSync={onSync} />);
  fireEvent.click(screen.getByTestId('data-table-sync'));
  expect(onSync).toHaveBeenCalledTimes(1);
});

// v2 sync-button.tsx:33-58: a hover over the sync button shows common.sync, "Sync", and a press after it syncs once.
test("hovering the sync button shows v2's Sync tooltip, and a press still syncs once", () => {
  const onSync = vi.fn();
  render(<><TableCount shown={1} total={1} active={false} onSync={onSync} /><PortalHost /></>);
  const button = screen.getByTestId('data-table-sync');
  expect(screen.queryByRole('tooltip')).toBeNull();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fireEvent.pointerEnter(button);
  act(() => { vi.advanceTimersByTime(699); });
  expect(screen.queryByRole('tooltip')).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.getByRole('tooltip').textContent).toBe('Sync');
  fireEvent.click(button);
  expect(onSync).toHaveBeenCalledTimes(1);
});

test('with nothing to sync the button stays disabled', () => {
  render(<TableCount shown={1} total={1} active={false} />);
  expect(syncDisabled()).toBe('true');
});

test.each(['idle', 'ready', 'error'])('a settled catalogue (%s) leaves the sync button still', status => {
  state.status = status;
  render(<SyncedCount />);
  expect(screen.getByTestId('data-table-sync')).not.toBeNull();
  expect(screen.queryByTestId('data-table-sync-active')).toBeNull();
});
