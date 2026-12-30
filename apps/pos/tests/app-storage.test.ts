import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const terminate = vi.fn();
const createStorageInstance = vi.fn();
vi.mock('../lib/storage', () => ({ createStorage: vi.fn(() => ({ terminate, createStorageInstance })) }));

// The storage is one per page, so each test loads the module anew.
let app: typeof import('../lib/app-storage');
beforeEach(async () => {
  vi.resetModules();
  terminate.mockReset();
  app = await import('../lib/app-storage');
  app.appStorage();
});
afterEach(() => { vi.useRealTimers(); });

test('each open database closes once, then the worker ends', async () => {
  const calls: string[] = [];
  terminate.mockImplementation(() => { calls.push('terminate'); });
  let finish!: () => void;
  const first = vi.fn(async () => { calls.push('first'); });
  const second = vi.fn(async () => { await new Promise<void>(resolve => { finish = resolve; }); calls.push('second'); });
  const closeFirst = app.trackOpen(first);
  const closeSecond = app.trackOpen(second);
  const byOwner = closeFirst();
  const all = app.closeAppStorage();
  expect(closeFirst()).toBe(byOwner);
  await byOwner;
  expect(second).toHaveBeenCalledTimes(1);
  expect(terminate).not.toHaveBeenCalled();
  finish();
  await all;
  await closeSecond();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['first', 'second', 'terminate']);
});

test('a close that fails stops neither the others nor the end of the worker', async () => {
  const other = vi.fn(async () => {});
  app.trackOpen(async () => { throw new Error('disk full'); });
  app.trackOpen(() => { throw new Error('thrown at once'); });
  app.trackOpen(other);
  await expect(app.closeAppStorage()).resolves.toBeUndefined();
  expect(other).toHaveBeenCalledTimes(1);
  expect(terminate).toHaveBeenCalledTimes(1);
});

test('a close that never settles is waited for 10 seconds', async () => {
  vi.useFakeTimers();
  app.trackOpen(() => new Promise(() => {}));
  const all = app.closeAppStorage();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(terminate).toHaveBeenCalledTimes(1);
  await all;
});

test('a closed storage is never opened again, and closing twice is one close', async () => {
  vi.useFakeTimers();
  const { createStorage } = await import('../lib/storage');
  vi.mocked(createStorage).mockClear();
  const all = app.closeAppStorage();
  expect(app.closeAppStorage()).toBe(all);
  expect(() => app.appStorage()).toThrow('The till was taken over in another tab. Reload this page.');
  await all;
  expect(vi.getTimerCount()).toBe(0);
  expect(() => app.appStorage()).toThrow('The till was taken over in another tab. Reload this page.');
  expect(createStorage).not.toHaveBeenCalled();
  expect(terminate).toHaveBeenCalledTimes(1);
});

test('the till stays in this tab during each write to the storage', async () => {
  const { heldFor } = await import('../lib/till-hold');
  let answer!: (result: unknown) => void;
  const seen: unknown[] = [];
  const instance = {
    bulkWrite(...args: unknown[]) {
      seen.push(this, args);
      return new Promise((resolve, reject) => { answer = result => result instanceof Error ? reject(result) : resolve(result); });
    },
  };
  createStorageInstance.mockResolvedValue(instance);
  const storage = app.appStorage();
  expect(app.appStorage()).toBe(storage);
  const params = { databaseName: 'till' } as Parameters<typeof storage.createStorageInstance>[0];
  const opened = await storage.createStorageInstance(params);
  expect(opened).toBe(instance);
  expect(createStorageInstance).toHaveBeenCalledExactlyOnceWith(params);
  expect(heldFor()).toBeUndefined();

  const written = opened.bulkWrite([], 'sale');
  expect(heldFor()).toBe('write');
  expect(seen).toEqual([instance, [[], 'sale']]);
  answer({ error: [] });
  await expect(written).resolves.toEqual({ error: [] });
  expect(heldFor()).toBeUndefined();

  const refused = opened.bulkWrite([], 'sale');
  expect(heldFor()).toBe('write');
  answer(new Error('disk full'));
  await expect(refused).rejects.toThrow('disk full');
  expect(heldFor()).toBeUndefined();

  await app.closeAppStorage();
  expect(terminate).toHaveBeenCalledTimes(1);
});
