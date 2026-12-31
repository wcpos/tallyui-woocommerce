import { BehaviorSubject, type Observable } from 'rxjs';
import type { CashierCapabilities } from './capabilities';

// Every request of a cashier who lost access answers 403, so a refusal, like a read that failed, waits this long (v2's gate).
const RETRY_AFTER_MS = 60_000;
const FINGERPRINT = /^[0-9a-f]{16}$/;

function same(a: CashierCapabilities, b: CashierCapabilities): boolean {
  return a.known && b.known && a.registry === b.registry && a.reports === b.reports && a.granted.length === b.granted.length
    && a.granted.every(capability => b.granted.includes(capability));
}

/** Reads the cashier's permissions again when an answer of the store calls for it, as v2: a new fingerprint in
 *  X-WCPOS-Permissions (WCPOS 2.1.0 or later), or a 403. A read that fails keeps the last list, unlike v2. */
export function watchPermissions({ cashier, read, now = Date.now }: {
  cashier: CashierCapabilities; read(): Promise<CashierCapabilities>; now?(): number;
}): { cashier$: Observable<CashierCapabilities>; watch(fetch: typeof globalThis.fetch): typeof globalThis.fetch; stop(): void } {
  const cashier$ = new BehaviorSubject(cashier);
  let held: string | undefined; // the fingerprint the list in cashier$ was read for
  let startedAt: number | undefined;
  let failed = false;
  let reading = false;
  let stopped = false;

  async function signal(fingerprint?: string) {
    if (stopped || reading || (fingerprint !== undefined && fingerprint === held)) return;
    const at = now();
    // No timer: the next signal after the wait starts the read. A clock set back does not lengthen it.
    if ((failed || fingerprint === undefined) && startedAt !== undefined && at >= startedAt && at - startedAt < RETRY_AFTER_MS) return;
    startedAt = at;
    reading = true;
    const answer = await read().catch(() => undefined);
    reading = false;
    failed = !answer?.known;
    if (stopped || !answer?.known) return;
    // Only a plugin with the registry sends a fingerprint.
    const reports = fingerprint !== undefined || cashier$.value.reports;
    const next = { ...answer, registry: fingerprint !== undefined || cashier$.value.registry, ...(reports !== undefined && { reports }) };
    const changed = !same(cashier$.value, next);
    // Another list after a 403 is not the held fingerprint's: the next fingerprint is read, also when it is that one again.
    if (fingerprint !== undefined || changed) held = fingerprint;
    if (changed) cashier$.next(next);
  }

  return {
    cashier$,
    watch: fetch => async (input, init) => {
      const response = await fetch(input, init);
      try {
        const fingerprint = response.ok || response.status === 304 ? response.headers.get('X-WCPOS-Permissions') : null;
        if (fingerprint !== null && FINGERPRINT.test(fingerprint)) void signal(fingerprint);
        else if (response.status === 403) void signal();
      } catch { /* the request is the caller's; watching it never fails it */ }
      return response;
    },
    stop() { stopped = true; },
  };
}
