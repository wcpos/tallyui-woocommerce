import type { ServerCapabilities } from '@tallyui/core';
import { outboxLogger } from '@tallyui/pos';

type Capabilities = ServerCapabilities | undefined;

export function trusted(capabilities: Capabilities): boolean {
  return !!capabilities && capabilities.orderCreate > 3 && capabilities.coupons !== false;
}

export function storeVersion(read: () => Promise<Capabilities>, known: () => Capabilities) {
  let saved: Capabilities;
  let given: Capabilities;
  let stopped = false;
  let pending: Promise<number> | undefined;
  let wake: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  // failed: the failed reads in a row of this wait.
  let waiting: { nextAt: number | undefined; failed: number } | undefined;

  function setWaiting(next: typeof waiting) {
    if (waiting === next || (waiting && next && waiting.nextAt === next.nextAt && waiting.failed === next.failed)) return;
    waiting = next;
    for (const listener of listeners) listener();
  }

  function getMaxOrderCreateVersion(): Promise<number> {
    if (stopped) return new Promise(() => {});
    if (pending) return pending;
    let resolve!: (version: number) => void;
    const promise = new Promise<number>(done => { resolve = done; });
    pending = promise;
    let delay = 0;
    let failed = 0;
    let signalled = false;

    // woken: started by wake(), not by the timer. Its failure keeps the pause as it was, so Retry never makes the till wait longer.
    async function attempt(woken = false) {
      signalled = false;
      timer = undefined;
      let catalogue = known();
      if (!trusted(catalogue) && !saved) {
        if (delay) setWaiting({ nextAt: undefined, failed });
        let answer: Capabilities;
        try { answer = await read(); } catch { answer = undefined; }
        if (pending !== promise) return;
        saved = answer;
        catalogue = known();
      }
      const capabilities = trusted(catalogue) ? catalogue : saved;
      if (capabilities) {
        given = capabilities;
        pending = wake = undefined;
        setWaiting(undefined);
        if (delay) outboxLogger.info('The store was read, so waiting sales go out');
        resolve(capabilities.orderCreate);
        return;
      }
      if (!delay) outboxLogger.warn('The store could not be read, so new sales wait');
      failed++;
      if (!woken) delay = Math.min(delay * 2 || 5_000, 60_000);
      if (signalled) void attempt(true);
      else {
        timer = setTimeout(() => { void attempt(); }, delay);
        setWaiting({ nextAt: Date.now() + delay, failed });
      }
    }

    wake = () => {
      if (timer === undefined) signalled = true;
      else {
        clearTimeout(timer);
        void attempt(true);
      }
    };
    void attempt();
    return promise;
  }

  return {
    getMaxOrderCreateVersion,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    waiting: () => waiting,
    getCustomLineFacts: () => (given ?? known())?.customLineFacts,
    wake: () => wake?.(),
    start() { stopped = false; },
    stop() {
      stopped = true;
      clearTimeout(timer);
      // The outbox sends even after stop if its await settles, including on rejection.
      pending = wake = undefined;
      setWaiting(undefined);
    },
  };
}
