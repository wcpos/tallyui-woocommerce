import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { buildAuthUrl, LoginError, newState, parseCallback, usableToken } from './login';
import { checkLoginToken, discoverSite } from './site';
import type { ConnectStage, StoreSite } from './site';
import { clearSession, loadCashiers, loadSession, PENDING_KEY, refreshSession, saveCashiers, saveSession, SessionExpiredError, UnusableTokenError } from './session';
import type { Session } from './session';
import { otherCashiers, rosterAfterSignIn, rosterAfterSignOut, rosterAfterSwitch, savedSites, withoutCashier, withoutSite } from './roster';
import type { Roster, SavedSite } from './roster';
import { runBeforeLeave } from '../sale/before-leave';
import { toast } from '../toast/toast';

interface SessionContextValue {
  session: Session | null;
  /** True while the store refused this session's refresh: it is kept, not cleared, until the cashier signs in again. */
  held: boolean;
  /** Holds the current session because the store refused this access token outside a refresh; does nothing unless it is the current token. */
  hold(accessToken: string): void;
  startReauth(): Promise<string | null>;
  cashiers: Session[];
  /** The saved stores and their saved cashiers (the active cashier is not among them). */
  savedSites: SavedSite[];
  /** Signs in a saved cashier of store `home` from their stored sign-in, refreshing it first. Resolves true when it did, false when it did nothing. */
  signInSaved(home: string, uuid: string): Promise<boolean>;
  /** Starts a plain sign-in at a saved store, skipping discovery: Add another user and Re-authenticate on Connect. */
  startSignInAt(site: StoreSite): void;
  /** Forgets one saved cashier of store `home`. */
  removeSaved(home: string, uuid: string): void;
  /** Forgets a saved store and all its saved cashiers. */
  removeSavedSite(home: string): void;
  /** Resolves null, or the till's reason not to leave its sale. */
  startAddCashier(): Promise<string | null>;
  /** Resolves null, or the till's reason not to leave its sale; throws when the sign-in could not be renewed. */
  switchCashier(uuid: string): Promise<string | null>;
  removeCashier(uuid: string): void;
  ready: boolean;
  /** Resolves false when a later ask overtook the address lookup: the page stays. */
  startSignIn(siteInput: string, onStage?: (stage: ConnectStage) => void): Promise<void | false>;
  completeSignIn(search: string): Session;
  /** Signs out at once, for a screen without a till: no sale is parked. */
  signOut(): void;
  /** Parks the till's open sale, then signs out. Resolves null, or the till's reason not to leave it: the cashier stays signed in. */
  leaveAndSignOut(): Promise<string | null>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const [session, setSession] = useState<Session | null>(null);
  const [held, setHeld] = useState(false);
  const [roster, setRoster] = useState<Roster>({});
  const [ready, setReady] = useState(false);
  const current = useRef<Session | null>(null);
  // Counts every ask to leave the till (a switch, signing in a saved cashier, a plain sign-in, adding a cashier, signing in again, signing out): only the latest ask may still happen.
  // The till's refusal answers every ask, an overtaken one too: the later ask may end without an answer.
  const leaveAsked = useRef(0);
  // Another tab has the till, and with it the stored session: whatever was still waiting here writes nothing.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);
  const updateSession = useCallback((next: Session | null) => {
    current.current = next;
    setSession(next);
    setHeld(false);
  }, []);
  const hold = useCallback((accessToken: string) => {
    if (current.current?.tokens.accessToken === accessToken) setHeld(true);
  }, []);

  useEffect(() => {
    let mounted = true;
    updateSession(current.current ?? loadSession());
    setRoster(loadCashiers());
    async function refresh() {
      const previous = current.current;
      if (!previous) return;
      try {
        const next = await refreshSession(previous);
        // A token not yet near expiry comes back unchanged; updating would clear a hold the store set outside a refresh.
        if (next === previous) return;
        if (mounted && current.current === previous) {
          saveSession(next);
          updateSession(next);
        }
      } catch (error) {
        // An expired session is held, not cleared: the order outbox is keyed by it, so unsent sales stay queued until the cashier signs in again (v2 session-hold-banner).
        // One whose token no request can carry is held on any failure: the store could only refuse it.
        // A renewal that brings such a token holds too: this session's own token runs out with nothing to replace it.
        if (mounted && current.current === previous
          && (error instanceof SessionExpiredError || error instanceof UnusableTokenError || !usableToken(previous.tokens.accessToken))) {
          setHeld(true);
        }
      }
    }
    void refresh().then(() => { if (mounted) setReady(true); });
    const interval = setInterval(() => { void refresh(); }, 5 * 60 * 1000);
    return () => { mounted = false; clearInterval(interval); };
  }, [updateSession]);

