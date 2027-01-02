import { createElement, useEffect } from 'react';
import type { ReactNode } from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CASHIERS_KEY, loadCashiers, loadSession, PENDING_KEY, saveCashiers, saveSession, SESSION_KEY, SessionExpiredError, UnusableTokenError } from '../lib/auth/session';
import type { Session } from '../lib/auth/session';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { SiteError } from '../lib/auth/site';
import { setBeforeLeave } from '../lib/sale/before-leave';
import { memoryStorage } from './memory-storage';

const now = 1791239000;
const home = 'https://shop.example';
const site = { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` };
const a: Session = {
  site,
  tokens: {
    accessToken: 'access-a', refreshToken: 'refresh-a', expiresAt: now + 86400,
    user: { id: 1, uuid: '12345678-1234-1234-1234-123456789aaa', displayName: 'Cashier A' },
  },
};
const b: Session = {
  site,
  tokens: {
    accessToken: 'access-b', refreshToken: 'refresh-b', expiresAt: now + 86400,
    user: { id: 2, uuid: '12345678-1234-1234-1234-123456789bbb', displayName: 'Cashier B' },
  },
};
const c: Session = { site, tokens: { ...b.tokens, user: { id: 3, uuid: '12345678-1234-1234-1234-123456789ccc', displayName: 'Cashier C' } } };
const bSearch = `?state=s&access_token=access-b&refresh_token=refresh-b&expires_at=${b.tokens.expiresAt}&id=2&uuid=${b.tokens.user.uuid}&display_name=Cashier+B`;
const wrapper = ({ children }: { children: ReactNode }) => createElement(SessionProvider, { children });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('fetch', vi.fn());
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
});

afterEach(() => {
  setBeforeLeave(null);
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('adding a cashier keeps the active cashier and lists the new one', async () => {
  saveSession(a);
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site, mode: 'add' }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => { expect(result.current.completeSignIn(bSearch)).toEqual({ ...b, signedInAt: expect.any(Number) }); });
  expect(result.current.session).toEqual(a);
  expect(result.current.cashiers).toEqual([{ ...b, signedInAt: expect.any(Number) }]);
  expect(loadSession()).toEqual(a);
  expect(loadCashiers()[home]).toEqual([{ ...b, signedInAt: expect.any(Number) }]);
  expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test('an add completed before the provider has mounted keeps the active cashier and the stored roster', async () => {
  const c: Session = {
    site,
    tokens: {
      accessToken: 'access-c', refreshToken: 'refresh-c', expiresAt: now + 86400,
      user: { id: 3, uuid: '12345678-1234-1234-1234-123456789ccc', displayName: 'Cashier C' },
    },
  };
  saveSession(a);
  saveCashiers({ [home]: [c] });
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site, mode: 'add' }));
  let value: ReturnType<typeof useSession>;
  function Callback() {
    value = useSession();
    const { completeSignIn } = value;
    useEffect(() => { completeSignIn(bSearch); }, [completeSignIn]);
    return null;
  }
  render(createElement(SessionProvider, { children: createElement(Callback) }));
  await act(async () => {});
  expect(value!.session).toEqual(a);
  expect(value!.cashiers).toEqual([c, { ...b, signedInAt: expect.any(Number) }]);
  expect(loadSession()).toEqual(a);
  expect(loadCashiers()[home]).toEqual([c, { ...b, signedInAt: expect.any(Number) }]);
});

test('adding the active cashier again renews them and lists no one', async () => {
  saveSession(a);
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site, mode: 'add' }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => {
    result.current.completeSignIn(`?state=s&access_token=renewed-a&refresh_token=refresh-a&expires_at=${a.tokens.expiresAt}&id=1&uuid=${a.tokens.user.uuid}&display_name=Cashier+A`);
  });
  const renewed = { ...a, tokens: { ...a.tokens, accessToken: 'renewed-a' } };
  expect(result.current.session).toEqual({ ...renewed, signedInAt: expect.any(Number) });
  expect(result.current.cashiers).toEqual([]);
  expect(loadSession()).toEqual({ ...renewed, signedInAt: expect.any(Number) });
  expect(loadCashiers()[home]).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

test('switching makes the chosen cashier active and lists the previous one', async () => {
  saveSession(a);
  saveCashiers({ [home]: [b] });
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  const beforeSwitch = Date.now();
  await act(() => result.current.switchCashier(b.tokens.user.uuid));
  expect(result.current.session).toEqual({ ...b, signedInAt: expect.any(Number) });
  expect(result.current.session!.signedInAt).toBeGreaterThanOrEqual(beforeSwitch);
  expect(result.current.cashiers).toEqual([a]);
  expect(loadSession()).toEqual({ ...b, signedInAt: expect.any(Number) });
  expect(loadCashiers()[home]).toEqual([a]);
  expect(fetch).not.toHaveBeenCalled();
});

test('switching to a cashier whose sign-in expired forgets them', async () => {
  saveSession(a);
  const due = { ...b, tokens: { ...b.tokens, expiresAt: now + 300 } };
  saveCashiers({ [home]: [due] });
  vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 401 }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => {
    await expect(result.current.switchCashier(b.tokens.user.uuid)).rejects.toBeInstanceOf(SessionExpiredError);
  });
  expect(result.current.session).toEqual(a);
  expect(result.current.cashiers).toEqual([]);
  expect(loadSession()).toEqual(a);
  expect(loadCashiers()[home]).toEqual([]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${site.wcposApiUrl}/auth/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WCPOS': '1' },
    body: JSON.stringify({ refresh_token: b.tokens.refreshToken }), signal: expect.any(AbortSignal),
  });
});

// 't1 ' far from its expiry: only the stored token's form asks for the renewal.
const padded = { ...b, tokens: { ...b.tokens, accessToken: 't1 ' } };
const dueB = { ...b, tokens: { ...b.tokens, expiresAt: now + 300 } };
test.each([
  { answer: 'the token "t2 "', stored: padded, response: () => Response.json({ access_token: 't2 ', expires_in: 3600 }), error: UnusableTokenError, saved: [padded] },
  { answer: 'an empty token', stored: dueB, response: () => Response.json({ access_token: '', expires_in: 3600 }), error: UnusableTokenError, saved: [dueB] },
  { answer: 'a 401', stored: padded, response: () => new Response(null, { status: 401 }), error: SessionExpiredError, saved: [] },
  { answer: 'a 429', stored: dueB, response: () => new Response('', { status: 429 }), error: Error, saved: [dueB] },
])('a switch whose renewal answers $answer leaves $saved.length saved and the active cashier signed in', async ({ stored, response, error, saved }) => {
  saveSession(a);
  saveCashiers({ [home]: [stored] });
  vi.mocked(fetch).mockResolvedValue(response());
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => {
    const failure = await result.current.switchCashier(b.tokens.user.uuid).catch(failure => failure);
    expect(failure).toBeInstanceOf(error);
    expect(failure instanceof SessionExpiredError).toBe(error === SessionExpiredError);
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(loadCashiers()[home]).toEqual(saved);
  expect(result.current.cashiers).toEqual(saved);
  expect(result.current.session).toEqual(a);
  expect(loadSession()).toEqual(a);
  expect(result.current.held).toBe(false);
});

test('a switch that fails for another reason changes nothing', async () => {
  saveSession(a);
  const due = { ...b, tokens: { ...b.tokens, expiresAt: now + 300 } };
  saveCashiers({ [home]: [due] });
  const error = new TypeError('offline');
  vi.mocked(fetch).mockRejectedValue(error);
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => {
    await expect(result.current.switchCashier(b.tokens.user.uuid)).rejects.toBe(error);
  });
  expect(result.current.session).toEqual(a);
  expect(result.current.cashiers).toEqual([due]);
  expect(loadSession()).toEqual(a);
  expect(loadCashiers()[home]).toEqual([due]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

// The other cashiers' tokens are due: each switch's renewal waits until the test answers it.
async function waitingSwitches() {
  saveSession(a);
  const due = [b, c].map(cashier => ({ ...cashier, tokens: { ...cashier.tokens, expiresAt: now + 300 } }));
  saveCashiers({ [home]: due });
  const renewals: ((status?: number) => void)[] = [];
  vi.mocked(fetch).mockImplementation(() => new Promise(resolve => {
    renewals.push((status = 200) => resolve(new Response(JSON.stringify({ access_token: 'renewed', expires_in: 3600 }), { status })));
  }));
  const handler = vi.fn<() => Promise<string | null>>(async () => null);
  setBeforeLeave(handler);
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  const state = () => ({ session: result.current.session, cashiers: result.current.cashiers, saved: loadSession(), roster: loadCashiers() });
  return { result, renewals, handler, state };
}

test('the till is asked to leave after the renewal and before the session changes', async () => {
  const { result, renewals, handler, state } = await waitingSwitches();
  const before = state();
  handler.mockImplementation(async () => { expect(state()).toEqual(before); return null; });
  let answer!: Promise<string | null>;
  await act(async () => { answer = result.current.switchCashier(b.tokens.user.uuid); });
  expect(handler).not.toHaveBeenCalled();
  await act(async () => { renewals[0](); expect(await answer).toBeNull(); });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
});

test('a till that refuses to leave keeps the cashier, and its reason is the answer', async () => {
  const { result, renewals, handler, state } = await waitingSwitches();
  const before = state();
  handler.mockResolvedValue('Finish or cancel the payment first.');
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    renewals[0]();
    expect(await answer).toBe('Finish or cancel the payment first.');
  });
  expect(state()).toEqual(before);
});

test('a renewal that fails never asks the till to leave', async () => {
  const { result, renewals, handler, state } = await waitingSwitches();
  const before = state();
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    renewals[0](500);
    await expect(answer).rejects.toThrow('refresh failed: 500');
  });
  expect(handler).not.toHaveBeenCalled();
  expect(state()).toEqual(before);
});

test.each([['works', 200], ['is refused', 401]])('signed out while the renewal waits: one that %s does nothing', async (_name, status) => {
  const { result, renewals, handler, state } = await waitingSwitches();
  let answer!: Promise<string | null>;
  await act(async () => { answer = result.current.switchCashier(b.tokens.user.uuid); });
  act(() => result.current.signOut());
  const before = state();
  expect(before.session).toBeNull();
  await act(async () => { renewals[0](status); expect(await answer).toBeNull(); });
  expect(handler).not.toHaveBeenCalled();
  expect(state()).toEqual(before);
});

// Another tab has the till by then, and with it the stored session.
test.each(['switchCashier', 'signInSaved'] as const)('%s writes nothing when its renewal answers after the till has gone', async ask => {
  const { result, renewals, handler } = await waitingSwitches();
  const stored = () => [SESSION_KEY, CASHIERS_KEY].map(key => localStorage.getItem(key));
  const before = stored();
  const answer = ask === 'switchCashier' ? result.current.switchCashier(b.tokens.user.uuid) : result.current.signInSaved(home, b.tokens.user.uuid);
  cleanup();
  await act(async () => { renewals[0](); expect(await answer).toBe(ask === 'switchCashier' ? null : false); });
  expect(renewals).toHaveLength(1);
  expect(stored()).toEqual(before);
  expect(handler).not.toHaveBeenCalled();
});

test('signed out while the sale is being parked: nobody is signed in', async () => {
  const { result, renewals, handler } = await waitingSwitches();
  handler.mockImplementation(async () => { result.current.signOut(); return null; });
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    renewals[0]();
    expect(await answer).toBeNull();
  });
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
});

test.each([['first', [0, 1]], ['last', [1, 0]]])('of two switches the later one counts, the earlier renewal ending %s', async (_name, order) => {
  const { result, renewals, handler } = await waitingSwitches();
  await act(async () => {
    const answers = [b, c].map(cashier => result.current.switchCashier(cashier.tokens.user.uuid));
    for (const at of order) { renewals[at](); expect(await answers[at]).toBeNull(); }
  });
  expect(result.current.session!.tokens.user).toEqual(c.tokens.user);
  expect(handler).toHaveBeenCalledTimes(1);
});

test('a switch asked for while the first one parks the sale wins, and the sale is parked once', async () => {
  const { result, renewals, handler } = await waitingSwitches();
  let parked!: (answer: null) => void;
  handler.mockImplementation(() => new Promise(resolve => { parked = resolve; }));
  await act(async () => {
    const first = result.current.switchCashier(b.tokens.user.uuid);
    renewals[0]();
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    const second = result.current.switchCashier(c.tokens.user.uuid);
    renewals[1]();
    await vi.advanceTimersByTimeAsync(1);
    parked(null);
    expect(await Promise.all([first, second])).toEqual([null, null]);
  });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(result.current.session!.tokens.user).toEqual(c.tokens.user);
  expect(loadCashiers()[home].map(cashier => cashier.tokens.user.displayName)).toEqual(['Cashier B', 'Cashier A']);
});

test.each([['renewal waits', 0], ['sale is parked', 1]])('a cashier removed from the list while the %s is not switched to', async (_name, runs) => {
  const { result, renewals, handler } = await waitingSwitches();
  const remove = () => result.current.removeCashier(b.tokens.user.uuid);
  if (runs) handler.mockImplementation(async () => { remove(); return null; });
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    if (!runs) remove();
    renewals[0]();
    expect(await answer).toBeNull();
  });
  expect(handler).toHaveBeenCalledTimes(runs);
  expect(result.current.session).toEqual(a);
  expect(loadSession()).toEqual(a);
  expect(result.current.cashiers.map(cashier => cashier.tokens.user.displayName)).toEqual(['Cashier C']);
});

test('T3: signed out and in again while the renewal waits: the switch asked for before does nothing', async () => {
  const { result, renewals, handler, state } = await waitingSwitches();
  let answer!: Promise<string | null>;
  await act(async () => { answer = result.current.switchCashier(b.tokens.user.uuid); });
  act(() => result.current.signOut());
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site }));
  act(() => { result.current.completeSignIn(`?state=s&access_token=new-a&refresh_token=refresh-a&expires_at=${a.tokens.expiresAt}&id=1&uuid=${a.tokens.user.uuid}&display_name=Cashier+A`); });
  const before = state();
  expect(before.session!.tokens.user).toEqual(a.tokens.user);
  await act(async () => { renewals[0](); expect(await answer).toBeNull(); });
  expect(handler).not.toHaveBeenCalled();
  expect(state()).toEqual(before);
});

test('leaveAndSignOut keeps the cashier when the till refuses, and else signs out and keeps the saved list', async () => {
  const { result, handler, state } = await waitingSwitches();
  const before = state();
  handler.mockImplementationOnce(async () => { expect(state()).toEqual(before); return 'disk full'; });
  await act(async () => { expect(await result.current.leaveAndSignOut()).toBe('disk full'); });
  expect(state()).toEqual(before);
  handler.mockImplementationOnce(async () => { expect(state()).toEqual(before); return null; });
  await act(async () => { expect(await result.current.leaveAndSignOut()).toBeNull(); });
  expect(handler).toHaveBeenCalledTimes(2);
  expect(state()).toEqual({ session: null, cashiers: [], saved: null, roster: { [home]: [...before.roster[home], a] } });
});

test("signing out while the first switch's sale is being parked signs out, and the sale is parked once", async () => {
  const { result, renewals, handler } = await waitingSwitches();
  let parked!: () => void;
  handler.mockImplementation(() => new Promise(resolve => { parked = () => resolve(null); }));
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    renewals[0]();
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    const left = result.current.leaveAndSignOut();
    parked();
    expect(await answer).toBeNull();
    expect(await left).toBeNull();
  });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
});

/** A till whose parking waits until the test refuses it. */
async function waitingParking() {
  const till = await waitingSwitches();
  let refuse!: (answer: string) => void;
  till.handler.mockImplementation(() => new Promise(resolve => { refuse = resolve; }));
  return { ...till, refuse: (answer: string) => refuse(answer), remove: () => till.result.current.removeCashier(b.tokens.user.uuid) };
}

test.each(['leaveAndSignOut', 'startAddCashier', 'startReauth'] as const)('%s writes nothing when the sale is parked after the till has gone', async ask => {
  const { result, handler } = await waitingSwitches();
  let parked!: () => void;
  handler.mockImplementation(() => new Promise(resolve => { parked = () => resolve(null); }));
  const stored = () => [SESSION_KEY, CASHIERS_KEY].map(key => localStorage.getItem(key));
  const before = stored();
  const answer = result.current[ask]();
  await vi.advanceTimersByTimeAsync(1);
  cleanup();
  parked();
  expect(await answer).toBeNull();
  expect(stored()).toEqual(before);
  expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
});

// Row 1: the later ask, a switch to B, ends without an answer of its own: the earlier ask must still answer the refusal.
test.each((['leaveAndSignOut', 'startAddCashier', 'startReauth'] as const).flatMap(first => [[first, 'after'], [first, 'before']] as const))(
  '%s, overtaken by a switch to a cashier removed %s their renewal, still answers the refusal', async (first, removed) => {
    const { result, renewals, handler, refuse, remove } = await waitingParking();
    await act(async () => {
      const left = result.current[first]();
      const answer = result.current.switchCashier(b.tokens.user.uuid);
      if (removed === 'before') remove();
      renewals[0]();
      await vi.advanceTimersByTimeAsync(1);
      if (removed === 'after') remove();
      refuse('disk full');
      expect(await left).toBe('disk full');
      // Removed before the renewal ended, the switch never came to the parking; else it shared the refused one.
      expect(await answer).toBe(removed === 'before' ? null : 'disk full');
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.current.session).toEqual(a);
    expect(loadSession()).toEqual(a);
  });

test('a switch whose cashier is removed while the sale is parked still answers the refusal', async () => {
  const { result, renewals, handler, refuse, remove } = await waitingParking();
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    renewals[0]();
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    remove();
    refuse('disk full');
    expect(await answer).toBe('disk full');
  });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(result.current.session).toEqual(a);
  expect(loadSession()).toEqual(a);
});

test('a switch whose renewal fails while a sign-out parks the sale stays silent, and the sign-out goes on', async () => {
  const { result, renewals, handler } = await waitingSwitches();
  let parked!: () => void;
  handler.mockImplementation(() => new Promise(resolve => { parked = () => resolve(null); }));
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    const left = result.current.leaveAndSignOut();
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    renewals[0](500);
    expect(await answer).toBeNull();
    parked();
    expect(await left).toBeNull();
  });
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
});

test('a switch asked for while a sign-out parks the sale wins: nobody is signed out', async () => {
  const { result, renewals, handler } = await waitingSwitches();
  let parked!: () => void;
  handler.mockImplementationOnce(() => new Promise(resolve => { parked = () => resolve(null); }));
  let answer!: Promise<string | null>;
  await act(async () => {
    const left = result.current.leaveAndSignOut();
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    answer = result.current.switchCashier(b.tokens.user.uuid);
    parked();
    expect(await left).toBeNull();
  });
  expect(result.current.session).toEqual(a);
  expect(loadSession()).toEqual(a);
  await act(async () => { renewals[0](); expect(await answer).toBeNull(); });
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
});

test('another cashier signed in from the saved list while the renewal waits: the switch does nothing', async () => {
  const { result, renewals, handler, state } = await waitingSwitches();
  let answer!: Promise<string | null>;
  await act(async () => {
    answer = result.current.switchCashier(b.tokens.user.uuid);
    const signedIn = result.current.signInSaved(home, c.tokens.user.uuid);
    renewals[1]();
    await signedIn;
  });
  const before = state();
  expect(before.session!.tokens.user).toEqual(c.tokens.user);
  await act(async () => { renewals[0](); expect(await answer).toBeNull(); });
  expect(handler).not.toHaveBeenCalled();
  expect(state()).toEqual(before);
});

test('an overtaken switch whose renewal fails stays silent', async () => {
  const { result, renewals, handler } = await waitingSwitches();
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    void result.current.switchCashier(c.tokens.user.uuid);
    renewals[0](500);
    expect(await answer).toBeNull();
  });
  expect(handler).not.toHaveBeenCalled();
  expect(result.current.session).toEqual(a);
  expect(loadSession()).toEqual(a);
});

test.each(['startAddCashier', 'startReauth'] as const)('%s does not leave the page when the till refuses, nor when a sign-out is asked for meanwhile', async start => {
  const { result, handler } = await waitingSwitches();
  const assign = vi.fn();
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => key === 'location' ? { ...target.location, assign } : Reflect.get(target, key),
  }));
  handler.mockResolvedValueOnce('disk full');
  await act(async () => { expect(await result.current[start]()).toBe('disk full'); });
  handler.mockImplementationOnce(async () => { result.current.signOut(); return null; });
  await act(async () => { expect(await result.current[start]()).toBeNull(); });
  expect(result.current.session).toBeNull();
  expect(assign).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
});

test('a switch asked for before Another account does nothing once its renewal works', async () => {
  const { result, renewals, handler, state } = await waitingSwitches();
  const before = state();
  const assign = vi.fn();
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => key === 'location' ? { ...target.location, assign } : Reflect.get(target, key),
  }));
  await act(async () => {
    const answer = result.current.switchCashier(b.tokens.user.uuid);
    expect(await result.current.startAddCashier()).toBeNull();
    renewals[0]();
    expect(await answer).toBeNull();
  });
  expect(assign).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledTimes(1);
  expect(state()).toEqual(before);
});

test('signing out keeps the cashier saved, and signing another saved cashier in lists the first', async () => {
  saveSession(a);
  saveCashiers({ [home]: [b] });
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => result.current.signOut());
  expect(result.current.session).toBeNull();
  expect(result.current.cashiers).toEqual([]);
  expect(loadSession()).toBeNull();
  expect(loadCashiers()[home]).toEqual([b, a]);
  expect(result.current.savedSites).toEqual([{ site, cashiers: [b, a] }]);
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's2', site }));
  act(() => { result.current.completeSignIn(bSearch.replace('state=s&', 'state=s2&')); });
  expect(result.current.session).toEqual({ ...b, signedInAt: expect.any(Number) });
  expect(result.current.cashiers).toEqual([a]);
  expect(loadSession()).toEqual({ ...b, signedInAt: expect.any(Number) });
  expect(loadCashiers()[home]).toEqual([a]);
  expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test('signInSaved signs a saved cashier in from their stored sign-in', async () => {
  const due = { ...a, tokens: { ...a.tokens, expiresAt: now + 300 } };
  saveCashiers({ [home]: [b, due] });
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ access_token: 'new-a', expires_in: 3600 }), { status: 200 }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  expect(await act(() => result.current.signInSaved(home, a.tokens.user.uuid))).toBe(true); // L-9
  const next = { ...a, tokens: { ...a.tokens, accessToken: 'new-a', expiresAt: now + 3600 }, signedInAt: expect.any(Number) };
  expect(result.current.session).toEqual(next);
  expect(loadSession()).toEqual(next);
  expect(loadCashiers()[home]).toEqual([b]);
  expect(result.current.savedSites).toEqual([{ site, cashiers: [b] }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${site.wcposApiUrl}/auth/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WCPOS': '1' },
    body: JSON.stringify({ refresh_token: a.tokens.refreshToken }), signal: expect.any(AbortSignal),
  });
});

test('signInSaved at another store files the previous cashier under their own store', async () => {
  const bOther = { ...b, site: { ...b.site, home: 'https://other.example' }, tokens: { ...b.tokens, expiresAt: now + 300 } };
  saveSession(a);
  saveCashiers({ 'https://other.example': [bOther] });
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ access_token: 'new-b', expires_in: 3600 }), { status: 200 }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(() => result.current.signInSaved('https://other.example', b.tokens.user.uuid));
  const next = { ...bOther, tokens: { ...bOther.tokens, accessToken: 'new-b', expiresAt: now + 3600 }, signedInAt: expect.any(Number) };
  expect(result.current.session).toEqual(next);
  expect(loadSession()).toEqual(next);
  expect(loadCashiers()[home]).toEqual([a]);
  expect(loadCashiers()['https://other.example']).toEqual([]);
});

test('signInSaved at the same store lists the previous cashier last', async () => {
  const dueB = { ...b, tokens: { ...b.tokens, expiresAt: now + 300 } };
  saveSession(a);
  saveCashiers({ [home]: [dueB] });
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ access_token: 'new-b', expires_in: 3600 }), { status: 200 }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(() => result.current.signInSaved(home, b.tokens.user.uuid));
  expect(result.current.session).toEqual({ ...b, tokens: { ...b.tokens, accessToken: 'new-b', expiresAt: now + 3600 }, signedInAt: expect.any(Number) });
  expect(loadCashiers()).toEqual({ [home]: [a] });
});

test('signInSaved keeps a cashier the store refused', async () => {
  const due = { ...a, tokens: { ...a.tokens, expiresAt: now + 300 } };
  saveCashiers({ [home]: [due] });
  vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 401 }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => {
    await expect(result.current.signInSaved(home, a.tokens.user.uuid)).rejects.toBeInstanceOf(SessionExpiredError);
  });
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
  expect(loadCashiers()[home]).toEqual([due]);
});

test('signInSaved says a firewall page is no refusal, and keeps the cashier', async () => {
  const due = { ...a, tokens: { ...a.tokens, expiresAt: now + 300 } };
  saveCashiers({ [home]: [due] });
  vi.mocked(fetch).mockResolvedValue(new Response('<html>Blocked</html>', { status: 403 }));
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => {
    const failure = await result.current.signInSaved(home, a.tokens.user.uuid).catch(failure => failure);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SessionExpiredError);
    expect(failure.message).toBe('refresh failed: 403');
  });
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
  expect(loadCashiers()[home]).toEqual([due]);
});

const bOther: Session = { site: { ...site, home: 'https://other.example' }, tokens: { ...b.tokens, expiresAt: now + 300 } };

// The sign-in page: nobody is signed in; `b`, `c` and `a` are saved at `home`, `bOther` at a second store.
async function waitingSignIns() {
  const till = await waitingSwitches();
  act(() => till.result.current.signOut());
  saveCashiers({ ...loadCashiers(), [bOther.site.home]: [bOther] });
  const ask = (cashier: Session) => till.result.current.signInSaved(cashier.site.home, cashier.tokens.user.uuid);
  return { ...till, ask };
}

test.each([['L-1: the same store', c], ['L-3: another store', bOther]])('of two Open POS presses the later one stays signed in when the earlier answers last, %s', async (_name, later) => {
  const { renewals, state, ask } = await waitingSignIns();
  const answers = [ask(b), ask(later)];
  await act(async () => { renewals[1](); await answers[1]; });
  const before = state();
  expect(before.session).toMatchObject({ site: later.site, tokens: { user: later.tokens.user } });
  await act(async () => { renewals[0](); await answers[0]; });
  expect(state()).toEqual(before);
  expect(await Promise.all(answers)).toEqual([false, true]);
});

test('L-2: of two Open POS presses the earlier one signs nobody in when it answers first', async () => {
  const { result, renewals, state, ask } = await waitingSignIns();
  const before = state();
  expect(before.session).toBeNull();
  const answers = [ask(b), ask(c)];
  await act(async () => { renewals[0](); await answers[0]; });
  expect(state()).toEqual(before);
  await act(async () => { renewals[1](); await answers[1]; });
  expect(result.current.session!.tokens.user).toEqual(c.tokens.user);
  expect(loadSession()).toEqual(result.current.session);
  expect(await Promise.all(answers)).toEqual([false, true]);
});

test.each<{ name: string; meanwhile(current: ReturnType<typeof useSession>): void; left?: Session[] }>([
  { name: 'L-4: the cashier was removed', meanwhile: current => current.removeSaved(home, b.tokens.user.uuid), left: [c, a] },
  { name: 'L-5: the store was removed', meanwhile: current => current.removeSavedSite(home) },
  { name: 'L-6: signed out', meanwhile: current => current.signOut(), left: [b, c, a] },
])('Open POS does nothing when its renewal answers after $name', async ({ meanwhile, left }) => {
  const { result, renewals, state, ask } = await waitingSignIns();
  const answer = ask(b);
  act(() => meanwhile(result.current));
  const before = state();
  const sites = result.current.savedSites;
  expect(before.session).toBeNull();
  expect(before.roster[home]?.map(entry => entry.tokens.user)).toEqual(left?.map(entry => entry.tokens.user));
  await act(async () => { renewals[0](); await answer; });
  expect(state()).toEqual(before);
  expect(result.current.savedSites).toEqual(sites);
  expect(await answer).toBe(false);
});

test('L-7: the earlier Open POS stays dropped when the later one fails', async () => {
  const { renewals, state, ask } = await waitingSignIns();
  const before = state();
  expect(before.session).toBeNull();
  const answers = [ask(b), ask(c)];
  await act(async () => { renewals[1](500); await expect(answers[1]).rejects.toThrow('refresh failed: 500'); });
  await act(async () => { renewals[0](); await answers[0]; });
  expect(state()).toEqual(before);
  expect(await answers[0]).toBe(false);
});

test('L-8: an overtaken Open POS that the store refuses still says so, and the later cashier stays', async () => {
  const { renewals, state, ask } = await waitingSignIns();
  const answers = [ask(b), ask(c)];
  await act(async () => { renewals[1](); await answers[1]; });
  const before = state();
  expect(before.session!.tokens.user).toEqual(c.tokens.user);
  await act(async () => { renewals[0](401); await expect(answers[0]).rejects.toBeInstanceOf(SessionExpiredError); });
  expect(state()).toEqual(before);
});

const newHome = 'https://new.example';
const echoAnswer = (received: boolean) => Response.json({ v: 1, headers: { authorization: { received } } });

// The sign-in page again, with a page that must not leave unasked and an address lookup at `newHome` the test answers by hand.
async function waitingLookup() {
  const till = await waitingSignIns();
  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => key === 'location' ? { ...target.location, assign } : Reflect.get(target, key),
  }));
  let answerLookup!: (response: Response) => void;
  // The store's answer to the login token check: it arrives, unless a test says otherwise.
  const echo = vi.fn<() => Promise<Response>>(async () => echoAnswer(true));
  const renew = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (!String(input).startsWith(`${newHome}/`)) return renew(input, init);
    if (String(input).startsWith(`${newHome}/wp-json/wcpos/v2/echo?`)) return echo();
    if (init?.method === 'HEAD') return Promise.resolve(new Response(null, { status: 200 }));
    return new Promise(resolve => { answerLookup = resolve; });
  });
  const onStage = vi.fn();
  return {
    ...till, assign, onStage, echo,
    signIn: () => till.result.current.startSignIn(newHome, onStage),
    found: () => answerLookup(Response.json({
      name: 'New', url: newHome, home: newHome, namespaces: ['wp/v2', 'wcpos/v2'],
      authentication: { wcpos: { endpoints: { authorization: `${newHome}/wcpos-auth/` } } },
    })),
    broken: () => answerLookup(new Response('not JSON')),
    pending: () => JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null'),
  };
}

test('S-1: an address lookup that answers after Open POS signed a cashier in goes nowhere', async () => {
  const { result, renewals, ask, signIn, found, assign, pending, onStage } = await waitingLookup();
  const lookup = signIn();
  const answer = ask(b);
  await act(async () => { renewals[0](); expect(await answer).toBe(true); });
  await act(async () => { found(); expect(await lookup).toBe(false); });
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
  expect(loadSession()).toEqual(result.current.session);
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
  expect(onStage).toHaveBeenCalledWith('checking-wcpos');
  expect(onStage).not.toHaveBeenCalledWith('saving');
});

test('S-2: an address lookup that answers while a later Open POS waits goes nowhere, and the cashier is signed in', async () => {
  const { result, renewals, ask, signIn, found, assign, pending } = await waitingLookup();
  const lookup = signIn();
  const answer = ask(b);
  await act(async () => { found(); expect(await lookup).toBe(false); });
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
  await act(async () => { renewals[0](); expect(await answer).toBe(true); });
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
});

test('S-3: a waiting Open POS signs nobody in after a sign-in at a saved store', async () => {
  const { result, renewals, state, ask, assign, pending } = await waitingLookup();
  const before = state();
  expect(before.session).toBeNull();
  const answer = ask(b);
  act(() => result.current.startSignInAt(site));
  const left = pending();
  expect(left).toEqual({ state: expect.any(String), site });
  await act(async () => { renewals[0](); expect(await answer).toBe(false); });
  expect(state()).toEqual(before);
  expect(pending()).toEqual(left);
  expect(assign).toHaveBeenCalledTimes(1);
});

test('S-4: a waiting Open POS signs nobody in after a sign-in at a new address, whose lookup still leads to its login', async () => {
  const { renewals, state, ask, signIn, found, assign, pending } = await waitingLookup();
  const before = state();
  expect(before.session).toBeNull();
  const answer = ask(b);
  const lookup = signIn();
  await act(async () => { renewals[0](); expect(await answer).toBe(false); });
  expect(state()).toEqual(before);
  expect(assign).not.toHaveBeenCalled();
  await act(async () => { found(); await lookup; });
  expect(state()).toEqual(before);
  expect(assign).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${newHome}/wcpos-auth/`));
  expect(pending().site.home).toBe(newHome);
});

