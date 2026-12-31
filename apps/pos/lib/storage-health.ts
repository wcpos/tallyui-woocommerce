import { useCallback, useEffect, useRef, useState } from 'react';
import { getStorageHealth } from '@tallyui/database';
import type { StorageHealth, TallyDatabase } from '@tallyui/database';
import type { Observable } from 'rxjs';
import { getOrdersHealth } from './sale/order-store';
import { useOutbox } from './sale/outbox-context';
import { toast } from './toast/toast';

const stopped = (health: StorageHealth) => health.status === 'stalled' || health.status === 'dead';
export const SENDING_A_SALE = 'sending a sale to the store'; // The act for `refuses` where a refused sale is sent again.

/**
 * v2 `packages/core/src/screens/main/hooks/use-storage-health.ts:59` (`useStorageDegraded`).
 * `stalled` matches v2's "write past its deadline" and `dead` matches v2's "lost worker".
 * Recovery from `dead` is TallyUI's watchdog's business, not this hook's.
 * Storage without a watchdog (native) never reports degraded.
 * The catalogue database only: this draws the products side's banner, whose button reloads the app, and on a phone the
 * Products tab can be reached while a sale is being saved to the orders database.
 */
export function useStorageDegraded(db: TallyDatabase | undefined): boolean {
  return useStopped(db ? getStorageHealth(db) : undefined);
}

function useStopped(health: Observable<StorageHealth> | undefined): boolean {
  const [degraded, setDegraded] = useState(false);
  useEffect(() => {
    if (!health) {
      setDegraded(false);
      return;
    }
    const subscription = health.subscribe(h => setDegraded(stopped(h)));
    return () => subscription.unsubscribe();
  }, [health]);
  return degraded;
}

/** The health answers a new subscriber at once with its newest value, so the last render does not count. */
function stoppedNow(health: Observable<StorageHealth> | undefined): boolean {
  let now = false;
  health?.subscribe(h => { now = stopped(h); }).unsubscribe();
  return now;
}

/**
 * v2 `use-storage-health.ts` (`useStorageMoneyPathGuard`): while the catalogue database `db` or the cashier's orders database is
 * stopped, no payment is taken, no sale voided and none sent again. `refuses` is asked at the press, says why in a toast, and keeps its identity.
 */
export function useStorageStop(db: TallyDatabase | undefined): { degraded: boolean; refuses: (act?: string) => boolean } {
  const outbox = useOutbox();
  const orders = outbox.enabled ? outbox.orders : undefined;
  const catalogueStopped = useStorageDegraded(db);
  const ordersStopped = useStopped(getOrdersHealth(orders));
  const now = useRef({ db, orders });
  now.current = { db, orders };
  const refuses = useCallback((act = 'taking payment or voiding a sale') => {
    const { db, orders } = now.current;
    const refuse = stoppedNow(db && getStorageHealth(db)) || stoppedNow(getOrdersHealth(orders));
    if (refuse) toast({ id: 'pos-storage-stop', type: 'error', title: `Local database unavailable — reload the app before ${act}.` });
    return refuse;
  }, []);
  return { degraded: catalogueStopped || ordersStopped, refuses };
}
