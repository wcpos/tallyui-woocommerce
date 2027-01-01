import { createElement } from 'react';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CASHIERS_KEY, clearSession, loadSession, REFRESH_WINDOW_SECONDS, refreshSession, saveCashiers, saveSession, SESSION_KEY, SessionExpiredError, signInEnded, UnusableTokenError } from '../lib/auth/session';
import type { Session } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { memoryStorage } from './memory-storage';

const now = 1791239000;
const home = 'https://shop.example';
const session: Session = {
  site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
  tokens: {
    accessToken: 'old-access', refreshToken: 'refresh', expiresAt: now + 300,
    user: { id: 2, uuid: '12345678-1234-1234-1234-123456789abc', displayName: 'cashier' },
  },
};
const wrapper = ({ children }: { children: ReactNode }) => createElement(SessionProvider, { children });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('round trips and clears the session under its storage key', () => {
  const storage = memoryStorage();
  expect(loadSession(storage)).toBeNull();
  saveSession(session, storage);
  expect(loadSession(storage)).toEqual(session);
  expect(storage.getItem(SESSION_KEY)).toBe(JSON.stringify(session));
  clearSession(storage);
  expect(loadSession(storage)).toBeNull();
});

test('returns null for corrupt JSON', () => {
  const storage = memoryStorage();
  storage.setItem(SESSION_KEY, '{broken');
  expect(loadSession(storage)).toBeNull();
});

test.each<[string, unknown]>([
  ['an empty object', {}], ['an array', []], ['a string', 'text'], ['a number', 5],
  ['a session without its site', { ...session, site: undefined }],
  ['a session without tokens', { ...session, tokens: undefined }],
  ['a session without its user', { ...session, tokens: { ...session.tokens, user: undefined } }],
  ['a session whose site.home is a number', { ...session, site: { ...session.site, home: 5 } }],
  ['a session whose user is null', { ...session, tokens: { ...session.tokens, user: null } }],
  ['a session whose user is a string', { ...session, tokens: { ...session.tokens, user: 'Paul' } }],
  ['a session whose user is a number', { ...session, tokens: { ...session.tokens, user: 5 } }],
])('D-1: %s in storage is no session, and stays stored', (_name, value) => {
  const storage = memoryStorage();
  const text = JSON.stringify(value);
  storage.setItem(SESSION_KEY, text);
  expect(loadSession(storage)).toBeNull();
  expect(storage.getItem(SESSION_KEY)).toBe(text);
});

test.each<[string, unknown]>([
  ['without an access token', { ...session, tokens: { ...session.tokens, accessToken: undefined } }],
  ['with an empty access token', { ...session, tokens: { ...session.tokens, accessToken: '' } }],
  ['without a uuid', { ...session, tokens: { ...session.tokens, user: { ...session.tokens.user, uuid: undefined } } }],
])('D-2: a stored session %s is kept', (_name, value) => {
  const storage = memoryStorage();
  storage.setItem(SESSION_KEY, JSON.stringify(value));
  expect(loadSession(storage)).toEqual(JSON.parse(JSON.stringify(value)));
});

test('D-3: a stored session without its site and user leaves the app ready with nobody signed in', async () => {
  localStorage.setItem(SESSION_KEY, '{}');
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  expect(result.current.ready).toBe(true);
  expect(result.current.session).toBeNull();
});

test('handles throwing storage without throwing', () => {
  const fail = () => { throw new Error('Storage unavailable'); };
  const storage: Storage = { ...memoryStorage(), getItem: fail, setItem: fail, removeItem: fail };
  expect(loadSession(storage)).toBeNull();
  expect(() => saveSession(session, storage)).not.toThrow();
  expect(() => clearSession(storage)).not.toThrow();
});

test('returns the same session without fetching outside the refresh window', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
  const fresh = { ...session, tokens: { ...session.tokens, expiresAt: now + 361 } };
  expect(REFRESH_WINDOW_SECONDS).toBe(360);
  expect(await refreshSession(fresh, fetchImpl as unknown as typeof fetch, now)).toBe(fresh);
  expect(fetchImpl).not.toHaveBeenCalled();
});

