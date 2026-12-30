import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTillTab, type TillTabOptions } from '../lib/live-tab';
import type { HoldReason } from '../lib/till-hold';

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

function browser() {
  const locks = fakeLocks();
  const createChannel = fakeChannels();
  /** `log` holds each state the tab told its listener, and `close` when its databases were closed. */
  function openTab(options: TillTabOptions = {}) {
    const events = new EventTarget();
    const log: string[] = [];
    const close = vi.fn(async () => { log.push('close'); });
    const reload = vi.fn();
    const tab = createTillTab({ locks, createChannel, events, close, reload, heldFor: () => undefined, ...options });
    tab.subscribe(() => { log.push(tab.getState()); });
    const page = (type: 'pagehide' | 'pageshow', persisted: boolean) => {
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
async function threeTabs() {
  const { openTab } = browser();
  const tabs = [openTab(), openTab(), openTab()] as const;
  for (const tab of tabs) { tab.start(); await settle(); }
  return tabs;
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
