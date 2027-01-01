import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import HealthLogs from '../app/health/logs';
import { loadLogsLastViewed } from '../lib/logs/unread-errors';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => ({ catalogue: null as any, outbox: { enabled: false } as any, sync: undefined as any,
  register: null as { blind: boolean } | null, hideDrawerFigures: undefined as unknown, orders: undefined as unknown }));
vi.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => <span data-testid="redirect" data-href={href} />,
}));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, session: { site: { home: 'https://shop.test', name: 'Shop' } } }),
}));
vi.mock('../lib/catalogue/catalogue-context', () => ({ useCatalogue: () => ({ catalogue: mocks.catalogue, error: 'x' }) }));
vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => mocks.outbox }));
vi.mock('../lib/register/register-context', () => ({ useRegister: () => mocks.register }));
vi.mock('../components/logs-screen', () => ({ LogsScreen: ({ sync, hideDrawerFigures, orders }: Record<string, unknown>) => {
  Object.assign(mocks, { sync, hideDrawerFigures, orders });
  return null;
} }));

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  Object.assign(mocks, { catalogue: null, outbox: { enabled: false }, sync: undefined, register: null, hideDrawerFigures: undefined, orders: undefined });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("opening the Logs page sets this site's last-viewed mark to now", () => {
  vi.spyOn(Date, 'now').mockReturnValue(7000);
  render(<HealthLogs />);
  expect(loadLogsLastViewed('https://shop.test')).toBe(7000);
});

test("the Logs page counts a sale that waits for the store's settings as stuck, except offline", () => {
  mocks.catalogue = { logs: {}, store: { name: 'Shop' } };
  mocks.outbox = { enabled: true, storeUnread: true, state: { pending: 1, sending: true } };
  const view = render(<HealthLogs />);
  expect(mocks.sync).toMatchObject({ stuck: 1, storeWaits: true });
  mocks.outbox = { ...mocks.outbox, offline: true };
  view.rerender(<HealthLogs />);
  expect(mocks.sync.stuck).toBe(0);
  expect(mocks.sync.storeWaits).toBeUndefined();
});

test('the Logs page hides the drawer figures only while the cashier counts blind', () => {
  mocks.catalogue = { logs: {}, store: { name: 'Shop' } };
  mocks.register = { blind: true };
  const view = render(<HealthLogs />);
  expect(mocks.hideDrawerFigures).toBe(true);
  mocks.register = { blind: false };
  view.rerender(<HealthLogs />);
  expect(mocks.hideDrawerFigures).toBe(false);
  mocks.register = null;
  mocks.hideDrawerFigures = undefined;
  view.rerender(<HealthLogs />);
  expect(mocks.hideDrawerFigures).toBe(false);
});

test("the Logs page names orders from the outbox's store, and from none while it opens or the outbox is off", () => {
  mocks.catalogue = { logs: {}, store: { name: 'Shop' } };
  const orders = {};
  const state = { pending: 0, sending: false };
  mocks.outbox = { enabled: true, orders, state };
  const view = render(<HealthLogs />);
  expect(mocks.orders).toBe(orders);
  mocks.outbox = { enabled: true, orders: null, state };
  view.rerender(<HealthLogs />);
  expect(mocks.orders).toBeNull();
  mocks.outbox = { enabled: false, orders };
  view.rerender(<HealthLogs />);
  expect(mocks.orders).toBeNull();
});