test.each([
  { access_token: 'new-access', token_type: 'Bearer', expires_in: 1800, expires_at: now + 1800 },
  { access_token: 'new-access', token_type: 'Bearer', expires_in: 1800 },
])('refreshes at the window boundary, preserving refresh token and user', async body => {
  const due = { ...session, tokens: { ...session.tokens, expiresAt: now + 360 } };
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json(body));
  const result = await refreshSession(due, fetchImpl as unknown as typeof fetch, now);
  expect(result).not.toBe(due);
  expect(result.tokens).toEqual({ ...session.tokens, accessToken: 'new-access', expiresAt: now + 1800 });
  expect(result.tokens.user).toBe(session.tokens.user);
  expect(due.tokens.accessToken).toBe('old-access');
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(`${home}/wp-json/wcpos/v2/auth/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WCPOS': '1' },
    body: JSON.stringify({ refresh_token: 'refresh' }),
  });
});

test('treats an HTTP 200 invalid_grant response as an expired session', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({ error: 'invalid_grant', error_description: 'Wrong number of segments' }));
  await expect(refreshSession(session, fetchImpl as unknown as typeof fetch, now)).rejects.toBeInstanceOf(SessionExpiredError);
});

test.each(['', ' ', 't2 ', 't 2', 't2\n'])('treats the renewed token %j, which no request can carry, as a broken answer and not an expired session', async token => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: token, expires_in: 1800 }));
  const error = await refreshSession(session, fetchImpl as unknown as typeof fetch, now).catch(error => error);
  expect(error).toBeInstanceOf(UnusableTokenError);
  expect(error).not.toBeInstanceOf(SessionExpiredError);
});

test.each(['', ' ', 't2 ', 't 2', 't2\n'])('renews the stored token %j, which no request can carry, far from its expiry', async accessToken => {
  const stored = { ...session, tokens: { ...session.tokens, accessToken, expiresAt: now + 86400 } };
  const error = new TypeError('offline');
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(error)
    .mockResolvedValueOnce(Response.json({ access_token: 'new-access', expires_in: 1800 }));
  await expect(refreshSession(stored, fetchImpl as unknown as typeof fetch, now)).rejects.toBe(error);
  expect((await refreshSession(stored, fetchImpl as unknown as typeof fetch, now)).tokens).toEqual({ ...session.tokens, accessToken: 'new-access', expiresAt: now + 1800 });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test('rethrows the same network rejection', async () => {
  const error = new TypeError('offline');
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockRejectedValue(error);
  await expect(refreshSession(session, fetchImpl as unknown as typeof fetch, now)).rejects.toBe(error);
});

const brokenOff = () => new ReadableStream({ start(body) { body.error(new TypeError('Body broke off')); } });

test.each<[string, () => BodyInit]>([
  ['is not JSON', () => 'not JSON'], ['has another code', () => '{"code":"jwt_auth_invalid"}'], ['breaks off', brokenOff],
])('E-1 guard: a 401 whose body %s expires the session, the body unread', async (_name, body) => {
  const response = new Response(body(), { status: 401 });
  await expect(refreshSession(session, async () => response, now)).rejects.toBeInstanceOf(SessionExpiredError);
  expect(response.bodyUsed).toBe(false);
});

test.each([[400, 'invalid_grant'], [403, 'invalid_grant'], [404, 'invalid_grant'], [400, 'invalid_request']])('E-2, E-3 guard: HTTP %s with %s expires the session', async (status, error) => {
  await expect(refreshSession(session, async () => Response.json({ error }, { status }), now)).rejects.toBeInstanceOf(SessionExpiredError);
});

test.each<[string, number, () => BodyInit]>([
  ['403 HTML page', 403, () => '<html>Blocked</html>'],
  ['404 rest_no_route', 404, () => '{"code":"rest_no_route"}'],
  ['429', 429, () => ''], ['408', 408, () => ''],
  ['400 null', 400, () => 'null'], ['403 []', 403, () => '[]'],
  ['403 access_denied', 403, () => '{"error":"access_denied"}'],
  ['403 whose body breaks off', 403, brokenOff],
  ['503 invalid_grant (E-5 guard)', 503, () => '{"error":"invalid_grant"}'],
])('E-4: a %s is a failed renewal, not an expired session', async (_name, status, body) => {
  const error = await refreshSession(session, async () => new Response(body(), { status }), now).catch(error => error);
  expect(error.constructor).toBe(Error);
  expect(error.message).toBe(`refresh failed: ${status}`);
});

test.each([500, 503])('keeps HTTP %s errors distinct from expired sessions', async status => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(new Response('not JSON', { status }));
  const error = await refreshSession(session, fetchImpl as unknown as typeof fetch, now).catch(error => error);
  expect(error.constructor).toBe(Error);
  expect(error.message).toBe(`refresh failed: ${status}`);
});

test('keeps a non-JSON success response distinct from an expired session', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(new Response('not JSON'));
  const error = await refreshSession(session, fetchImpl as unknown as typeof fetch, now).catch(error => error);
  expect(error.constructor).toBe(Error);
  expect(error.message).toBe('refresh failed: bad body');
});

const good = { ...session, tokens: { ...session.tokens, expiresAt: Math.floor(Date.now() / 1000) + 3600 } };

test('S-1: asks about a sign-in whose access token is still good, and takes the 200 invalid_grant of 1.10.20 as ended', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: 'invalid_grant', error_description: 'Revoked' }));
  expect(await signInEnded(good, fetchImpl as unknown as typeof fetch)).toBe(true);
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(`${home}/wp-json/wcpos/v2/auth/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WCPOS': '1' },
    body: JSON.stringify({ refresh_token: 'refresh' }),
  });
});

