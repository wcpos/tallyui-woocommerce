// v2's root error screen (apps/main/components/root-error.tsx): Try again remounts the tree and keeps every byte;
// Reset app data and restart counts what never reached the server and asks before it schedules the reset.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { RootErrorBoundary } from '../components/root-error-screen';
import type { LocalDataCheck } from '../lib/local-data-check';
import { describeResetConfirm } from '../lib/local-data-reset';

// Every test injects its own check; the real one would open the device's databases.
vi.mock('../lib/local-data-check', () => ({ checkLocalData: vi.fn() }));

const thrown = { active: true };
function Thrower() {
  if (thrown.active) throw new Error('boom');
  return <span data-testid="app-content">Register</span>;
}

beforeEach(() => {
  // React reports every caught render error on console.error.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  thrown.active = true;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const unsentTwo: LocalDataCheck = { unsent: 2, localOnly: 0, unchecked: [] };
function setup({ check = async () => unsentTwo, ok = true }: { check?: () => Promise<LocalDataCheck>; ok?: boolean } = {}) {
  const actions = { check: vi.fn(check), schedule: vi.fn(() => ok), reload: vi.fn() };
  render(<RootErrorBoundary {...actions}><Thrower /></RootErrorBoundary>);
  return actions;
}
async function openConfirm() {
  fireEvent.click(screen.getByTestId('root-error-reset'));
  return screen.findByTestId('root-error-confirm');
}
const body = () => screen.getByTestId('root-error-confirm-body').textContent;

test('a crash shows the root screen', () => {
  setup();
  expect(screen.getByTestId('root-error-screen')).not.toBeNull();
  expect(screen.getByTestId('root-error-title').textContent).toBe('Something went wrong');
  expect(screen.getByTestId('root-error-line').textContent).toBe('Try again keeps everything on this device.');
  expect(screen.getByTestId('root-error-detail').textContent).toBe('Error: boom');
  expect(screen.getByTestId('root-error-retry').textContent).toBe('Try again');
  expect(screen.getByTestId('root-error-reset').textContent).toBe('Reset app data and restart');
  expect(screen.queryByTestId('root-error-reset-failed')).toBeNull();
  expect(screen.queryByTestId('app-content')).toBeNull();
});

test('Try again remounts the children and touches no data', async () => {
  const actions = setup();
  thrown.active = false;
  fireEvent.click(screen.getByTestId('root-error-retry'));
  expect((await screen.findByTestId('app-content')).textContent).toBe('Register');
  expect(screen.queryByTestId('root-error-screen')).toBeNull();
  expect(actions.check).not.toHaveBeenCalled();
  expect(actions.schedule).not.toHaveBeenCalled();
  expect(actions.reload).not.toHaveBeenCalled();
});

test('reset asks first, with the unsent count', async () => {
  const actions = setup();
  await openConfirm();
  expect(screen.getByText('Reset app data and restart?')).not.toBeNull();
  expect(body()).toBe(describeResetConfirm(unsentTwo));
  expect(body()).toContain('2 changes on this device have never reached your server');
  expect(screen.getByTestId('root-error-confirm-reset').textContent).toBe('Reset and restart');
  expect(screen.queryByTestId('root-error-screen')).toBeNull();
  expect(actions.check).toHaveBeenCalledTimes(1);
  expect(actions.schedule).not.toHaveBeenCalled();
  expect(actions.reload).not.toHaveBeenCalled();
});

test('the reset button is disabled while the check runs', async () => {
  let finish!: (check: LocalDataCheck) => void;
  const actions = setup({ check: () => new Promise<LocalDataCheck>(resolve => { finish = resolve; }) });
  fireEvent.click(screen.getByTestId('root-error-reset'));
  expect(screen.getByTestId('root-error-reset').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('root-error-reset'));
  expect(actions.check).toHaveBeenCalledTimes(1);
  await act(async () => { finish(unsentTwo); });
  expect(body()).toBe(describeResetConfirm(unsentTwo));
});

test('cancel returns to the crash screen without scheduling', async () => {
  const actions = setup();
  await openConfirm();
  fireEvent.click(screen.getByTestId('root-error-confirm-cancel'));
  expect(screen.getByTestId('root-error-screen')).not.toBeNull();
  expect(screen.queryByTestId('root-error-confirm')).toBeNull();
  expect(screen.getByTestId('root-error-reset').getAttribute('aria-disabled')).not.toBe('true');
  expect(actions.schedule).not.toHaveBeenCalled();
  expect(actions.reload).not.toHaveBeenCalled();
});

test('Reset and restart schedules, then reloads', async () => {
  const actions = setup();
  await openConfirm();
  fireEvent.click(screen.getByTestId('root-error-confirm-reset'));
  expect(actions.schedule).toHaveBeenCalledTimes(1);
  expect(actions.reload).toHaveBeenCalledTimes(1);
  expect(actions.schedule.mock.invocationCallOrder[0]).toBeLessThan(actions.reload.mock.invocationCallOrder[0]);
});

test('a failed schedule never reloads', async () => {
  const actions = setup({ ok: false });
  await openConfirm();
  fireEvent.click(screen.getByTestId('root-error-confirm-reset'));
  expect(actions.schedule).toHaveBeenCalledTimes(1);
  expect(actions.reload).not.toHaveBeenCalled();
  expect(screen.getByTestId('root-error-screen')).not.toBeNull();
  expect(screen.getByTestId('root-error-reset-failed').textContent)
    .toBe('Could not schedule the reset. Close the app completely, open it again, and retry.');
});

test('a check that throws warns it could not check', async () => {
  const actions = setup({ check: async () => { throw new Error('locked'); } });
  await openConfirm();
  expect(body()).toBe(describeResetConfirm({ unsent: 0, localOnly: 0, unchecked: ['this device'] }));
  expect(body()).not.toContain('Nothing is waiting');
  expect(actions.schedule).not.toHaveBeenCalled();
});

test('Try again is disabled while the check runs', async () => {
  let finish!: (check: LocalDataCheck) => void;
  setup({ check: () => new Promise<LocalDataCheck>(resolve => { finish = resolve; }) });
  fireEvent.click(screen.getByTestId('root-error-reset'));
  expect(screen.getByTestId('root-error-retry').getAttribute('aria-disabled')).toBe('true');
  await act(async () => { finish(unsentTwo); });
  fireEvent.click(screen.getByTestId('root-error-confirm-cancel'));
  expect(screen.getByTestId('root-error-retry').getAttribute('aria-disabled')).not.toBe('true');
});

// React remounts an error boundary's fallback after each captured error (react-dom 19 finishClassComponent), so no key is needed.
test('a re-crash after Try again starts on a clean screen', async () => {
  setup({ ok: false });
  await openConfirm();
  fireEvent.click(screen.getByTestId('root-error-confirm-reset'));
  expect(screen.getByTestId('root-error-reset-failed')).not.toBeNull();
  fireEvent.click(screen.getByTestId('root-error-retry'));
  expect(screen.getByTestId('root-error-screen')).not.toBeNull();
  expect(screen.queryByTestId('root-error-reset-failed')).toBeNull();
});
