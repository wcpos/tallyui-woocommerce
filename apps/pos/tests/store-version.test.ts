import type { ServerCapabilities } from '@tallyui/core';
import { outboxLogger } from '@tallyui/pos';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { storeVersion } from '../lib/sale/store-version';

const unknown = () => undefined;
const store = { orderCreate: 14, customLineFacts: { virtual: true } } as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('pauses double from five seconds and stay at sixty', async () => {
  const read = vi.fn(async () => undefined);
  const version = storeVersion(read, unknown);
  void version.getMaxOrderCreateVersion();
  let calls = 1;
  for (const seconds of [5, 10, 20, 40, 60, 60]) {
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(read).toHaveBeenCalledTimes(calls);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(++calls);
  }
  version.stop();
});

test('a failed Retry keeps the pause that was running, and the timer still doubles it', async () => {
  const version = storeVersion(async () => undefined, unknown);
  void version.getMaxOrderCreateVersion();
  await vi.advanceTimersByTimeAsync(20_000); // Reads at 0, 5 and 15 s.
  expect(version.waiting()).toEqual({ nextAt: Date.now() + 15_000, failed: 3 });
  version.wake();
  await vi.advanceTimersByTimeAsync(0);
  expect(version.waiting()).toEqual({ nextAt: Date.now() + 20_000, failed: 4 });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(version.waiting()).toEqual({ nextAt: Date.now() + 40_000, failed: 5 });
  version.stop();
});

test('three failed Retries in one pause leave it at five seconds and all count', async () => {
  const version = storeVersion(async () => undefined, unknown);
  void version.getMaxOrderCreateVersion();
  await vi.advanceTimersByTimeAsync(0);
  for (const failed of [2, 3, 4]) {
    await vi.advanceTimersByTimeAsync(1_000);
    version.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(version.waiting()).toEqual({ nextAt: Date.now() + 5_000, failed });
  }
  version.stop();
});

