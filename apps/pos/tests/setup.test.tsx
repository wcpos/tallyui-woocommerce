import { waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function expectNoNetwork() {
  const error: unknown = await fetch('https://shop.example/x').catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(TypeError);
  expect((error as TypeError).message).toContain('https://shop.example/x');
  expect((error as TypeError).message).toContain('Tests do not use the network');
}

test('T1: a request that no test answers fails at once, also after a stub is taken away', async () => {
  await expectNoNetwork();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('stubbed')));
  expect(await (await fetch('https://shop.example/x')).text()).toBe('stubbed');
  vi.unstubAllGlobals();
  await expectNoNetwork();
});

async function microtasks() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

/** Long enough for Testing Library to have set its setTimeout(0), which the busy loop then makes due. */
async function makeTimerDue() {
  await microtasks();
  const end = performance.now() + 5;
  while (performance.now() < end) { /* busy */ }
}

/** Waits once, with `queue` called during the wait; true when its `done` ran before the wait returned. */
async function doneDuringWait(queue: (done: () => void) => void): Promise<boolean> {
  let ran = false;
  // From inside an immediate, the event loop reaches the timers before the next immediate.
  return new Promise<boolean>((resolve, reject) => {
    setImmediate(() => {
      waitFor(() => {
        queue(() => { ran = true; });
      }).then(() => resolve(ran), reject);
    });
  });
}

test('T2: a wait ends after an immediate queued during it, even when the timer is due first', async () => {
  const queue = (done: () => void) => { setImmediate(done); void makeTimerDue(); };
  const results: boolean[] = [];
  for (let run = 0; run < 10; run += 1) results.push(await doneDuringWait(queue));
  expect(results).toEqual(Array.from({ length: 10 }, () => true));
});

test('T3: a wait returns while setImmediate is faked', async () => {
  // Only the immediate: a bare useFakeTimers() also stops Testing Library's own setTimeout(0), setup file or not.
  vi.useFakeTimers({ toFake: ['setImmediate', 'clearImmediate'] });
  const callback = vi.fn(() => 'done');
  await expect(waitFor(callback)).resolves.toBe('done');
  expect(callback).toHaveBeenCalledTimes(1);
});

test('T4: a wait also ends after an immediate that the first turn queued', async () => {
  const queue = (done: () => void) => {
    setImmediate(() => { setImmediate(done); });
    // Queued after the wrapper's first turn, so it runs in the same round: with no second turn, the timer is set
    // by then, and the time spent here makes it due before the inner immediate.
    void microtasks().then(() => { setImmediate(() => { void makeTimerDue(); }); });
  };
  const results: boolean[] = [];
  for (let run = 0; run < 10; run += 1) results.push(await doneDuringWait(queue));
  expect(results).toEqual(Array.from({ length: 10 }, () => true));
});
