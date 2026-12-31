import { BehaviorSubject, type Observable } from 'rxjs';
import type { CashierCapabilities } from './capabilities';

// Every request of a cashier who lost access answers 403, so a refusal, like a read that failed, waits this long (v2's gate).
const RETRY_AFTER_MS = 60_000;
const FINGERPRINT = /^[0-9a-f]{16}$/;

/** What a read asked for by hand found. `granted` and `removed` count names; `kept`: the last list, still in use, is a known one. */
export type PermissionsRead =
  | { kind: 'updated'; granted: number; removed: number }
  | { kind: 'unchanged' }
  | { kind: 'offline' | 'expired' | 'refused' | 'failed'; kept: boolean };

export interface PermissionsRefresh {
  /** True while any read runs, automatic or by hand. */
  reading$: Observable<boolean>;
  /** Reads at once. Undefined when it did not read (one was running, or the watch had stopped) or was stopped meanwhile. */
  refresh(): Promise<PermissionsRead | undefined>;
}

function same(a: CashierCapabilities, b: CashierCapabilities): boolean {
  return a.known && b.known && a.registry === b.registry && a.reports === b.reports && a.granted.length === b.granted.length
    && a.granted.every(capability => b.granted.includes(capability));
}

/** Reads the cashier's permissions again when an answer of the store calls for it, as v2: a new fingerprint in
 *  X-WCPOS-Permissions (WCPOS 2.1.0 or later), or a 403. A read that fails keeps the last list, unlike v2. */
export function watchPermissions({ cashier, read, now = Date.now }: {
  cashier: CashierCapabilities; read(): Promise<CashierCapabilities>; now?(): number;
}): PermissionsRefresh & { cashier$: Observable<CashierCapabilities>; watch(fetch: typeof globalThis.fetch): typeof globalThis.fetch; stop(): void } {
  const cashier$ = new BehaviorSubject(cashier);
  let held: string | undefined; // the fingerprint the list in cashier$ was read for
  let startedAt: number | undefined;
  let failed = false;
  const reading$ = new BehaviorSubject(false);
  let stopped = false;

  async function signal(fingerprint?: string, byHand = false): Promise<PermissionsRead | undefined> {
    if (stopped || reading$.value || (fingerprint !== undefined && fingerprint === held)) return;
    const at = now();
    // No timer: the next signal after the wait starts the read. A clock set back does not lengthen it.
    if (!byHand && (failed || fingerprint === undefined) && startedAt !== undefined && at >= startedAt && at - startedAt < RETRY_AFTER_MS) return;
    startedAt = at;
    reading$.next(true);
    const answer = await read().catch(() => undefined);
    reading$.next(false);
    failed = !answer?.known;
    if (stopped) return;
    if (!answer?.known) return { kind: answer?.failure ?? 'failed', kept: cashier$.value.known };
    // Only a plugin with the registry sends a fingerprint.
    const reports = fingerprint !== undefined || cashier$.value.reports;
    const next = { ...answer, registry: fingerprint !== undefined || cashier$.value.registry, ...(reports !== undefined && { reports }) };
    const changed = !same(cashier$.value, next);
    // Another list after a 403 is not the held fingerprint's: the next fingerprint is read, also when it is that one again.
    if (fingerprint !== undefined || changed) held = fingerprint;
    if (!changed) return { kind: 'unchanged' };
    const had = cashier$.value.known ? cashier$.value.granted : [];
    cashier$.next(next);
    const missing = (from: readonly string[], names: readonly string[]) => names.filter(name => !from.includes(name)).length;
    return { kind: 'updated', granted: missing(had, answer.granted), removed: missing(answer.granted, had) };
  }

  return {
    cashier$,
    reading$,
    refresh: () => signal(undefined, true),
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
