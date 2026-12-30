import { flushSync } from 'react-dom';
import { startLiveTab, type LiveTabHandle, type LiveTabOptions, type LiveTabState } from '@tallyui/database';
import { closeAppStorage } from './app-storage';
import { heldFor as tillHeldFor, onPaymentHold as onTillPaymentHold, type HoldReason } from './till-hold';

export type TillTabState = 'checking' | 'held' | 'taking' | 'live' | 'leaving' | 'parked' | 'blocked';

export interface TillTab {
  start(): void;
  getState(): TillTabState;
  subscribe(listener: () => void): () => void;
  /** What the tab with the till is still busy with, while this one is taking over. */
  getWaitingFor(): 'payment' | 'write' | undefined;
  takeOver(): void;
}

export interface TillTabOptions extends Pick<LiveTabOptions, 'locks' | 'createChannel' | 'events'> {
  heldFor?: () => HoldReason | undefined;
  onPaymentHold?: (changed: () => void) => void;
  close?: () => Promise<void>;
  reload?: () => void;
}

type Channel = ReturnType<NonNullable<LiveTabOptions['createChannel']>>;

const SCOPE = 'till';
const LOCK = `tally-live-tab:${SCOPE}`;
// v2's ceiling for a write that is still on its way. A payment and a reset have none.
const MAX_DEFER_MS = 15_000;
// The ceiling is ours (isBusy below), so the library's never comes. Not Infinity: the library adds 3 seconds to it for a
// setTimeout, which fires at once above 2^31 ms.
const LIBRARY_DEFER_MS = 1_000_000_000;
// How long a tab waits for another one that is just opening the till.
const START_WAIT_MS = 3_000;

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
  let waitingFor: HoldReason | undefined;
  let library: LiveTabHandle | undefined;
  /** Resolves once the library has the till, or has said why not. */
  let startLibrary = async () => {};
  const listeners = new Set<() => void>();
  function tell() {
    for (const listener of [...listeners]) listener();
  }
  function set(next: TillTabState) {
    if (next === state) return;
    state = next;
    tell();
  }
  /** Asks no more, and leaves "Take over here" to be pressed again. A stopped library changes nothing here any more. */
  function giveUp() {
    const stopped = library;
    library = undefined;
    stopped?.stop();
    set(retired ? 'parked' : 'held');
  }

  function start() {
    if (started) return;
    started = true;
    const {
      locks = globalThis.navigator?.locks, events = globalThis,
      createChannel = (name: string) => new BroadcastChannel(name) as unknown as Channel,
      close = closeAppStorage, reload = () => globalThis.location?.reload(), heldFor = tillHeldFor,
      onPaymentHold = onTillPaymentHold,
    } = options;
    // Native and jsdom have no Web Locks, and one window.
    if (!locks) { set('live'); return; }

    const openAlone = (error: unknown) => {
      console.warn('The till could not ask whether another tab has it open.', error);
      set('live');
    };
    // The library's own messages carry no reason, and do not tell a waiting tab that another one won.
    let channel: Channel;
    try {
      channel = createChannel(`${LOCK}:wait`);
    } catch (error) {
      openAlone(error);
      return;
    }
    // A `yes` meant for the tab that had the till before must not take it from this one.
    const holder = Math.random();
    let askedId: unknown;
    let wire: Channel | undefined;
    channel.onmessage = ({ data }) => {
      const { type, reason, id, holder: to } = (data ?? {}) as Record<string, unknown>;
      if (type === 'yes' && to === holder) wire?.onmessage?.({ data: { type: 'handover-request', id } });
      // Another tab got the till while this one was still opening.
      if (state === 'checking' && type === 'still' && id === askedId) giveUp();
      if ((state !== 'taking' && state !== 'blocked') || reloading) return;
      if (type === 'live') giveUp();
      else if (type === 'still' && id === askedId) channel.postMessage({ type: 'yes', id, holder: to });
      else if (type === 'waiting' && (reason === 'payment' || reason === 'write' || reason === 'reset')) {
        const changed = reason !== waitingFor;
        waitingFor = reason;
        // It does answer after all.
        if (state === 'blocked') set('taking');
        else if (changed) tell();
      }
    };

    let onlyWritesSince: number | undefined;
    // The library asks this only during a hand-over, about every 100 ms.
    const isBusy = () => {
      const reason = heldFor();
      if (reason === 'write') onlyWritesSince ??= Date.now();
      else onlyWritesSince = undefined;
      if (!reason || (onlyWritesSince !== undefined && Date.now() - onlyWritesSince >= MAX_DEFER_MS)) return false;
      channel.postMessage({ type: 'waiting', reason });
      return true;
    };

    // Before the library's own listener, which parks. The browser may keep this page to come back to, but not its files.
    events.addEventListener('pagehide', event => {
      // Without a library nothing would load the page anew when it comes back.
      if (!(event as PageTransitionEvent).persisted || state !== 'live' || !library) return;
      retired = true;
      void close();
    });

    // A tab may stop answering in the middle of a payment. Its lock still tells the others.
    let endPayment = () => {};
    onPaymentHold(() => {
      endPayment();
      if (heldFor() !== 'payment') return;
      const ended = new Promise<void>(resolve => { endPayment = resolve; });
      locks.request(`${LOCK}:payment`, {}, () => ended).catch(() => {});
    });

    startLibrary = () => new Promise<void>(settled => {
      let held: LiveTabState = 'acquiring';
      let refused = false;
      const own = startLiveTab({
        scope: SCOPE, maxDeferMs: LIBRARY_DEFER_MS, events, isBusy,
        createChannel(name) {
          const real = createChannel(name);
          real.onmessage = ({ data }) => {
            const { type, id } = (data ?? {}) as Record<string, unknown>;
            if (type !== 'handover-request') wire?.onmessage?.({ data });
            else if (held === 'live') {
              // The library answers only the first tab that asks.
              real.postMessage({ type: 'handover-ack', id });
              channel.postMessage({ type: 'still', id, holder });
            }
          };
          return wire = {
            onmessage: null, close: () => real.close(),
            postMessage(data) { if (data.type === 'handover-request') askedId = data.id; real.postMessage(data); },
          };
        },
        locks: {
          request: (name: string, lockOptions: LockOptions, callback: LockGrantedCallback<unknown>) =>
            locks.request(name, lockOptions, callback).catch((error: unknown) => {
              // Noted only: stopping the library here would swallow its warning. It reports blocked next.
              if ((error as Error | null)?.name !== 'AbortError') refused = true;
              throw error;
            }),
        } as LiveTabOptions['locks'],
        async onPark() {
          // The library's pagehide call: ending the worker there could lose a write that is still on its way.
          if (library !== own || held !== 'live') return;
          retired = true;
          // The till unmounts before its databases close.
          flushSync(() => set('leaving'));
          await close();
        },
      });
      library = own;
      own.state$.subscribe(next => {
        if (next !== 'acquiring') settled();
        if (library !== own) return;
        held = next;
        if (next === 'live') channel.postMessage({ type: 'live' });
        if (next === 'blocked' && refused) giveUp();
        else if (next === 'blocked') locks.request(`${LOCK}:payment`, { ifAvailable: true }, lock => !lock).catch(() => false).then(paying => {
          if (library !== own || held !== 'blocked') return;
          if (paying) { state = 'taking'; waitingFor = 'payment'; tell(); } else set('blocked');
        });
        else if (next === 'acquiring') set(asked || retired ? 'taking' : 'checking');
        else if (next !== 'live' || !retired) set(next);
        else {
          set('taking');
          if (!reloading) reload();
          reloading = true;
        }
      });
    });

    // One tab at a time asks and opens: of two opened together, the second finds the till taken.
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), START_WAIT_MS);
    locks.request(`${LOCK}:start`, { signal: wait.signal }, async () => {
      clearTimeout(timer);
      // No `signal` here: browsers refuse it together with `ifAvailable`.
      const free = await locks.request(LOCK, { ifAvailable: true }, lock => lock !== null);
      if (free) await startLibrary();
      else set('held');
    }).catch((error: unknown) => {
      clearTimeout(timer);
      // Another tab is still opening the till.
      if ((error as Error | null)?.name === 'AbortError') set('held');
      else openAlone(error);
    });
  }

  return {
    start,
    getState: () => state,
    getWaitingFor: () => state === 'taking' && waitingFor !== 'reset' ? waitingFor : undefined,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    takeOver() {
      if (state !== 'held' && state !== 'parked') return;
      asked = true;
      waitingFor = undefined;
      set('taking');
      const own = library;
      if (!own) startLibrary()
        .catch((error: unknown) => { console.warn('The till could not be taken over here.', error); giveUp(); });
      // A refused lock request: only a library that starts reports it as blocked.
      else own.takeOver().catch(() => { if (library === own) giveUp(); });
    },
  };
}

/** This page's one tab; LiveTabGate starts it. */
export const tillTab = createTillTab();
