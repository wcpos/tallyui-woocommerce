import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { loadCashiers, saveCashiers, saveSession, SessionExpiredError } from '../lib/auth/session';
import type { Session } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { CatalogueProvider, useCatalogue } from '../lib/catalogue/catalogue-context';
import { StoreAccessDeniedError } from '../lib/catalogue/store-info';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => ({ startCatalogue: vi.fn() }));
vi.mock('../lib/catalogue/start-catalogue', () => ({ startCatalogue: mocks.startCatalogue }));
vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => ({ enabled: false }) }));

let session: Session;
let sessionApi: ReturnType<typeof useSession>;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession(session = {
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: {
      accessToken: 'access', refreshToken: 'refresh', expiresAt: Math.floor(Date.now() / 1000) + 86400,
      user: { id: 2, uuid: '12345678-1234-1234-1234-123456789abc', displayName: 'Cashier' },
    },
  });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected fetch'); }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mocks.startCatalogue.mockReset();
  vi.unstubAllGlobals();
});

/** Seeds an expired access token and answers its refresh with 'fresh' when the returned function is called. */
function seedExpiredSession(): () => Promise<void> {
  saveSession({ ...session, tokens: { ...session.tokens, expiresAt: Math.floor(Date.now() / 1000) - 60 } });
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('/auth/refresh')
    ? new Promise<Response>(done => { answer = done; }) : Promise.reject(new Error('unexpected fetch'))));
  return () => act(async () => { answer(Response.json({ access_token: 'fresh', expires_in: 86400 })); });
}

function Probe() {
  sessionApi = useSession();
  const { held } = sessionApi;
  const { error } = useCatalogue();
  return <>
    <span data-testid="held">{String(held)}</span>
    <span data-testid="error">{error ?? ''}</span>
  </>;
}

function renderTill() {
  return render(
    <SessionProvider>
      <CatalogueProvider>
        <Probe />
        <SessionHoldBanner />
      </CatalogueProvider>
    </SessionProvider>,
  );
}

test('a start the store refuses holds the session and offers Log in', async () => {
  mocks.startCatalogue.mockRejectedValue(new SessionExpiredError());
  renderTill();
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  expect(screen.getByTestId('session-hold-banner-title').textContent).toBe('Session expired');
  expect(screen.getByTestId('error').textContent)
    .toBe('The store did not accept this sign-in. Log in again to load the catalogue.');
  expect(fetch).not.toHaveBeenCalled();
});

test('the 5-minute refresh keeps a hold the store set at start', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mocks.startCatalogue.mockRejectedValue(new SessionExpiredError());
  renderTill();
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000); });
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-banner-title').textContent).toBe('Session expired');
});

test('a start with the old token, refused after the refresh won, does not hold the fresh session', async () => {
  const resolveRefresh = seedExpiredSession();
  let refuseOld: (() => void) | undefined;
  mocks.startCatalogue.mockImplementation((started: Session) => new Promise((_resolve, reject) => {
    if (started.tokens.accessToken === 'access') refuseOld = () => reject(new SessionExpiredError());
  }));
  renderTill();
  await resolveRefresh();
  await waitFor(() => expect(sessionApi.session?.tokens.accessToken).toBe('fresh'));
  await act(async () => { refuseOld?.(); });
  await waitFor(() => expect(mocks.startCatalogue).toHaveBeenCalled());
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(screen.queryByTestId('session-hold-banner')).toBeNull();
  expect(mocks.startCatalogue.mock.calls.map(([started]) => started.tokens.accessToken)).toEqual(['fresh']);
});

test('a hold for a token the session has moved past is ignored', async () => {
  const resolveRefresh = seedExpiredSession();
  mocks.startCatalogue.mockReturnValue(new Promise(() => {}));
  renderTill();
  await resolveRefresh();
  await waitFor(() => expect(sessionApi.session?.tokens.accessToken).toBe('fresh'));
  act(() => { sessionApi.hold('access'); });
  expect(screen.getByTestId('held').textContent).toBe('false');
  act(() => { sessionApi.hold('fresh'); });
  expect(screen.getByTestId('held').textContent).toBe('true');
});

test('a user without POS access is told so and not held', async () => {
  mocks.startCatalogue.mockRejectedValue(new StoreAccessDeniedError());
  renderTill();
  await waitFor(() => expect(screen.getByTestId('error').textContent).toBe(
    'This user cannot use the POS on this store. Ask a store manager for POS access, or sign out and sign in as another user.'));
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(screen.queryByTestId('session-hold-banner')).toBeNull();
});

test('any other start failure keeps the session live and shows its message', async () => {
  mocks.startCatalogue.mockRejectedValue(new Error('stores request failed: 500'));
  renderTill();
  await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('stores request failed: 500'));
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(screen.queryByTestId('session-hold-banner')).toBeNull();
});

const REFUSED = 'The store did not accept this sign-in. Log in again to load the catalogue.';
const startedWith = () => mocks.startCatalogue.mock.calls.map(([started]) => started.tokens.accessToken);

/** Seeds an expired access token. Each renewal takes the next answer: a new token, itself due at the next renewal, or null for a network error. */
function seedRenewals(...answers: (string | null)[]) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  saveSession(session = { ...session, tokens: { ...session.tokens, expiresAt: Math.floor(Date.now() / 1000) - 60 } });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const token = url.endsWith('/auth/refresh') ? answers.shift() : undefined;
    if (!token) throw new TypeError('Failed to fetch');
    return Response.json({ access_token: token, expires_in: 60 });
  }));
}
const nextRenewal = () => act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000); });

