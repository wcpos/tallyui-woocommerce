import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { createTillTab, type TillTabOptions } from '../lib/live-tab';
import { holdTill, type HoldReason } from '../lib/till-hold';

const LOCK = 'tally-live-tab:till';
type Waiting = { grant(): void };

/** One browser's Web Locks: one holder per name, a queue, and the browser's own refusals. */
function fakeLocks() {
  const held = new Set<string>();
  const queues = new Map<string, Waiting[]>();
  const queueOf = (name: string) => queues.get(name) ?? queues.set(name, []).get(name)!;
  async function hold(name: string, callback: (lock: unknown) => unknown) {
    held.add(name);
    try {
      return await callback({ name, mode: 'exclusive' });
    } finally {
      held.delete(name);
      queueOf(name).shift()?.grant();
    }
  }
  async function request(name: string, options: LockOptions, callback: (lock: unknown) => unknown) {
    const { ifAvailable, signal } = options;
    if (ifAvailable && signal) throw new DOMException('signal and ifAvailable', 'NotSupportedError');
    signal?.throwIfAborted();
    // The browser answers a request later, never within the call.
    await Promise.resolve();
    signal?.throwIfAborted();
    if (!held.has(name)) return hold(name, callback);
    if (ifAvailable) return callback(null);
    return new Promise((resolve, reject) => {
      const waiting: Waiting = { grant: () => { signal?.removeEventListener('abort', abort); resolve(hold(name, callback)); } };
      const abort = () => { queues.set(name, queueOf(name).filter(item => item !== waiting)); reject(signal!.reason); };
      signal?.addEventListener('abort', abort);
      queueOf(name).push(waiting);
    });
  }
  return { request } as Pick<LockManager, 'request'>;
}

/** One browser's BroadcastChannels: a message reaches every other open channel of its name, later. */
function fakeChannels(): NonNullable<TillTabOptions['createChannel']> {
  type Channel = ReturnType<NonNullable<TillTabOptions['createChannel']>>;
  const open = new Map<Channel, string>();
  return name => {
    const channel: Channel = {
      onmessage: null,
      postMessage(data) {
        if (!open.has(channel)) throw new DOMException('The channel is closed', 'InvalidStateError');
        for (const [other, otherName] of open) {
          if (other !== channel && otherName === name) queueMicrotask(() => { if (open.has(other)) other.onmessage?.({ data }); });
        }
      },
      close() { open.delete(channel); },
    };
    open.set(channel, name);
    return channel;
  };
}

type CreateChannel = NonNullable<TillTabOptions['createChannel']>;

/** One tab's channels: all it sends or hears comes `sendMs` or `hearMs` late, in order, and what is `lost` never comes. */
function through(createChannel: CreateChannel, { sendMs = 0, hearMs = 0, lost = () => false }: {
  sendMs?: number; hearMs?: number; lost?: (data: unknown) => boolean;
}): CreateChannel {
  const later = (ms: number, run: () => void) => { if (ms) setTimeout(run, ms); else run(); };
  return name => {
    const real = createChannel(name);
    const channel: ReturnType<CreateChannel> = {
      onmessage: null,
      postMessage(data) { if (!lost(data)) later(sendMs, () => real.postMessage(data)); },
      // It hears nothing more, but what it sent before still arrives.
      close() { channel.onmessage = null; real.onmessage = null; later(sendMs, () => real.close()); },
    };
    real.onmessage = event => { if (!lost(event.data)) later(hearMs, () => channel.onmessage?.(event)); };
    return channel;
  };
}

