import { useCallback, useEffect, useRef, useState } from 'react';
import { getStorageHealth } from '@tallyui/database';
import type { StorageHealth, TallyDatabase } from '@tallyui/database';
import { toast } from './toast/toast';

const stopped = (health: StorageHealth) => health.status === 'stalled' || health.status === 'dead';
export const SENDING_A_SALE = 'sending a sale to the store'; // The act for `refuses` where a refused sale is sent again.

/**
 * v2 `packages/core/src/screens/main/hooks/use-storage-health.ts:59` (`useStorageDegraded`).
 * `stalled` matches v2's "write past its deadline" and `dead` matches v2's "lost worker".
 * Recovery from `dead` is TallyUI's watchdog's business, not this hook's.
 * Storage without a watchdog (native) never reports degraded.
 */
export function useStorageDegraded(db: TallyDatabase | undefined): boolean {
  const [degraded, setDegraded] = useState(false);
  useEffect(() => {
    const health = db ? getStorageHealth(db) : undefined;
    if (!health) {
      setDegraded(false);
      return;
    }
    const subscription = health.subscribe(h => setDegraded(stopped(h)));
    return () => subscription.unsubscribe();
  }, [db]);
  return degraded;
}

/**
 * v2 `use-storage-health.ts` (`useStorageMoneyPathGuard`): while the local database is stopped no payment is taken and no sale
 * voided. `refuses` is asked at the press, says why in a toast, and keeps its identity.
 */
export function useStorageStop(db: TallyDatabase | undefined): { degraded: boolean; refuses: (act?: string) => boolean } {
  const degraded = useStorageDegraded(db);
  const dbNow = useRef(db);
  dbNow.current = db;
  const refuses = useCallback((act = 'taking payment or voiding a sale') => {
    let refuse = false;
    // The health answers a new subscriber at once with its newest value, so the last render does not count.
    if (dbNow.current) getStorageHealth(dbNow.current)?.subscribe(health => { refuse = stopped(health); }).unsubscribe();
    if (refuse) toast({ id: 'pos-storage-stop', type: 'error', title: `Local database unavailable — reload the app before ${act}.` });
    return refuse;
  }, []);
  return { degraded, refuses };
}