test('the read that follows a wake during a read does not lengthen the pause either', async () => {
  let fail!: () => void;
  const read = vi.fn(() => new Promise<undefined>(resolve => { fail = () => resolve(undefined); }));
  const version = storeVersion(read, unknown);
  const failBoth = async () => {
    version.wake();
    fail();
    await vi.advanceTimersByTimeAsync(0);
    fail();
    await vi.advanceTimersByTimeAsync(0);
  };
  void version.getMaxOrderCreateVersion();
  await failBoth();
  expect(version.waiting()).toEqual({ nextAt: Date.now() + 5_000, failed: 2 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(read).toHaveBeenCalledTimes(3);
  // The timer's own read doubles the pause once.
  await failBoth();
  expect(version.waiting()).toEqual({ nextAt: Date.now() + 10_000, failed: 4 });
  version.stop();
});

test('waiting reports each pause and read after the first failure until the store answers', async () => {
  const read = vi.fn(async (): Promise<ServerCapabilities | undefined> => store)
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  const version = storeVersion(read, unknown);
  const listener = vi.fn(version.waiting);
  const removed = vi.fn();
  version.subscribe(listener);
  const unsubscribe = version.subscribe(removed);
  const answer = version.getMaxOrderCreateVersion();
  expect(version.waiting()).toBeUndefined();
  expect(listener).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  const pause = version.waiting();
  expect(pause).toEqual({ nextAt: Date.now() + 5_000, failed: 1 });
  expect(version.waiting()).toBe(pause);
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
  vi.advanceTimersByTime(5_000);
  expect(version.waiting()).toStrictEqual({ nextAt: undefined, failed: 1 });
  expect(listener).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(version.waiting()).toEqual({ nextAt: Date.now() + 10_000, failed: 2 });
  expect(listener).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(10_000);
  expect(version.waiting()).toStrictEqual({ nextAt: undefined, failed: 2 });
  expect(listener).toHaveBeenCalledTimes(4);
  expect(await answer).toBe(14);
  expect(version.waiting()).toBeUndefined();
  expect(listener).toHaveBeenCalledTimes(5);
  expect(removed).toHaveBeenCalledOnce();
});

test('two callers share the read and get the same answer', async () => {
  const read = vi.fn(async () => store);
  const version = storeVersion(read, unknown);
  const a = version.getMaxOrderCreateVersion();
  const b = version.getMaxOrderCreateVersion();
  expect(await Promise.all([a, b])).toEqual([14, 14]);
  expect(read).toHaveBeenCalledTimes(1);
});

test('wake interrupts a pause, and does nothing without a wait', async () => {
  const read = vi.fn(async (): Promise<ServerCapabilities | undefined> => store).mockResolvedValueOnce(undefined);
  const version = storeVersion(read, unknown);
  version.wake();
  expect(read).not.toHaveBeenCalled();
  const answer = version.getMaxOrderCreateVersion();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  version.wake();
  expect(read).toHaveBeenCalledTimes(2);
  expect(await answer).toBe(14);
  expect(vi.getTimerCount()).toBe(0);
  version.wake();
  expect(read).toHaveBeenCalledTimes(2);
});

test('a wake during a read retries immediately after it fails, never in parallel', async () => {
  let fail!: () => void;
  const read = vi.fn(async (): Promise<ServerCapabilities | undefined> => store)
    .mockImplementationOnce(() => new Promise(resolve => { fail = () => resolve(undefined); }));
  const version = storeVersion(read, unknown);
  const answer = version.getMaxOrderCreateVersion();
  version.wake();
  expect(read).toHaveBeenCalledTimes(1);
  fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  expect(await answer).toBe(14);
});

test('stop clears a pause without resolving or rejecting the wait', async () => {
  const read = vi.fn(async () => undefined);
  const version = storeVersion(read, unknown);
  const listener = vi.fn();
  version.subscribe(listener);
  const settled = vi.fn();
  void version.getMaxOrderCreateVersion().then(settled, settled);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  expect(version.waiting()).toBeDefined();
  expect(listener).toHaveBeenCalledOnce();
  version.stop();
  expect(version.waiting()).toBeUndefined();
  expect(listener).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  version.wake();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(settled).not.toHaveBeenCalled();
});

test('a failed read after stop does not publish a wait', async () => {
  const version = storeVersion(async () => undefined, unknown);
  const listener = vi.fn();
  version.subscribe(listener);
  void version.getMaxOrderCreateVersion();
  version.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(version.waiting()).toBeUndefined();
  expect(listener).not.toHaveBeenCalled();
});

test('a late answer after stop settles nothing, even after start answers a new caller', async () => {
  let finish!: (answer: ServerCapabilities) => void;
  const read = vi.fn(async (): Promise<ServerCapabilities> => store)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const version = storeVersion(read, unknown);
  const settled = vi.fn();
  void version.getMaxOrderCreateVersion().then(settled, settled);
  version.stop();
  version.start();
  expect(await version.getMaxOrderCreateVersion()).toBe(14);
  finish({ orderCreate: 3 });
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(await version.getMaxOrderCreateVersion()).toBe(14);
  expect(read).toHaveBeenCalledTimes(2);
});

test('a call after stop settles nothing, even after start answers a new caller', async () => {
  const read = vi.fn(async () => store);
  const version = storeVersion(read, unknown);
  const settled = vi.fn();
  version.stop();
  void version.getMaxOrderCreateVersion().then(settled, settled);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  version.start();
  expect(await version.getMaxOrderCreateVersion()).toBe(14);
  expect(read).toHaveBeenCalledOnce();
  expect(settled).not.toHaveBeenCalled();
});

test('three failed reads including a throw log the beginning and end of one wait', async () => {
  const warn = vi.spyOn(outboxLogger, 'warn');
  const info = vi.spyOn(outboxLogger, 'info');
  const read = vi.fn(async (): Promise<ServerCapabilities | undefined> => store)
    .mockImplementationOnce(() => { throw new Error('Offline'); })
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  const version = storeVersion(read, unknown);
  const answer = version.getMaxOrderCreateVersion();
  await vi.advanceTimersByTimeAsync(34_999);
  expect(read).toHaveBeenCalledTimes(3);
  expect(warn.mock.calls).toEqual([['The store could not be read, so new sales wait']]);
  expect(info).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await answer).toBe(14);
  expect(info.mock.calls).toEqual([['The store was read, so waiting sales go out']]);
});

test('facts follow the version given, with a trusted catalogue ahead of the saved read', async () => {
  const poor = { orderCreate: 5, coupons: false, customLineFacts: { downloadable: true } } as const;
  let catalogue: ServerCapabilities = poor;
  const read = vi.fn(async () => store);
  const version = storeVersion(read, () => catalogue);
  expect(version.getCustomLineFacts()).toEqual(poor.customLineFacts);
  expect(await version.getMaxOrderCreateVersion()).toBe(14);
  catalogue = { orderCreate: 7 };
  expect(version.getCustomLineFacts()).toEqual(store.customLineFacts);
  expect(await version.getMaxOrderCreateVersion()).toBe(7);
  catalogue = poor;
  expect(version.getCustomLineFacts()).toBeUndefined();
  expect(await version.getMaxOrderCreateVersion()).toBe(14);
  expect(version.getCustomLineFacts()).toEqual(store.customLineFacts);
  expect(read).toHaveBeenCalledTimes(1);
});
