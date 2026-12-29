import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import HealthLogs from '../app/health/logs';
import { loadLogsLastViewed } from '../lib/logs/unread-errors';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => ({ catalogue: null as any, outbox: { enabled: false } as any, sync: undefined as any }));
vi.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => <span data-testid="redirect" data-href={href} />,
}));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, session: { site: { home: 'https://shop.test', name: 'Shop' } } }),
}));
vi.mock('../lib/catalogue/catalogue-context', () => ({ useCatalogue: () => ({ catalogue: mocks.catalogue, error: 'x' }) }));
vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => mocks.outbox }));
vi.mock('../components/logs-screen', () => ({ LogsScreen: ({ sync }: { sync: unknown }) => { mocks.sync = sync; return null; } }));

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  Object.assign(mocks, { catalogue: null, outbox: { enabled: false }, sync: undefined });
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