test('S-5: an overtaken address lookup that fails still says so', async () => {
  const { ask, signIn, broken, assign, pending } = await waitingLookup();
  const lookup = signIn();
  void ask(b);
  await act(async () => { broken(); await expect(lookup).rejects.toBeInstanceOf(SiteError); });
  expect(fetch).toHaveBeenCalledWith(`${newHome}/?_method=HEAD`, expect.objectContaining({ method: 'HEAD' }));
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
});

test('S-6: a sign-in at a new address goes to its login', async () => {
  const { signIn, found, assign, pending, onStage } = await waitingLookup();
  const lookup = signIn();
  await act(async () => { found(); expect(await lookup).not.toBe(false); });
  expect(onStage.mock.calls).toEqual([['finding-store'], ['checking-wordpress'], ['checking-wcpos'], ['checking-token'], ['saving']]);
  expect(assign).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${newHome}/wcpos-auth/`));
  expect(pending().site.home).toBe(newHome);
});

test.each(['startReauth', 'startAddCashier'] as const)('S-7: %s with nobody signed in leaves a waiting Open POS alone', async start => {
  const { result, renewals, ask, assign, pending } = await waitingLookup();
  const answer = ask(b);
  await act(async () => { expect(await result.current[start]()).toBeNull(); });
  await act(async () => { renewals[0](); expect(await answer).toBe(true); });
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
});

test('S-8: an address lookup that answers after the page has gone goes nowhere', async () => {
  const { signIn, found, assign, pending, onStage } = await waitingLookup();
  const stored = () => [SESSION_KEY, CASHIERS_KEY].map(key => localStorage.getItem(key));
  const before = stored();
  const lookup = signIn();
  cleanup();
  await act(async () => { found(); expect(await lookup).toBe(false); });
  expect(onStage).toHaveBeenCalledWith('checking-wcpos');
  expect(onStage).not.toHaveBeenCalledWith('saving');
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
  expect(stored()).toEqual(before);
});

// Connect also opens over a signed-in cashier, with ?error= after a failed login.
// That a switch and Another account count as later asks too: 'of two switches the later one counts' and 'a switch asked for before Another account' above.
test('S-9: signing in again ends a waiting Open POS, and the cashier stays', async () => {
  const { result, renewals, state } = await waitingSwitches();
  const assign = vi.fn();
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => key === 'location' ? { ...target.location, assign } : Reflect.get(target, key),
  }));
  const before = state();
  expect(before.session).toEqual(a);
  const answer = result.current.signInSaved(home, b.tokens.user.uuid);
  await act(async () => { expect(await result.current.startReauth()).toBeNull(); });
  const left = sessionStorage.getItem(PENDING_KEY);
  expect(JSON.parse(left!)).toEqual({ state: expect.any(String), site, mode: 'reauth' });
  await act(async () => { renewals[0](); expect(await answer).toBe(false); });
  expect(state()).toEqual(before);
  expect(sessionStorage.getItem(PENDING_KEY)).toBe(left);
  expect(assign).toHaveBeenCalledTimes(1);
});

test('S-10: a press for a cashier who is not saved leaves a waiting Open POS alone', async () => {
  const { result, renewals, ask } = await waitingSignIns();
  const answer = ask(b);
  await act(async () => { await expect(result.current.signInSaved(home, 'nobody')).rejects.toThrow('No such cashier'); });
  await act(async () => { renewals[0](); expect(await answer).toBe(true); });
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
  expect(loadSession()).toEqual(result.current.session);
});

test('S-11: a store whose host strips the login token stops before its login', async () => {
  const { result, signIn, found, assign, pending, onStage, echo } = await waitingLookup();
  echo.mockResolvedValue(echoAnswer(false));
  const lookup = signIn();
  await act(async () => { found(); await expect(lookup).rejects.toMatchObject({ code: 'token_blocked' }); });
  expect(onStage).toHaveBeenLastCalledWith('checking-token');
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
  expect(result.current.session).toBeNull();
  expect(loadSession()).toBeNull();
});

test('S-12: a login token check that answers after Open POS signed a cashier in goes nowhere', async () => {
  const { result, renewals, ask, signIn, found, assign, pending, onStage, echo } = await waitingLookup();
  let answerEcho!: (response: Response) => void;
  echo.mockImplementation(() => new Promise(resolve => { answerEcho = resolve; }));
  const lookup = signIn();
  await act(async () => { found(); await vi.advanceTimersByTimeAsync(0); });
  expect(echo).toHaveBeenCalledTimes(1);
  const answer = ask(b);
  await act(async () => { renewals[0](); expect(await answer).toBe(true); });
  await act(async () => { answerEcho(echoAnswer(true)); expect(await lookup).toBe(false); });
  expect(result.current.session!.tokens.user).toEqual(b.tokens.user);
  expect(loadSession()).toEqual(result.current.session);
  expect(onStage).not.toHaveBeenCalledWith('saving');
  expect(assign).not.toHaveBeenCalled();
  expect(pending()).toBeNull();
});

test('S-13: a login token check that fails still leads to the login (passes on the old code)', async () => {
  const { signIn, found, assign, pending, echo } = await waitingLookup();
  echo.mockRejectedValue(new TypeError('Failed to fetch'));
  const lookup = signIn();
  await act(async () => { found(); expect(await lookup).not.toBe(false); });
  expect(assign).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${newHome}/wcpos-auth/`));
  expect(pending().site.home).toBe(newHome);
});

