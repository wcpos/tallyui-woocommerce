import { flushSync } from 'react-dom';
import { startLiveTab, type LiveTabHandle, type LiveTabOptions, type LiveTabState } from '@tallyui/database';
import { closeAppStorage } from './app-storage';
import { isTillHeld } from './till-hold';

export type TillTabState = 'checking' | 'held' | 'taking' | 'live' | 'leaving' | 'parked' | 'blocked';

export interface TillTab {
  start(): void;
  getState(): TillTabState;
  subscribe(listener: () => void): () => void;
  takeOver(): void;
}

export interface TillTabOptions extends Pick<LiveTabOptions, 'locks' | 'createChannel' | 'events' | 'isBusy'> {
  close?: () => Promise<void>;
  reload?: () => void;
}

const SCOPE = 'till';
// v2's ceiling for a write that is still on its way.
const MAX_DEFER_MS = 15_000;

/**
 * One tab runs the till, with one database (ADR-061). The library takes over by itself when it starts, so this asks for
 * its lock first and starts it only when the till is free or the cashier pressed "Take over here".
 */
export function createTillTab(options: TillTabOptions = {}): TillTab {
  let state: TillTabState = 'checking';
  let started = false;
  let asked = false;
  // Its databases were closed for good: only a page load opens the till here again.
  let retired = false;
  let reloading = false;
  let library: LiveTabHandle | undefined;
  let startLibrary = () => {};
  const listeners = new Set<() => void>();
  function set(next: TillTabState) {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function start() {
    if (started) return;
    started = true;
    const {
      locks = globalThis.navigator?.locks, createChannel, events = globalThis,
      close = closeAppStorage, reload = () => globalThis.location?.reload(), isBusy = isTillHeld,
    } = options;
    // Native and jsdom have no Web Locks, and one window.
    if (!locks) { set('live'); return; }

    startLibrary = () => {
      let held: LiveTabState = 'acquiring';
      // Before the library's own listener, which parks. The browser may keep this page to come back to, but not its files.
      events.addEventListener('pagehide', event => {
        if (!(event as PageTransitionEvent).persisted || state !== 'live') return;
        retired = true;
        void close();
      });
      library = startLiveTab({
        scope: SCOPE, maxDeferMs: MAX_DEFER_MS, locks, createChannel, events, isBusy,
        async onPark() {
          // The library's pagehide call: ending the worker there could lose a write that is still on its way.
          if (held !== 'live') return;
          retired = true;
          // The till unmounts before its databases close.
          flushSync(() => set('leaving'));
          await close();
        },
      });
      library.state$.subscribe(next => {
        held = next;
        if (next === 'acquiring') set(asked || retired ? 'taking' : 'checking');
        else if (next !== 'live' || !retired) set(next);
        else {
          set('taking');
          if (!reloading) reload();
          reloading = true;
        }
      });
    };

    // No `signal` here: browsers refuse it together with `ifAvailable`.
    locks.request(`tally-live-tab:${SCOPE}`, { ifAvailable: true }, lock => lock !== null).then(free => {
      if (free) startLibrary();
      else set('held');
    }, (error: unknown) => {
      console.warn('The till could not ask whether another tab has it open.', error);
      set('live');
    });
  }

  return {
    start,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    takeOver() {
      if (state !== 'held' && state !== 'parked') return;
      asked = true;
      set('taking');
      if (!library) startLibrary();
      // As the library's own start: a lock request that fails shows as blocked.
      else library.takeOver().catch(() => set('blocked'));
    },
  };
}

/** This page's one tab; LiveTabGate starts it. */
export const tillTab = createTillTab();
