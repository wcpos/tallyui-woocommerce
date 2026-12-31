// #1016: Refresh permissions on Store health > Database, and the line that says what came of it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BehaviorSubject } from 'rxjs';
import { afterEach, expect, test, vi } from 'vitest';
import { PermissionsPanel } from '../components/permissions-panel';
import type { PermissionsRead } from '../lib/auth/permissions-refresh';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';

afterEach(cleanup);

async function open(refresh: () => Promise<PermissionsRead | undefined>, reading = false, status: OnlineStatus = 'online-website-available') {
  const permissions = { reading$: new BehaviorSubject(reading), refresh };
  render(<OnlineStatusContext.Provider value={{ status }}><PermissionsPanel permissions={permissions} /></OnlineStatusContext.Provider>);
  await act(async () => {});
}
const button = () => screen.getByTestId('health-permissions-refresh');
const press = () => act(async () => { fireEvent.click(button()); });
const line = () => screen.getByTestId('health-permissions-result').textContent;

const KEPT = 'The last known permissions are kept.';
const OFF = 'Actions that need a permission stay off until they are read.';
test.each<[string, PermissionsRead | undefined]>([
  ['Permissions updated: 2 granted, 1 removed.', { kind: 'updated', granted: 2, removed: 1 }],
  ['Permissions are up to date.', { kind: 'unchanged' }],
  ['The session has expired. Sign in again to read permissions.', { kind: 'expired', kept: true }],
  ['The session has expired. Sign in again to read permissions.', { kind: 'expired', kept: false }],
  [`The store did not answer. ${KEPT}`, { kind: 'offline', kept: true }],
  [`The store did not answer. ${OFF}`, { kind: 'offline', kept: false }],
  [`The store refused to give this cashier's permissions. ${KEPT}`, { kind: 'refused', kept: true }],
  [`The store refused to give this cashier's permissions. ${OFF}`, { kind: 'refused', kept: false }],
  [`Could not read permissions. ${KEPT}`, { kind: 'failed', kept: true }],
  [`Could not read permissions. ${OFF}`, { kind: 'failed', kept: false }],
  ['', undefined],
])('P-1: "%s" for %o', async (text, result) => {
  await open(async () => result);
  expect(line()).toBe('');
  expect(screen.getByTestId('health-permissions-result').getAttribute('aria-live')).toBe('polite');
  await press();
  expect(line()).toBe(text);
});

test('P-2: a press empties the line until its answer comes', async () => {
  let end!: (read: PermissionsRead) => void;
  const refresh = vi.fn<() => Promise<PermissionsRead | undefined>>()
    .mockResolvedValueOnce({ kind: 'unchanged' }).mockReturnValueOnce(new Promise(resolve => { end = resolve; }));
  await open(refresh);
  await press();
  expect(line()).toBe('Permissions are up to date.');
  await press();
  expect(line()).toBe('');
  await act(async () => { end({ kind: 'updated', granted: 0, removed: 3 }); });
  expect(line()).toBe('Permissions updated: 0 granted, 3 removed.');
});

test.each<[string, boolean, OnlineStatus, number]>([
  ['off while a read runs', true, 'online-website-available', 0],
  ['off when offline', false, 'offline', 0],
  ['off when the store cannot be reached', false, 'online-website-unavailable', 0],
  ['on otherwise', false, 'online-website-available', 1],
])('P-3: the button is %s', async (_, reading, status, reads) => {
  const refresh = vi.fn(async () => undefined);
  await open(refresh, reading, status);
  expect(button().getAttribute('aria-disabled')).toBe(reads ? null : 'true');
  await press();
  expect(refresh).toHaveBeenCalledTimes(reads);
});
