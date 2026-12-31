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

/** The plugin's version could not be read: a version with the registry has the reports permission too. */
const rightsUnread = (cashier: Pick<CashierCapabilities, 'registry' | 'reports'>) => cashier.registry === true && cashier.reports === undefined;
/** Something the start asks for could not be read, and the store may still answer it. */
const incomplete = (cashier: CashierCapabilities) => (!cashier.known && !cashier.unreported) || rightsUnread(cashier);

/** Reads the cashier's permissions again when an answer of the store calls for it, as v2: a new fingerprint in
 *  X-WCPOS-Permissions (WCPOS 2.1.0 or later), or a 403. While the list or the plugin's rights are unread, any good
 *  answer does. A read that fails keeps the last list, unlike v2, and what its other half did bring is taken. */
export function watchPermissions({ cashier, read, readRights, now = Date.now }: {
  cashier: CashierCapabilities; read(): Promise<CashierCapabilities>;
  readRights(): Promise<{ registry: boolean; reports?: true }>; now?(): number;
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
    const [answer, rights] = await Promise.all([
      read().catch(() => undefined),
      fingerprint === undefined && rightsUnread(cashier$.value) ? readRights().catch(() => undefined) : undefined,
    ]);
    reading$.next(false);
    failed = !answer?.known;
    if (stopped) return;
    if (!answer?.known) {
      const was = cashier$.value;
      const brought = rights && !rightsUnread(rights) ? rights : undefined;
      // "Reports no permissions" is an answer: it takes the place of a failure, never of a known list.
      const list = answer?.unreported && !was.known && (!was.unreported || was.reason !== answer.reason) ? answer : was;
      const { registry, reports } = brought ?? was;
      if (brought || list !== was) cashier$.next({ ...list, registry, ...(reports !== undefined && { reports }) });
      return { kind: answer?.failure ?? 'failed', kept: was.known };
    }
    // Only a plugin with the registry sends a fingerprint.
    const { registry, reports } = fingerprint !== undefined ? { registry: true, reports: true } : rights ?? cashier$.value;
    const next = { ...answer, registry, ...(reports !== undefined && { reports }) };
    const changed = !same(cashier$.value, next);
    // Another list after a 403 is not the held fingerprint's: the next fingerprint is read, also when it is that one again.
    if (fingerprint !== undefined || changed) held = fingerprint;
    if (!changed) return { kind: 'unchanged' };
    const had = cashier$.value.known ? cashier$.value.granted : [];
    const wasKnown = cashier$.value.known;
    cashier$.next(next);
    const missing = (from: readonly string[], names: readonly string[]) => names.filter(name => !from.includes(name)).length;
    const granted = missing(had, answer.granted), removed = missing(answer.granted, had);
    // Only the plugin's rights changed: the list is the same.
    if (wasKnown && !granted && !removed) return { kind: 'unchanged' };
    return { kind: 'updated', granted, removed };
  }

  return {
    cashier$,
    reading$,
    refresh: () => signal(undefined, true),
    watch: fetch => async (input, init) => {
      const response = await fetch(input, init);
      try {
        const good = response.ok || response.status === 304;
        const fingerprint = good ? response.headers.get('X-WCPOS-Permissions') : null;
        if (fingerprint !== null && FINGERPRINT.test(fingerprint)) void signal(fingerprint);
        else if (response.status === 403 || (good && incomplete(cashier$.value))) void signal();
      } catch { /* the request is the caller's; watching it never fails it */ }
      return response;
    },
    stop() { stopped = true; },
  };
}
