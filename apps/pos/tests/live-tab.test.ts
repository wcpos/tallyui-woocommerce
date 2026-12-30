import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTillTab, type TillTabOptions } from '../lib/live-tab';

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
    const tab = createTillTab({ locks, createChannel, events, close, reload, isBusy: () => false, ...options });
    tab.subscribe(() => { log.push(tab.getState()); });
    const page = (type: 'pagehide' | 'pageshow', persisted: boolean) => {
      events.dispatchEvent(Object.defineProperty(new Event(type), 'persisted', { value: persisted }));
    };
    return { ...tab, log, close, reload, page };
  }
  return { locks, openTab };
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
  const { one, two } = await twoTabs({ isBusy: () => busy });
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
  const { one, two } = await twoTabs({ isBusy: () => true });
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