function browser() {
  const locks = fakeLocks();
  const createChannel = fakeChannels();
  /** `log` holds each state the tab told its listener, and `close` when its databases were closed. */
  function openTab(options: TillTabOptions = {}) {
    const events = new EventTarget();
    const log: string[] = [];
    const close = vi.fn(async () => { log.push('close'); });
    const reload = vi.fn();
    const tab = createTillTab({
      locks, createChannel, events, close, reload, heldFor: () => undefined, onPaymentHold: () => {}, ...options,
    });
    tab.subscribe(() => { log.push(tab.getState()); });
    const page = (type: 'pagehide' | 'pageshow' | 'visibilitychange', persisted = false) => {
      events.dispatchEvent(Object.defineProperty(new Event(type), 'persisted', { value: persisted }));
    };
    return { ...tab, log, close, reload, page };
  }
  return { locks, createChannel, openTab };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

/** A tab that runs the till, and a second one that was opened after it. */
async function twoTabs(first: TillTabOptions = {}) {
  const { openTab } = browser();
  const one = openTab(first);
  one.start();
  await settle();
  const two = openTab();
  two.start();
  await settle();
  return { one, two };
}

/** One tab that runs the till, and two that were opened after it. */
async function threeTabs(optionsFor: (createChannel: CreateChannel) => TillTabOptions[] = () => []) {
  const { createChannel, openTab } = browser();
  const [one, two, three] = optionsFor(createChannel);
  const tabs = [openTab(one), openTab(two), openTab(three)] as const;
  for (const tab of tabs) { tab.start(); await settle(); }
  return tabs;
}

const statesOf = (tabs: readonly { getState(): string }[]) => tabs.map(tab => tab.getState());

type Tab = ReturnType<ReturnType<typeof browser>['openTab']>;

type Locks = NonNullable<TillTabOptions['locks']>;

/** The first tab does `before`. Then it falls silent for good, and the second one asks. */
async function askSilentAfter(
  before: (one: Tab) => void | Promise<void>, first: TillTabOptions,
  locksOf: (tab: 'one' | 'two', locks: Locks) => Locks = (_tab, locks) => locks,
) {
  const { locks, createChannel, openTab } = browser();
  let silent = false;
  const one = openTab({
    ...first, locks: locksOf('one', locks), createChannel: through(createChannel, { lost: () => silent }),
  });
  const two = openTab({ locks: locksOf('two', locks) });
  for (const tab of [one, two]) { tab.start(); await settle(); }
  await before(one);
  await settle();
  silent = true;
  two.takeOver();
  return { one, two };
}

/** The first tab is held for each of `holds` in turn before it falls silent. */
function askASilentTab(holds: (HoldReason | undefined)[]) {
  let held: HoldReason | undefined;
  let changed = () => {};
  return askSilentAfter(async () => {
    for (const reason of holds) { held = reason; changed(); await settle(); }
  }, { heldFor: () => held, onPaymentHold: listener => { changed = listener; } });
}

/** Leaves both options out: the tab listens to the holds of till-hold.ts itself. */
const REAL_HOLDS: TillTabOptions = { heldFor: undefined, onPaymentHold: undefined };

/** A hold of till-hold.ts, which ends with the test at the latest. */
function hold(reason: HoldReason) {
  const release = holdTill(reason);
  onTestFinished(release);
  return release;
}

/** Locks for a tab that finds the till free when it starts, and taken by `take` when its library asks. */
function takenMeanwhile(locks: NonNullable<TillTabOptions['locks']>, take: () => Promise<void>) {
  let first = true;
  return {
    async request(name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) {
      const answer = await locks.request(name, options, callback);
      if (name === LOCK && first) { first = false; await take(); }
      return answer;
    },
  } as TillTabOptions['locks'];
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

test('without Web Locks the till is live at once', () => {
  const { openTab } = browser();
  const createChannel = vi.fn();
  const tab = openTab({ locks: undefined, createChannel });
  expect(tab.getState()).toBe('checking');
  tab.start();
  expect(tab.getState()).toBe('live');
  tab.start();
  expect(tab.log).toEqual(['live']);
  expect(createChannel).not.toHaveBeenCalled();
});

test('the first tab goes live with no other screen on the way', async () => {
  const tab = browser().openTab();
  tab.start();
  tab.start();
  expect(tab.getState()).toBe('checking');
  await settle();
  expect(tab.log).toEqual(['live']);
});

test('a second tab asks the cashier and leaves the first one alone', async () => {
  const { one, two } = await twoTabs();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(two.log).toEqual(['held']);
  expect(one.log).toEqual(['live']);
  expect(one.close).not.toHaveBeenCalled();
});

test('Take over here waits for the first tab to leave the till and close its databases', async () => {
  let closed!: () => void;
  const { one, two } = await twoTabs({ close: () => {
    one.log.push('close');
    return new Promise<void>(resolve => { closed = resolve; });
  } });
  two.takeOver();
  expect(two.getState()).toBe('taking');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(one.log).toEqual(['live', 'leaving', 'close']);
  expect(two.getState()).toBe('taking');
  closed();
  await settle();
  expect(one.getState()).toBe('parked');
  expect(two.log).toEqual(['held', 'taking', 'live']);
  expect(two.reload).not.toHaveBeenCalled();
});

test('a tab that gave the till away takes it back with a page load', async () => {
  const { one, two } = await twoTabs();
  two.takeOver();
  await settle();
  one.takeOver();
  expect(one.getState()).toBe('taking');
  await settle();
  expect(one.reload).toHaveBeenCalledTimes(1);
  expect(one.log).toEqual(['live', 'leaving', 'close', 'parked', 'taking']);
  expect(two.getState()).toBe('parked');
  expect(two.close).toHaveBeenCalledTimes(1);
});

test('a write on its way holds the hand-over until it ends', async () => {
  let busy = true;
  const { one, two } = await twoTabs({ heldFor: () => busy ? 'write' : undefined });
  two.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(one.close).not.toHaveBeenCalled();
  expect(one.getState()).toBe('live');
  busy = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(one.close).toHaveBeenCalledTimes(1);
  expect(two.getState()).toBe('live');
});

test('a write that never ends holds the hand-over for 15 seconds', async () => {
  const { one, two } = await twoTabs({ heldFor: () => 'write' });
  two.takeOver();
  await vi.advanceTimersByTimeAsync(14_900);
  expect(one.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(one.close).toHaveBeenCalledTimes(1);
  expect(two.getState()).toBe('live');
});

test('a tab that never answers is named after 3 seconds, and the till opens when it goes', async () => {
  const { locks, openTab } = browser();
  let free!: () => void;
  void locks.request(LOCK, {}, () => new Promise<void>(resolve => { free = resolve; }));
  await settle();
  const tab = openTab();
  tab.start();
  await settle();
  tab.takeOver();
  await vi.advanceTimersByTimeAsync(2_999);
  expect(tab.getState()).toBe('taking');
  await vi.advanceTimersByTimeAsync(1);
  expect(tab.getState()).toBe('blocked');
  free();
  await settle();
  expect(tab.getState()).toBe('live');
  expect(tab.reload).not.toHaveBeenCalled();
});

test('a lock request that fails opens the till as before', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const tab = browser().openTab({ locks: { request: () => Promise.reject(new Error('refused')) } });
  tab.start();
  await settle();
  expect(tab.log).toEqual(['live']);
  expect(warn).toHaveBeenCalledTimes(1);
});

test('a page that goes away for good closes nothing', async () => {
  const tab = browser().openTab();
  tab.start();
  await settle();
  tab.page('pagehide', false);
  await settle();
  expect(tab.close).not.toHaveBeenCalled();
});

test('a page the browser keeps closes its databases, and loads anew when it comes back', async () => {
  const tab = browser().openTab();
  tab.start();
  await settle();
  tab.page('pagehide', true);
  await settle();
  expect(tab.close).toHaveBeenCalledTimes(1);
  expect(tab.reload).not.toHaveBeenCalled();
  tab.page('pageshow', true);
  await settle();
  expect(tab.reload).toHaveBeenCalledTimes(1);
  expect(tab.close).toHaveBeenCalledTimes(1);
  expect(tab.log.filter(entry => entry === 'live')).toHaveLength(1);
  expect(tab.getState()).toBe('taking');
});

test('a payment holds the hand-over however long, and the other tab keeps waiting', async () => {
  let held: HoldReason | undefined = 'payment';
  const { one, two } = await twoTabs({ heldFor: () => held });
  two.takeOver();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(one.close).not.toHaveBeenCalled();
  expect(two.log).not.toContain('blocked');
  expect(two.getState()).toBe('taking');
  held = undefined;
  await vi.advanceTimersByTimeAsync(100);
  expect(one.close).toHaveBeenCalledTimes(1);
  expect(two.getState()).toBe('live');
});

// Each write of the table is the last hold, and never ends: it is cut 15 seconds after it began.
test.each<[string, [HoldReason, number][]]>([
  ['a payment of a minute', [['payment', 60_000]]],
  ['a write and a payment', [['write', 10_000], ['payment', 10_000]]],
])('a write that follows %s has its own 15 seconds', async (_name, before) => {
  let held: HoldReason = before[0][0];
  const { one, two } = await twoTabs({ heldFor: () => held });
  two.takeOver();
  await settle();
  for (const [reason, ms] of before) { held = reason; await vi.advanceTimersByTimeAsync(ms); }
  held = 'write';
  await vi.advanceTimersByTimeAsync(14_900);
  expect(one.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(one.close).toHaveBeenCalledTimes(1);
  expect(two.getState()).toBe('live');
});

test('a reset is never cut', async () => {
  const { one, two } = await twoTabs({ heldFor: () => 'reset' });
  two.takeOver();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(one.close).not.toHaveBeenCalled();
  expect(two.getState()).toBe('taking');
});

test('the asking tab learns what it waits for', async () => {
  let held: HoldReason | undefined = 'payment';
  const { two } = await twoTabs({ heldFor: () => held });
  const told: unknown[] = [];
  two.subscribe(() => { told.push(two.getWaitingFor()); });
  two.takeOver();
  await vi.advanceTimersByTimeAsync(200);
  expect(two.getWaitingFor()).toBe('payment');
  held = 'write';
  await vi.advanceTimersByTimeAsync(200);
  expect(two.getWaitingFor()).toBe('write');
  held = 'reset';
  await vi.advanceTimersByTimeAsync(200);
  expect(two.getWaitingFor()).toBeUndefined();
  held = 'payment';
  await vi.advanceTimersByTimeAsync(200);
  held = undefined;
  await vi.advanceTimersByTimeAsync(200);
  expect(two.getState()).toBe('live');
  expect(two.getWaitingFor()).toBeUndefined();
  // The first is the press itself, the last the till.
  expect(told).toEqual([undefined, 'payment', 'write', undefined, 'payment', undefined]);
});

test('a tab that was named silent waits again when the other one answers, and other messages change nothing', async () => {
  const { locks, createChannel, openTab } = browser();
  void locks.request(LOCK, {}, () => new Promise(() => {}));
  const other = createChannel(`${LOCK}:wait`);
  const tab = openTab();
  tab.start();
  await settle();
  tab.takeOver();
  await vi.advanceTimersByTimeAsync(3_000);
  for (const data of [null, 'live', {}, { type: 'waiting' }, { type: 'waiting', reason: 'lunch' }]) other.postMessage(data);
  await settle();
  expect(tab.getState()).toBe('blocked');
  other.postMessage({ type: 'waiting', reason: 'payment' });
  await settle();
  expect(tab.getState()).toBe('taking');
  expect(tab.getWaitingFor()).toBe('payment');
});

test('of two tabs that ask for the till one gets it, and the other may ask again', async () => {
  const [one, two, three] = await threeTabs();
  two.takeOver();
  three.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect([one, two, three].map(tab => tab.getState())).toEqual(['parked', 'live', 'held']);
  expect(two.close).not.toHaveBeenCalled();
  three.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect([one, two, three].map(tab => tab.getState())).toEqual(['parked', 'parked', 'live']);
  expect(three.reload).not.toHaveBeenCalled();
  // It asked twice, and still closes its databases once.
  three.page('pagehide', true);
  await settle();
  expect(three.close).toHaveBeenCalledTimes(1);
});

test('a parked tab that asks and loses is parked again, and its next press loads it anew once', async () => {
  const [one, two, three] = await threeTabs();
  two.takeOver();
  await settle();
  expect(one.getState()).toBe('parked');
  three.takeOver();
  await settle();
  two.takeOver();
  one.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  // `two` was parked by `three` and asked before `one`: it is the page that loads.
  expect(two.reload).toHaveBeenCalledTimes(1);
  expect(one.getState()).toBe('parked');
  expect(one.reload).not.toHaveBeenCalled();
  one.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(one.reload).toHaveBeenCalledTimes(1);
  expect(one.close).toHaveBeenCalledTimes(1);
});

test.each(['held', 'parked'] as const)('a lock request the browser refuses leaves a %s tab free to ask again', async before => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { locks, openTab } = browser();
  let refuse = false;
  const request = (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => refuse
    ? Promise.reject(new DOMException('No more locks', 'SecurityError')) : locks.request(name, options, callback);
  const tab = openTab({ locks: { request } as TillTabOptions['locks'] });
  const other = openTab();
  for (const next of before === 'held' ? [other, tab] : [tab, other]) { next.start(); await settle(); }
  if (before === 'parked') { other.takeOver(); await settle(); }
  expect(tab.getState()).toBe(before);
  refuse = true;
  tab.takeOver();
  expect(tab.getState()).toBe('taking');
  await settle();
  expect(tab.getState()).toBe(before);
  expect(warn).toHaveBeenCalledTimes(before === 'held' ? 1 : 0);
  refuse = false;
  tab.takeOver();
  await settle();
  expect(other.getState()).toBe('parked');
  expect(tab.getState()).toBe(before === 'held' ? 'live' : 'taking');
  expect(tab.reload).toHaveBeenCalledTimes(before === 'held' ? 0 : 1);
});

test('of two tabs opened together one gets the till, and neither takes it from the other', async () => {
  const { openTab } = browser();
  const one = openTab();
  const two = openTab();
  one.start();
  two.start();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(one.log).toEqual(['live']);
  expect(two.log).toEqual(['held']);
  expect(one.close).not.toHaveBeenCalled();
  expect(two.close).not.toHaveBeenCalled();
});

test('a tab that never finishes opening is waited for 3 seconds', async () => {
  const { locks, openTab } = browser();
  void locks.request(`${LOCK}:start`, {}, () => new Promise(() => {}));
  await settle();
  const tab = openTab();
  tab.start();
  await vi.advanceTimersByTimeAsync(2_999);
  expect(tab.getState()).toBe('checking');
  await vi.advanceTimersByTimeAsync(1);
  expect(tab.log).toEqual(['held']);
  tab.takeOver();
  await settle();
  expect(tab.getState()).toBe('live');
});

test('without channels the till opens here, and says so once', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const tab = browser().openTab({ createChannel: () => { throw new Error('no channels'); } });
  tab.start();
  await settle();
  expect(tab.log).toEqual(['live']);
  expect(warn).toHaveBeenCalledTimes(1);
});

test('a request that reaches the winner late does not take the till from it', async () => {
  const tabs = await threeTabs(createChannel => [{}, {}, { createChannel: through(createChannel, { sendMs: 500 }) }]);
  const [, two, three] = tabs;
  two.takeOver();
  three.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(statesOf(tabs)).toEqual(['parked', 'live', 'held']);
  expect(two.close).not.toHaveBeenCalled();
  three.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(statesOf(tabs)).toEqual(['parked', 'parked', 'live']);
});

test('of two tabs that ask during a payment one gets the till, also when the first is heard late', async () => {
  let held: HoldReason | undefined = 'payment';
  const tabs = await threeTabs(createChannel => [
    { heldFor: () => held }, {}, { createChannel: through(createChannel, { sendMs: 500 }) },
  ]);
  const [one, two, three] = tabs;
  three.takeOver();
  two.takeOver();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(one.close).not.toHaveBeenCalled();
  held = undefined;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(statesOf(tabs).sort()).toEqual(['held', 'live', 'parked']);
  const loser = two.getState() === 'held' ? two : three;
  loser.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(loser.getState()).toBe('live');
  expect(statesOf(tabs).filter(state => state === 'live')).toHaveLength(1);
});

test('an answer meant for the tab before does not take the till from this one', async () => {
  const { createChannel, openTab } = browser();
  const ids: string[] = [];
  createChannel(LOCK).onmessage = ({ data }) => {
    const { type, id } = data as { type: string; id: string };
    if (type === 'handover-request') ids.push(id);
  };
  const tabs = [openTab(), openTab()];
  for (const tab of tabs) { tab.start(); await settle(); }
  tabs[1].takeOver();
  await settle();
  expect(statesOf(tabs)).toEqual(['parked', 'live']);
  expect(ids).toHaveLength(1);
  createChannel(`${LOCK}:wait`).postMessage({ type: 'yes', id: ids[0], holder: 'the tab before' });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(tabs[1].log).toEqual(['held', 'taking', 'live']);
});

test('a winner that hears everything late keeps the till', async () => {
  const tabs = await threeTabs(createChannel => [{}, { createChannel: through(createChannel, { hearMs: 500 }) }, {}]);
  tabs[1].takeOver();
  tabs[2].takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(statesOf(tabs)).toEqual(['parked', 'live', 'held']);
});

test.each<HoldReason>(['payment', 'reset'])('no tab that asks during a %s is told that the other one is silent', async reason => {
  let held: HoldReason | undefined = reason;
  let waitingSent = 0;
  const lost = (data: unknown) => (data as { type?: unknown }).type === 'waiting' && ++waitingSent > 1;
  const tabs = await threeTabs(createChannel => [{ heldFor: () => held, createChannel: through(createChannel, { lost }) }]);
  const [one, two, three] = tabs;
  two.takeOver();
  await settle();
  three.takeOver();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(two.log).not.toContain('blocked');
  expect(three.log).not.toContain('blocked');
  expect(one.close).not.toHaveBeenCalled();
  held = undefined;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(statesOf(tabs)).toEqual(['parked', 'live', 'held']);
});

test('a tab whose page stopped during a payment is waited for, not called silent', async () => {
  const { one, two } = await askASilentTab(['payment']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(two.log).not.toContain('blocked');
  expect(two.getState()).toBe('taking');
  expect(two.getWaitingFor()).toBe('payment');
  // It is closed: the browser frees its locks.
  one.page('pagehide');
  await settle();
  expect(two.getState()).toBe('live');
});

test.each<[string, (HoldReason | undefined)[]]>([
  ['had no payment', [undefined]],
  ['had finished its payment', ['payment', undefined]],
])('a tab whose page stopped when it %s is called silent after 3 seconds', async (_name, holds) => {
  const { two } = await askASilentTab(holds);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(two.getState()).toBe('taking');
  await vi.advanceTimersByTimeAsync(1);
  expect(two.getState()).toBe('blocked');
});

test.each<[string, (one: Tab) => void]>([
  ['in a tab that stays visible', () => { hold('payment'); }],
  ['in a tab that is hidden already', one => { one.page('visibilitychange'); hold('payment'); }],
  ['next to one that has ended', () => { const end = hold('payment'); hold('payment'); end(); }],
])('a payment %s is waited for when the tab falls silent', async (_name, pay) => {
  const { two } = await askSilentAfter(pay, REAL_HOLDS);
  for (const ms of [10_000, 50_000]) {
    await vi.advanceTimersByTimeAsync(ms);
    expect(two.log).not.toContain('blocked');
    expect(two.getState()).toBe('taking');
    expect(two.getWaitingFor()).toBe('payment');
  }
});

// Today's behaviour, and not wanted: a tab with a payment open is called silent when the browser refuses the lock that
// tells the others. When #934 is cured, the two rows with a refusal change.
test.each<['nobody' | 'one' | 'two', 'taking' | 'blocked']>([
  ['nobody', 'taking'],
  ['one', 'blocked'],
  ['two', 'blocked'],
])('a payment in a silent tab one, with the payment lock refused to %s, reads as %s after 3 seconds', async (refused, after) => {
  let refusals = 0;
  const { two } = await askSilentAfter(() => { hold('payment'); }, REAL_HOLDS, (tab, locks) => ({
    request(name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) {
      if (tab !== refused || name !== `${LOCK}:payment`) return locks.request(name, options, callback);
      refusals += 1;
      return Promise.reject(new DOMException('No more locks', 'SecurityError'));
    },
  }) as Locks);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(two.getState()).toBe('taking');
  await vi.advanceTimersByTimeAsync(1);
  expect(two.getState()).toBe(after);
  expect(refusals).toBe(refused === 'nobody' ? 0 : 1);
  if (refused === 'nobody') expect(two.getWaitingFor()).toBe('payment');
});

test.each<[string, () => Promise<void>]>([
  ['a payment that ended', async () => { const end = hold('payment'); await settle(); end(); }],
  ['only a write', async () => { hold('write'); }],
])('a tab that falls silent after %s is called silent after 3 seconds', async (_name, before) => {
  const { two } = await askSilentAfter(before, REAL_HOLDS);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(two.log).toEqual(['held', 'taking']);
  await vi.advanceTimersByTimeAsync(1);
  expect(two.getState()).toBe('blocked');
});

test.each<[string, () => Promise<void>]>([
  ['begins and ends twice in one go', async () => { hold('payment')(); hold('payment')(); }],
  ['is held twice at once', async () => {
    const ends = [hold('payment'), hold('payment')];
    await settle();
    for (const end of ends) end();
  }],
])('a payment that %s leaves no lock behind', async (_name, pay) => {
  const { locks, openTab } = browser();
  const tab = openTab(REAL_HOLDS);
  tab.start();
  await settle();
  await pay();
  await settle();
  expect(await locks.request(`${LOCK}:payment`, { ifAvailable: true }, lock => lock !== null)).toBe(true);
});

test('a tab that loses the till while it opens asks the cashier, and may take it over', async () => {
  const { locks, openTab } = browser();
  const [closing, other] = [openTab(), openTab()];
  for (const tab of [closing, other]) { tab.start(); await settle(); }
  closing.page('pagehide');
  await settle();
  const tab = openTab({ locks: takenMeanwhile(locks!, () => new Promise(done => {
    other.subscribe(() => { if (other.getState() === 'live') done(); });
    other.takeOver();
  })) });
  tab.start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tab.log).toEqual(['held']);
  expect(other.log).toEqual(['held', 'taking', 'live']);
  expect(other.close).not.toHaveBeenCalled();
  tab.takeOver();
  await settle();
  expect(tab.log).toEqual(['held', 'taking', 'live']);
  expect(other.getState()).toBe('parked');
});

test('an answer meant for another tab changes nothing while this one opens', async () => {
  const { locks, createChannel, openTab } = browser();
  const tab = openTab({ locks: takenMeanwhile(locks!, () => new Promise(done => {
    void locks!.request(LOCK, {}, () => { done(); return new Promise(() => {}); });
  })) });
  tab.start();
  await settle();
  const other = createChannel(`${LOCK}:wait`);
  const heard = vi.fn();
  other.onmessage = heard;
  other.postMessage({ type: 'still', id: 'of another tab', holder: 1 });
  await vi.advanceTimersByTimeAsync(2_999);
  expect(tab.getState()).toBe('checking');
  expect(tab.log).toEqual([]);
  expect(heard).not.toHaveBeenCalled();
  // It still asks: nobody answers it.
  await vi.advanceTimersByTimeAsync(1);
  expect(tab.log).toEqual(['blocked']);
});

test('a tab that waits for the till answers only a holder that heard its own request', async () => {
  const { createChannel, openTab } = browser();
  const [one, two] = [openTab({ heldFor: () => 'payment' }), openTab()];
  for (const tab of [one, two]) { tab.start(); await settle(); }
  let ownId: unknown;
  createChannel(LOCK).onmessage = ({ data }) => {
    const { type, id } = data as Record<string, unknown>;
    if (type === 'handover-request') ownId = id;
  };
  const other = createChannel(`${LOCK}:wait`);
  let answers: unknown[] = [];
  other.onmessage = ({ data }) => { if ((data as { type?: unknown }).type === 'yes') answers.push(data); };
  two.takeOver();
  await settle();
  expect(two.getState()).toBe('taking');
  expect(ownId).toEqual(expect.any(String));
  // The real holder asked as well, and got its answer.
  answers = [];
  other.postMessage({ type: 'still', id: 'of another tab', holder: 1 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(answers).toEqual([]);
  other.postMessage({ type: 'still', id: ownId, holder: 2 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(answers).toEqual([{ type: 'yes', id: ownId, holder: 2 }]);
  expect(two.getState()).toBe('taking');
});

test.each(['held', 'parked'] as const)('a channel the browser refuses leaves a %s tab free to ask again', async before => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let refuse = false;
  const tabs = await threeTabs(createChannel => {
    const refusable: CreateChannel = name => {
      if (refuse && name === LOCK) throw new Error('No more channels');
      return createChannel(name);
    };
    return before === 'held' ? [{}, { createChannel: refusable }] : [{ createChannel: refusable }];
  });
  const [one, two, three] = tabs;
  const tab = before === 'held' ? two : one;
  if (before === 'parked') {
    // It asks once and loses, so it has no library any more.
    two.takeOver();
    await settle();
    three.takeOver();
    await settle();
    two.takeOver();
    one.takeOver();
    await vi.advanceTimersByTimeAsync(5_000);
  }
  expect(tab.getState()).toBe(before);
  refuse = true;
  tab.takeOver();
  await settle();
  expect(tab.getState()).toBe(before);
  expect(warn).toHaveBeenCalledTimes(1);
  refuse = false;
  tab.takeOver();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(tab.getState()).toBe(before === 'held' ? 'live' : 'taking');
  expect(tab.reload).toHaveBeenCalledTimes(before === 'held' ? 0 : 1);
});