test('signInSaved rejects an unknown cashier', async () => {
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => {
    await expect(result.current.signInSaved(home, 'nobody')).rejects.toThrow('No such cashier');
  });
  expect(fetch).not.toHaveBeenCalled();
});

test('removeSaved forgets one saved cashier and keeps the others and other stores', async () => {
  const bOther = { ...b, site: { ...b.site, home: 'https://other.example' } };
  saveCashiers({ [home]: [a, b], 'https://other.example': [bOther] });
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => result.current.removeSaved(home, a.tokens.user.uuid));
  expect(loadCashiers()).toEqual({ [home]: [b], 'https://other.example': [bOther] });
});

test('removeSavedSite forgets the store and its cashiers', async () => {
  const bOther = { ...b, site: { ...b.site, home: 'https://other.example' } };
  saveCashiers({ [home]: [a, b], 'https://other.example': [bOther] });
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => result.current.removeSavedSite(home));
  expect(loadCashiers()).toEqual({ 'https://other.example': [bOther] });
  expect(result.current.savedSites).toEqual([{ site: bOther.site, cashiers: [bOther] }]);
});

test('startSignInAt records a plain sign-in for the saved store', async () => {
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => result.current.startSignInAt(site));
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY)!);
  expect(pending.site).toEqual(site);
  expect(pending.state).toEqual(expect.any(String));
  expect(pending.state.length).toBeGreaterThan(0);
  expect('mode' in pending).toBe(false);
});

