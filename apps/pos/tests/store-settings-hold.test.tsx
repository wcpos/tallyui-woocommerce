// #728: the store refuses only the tax settings. The session is held, and a new token asks for them again by itself.
import { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { StoreSettingsGate } from '../components/store-settings-gate';
import { loadSession, saveCashiers, saveSession } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { StoreSettingsProvider, useTillStoreSettingsState } from '../lib/sale/store-settings-context';
import { useTillStoreSettings } from '../lib/sale/use-till-store-settings';
import stores from './fixtures/stores.json';
import taxedStores from './fixtures/taxes/stores.json';
import rates from './fixtures/taxes/taxes.json';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';

vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => ({ enabled: false }) }));

const REFUSED = 'The store did not accept this sign-in. Log in again to load the tax settings.';
const FAILED = "Could not load the store's tax settings.";
const RENEWAL_MS = 5 * 60 * 1000;
let asked: { path: string; auth: string | undefined }[];
let heldSeen: boolean[];
let sessionsSeen: ReturnType<typeof useSession>['session'][];
let statesSeen: ReturnType<typeof useTillStoreSettingsState>[];
let switchCashier: (uuid: string) => Promise<string | null>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const key of ['localStorage', 'sessionStorage']) vi.stubGlobal(key, memoryStorage());
  asked = [];
  heldSeen = [];
  sessionsSeen = [];
  statesSeen = [];
  const home = 'https://shop.example';
  saveSession({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 't1', refreshToken: 'refresh', expiresAt: Math.floor(Date.now() / 1000) - 60, user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Answer = Response | Promise<Response>;
/** A store that answers everything but the tax classes, which `classes` answers. The first renewal fails, the next gives
 *  `renewed`. `other` may answer another path first. */
function storeAnswers(classes: (auth: string | undefined) => Answer, { renewed = 't2', other }: {
  renewed?: string; other?: (path: string, auth: string | undefined) => Answer | undefined;
} = {}) {
  let renewals = 0;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/auth/refresh')) {
      if (renewals++ === 0) throw new TypeError('Failed to fetch');
      return Response.json({ access_token: renewed, expires_in: 86400 });
    }
    const auth = new Headers(init?.headers).get('Authorization') ?? undefined;
    const path = pathname.replace('/wp-json/wcpos/v2', '');
    asked.push({ path, auth });
    const answer = other?.(path, auth);
    if (answer) return answer;
    if (pathname.endsWith('/taxes/classes')) return classes(auth);
    if (pathname.endsWith('/stores')) return Response.json(stores);
    if (pathname.endsWith('/status')) return Response.json({ capabilities: ['order_payments_list'] });
    if (pathname.endsWith('/site')) return Response.json({ wcpos_version: '2.1.0' });
    throw new Error(`Unexpected request: ${pathname}`);
  }));
}
const askedFor = (path: string) => asked.filter(request => request.path === path).map(({ auth }) => auth);
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function Till() {
  const { held, ...session } = useSession();
  const store = useTillStoreSettingsState();
  heldSeen.push(held);
  sessionsSeen.push(session.session);
  statesSeen.push(store);
  switchCashier = session.switchCashier;
  return <>
    <span data-testid="held">{String(held)}</span>
    <StoreSettingsGate store={store}>{settings => <button data-testid="sale" onClick={store.state === 'ready' ? store.refresh : undefined}>
      {settings.taxRatesPpm.default / 10_000}</button>}</StoreSettingsGate>
  </>;
}
const renderTill = () => render(<SessionProvider><StoreSettingsProvider><Till /><SessionHoldBanner /></StoreSettingsProvider></SessionProvider>);

test('refused tax settings hold the session and offer Log in without Retry; a new token asks for them again', async () => {
  storeAnswers(auth => auth === 'Bearer t2' ? Response.json([]) : new Response(null, { status: 401 }));
  renderTill();
  await screen.findByText(REFUSED);
  await pass(1000);
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  expect(screen.queryByText('Retry')).toBeNull();
  // One attempt: the settings and the capabilities each read /stores once.
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1']);
  expect(askedFor('/stores')).toEqual(['Bearer t1', 'Bearer t1']);

  await pass(RENEWAL_MS);
  await screen.findByTestId('sale');
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t2']);
  expect(askedFor('/stores')).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t2', 'Bearer t2']);
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(screen.queryByTestId('session-hold-banner')).toBeNull();
});