  async function startSignIn(siteInput: string, onStage?: (stage: ConnectStage) => void): Promise<void | false> {
    const asked = ++leaveAsked.current;
    const site = await discoverSite(siteInput, undefined, onStage);
    if (gone.current || asked !== leaveAsked.current) return false;
    onStage?.('checking-token');
    await checkLoginToken(site);
    if (gone.current || asked !== leaveAsked.current) return false;
    onStage?.('saving');
    startSignInAt(site);
  }

  function startSignInAt(site: StoreSite): void {
    leaveAsked.current++;
    const state = newState();
    try {
      globalThis.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, site }));
    } catch {}
    window.location.assign(buildAuthUrl(site.authUrl, `${window.location.origin}/auth/callback`, state));
  }

  async function startAddCashier(): Promise<string | null> {
    const active = current.current;
    if (!active) return null;
    const asked = ++leaveAsked.current;
    const refusal = await runBeforeLeave();
    if (refusal !== null) return refusal;
    if (gone.current || asked !== leaveAsked.current) return null;
    const site = active.site;
    const state = newState();
    try {
      globalThis.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, site, mode: 'add' }));
    } catch {}
    window.location.assign(buildAuthUrl(site.authUrl, `${window.location.origin}/auth/callback`, state));
    return null;
  }

  async function startReauth(): Promise<string | null> {
    const active = current.current;
    if (!active) return null;
    const asked = ++leaveAsked.current;
    const refusal = await runBeforeLeave();
    if (refusal !== null) return refusal;
    if (gone.current || asked !== leaveAsked.current) return null;
    const state = newState();
    try {
      globalThis.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, site: active.site, mode: 'reauth' }));
    } catch {}
    window.location.assign(buildAuthUrl(active.site.authUrl, `${window.location.origin}/auth/callback`, state));
    return null;
  }

  const completeSignIn = useCallback((search: string): Session => {
    let pending;
    try {
      pending = JSON.parse(globalThis.sessionStorage.getItem(PENDING_KEY) ?? 'null');
    } catch {}
    if (!pending) throw new LoginError('no_pending', 'No sign-in is pending. Try again.');
    const next = { site: pending.site, tokens: parseCallback(search, pending.state), signedInAt: Date.now() };
    const active = current.current ?? loadSession();
    const add = pending.mode === 'add' && active && active.site.home === next.site.home && active.tokens.user.uuid !== next.tokens.user.uuid;
    // A re-auth that comes back as someone else keeps the held cashier as another cashier, so their queued sales stay reachable.
    const kept = pending.mode === 'reauth' && active && active.site.home === next.site.home
      && active.tokens.user.uuid !== next.tokens.user.uuid ? active : undefined;
    if (!add) {
      saveSession(next);
      updateSession(next);
    }
    {
      const updated = rosterAfterSignIn(loadCashiers(), next, Boolean(add), kept);
      saveCashiers(updated);
      setRoster(updated);
    }
    // v2 wp-user.tsx:108 toasts auth.signed_in_as_different_user; the copy is adapted, since here the new user becomes active.
    if (kept) toast({ id: 'reauth-other-user', type: 'info', title: `Signed in as a different user — ${next.tokens.user.displayName || 'the new user'} is now signed in, and ${kept.tokens.user.displayName || 'the previous cashier'} stays in the cashier list.` });
    try { globalThis.sessionStorage.removeItem(PENDING_KEY); } catch {}
    return next;
  }, [updateSession]);

  // The renewal comes before the parking: it can take long or fail, and the till stays usable meanwhile. A sale parked
  // first could be reopened, paid, and then brought back by the failure and charged again. So a failed switch touches
  // no sale, and whatever is open when the renewal has worked is what gets parked.
  async function switchCashier(uuid: string): Promise<string | null> {
    const asked = ++leaveAsked.current;
    const active = current.current;
    const saved = () => active && (loadCashiers()[active.site.home] ?? []).find(entry => entry.tokens.user.uuid === uuid);
    const target = saved();
    if (!active || !target) throw new Error('No such cashier');
    // The same cashier, not the same session object: the background refresh replaces that.
    const askerActive = () => current.current?.site.home === active.site.home
      && current.current.tokens.user.uuid === active.tokens.user.uuid;
    const outdated = () => gone.current || asked !== leaveAsked.current || !askerActive() || !saved();
    let next;
    try {
      next = { ...(await refreshSession(target)), signedInAt: Date.now() };
    } catch (error) {
      if (outdated()) return null;
      if (error instanceof SessionExpiredError) {
        {
          const updated = withoutCashier(loadCashiers(), target.site.home, uuid);
          saveCashiers(updated);
          setRoster(updated);
        }
      }
      throw error;
    }
    if (outdated()) return null;
    const refusal = await runBeforeLeave();
    if (refusal !== null) return refusal;
    // Overtaken while the sale was being parked: it stays held for the cashier who asked.
    if (outdated()) return null;
    const previous = current.current;
    saveSession(next);
    updateSession(next);
    {
      const updated = rosterAfterSwitch(loadCashiers(), target.site.home, uuid, previous);
      saveCashiers(updated);
      setRoster(updated);
    }
    return null;
  }

  function removeCashier(uuid: string): void {
    const active = current.current;
    if (!active || uuid === active.tokens.user.uuid) return;
    const home = active.site.home;
    const updated = withoutCashier(loadCashiers(), home, uuid);
    saveCashiers(updated);
    setRoster(updated);
  }

  async function signInSaved(home: string, uuid: string): Promise<boolean> {
    const saved = () => (loadCashiers()[home] ?? []).find(entry => entry.tokens.user.uuid === uuid);
    const target = saved();
    if (!target) throw new Error('No such cashier');
    const asked = ++leaveAsked.current;
    // A failed renewal rejects even when overtaken: the page shows it beside its own store, while that store is open.
    const next = { ...(await refreshSession(target)), signedInAt: Date.now() };
    // Overtaken by a later ask, or the cashier or their store was removed meanwhile (#757).
    if (gone.current || asked !== leaveAsked.current || !saved()) return false;
    const previous = current.current;
    saveSession(next);
    updateSession(next);
    let updated = rosterAfterSwitch(loadCashiers(), home, uuid, previous?.site.home === home ? previous : null);
    if (previous && previous.site.home !== home) updated = rosterAfterSignOut(updated, previous);
    saveCashiers(updated);
    setRoster(updated);
    return true;
  }

  function removeSaved(home: string, uuid: string): void {
    const updated = withoutCashier(loadCashiers(), home, uuid);
    saveCashiers(updated);
    setRoster(updated);
  }

  function removeSavedSite(home: string): void {
    const updated = withoutSite(loadCashiers(), home);
    saveCashiers(updated);
    setRoster(updated);
  }

  function signOut(): void {
    leaveAsked.current++;
    const active = current.current;
    clearSession();
    updateSession(null);
    if (active) {
      const updated = rosterAfterSignOut(loadCashiers(), active);
      saveCashiers(updated);
      setRoster(updated);
    }
  }

  async function leaveAndSignOut(): Promise<string | null> {
    const asked = ++leaveAsked.current;
    const refusal = await runBeforeLeave();
    if (refusal !== null) return refusal;
    if (!gone.current && asked === leaveAsked.current) signOut();
    return null;
  }

  const cashiers = otherCashiers(roster, session);
  return (
    <SessionContext.Provider value={{ session, held, hold, ready, cashiers, startSignIn, startAddCashier, startReauth, switchCashier, removeCashier, completeSignIn, signOut, leaveAndSignOut,
      savedSites: savedSites(roster), signInSaved, startSignInAt, removeSaved, removeSavedSite }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  return useContext(SessionContext)!;
}
