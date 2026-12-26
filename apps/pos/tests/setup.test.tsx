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

/** Waits once with an immediate queued during the wait and Testing Library's own timer due before it. */
async function immediateRanDuringWait(): Promise<boolean> {
  let ran = false;
  // From inside an immediate, the event loop reaches the timers before the next immediate.
  return new Promise<boolean>((resolve, reject) => {
    setImmediate(() => {
      waitFor(() => {
        setImmediate(() => { ran = true; });
        void (async () => {
          // Long enough for Testing Library to have set its setTimeout(0), which the busy loop then makes due.
          for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
          const end = performance.now() + 5;
          while (performance.now() < end) { /* busy */ }
        })();
      }).then(() => resolve(ran), reject);
    });
  });
}

test('T2: a wait ends after an immediate queued during it, even when the timer is due first', async () => {
  const results: boolean[] = [];
  for (let run = 0; run < 10; run += 1) results.push(await immediateRanDuringWait());
  expect(results).toEqual(Array.from({ length: 10 }, () => true));
});

test('T3: a wait returns while setImmediate is faked', async () => {
  // Only the immediate: a bare useFakeTimers() also stops Testing Library's own setTimeout(0), setup file or not.
  vi.useFakeTimers({ toFake: ['setImmediate', 'clearImmediate'] });
  const callback = vi.fn(() => 'done');
  await expect(waitFor(callback)).resolves.toBe('done');
  expect(callback).toHaveBeenCalledTimes(1);
});