test.each([403, 500])('tax settings that answer %i hold nothing and keep Retry', async status => {
  storeAnswers(() => new Response(null, { status }));
  renderTill();
  await screen.findByText(FAILED);
  await pass(1000);
  expect(screen.getByText('Retry')).toBeTruthy();
  expect(heldSeen).not.toContain(true);
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1']);
});

test('settings refused for a token the session has moved past are asked again with the new one', async () => {
  let refuse!: () => void;
  let reads = 0;
  storeAnswers(auth => {
    if (auth === 'Bearer t2') return Response.json([]);
    // The first read fails, so that Retry can start one just before the renewal, inside the request's 30 seconds.
    if (reads++ === 0) return new Response(null, { status: 500 });
    return new Promise(done => { refuse = () => done(new Response(null, { status: 401 })); });
  });
  renderTill();
  await screen.findByText(FAILED);
  await pass(RENEWAL_MS - 10_000);
  fireEvent.click(screen.getByText('Retry'));
  await waitFor(() => expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1']));
  await pass(11_000);
  expect(askedFor('/taxes/classes')).toHaveLength(2);
  await act(async () => { refuse(); });
  await screen.findByTestId('sale');
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t2']);
  expect(heldSeen).not.toContain(true);
});

/** An answer the test gives when it is ready to. */
function later() {
  let give!: (response: Response) => void;
  const answer = new Promise<Response>(done => { give = done; });
  return { answer, give };
}

test.each(['current', 'renewed', 'older'])('Sync 401: %s token', async when => {
  const refusal = later();
  storeAnswers(() => askedFor('/taxes/classes').length === 2 ? refusal.answer : Response.json([]), {
    other: (path, auth) => {
      if (path === '/stores') return Response.json(taxedStores);
      if (path === '/taxes') return Response.json([{ ...rates[0], rate: auth === 'Bearer t2' ? '20.0000' : '10.0000' }]);
    },
  });
  dismissToast();
  render(<SessionProvider><StoreSettingsProvider><Till /></StoreSettingsProvider></SessionProvider>);
  expect((await screen.findByTestId('sale')).textContent).toBe('10');
  await pass(RENEWAL_MS - 10_000);
  fireEvent.click(screen.getByTestId('sale'));
  await waitFor(() => expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1']));
  if (when === 'older') await pass(11_000);
  await act(async () => { refusal.give(new Response(null, { status: 401 })); });
  expect(getToasts()).toEqual([]);
  if (when !== 'older') expect(screen.getByTestId('sale').textContent).toBe('10');
  if (when === 'current') {
    expect(screen.getByTestId('held').textContent).toBe('true');
    return;
  }
  if (when === 'renewed') await pass(11_000);
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t2']);
  expect(screen.getByTestId('sale').textContent).toBe('20');
  expect(screen.getByTestId('held').textContent).toBe('false');
  if (when === 'older') expect(heldSeen).not.toContain(true);
});

test('a refusal of the other cashier, switched to and away from during one read, does not hold this one', async () => {
  const mine = loadSession()!;
  const tokens = { ...mine.tokens, expiresAt: Math.floor(Date.now() / 1000) + 86400 };
  saveSession({ ...mine, tokens });
  saveCashiers({ [mine.site.home]: [{ ...mine, tokens: { ...tokens, accessToken: 'other', user: { id: 3, uuid: 'other', displayName: 'Other' } } }] });
  // The capabilities ask /stores and then /status, each with the token of its moment; the settings keep their first one.
  const [firstStores, firstClasses, firstStatus] = [later(), later(), later()];
  let storesReads = 0;
  storeAnswers(() => askedFor('/taxes/classes').length === 1 ? firstClasses.answer : Response.json([]), {
    other: (path, auth) => {
      if (path === '/stores' && storesReads++ < 2) return firstStores.answer.then(response => response.clone());
      return path === '/status' && auth === 'Bearer other' ? firstStatus.answer : undefined;
    },
  });
  renderTill();
  await waitFor(() => expect(askedFor('/stores')).toEqual(['Bearer t1', 'Bearer t1']));
  await act(() => switchCashier('other'));
  await act(async () => { firstStores.give(Response.json(stores)); });
  await waitFor(() => expect(askedFor('/status')).toEqual(['Bearer other']));
  await waitFor(() => expect(askedFor('/taxes/classes')).toEqual(['Bearer t1']));
  await act(() => switchCashier('cashier'));
  expect(screen.queryByTestId('sale')).toBeNull();
  await act(async () => {
    firstStatus.give(new Response(null, { status: 401 }));
    await vi.advanceTimersByTimeAsync(10);
    // An answer that is no refusal, as this cashier and after the refusal: it says nothing about who was refused.
    firstClasses.give(Response.json([]));
    await vi.advanceTimersByTimeAsync(10);
  });
  await screen.findByTestId('sale');
  expect(askedFor('/status')).toEqual(['Bearer other', 'Bearer t1']);
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1']);
  expect(heldSeen).not.toContain(true);
});

test('a renewed token that is refused too holds the session and is asked with only once', async () => {
  storeAnswers(() => new Response(null, { status: 401 }));
  renderTill();
  await screen.findByText(REFUSED);
  await pass(RENEWAL_MS);
  await waitFor(() => expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t2']));
  await waitFor(() => expect(screen.getByTestId('held').textContent).toBe('true'));
  await pass(1000);
  const requests = asked.length;
  await pass(60_000);
  expect(asked).toHaveLength(requests);
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t2']);
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-login')).toBeTruthy();
});

test('a timed retry begun with the old token does not hold the renewed one when it is refused', async () => {
  const timed = later();
  let capabilitiesFail = false;
  storeAnswers(auth => {
    if (auth === 'Bearer t2') return Response.json([]);
    // Attempt 1 fails, so that Retry can start attempt 2 just before the renewal; attempt 3 is the timed retry.
    const attempt = askedFor('/taxes/classes').length;
    return attempt === 1 ? new Response(null, { status: 500 }) : attempt === 2 ? Response.json([]) : timed.answer;
  }, {
    // Only a failed /stores makes the library retry by itself, and only for the capabilities, which ask it first.
    other: path => {
      if (path !== '/stores' || !capabilitiesFail) return undefined;
      capabilitiesFail = false;
      return new Response(null, { status: 500 });
    },
  });
  renderTill();
  await screen.findByText(FAILED);
  await pass(RENEWAL_MS - 10_000);
  capabilitiesFail = true;
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText("Can't reach the store's settings yet. Retrying…");
  await pass(6000);
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t1']);
  await pass(6000);
  expect(askedFor('/taxes/classes')).toHaveLength(3);
  await act(async () => { timed.give(new Response(null, { status: 401 })); });
  await screen.findByTestId('sale');
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t1', 'Bearer t2']);
  expect(heldSeen).not.toContain(true);
});

test('a renewal that answers with the refused token again brings the banner back without asking again', async () => {
  storeAnswers(() => new Response(null, { status: 401 }), { renewed: 't1' });
  renderTill();
  await screen.findByText(REFUSED);
  await pass(1000);
  expect(screen.getByTestId('held').textContent).toBe('true');
  const before = heldSeen.length;
  await pass(RENEWAL_MS);
  // The renewal itself lifted the hold; the refusal that still stands put it back.
  expect(heldSeen.slice(before)).toContain(false);
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  expect(askedFor('/taxes/classes')).toEqual(['Bearer t1']);
});

test.each(['', 't1 '])('a stored token %j, which no request can carry, offers Log in and is not asked with again and again', async accessToken => {
  const stored = loadSession()!;
  saveSession({ ...stored, tokens: { ...stored.tokens, accessToken } });
  storeAnswers(() => new Response(null, { status: 401 }));
  renderTill();
  await screen.findByText(REFUSED);
  await pass(60_000);
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  // The connector sends nothing at all with an empty token.
  expect(askedFor('/taxes/classes')).toEqual(accessToken === '' ? [] : ['Bearer t1']);
});

test('an empty token, which the connector itself refuses, tells the session to hold', async () => {
  const stored = loadSession()!;
  const session = { ...stored, tokens: { ...stored.tokens, accessToken: '' } };
  const hold = vi.fn();
  storeAnswers(() => new Response(null, { status: 401 }));
  renderHook(() => useTillStoreSettings(session, hold));
  await waitFor(() => expect(hold).toHaveBeenCalledWith(''));
  expect(asked).toEqual([]);
});

test.each([
  { accessToken: '', asks: [] },
  // The settings' refusal of `Bearer t1` is what the later token is compared with.
  { accessToken: 't1 ', asks: ['Bearer t1'] },
])('a stored token "$accessToken", which no request can carry, gives way to a good renewed one, and the till opens by itself', async ({ accessToken, asks }) => {
  const stored = loadSession()!;
  saveSession({ ...stored, tokens: { ...stored.tokens, accessToken } });
  storeAnswers(auth => auth === 'Bearer t2' ? Response.json([]) : new Response(null, { status: 401 }));
  renderTill();
  await screen.findByText(REFUSED);
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  await pass(RENEWAL_MS);
  await screen.findByTestId('sale');
  await pass(1000);
  expect(askedFor('/taxes/classes')).toEqual([...asks, 'Bearer t2']);
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(screen.queryByTestId('session-hold-banner')).toBeNull();
  expect(loadSession()!.tokens.accessToken).toBe('t2');
});

test('a renewed token no request can carry is never asked with, and Log in stays', async () => {
  storeAnswers(() => new Response(null, { status: 401 }), { renewed: 't2 ' });
  renderTill();
  await screen.findByText(REFUSED);
  await pass(RENEWAL_MS);
  // Without this the test would pass with the unusable token stored: the settings hook holds that one too.
  expect(loadSession()!.tokens.accessToken).toBe('t1');
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  const requests = asked.length;
  await pass(60_000);
  expect(asked).toHaveLength(requests);
  expect(asked.filter(({ auth }) => auth?.includes('t2'))).toEqual([]);
  expect(screen.getByTestId('session-hold-login')).toBeTruthy();
});

test.each(['t1', 't1 '])('a renewal that brings a token no request can carry holds the session stored with %j and leaves its token', async accessToken => {
  const stored = loadSession()!;
  saveSession({ ...stored, tokens: { ...stored.tokens, accessToken } });
  // The settings are never refused, so only the renewal can hold.
  storeAnswers(() => Response.json([]), { renewed: 't2 ' });
  renderTill();
  await screen.findByTestId('sale');
  await pass(RENEWAL_MS);
  expect(screen.getByTestId('held').textContent).toBe('true');
  expect(screen.getByTestId('session-hold-login').textContent).toBe('Log in');
  expect(loadSession()!.tokens.accessToken).toBe(accessToken);
});

test.each([
  { answer: 'everything', classes: () => Response.json([]), shown: () => screen.findByTestId('sale'), held: 'false' },
  { answer: 'a refusal', classes: () => new Response(null, { status: 401 }), shown: () => screen.findByText(REFUSED), held: 'true' },
])('a parent that renders again hands out the same session and asks the store for nothing ($answer)', async ({ classes, shown, held }) => {
  let renderAgain!: () => void;
  let changeUnrelated!: () => void;
  const Unrelated = ({ count }: { count: number }) => <span data-testid="unrelated">{count}</span>;
  // The tree is made inside the parent, so each render of it makes new elements and renders the session provider again.
  function Parent() {
    const [, setRenders] = useState(0);
    const [unrelated, setUnrelated] = useState(0);
    renderAgain = () => setRenders(count => count + 1);
    changeUnrelated = () => setUnrelated(count => count + 1);
    return <>
      <SessionProvider><StoreSettingsProvider><Till /><SessionHoldBanner /></StoreSettingsProvider></SessionProvider>
      <Unrelated count={unrelated} />
    </>;
  }
  storeAnswers(classes);
  render(<Parent />);
  await shown();
  await pass(1000);
  expect(screen.getByTestId('held').textContent).toBe(held);
  const requests = asked.length;
  const renders = sessionsSeen.length;
  const session = sessionsSeen.at(-1);
  const state = statesSeen.at(-1);

  for (let i = 0; i < 5; i++) await act(async () => { renderAgain(); });
  await act(async () => { changeUnrelated(); });
  await pass(1000);
  expect(asked).toHaveLength(requests);
  const sessionsSince = sessionsSeen.slice(renders);
  expect(sessionsSince.length).toBeGreaterThan(0);
  // No loop: at most two renders for each of the six changes.
  expect(sessionsSince.length).toBeLessThanOrEqual(12);
  for (const seen of sessionsSince) expect(seen).toBe(session);
  for (const seen of statesSeen.slice(renders)) expect(seen).toBe(state);
});