test.each([401, 403, 404])('S-2: invalid_grant with HTTP %s means ended', async status => {
  expect(await signInEnded(good, async () => Response.json({ error: 'invalid_grant' }, { status }))).toBe(true);
});

test.each<[string, () => Response]>([
  ['200 with a token', () => Response.json({ access_token: 'new-access', expires_in: 1800 })],
  ['200 {}', () => Response.json({})], ['200 null', () => Response.json(null)],
  ['400 invalid_request', () => Response.json({ error: 'invalid_request' }, { status: 400 })],
  ['403 HTML page', () => new Response('<html>Blocked</html>', { status: 403 })],
  ['404 rest_no_route', () => Response.json({ code: 'rest_no_route' }, { status: 404 })],
  ['429', () => new Response('', { status: 429 })],
  ['500 invalid_grant', () => Response.json({ error: 'invalid_grant' }, { status: 500 })],
  ['503 invalid_grant', () => Response.json({ error: 'invalid_grant' }, { status: 503 })],
  ['no connection', () => { throw new TypeError('offline'); }],
])('S-3: %s does not mean ended', async (_name, answer) => {
  expect(await signInEnded(good, async () => answer())).toBe(false);
});

test.each([{ error: 'invalid_grant' }, { access_token: 'new-access', expires_in: 1800 }])('S-4: the answer %j changes nothing stored', async body => {
  saveSession(session);
  saveCashiers({ [home]: [good] });
  const stored = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map(key => [key, localStorage.getItem(key)]);
  const before = stored();
  expect(before.map(([key]) => key)).toEqual([SESSION_KEY, CASHIERS_KEY]);
  await signInEnded(good, async () => Response.json(body));
  expect(stored()).toEqual(before);
});

test('restores the session, refreshes every five minutes, and signs out', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
  const fresh = { ...session, tokens: { ...session.tokens, expiresAt: now + 1000 } };
  saveSession(fresh);
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({ access_token: 'renewed', expires_in: 1800 }));
  vi.stubGlobal('fetch', fetchImpl);
  const { result, unmount } = renderHook(useSession, { wrapper });
  await act(async () => {});
  expect(result.current.ready).toBe(true);
  expect(result.current.session).toEqual(fresh);
  await act(() => vi.advanceTimersByTimeAsync(600000));
  expect(fetchImpl).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(300000));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(result.current.session?.tokens.accessToken).toBe('renewed');
  expect(loadSession()).toEqual(result.current.session);
  act(() => result.current.signOut());
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(300000));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test.each(['network', 'expired'])('handles a %s failure during the initial refresh', async outcome => {
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
  saveSession(session);
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
  if (outcome === 'network') fetchImpl.mockRejectedValue(new TypeError('offline'));
  else fetchImpl.mockResolvedValue(Response.json({ error: 'invalid_grant' }));
  vi.stubGlobal('fetch', fetchImpl);
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  expect(result.current.ready).toBe(true);
  expect(result.current.session).toEqual(session);
  expect(result.current.held).toBe(outcome === 'expired');
  expect(loadSession()).toEqual(result.current.session);
});

test('holds a stored token no request can carry while its renewal fails, until one works', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
  const stored = { ...session, tokens: { ...session.tokens, accessToken: 't1 ', expiresAt: now + 86400 } };
  saveSession(stored);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ access_token: 't2', expires_in: 86400 })));
  const { result } = renderHook(useSession, { wrapper });
  expect(result.current.ready).toBe(false);
  await act(async () => {});
  expect(result.current.ready).toBe(true);
  expect(result.current.held).toBe(true);
  expect(loadSession()).toEqual(stored);
  await act(() => vi.advanceTimersByTimeAsync(300000));
  expect(result.current.held).toBe(false);
  expect(loadSession()?.tokens.accessToken).toBe('t2');
});

test('an in-flight refresh cannot restore a signed-out session', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
  saveSession(session);
  let resolve!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(() => new Promise<Response>(done => { resolve = done; })));
  const { result } = renderHook(useSession, { wrapper });
  act(() => result.current.signOut());
  await act(async () => { resolve(Response.json({ access_token: 'renewed', expires_in: 1800 })); });
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
});
