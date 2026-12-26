import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { CASHIERS_KEY, saveSession, SESSION_KEY } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { CatalogueContext, CatalogueProvider, useCatalogue } from '../lib/catalogue/catalogue-context';
import { StoreAccessDeniedError } from '../lib/catalogue/store-info';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => ({ startCatalogue: vi.fn() }));
vi.mock('../lib/catalogue/start-catalogue', () => ({ startCatalogue: mocks.startCatalogue }));

const message = new StoreAccessDeniedError().message;
let home: string;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: {
      accessToken: 'access', refreshToken: 'refresh', expiresAt: Math.floor(Date.now() / 1000) + 86400,
      user: { id: 2, uuid: '12345678-1234-1234-1234-123456789abc', displayName: 'Cashier' },
    },
  });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected fetch'); }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Probe({ withSignOut }: { withSignOut: boolean }) {
  const { session, signOut } = useSession();
  if (!session) return <span data-testid="signed-out" />;
  return <CatalogueUnavailable message={message} onSignOut={withSignOut ? signOut : undefined} />;
}

test('Sign out leaves the error screen and keeps the till data that is not the session', async () => {
  const kept = { 'tallywoo.device_id': 'device-1', 'tallywoo.held-cart.cashier-b': '{"lines":[]}' };
  Object.entries(kept).forEach(([key, value]) => localStorage.setItem(key, value));
  localStorage.setItem(CASHIERS_KEY, '{"x":[]}');
  render(<SessionProvider><Probe withSignOut /></SessionProvider>);
  await screen.findByText(message);
  await act(async () => { fireEvent.click(screen.getByTestId('catalogue-error-sign-out')); });
  expect(screen.getByTestId('signed-out')).not.toBeNull();
  expect(screen.queryByText(message)).toBeNull();
  expect(localStorage.getItem(SESSION_KEY)).toBeNull();
  Object.entries(kept).forEach(([key, value]) => expect(localStorage.getItem(key)).toBe(value));
  const roster = JSON.parse(localStorage.getItem(CASHIERS_KEY)!);
  expect(roster.x).toEqual([]);
  expect(roster[home]).toHaveLength(1);
  expect(roster[home][0].tokens.user.uuid).toBe('12345678-1234-1234-1234-123456789abc');
});

test('without onSignOut there is no Sign out button', async () => {
  render(<SessionProvider><Probe withSignOut={false} /></SessionProvider>);
  await screen.findByText(message);
  expect(screen.queryByTestId('catalogue-error-sign-out')).toBeNull();
});

const bar = () => screen.queryByTestId('catalogue-progress');

test('the progress bar shows above the message only while the till starts', () => {
  const draw = (state: { status: 'starting' | 'error'; progress?: number; error?: string }) => (
    <CatalogueContext.Provider value={{ catalogue: null, products: [], ...state }}><CatalogueUnavailable message={message} /></CatalogueContext.Provider>
  );
  const { rerender } = render(draw({ status: 'starting', progress: 50 }));
  expect(bar()!.getAttribute('aria-valuenow')).toBe('50');
  expect(bar()!.compareDocumentPosition(screen.getByText(message))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  rerender(draw({ status: 'error', progress: 50, error: message }));
  expect(bar()).toBeNull();
  expect(screen.getByText(message)).not.toBeNull();
});

test('the provider starts at 5, follows the steps, and ignores a start that was disposed', async () => {
  mocks.startCatalogue.mockReturnValue(new Promise(() => {}));
  function Value() { return <span data-testid="progress">{String(useCatalogue().progress)}</span>; }
  render(<SessionProvider><CatalogueProvider><Probe withSignOut /><Value /></CatalogueProvider></SessionProvider>);
  await vi.waitFor(() => expect(bar()?.getAttribute('aria-valuenow')).toBe('5'));
  const { onProgress } = mocks.startCatalogue.mock.calls[0][1];
  act(() => onProgress(75));
  expect(bar()!.getAttribute('aria-valuenow')).toBe('75');
  act(() => fireEvent.click(screen.getByTestId('catalogue-error-sign-out')));
  act(() => onProgress(90));
  expect(screen.getByTestId('progress').textContent).toBe('undefined');
});
