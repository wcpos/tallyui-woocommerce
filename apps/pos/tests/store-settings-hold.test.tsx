// #728: the store refuses only the tax settings. The session is held, and a new token asks for them again by itself.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { StoreSettingsGate } from '../components/store-settings-gate';
import { saveSession } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { StoreSettingsProvider, useTillStoreSettingsState } from '../lib/sale/store-settings-context';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';

vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => ({ enabled: false }) }));

const REFUSED = 'The store did not accept this sign-in. Log in again to load the tax settings.';
const FAILED = "Could not load the store's tax settings.";
const RENEWAL_MS = 5 * 60 * 1000;
let asked: { path: string; auth: string | undefined }[];
let heldSeen: boolean[];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const key of ['localStorage', 'sessionStorage']) vi.stubGlobal(key, memoryStorage());
  asked = [];
  heldSeen = [];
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

/** A store that answers everything but the tax classes, which `classes` answers. The first renewal fails, the next gives t2. */
function storeAnswers(classes: (auth: string | undefined) => Response | Promise<Response>) {
  let renewals = 0;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/auth/refresh')) {
      if (renewals++ === 0) throw new TypeError('Failed to fetch');
      return Response.json({ access_token: 't2', expires_in: 86400 });
    }
    const auth = new Headers(init?.headers).get('Authorization') ?? undefined;
    asked.push({ path: pathname.replace('/wp-json/wcpos/v2', ''), auth });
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
  const { held } = useSession();
  heldSeen.push(held);
  return <>
    <span data-testid="held">{String(held)}</span>
    <StoreSettingsGate store={useTillStoreSettingsState()}>{() => <span data-testid="sale" />}</StoreSettingsGate>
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
