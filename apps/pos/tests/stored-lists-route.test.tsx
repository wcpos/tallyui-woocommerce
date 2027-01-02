import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import HealthStoredLists from '../app/health/stored-lists';
import { databaseName } from '../lib/catalogue/start-catalogue';

const session = { site: { name: 'Shop', home: 'https://shop.example' }, tokens: { user: { id: 7 } } };
const missing = (parkedCarts: boolean, receiptEmails: boolean) => ({ missing: { parkedCarts, receiptEmails, settings: ['printers'] } });
const mocks = vi.hoisted(() => ({ state: {} as Record<string, unknown>, screen: vi.fn() }));
vi.mock('../lib/auth/session-context', () => ({ useSession: () => ({ ready: mocks.state.ready ?? true, session: mocks.state.session }) }));
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.state.catalogue ?? null, error: mocks.state.error ?? null }) }));
vi.mock('expo-router', () => ({ Redirect: ({ href }: { href: string }) => `to ${href}` }));
vi.mock('../components/catalogue-unavailable', () => ({ CatalogueUnavailable: ({ message }: { message: string }) => `unavailable: ${message}` }));
vi.mock('../components/stored-lists-screen', () => ({ StoredListsScreen: (props: object) => { mocks.screen(props); return 'the page'; } }));
afterEach(() => { cleanup(); mocks.screen.mockClear(); });

test.each<[string, Record<string, unknown>, string]>([
  ['R-1: nothing to show goes to the till', { session, catalogue: missing(false, false) }, 'to /catalogue'],
  ['R-2: no session goes to the sign-in', { catalogue: missing(true, true) }, 'to /connect'],
  ['R-2: a session still being read draws nothing', { ready: false }, ''],
  ['R-3: no catalogue yet', { session }, 'unavailable: Connecting to Shop…'],
  ['R-3: a catalogue that failed', { session, error: 'No database' }, 'unavailable: No database'],
  ['R-4: missing parked sales', { session, catalogue: missing(true, false) }, 'the page'],
  ['R-4: missing emails', { session, catalogue: missing(false, true) }, 'the page'],
])('%s', (_what, state, drawn) => {
  mocks.state = state;
  expect(render(<HealthStoredLists />).container.textContent).toBe(drawn);
  expect(mocks.screen.mock.calls).toEqual(drawn === 'the page'
    ? [[{ catalogue: state.catalogue, databaseName: databaseName(session as never) }]] : []);
});