test('removing a cashier forgets their sign-in and keeps the active cashier and other sites', async () => {
  const bOther = { ...b, site: { ...b.site, home: 'https://other.example' } };
  saveSession(a);
  saveCashiers({ [home]: [b], 'https://other.example': [bOther] });
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => result.current.removeCashier(b.tokens.user.uuid));
  expect(result.current.cashiers).toEqual([]);
  expect(loadCashiers()).toEqual({ [home]: [], 'https://other.example': [bOther] });
  expect(loadSession()).toEqual(a);
  expect(result.current.session).toEqual(a);
  expect(fetch).not.toHaveBeenCalled();
});

test('removing the active cashier or an unknown one changes nothing', async () => {
  saveSession(a);
  saveCashiers({ [home]: [b] });
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  act(() => result.current.removeCashier(a.tokens.user.uuid));
  act(() => result.current.removeCashier('nobody'));
  expect(result.current.cashiers).toEqual([b]);
  expect(loadCashiers()[home]).toEqual([b]);
  expect(loadSession()).toEqual(a);
});

test('startAddCashier records an add for the active site', async () => {
  saveSession(a);
  const { result } = renderHook(useSession, { wrapper });
  await act(async () => {});
  await act(async () => { expect(await result.current.startAddCashier()).toBeNull(); });
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY)!);
  expect(pending.mode).toBe('add');
  expect(pending.site).toEqual(a.site);
  expect(pending.state).toEqual(expect.any(String));
  expect(pending.state.length).toBeGreaterThan(0);
  expect(fetch).not.toHaveBeenCalled();
});

test('loadCashiers survives a corrupt or throwing storage', () => {
  const storage = memoryStorage();
  expect(loadCashiers(storage)).toEqual({});
  storage.setItem(CASHIERS_KEY, '{broken');
  expect(loadCashiers(storage)).toEqual({});
  const fail = () => { throw new Error('Storage unavailable'); };
  const throwing: Storage = { ...memoryStorage(), getItem: fail, setItem: fail };
  expect(loadCashiers(throwing)).toEqual({});
  expect(() => saveCashiers({ [home]: [b] }, throwing)).not.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
