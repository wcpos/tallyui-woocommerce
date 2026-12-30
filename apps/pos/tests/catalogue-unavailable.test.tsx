import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConnectorUnauthorizedError } from '@tallyui/core';
import { of } from 'rxjs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { CASHIERS_KEY, saveSession, SESSION_KEY, SessionExpiredError } from '../lib/auth/session';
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

const TOO_LATE = 'The store did not answer in 30 seconds.';
const retryButton = () => screen.queryByTestId('catalogue-error-retry');

/** The till's notice over the real provider; returns the provider's current `retry`. */
function drawStart() {
  let retry: (() => void) | undefined;
  function Notice() {
    const value = useCatalogue();
    retry = value.retry;
    const { held } = useSession();
    return <><CatalogueUnavailable message={value.error ?? value.status} /><span data-testid="held">{String(held)}</span></>;
  }
  render(<SessionProvider><CatalogueProvider><Notice /></CatalogueProvider></SessionProvider>);
  return () => retry;
}

test('R1: a start that failed before the database offers Try again, which starts from the beginning', async () => {
  mocks.startCatalogue.mockReset().mockRejectedValueOnce(new Error(TOO_LATE)).mockReturnValue(new Promise(() => {}));
  const retry = drawStart();
  await screen.findByText(TOO_LATE);
  expect(bar()).toBeNull();
  await act(async () => { fireEvent.click(retryButton()!); });
  expect(bar()!.getAttribute('aria-valuenow')).toBe('5');
  expect(screen.queryByText(TOO_LATE)).toBeNull();
  expect(retryButton()).toBeNull();
  expect(retry()).toBeUndefined();
  expect(mocks.startCatalogue).toHaveBeenCalledTimes(2);
});

test.each([[25, true], [50, false]])('R2: a start that fails after %i percent offers Try again: %s', async (percent, offered) => {
  mocks.startCatalogue.mockReset().mockImplementation(async (_session, { onProgress }) => {
    onProgress(percent);
    throw new Error(TOO_LATE);
  });
  drawStart();
  await screen.findByText(TOO_LATE);
  expect(retryButton() !== null).toBe(offered);
});

test.each([
  { from: 'the start', error: new SessionExpiredError() },
  { from: 'the connector', error: new ConnectorUnauthorizedError('WooCommerce status: HTTP 401', 401) },
])('R3: a sign-in refused to $from is held and offers no Try again', async ({ error }) => {
  mocks.startCatalogue.mockReset().mockRejectedValue(error);
  drawStart();
  await screen.findByText('The store did not accept this sign-in. Log in again to load the catalogue.');
  expect(retryButton()).toBeNull();
  expect(screen.getByTestId('held').textContent).toBe('true');
});

test('R3: a 403 to the connector shows its message and Try again, and holds nothing', async () => {
  mocks.startCatalogue.mockReset().mockRejectedValue(new ConnectorUnauthorizedError('WooCommerce status: HTTP 403', 403));
  drawStart();
  await screen.findByText('WooCommerce status: HTTP 403');
  expect(retryButton()).not.toBeNull();
  expect(screen.getByTestId('held').textContent).toBe('false');
});

test('R4: quick presses and a late one start exactly once', async () => {
  const starts: { stop: ReturnType<typeof vi.fn>; resolve: () => void }[] = [];
  const failed = new Error(TOO_LATE);
  mocks.startCatalogue.mockReset().mockRejectedValueOnce(failed).mockRejectedValueOnce(failed).mockImplementation(() => new Promise(resolve => {
    const stop = vi.fn(async () => {});
    starts.push({ stop, resolve: () => resolve({
      stop, db: { products: { find: () => ({ $: of([]) }) } }, cashier$: of(), notice$: of(undefined), productsReady$: of(true), productsDownloaded$: of(true),
    }) });
  }));
  const retry = drawStart();
  await screen.findByText(TOO_LATE);
  const oldest = retry()!;
  await act(async () => { fireEvent.click(retryButton()!); });
  await screen.findByText(TOO_LATE);
  expect(mocks.startCatalogue).toHaveBeenCalledTimes(2);
  const pressed = retry()!;
  await act(async () => { fireEvent.click(retryButton()!); fireEvent.click(retryButton()!); });
  // A press that comes after the button went does nothing: the start that is running cannot be cancelled.
  await act(async () => { pressed(); });
  await act(async () => { oldest(); });
  expect(starts).toHaveLength(1);
  await act(async () => { starts.forEach(({ resolve }) => resolve()); });
  await screen.findByText('ready');
  expect(starts[0].stop).not.toHaveBeenCalled();
});