/** A start that is refused for the given tokens and stays running for any other. */
function refuseTokens(...tokens: string[]) {
  mocks.startCatalogue.mockImplementation((started: Session) => tokens.includes(started.tokens.accessToken)
    ? Promise.reject(new SessionExpiredError()) : new Promise(() => {}));
}

test('a refused start starts again by itself, once, when a later renewal gives a new token', async () => {
  seedRenewals(null, 'fresh');
  refuseTokens('access');
  renderTill();
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  expect(screen.getByTestId('error').textContent).toBe(REFUSED);
  await nextRenewal();
  await waitFor(() => expect(startedWith()).toEqual(['access', 'fresh']));
  await nextRenewal();
  expect(startedWith()).toEqual(['access', 'fresh']);
  expect(screen.getByTestId('error').textContent).toBe('');
  expect(screen.getByTestId('held').textContent).toBe('false');
});

test('a start refused after the new token came in starts again at once and holds nothing', async () => {
  seedRenewals(null, 'fresh');
  let refuse!: () => void;
  mocks.startCatalogue.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = () => reject(new SessionExpiredError()); }))
    .mockReturnValue(new Promise(() => {}));
  renderTill();
  await waitFor(() => expect(startedWith()).toEqual(['access']));
  await nextRenewal();
  expect(sessionApi.session?.tokens.accessToken).toBe('fresh');
  // The first start still runs: a second one beside it would open the same database twice.
  expect(startedWith()).toEqual(['access']);
  await act(async () => { refuse(); });
  expect(startedWith()).toEqual(['access', 'fresh']);
  expect(screen.getByTestId('error').textContent).toBe('');
  expect(screen.getByTestId('held').textContent).toBe('false');
});

test('a start refused at 50 percent does not start again on a new token', async () => {
  seedRenewals(null, 'fresh');
  mocks.startCatalogue.mockImplementation(async (_started: Session, { onProgress }: { onProgress(percent: number): void }) => {
    onProgress(50);
    throw new SessionExpiredError();
  });
  renderTill();
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  await nextRenewal();
  expect(sessionApi.session?.tokens.accessToken).toBe('fresh');
  expect(startedWith()).toEqual(['access']);
  expect(screen.getByTestId('error').textContent).toBe(REFUSED);
});

test('after a refused start each change of cashier gives exactly one start', async () => {
  const other: Session = { ...session, tokens: { ...session.tokens, accessToken: 'other', user: { id: 3, uuid: 'other-uuid', displayName: 'Other' } } };
  saveCashiers({ [session.site.home]: [other] });
  refuseTokens('access');
  renderTill();
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  await act(() => sessionApi.switchCashier('other-uuid'));
  expect(startedWith()).toEqual(['access', 'other']);
  // Back to the first cashier, who has another token by now: the old refusal must not add a start of its own.
  const [first] = loadCashiers()[session.site.home];
  saveCashiers({ [session.site.home]: [{ ...first, tokens: { ...first.tokens, accessToken: 'again' } }] });
  await act(() => sessionApi.switchCashier(session.tokens.user.uuid));
  expect(startedWith()).toEqual(['access', 'other', 'again']);
});

test('a new token that is refused too holds the session until there is another one', async () => {
  seedRenewals(null, 'fresh', null, 'fresher');
  refuseTokens('access', 'fresh');
  renderTill();
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  await nextRenewal();
  await waitFor(() => expect(startedWith()).toEqual(['access', 'fresh']));
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  await nextRenewal();
  expect(startedWith()).toEqual(['access', 'fresh']);
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('error').textContent).toBe(REFUSED);
  await nextRenewal();
  await waitFor(() => expect(startedWith()).toEqual(['access', 'fresh', 'fresher']));
  expect(screen.getByTestId('held').textContent).toBe('false');
});

/** A catalogue that started; the returned function sends a notice of its products download. */
async function startedTill() {
  const notice$ = new BehaviorSubject<{ code: string; fixedBy: 'till' | 'store' } | undefined>(undefined);
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: of([]) }) } }, cashier$: of(), notice$, productsReady$: of(false), productsDownloaded$: of(false),
    stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  });
  renderTill();
  await waitFor(() => expect(notice$.observed).toBe(true));
  return (code: string, fixedBy: 'till' | 'store') => act(() => notice$.next({ code, fixedBy }));
}

test('a 401 on the products download holds the session and offers Log in', async () => {
  const notify = await startedTill();
  expect(screen.getByTestId('held').textContent).toBe('false');
  notify('unauthorized', 'till');
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-login')).not.toBeNull();
});

test('a 401 on the products download holds a session whose token was renewed after the start', async () => {
  seedRenewals(null, 'fresh');
  const notify = await startedTill();
  await nextRenewal();
  expect([sessionApi.session?.tokens.accessToken, screen.getByTestId('held').textContent]).toEqual(['fresh', 'false']);
  notify('unauthorized', 'till');
  expect(screen.getByTestId('held').textContent).toBe('true');
});

test.each([['forbidden', 'store'], ['till_update_required', 'till']] as const)('the notice %s of the products download holds nothing', async (code, fixedBy) => {
  const notify = await startedTill();
  notify(code, fixedBy);
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(screen.queryByTestId('session-hold-banner')).toBeNull();
});
