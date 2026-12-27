import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UpgradeRequiredGate } from '../components/upgrade-required';
import { readPluginOutdated } from '../lib/auth/plugin-version';

const api = 'https://store.test/wp-json';
const retry = vi.fn();
const signOut = vi.fn();
let catalogue: { status: string; retry?: () => void };
let auth: { session: { site: { wpApiUrl: string }; tokens: { user: { id: number } } } | null; signOut: () => void };
let answers: ((old: boolean | undefined) => void)[];

vi.mock('../lib/catalogue/catalogue-context', () => ({ useCatalogue: () => catalogue }));
vi.mock('../lib/auth/session-context', () => ({ useSession: () => auth }));
vi.mock('../lib/auth/plugin-version', () => ({ readPluginOutdated: vi.fn() }));

beforeEach(() => {
  catalogue = { status: 'error', retry };
  auth = { session: { site: { wpApiUrl: api }, tokens: { user: { id: 1 } } }, signOut };
  answers = [];
  vi.mocked(readPluginOutdated).mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const answer = (old: boolean | undefined) => act(async () => { answers.shift()!(old); });
const gate = () => <UpgradeRequiredGate><span data-testid="product-grid" /></UpgradeRequiredGate>;
const button = () => screen.getByTestId('upgrade-required-check-again');
const docs = 'upgrade-required-docs-link-AUTH331';

function expectChildren() {
  expect(screen.getByTestId('product-grid')).not.toBeNull();
  expect(screen.queryByTestId('upgrade-required-screen')).toBeNull();
}

test('one read for a failed start, replacing the children only once the store confirms an old plugin', async () => {
  const { rerender } = render(gate());
  rerender(gate());
  expectChildren();
  await answer(true);
  rerender(gate());
  expect(readPluginOutdated).toHaveBeenCalledExactlyOnceWith(api);
  expect(screen.queryByTestId('product-grid')).toBeNull();
  expect(screen.getByTestId('upgrade-required-screen')).not.toBeNull();
  expect(screen.getByTestId('upgrade-required-title').textContent).toBe('Update the WCPOS plugin on your WordPress site.');
  expect(screen.getByTestId('upgrade-required-description').textContent).toBe(
    'The POS app on this device is newer than the plugin the store is running. In WordPress open Plugins, update WCPOS, then log in again.');
  expect(screen.getByTestId(docs).textContent).toContain('Learn more');
  expect(screen.getByTestId(docs).textContent).toContain('AUTH331');
  expect(button().textContent).toBe('Check again');
});

test.each([false, undefined])('a failed start keeps the children when the answer is %s', async old => {
  render(gate());
  await answer(old);
  expectChildren();
  expect(retry).not.toHaveBeenCalled();
});

test('no request while starting, syncing, ready or after a refusal without retry', () => {
  catalogue = { status: 'starting', retry };
  const { rerender } = render(gate());
  for (const state of [{ status: 'syncing', retry }, { status: 'ready', retry }, { status: 'error' }]) {
    catalogue = state;
    rerender(gate());
    expectChildren();
  }
  expect(readPluginOutdated).not.toHaveBeenCalled();
});

test('Check again disables the button and hides the link until a current plugin restarts the till once', async () => {
  render(gate());
  await answer(true);
  fireEvent.click(button());
  expect(button().textContent).toBe('Checking…');
  expect(button().getAttribute('aria-disabled')).toBe('true');
  expect(screen.queryByTestId(docs)).toBeNull();
  expect(readPluginOutdated).toHaveBeenCalledTimes(2);
  expect(retry).not.toHaveBeenCalled();
  await answer(false);
  expect(retry).toHaveBeenCalledTimes(1);
  expectChildren();
});

test.each([true, undefined])('Check again stays available and does not retry when the answer is %s', async old => {
  render(gate());
  await answer(true);
  fireEvent.click(button());
  await answer(old);
  expect(button().textContent).toBe('Check again');
  expect(button().getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.getByTestId(docs)).not.toBeNull();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(button());
  expect(readPluginOutdated).toHaveBeenCalledTimes(3);
});

test('a late answer for the first failure cannot cover the next start or its failure', async () => {
  const { rerender } = render(gate());
  catalogue = { status: 'starting' };
  rerender(gate());
  await answer(true);
  expectChildren();
  catalogue = { status: 'error', retry: vi.fn() };
  rerender(gate());
  expectChildren();
  await answer(false);
  expectChildren();
});

test('a late answer for the previous cashier cannot show the gate for the new cashier', async () => {
  const { rerender } = render(gate());
  expect(readPluginOutdated).toHaveBeenCalledExactlyOnceWith(api);
  auth = { session: { site: { wpApiUrl: api }, tokens: { user: { id: 2 } } }, signOut };
  catalogue = { status: 'error', retry: vi.fn() };
  rerender(gate());
  await answer(true);
  expectChildren();
});

test('a late Check again after signing out cannot retry the old start', async () => {
  const { rerender } = render(gate());
  await answer(true);
  fireEvent.click(button());
  auth = { session: null, signOut };
  rerender(gate());
  await answer(false);
  expect(retry).not.toHaveBeenCalled();
  expectChildren();
});

test('Log out calls signOut once', async () => {
  render(gate());
  await answer(true);
  fireEvent.click(screen.getByTestId('upgrade-required-logout'));
  expect(signOut).toHaveBeenCalledTimes(1);
});
