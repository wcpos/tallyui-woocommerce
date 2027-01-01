import { useEffect, useRef, useState } from 'react';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { oneCopyAtStart } from './one-copy-at-start';
import { ORDER_STORE_OPEN_LIMIT_MS } from './outbox-context';
import type { ParkedCartCollection } from './parked-carts';
import { applyTenderVoids } from './voided-drafts';

/**
 * The order store `opened`, once this mount has taken the cancelled payments off its drafts (#964); undefined until then, as
 * while it opens. The store stays open between two mounts, so its own correction does not cover a return here. The whole store
 * is withheld, not the drafts alone: with a store checkout opens, and a payment taken while the drafts are missing is never saved.
 * `failed`: the correction has not ended after ORDER_STORE_OPEN_LIMIT_MS; the store is still given when it does.
 *
 * The limit of this: a last write of the page that was left can land after the correction has read. The store then refuses the
 * correction's patch as a conflict and the second try reads afresh. A write that lands after the correction has ended is not
 * corrected until the next return: the library does not export the promise to wait for.
 *
 * A run whose screen was left writes nothing more. A patch sent before the screen was left can still be on its way when the next
 * check reads; that check's own patch is then refused as a conflict, and its second try reads the corrected draft.
 */
export function useCorrectedOrders(
  opened: RxCollection<PosOrder> | null | undefined, parkedCarts?: ParkedCartCollection, sessionsOn = false,
): { orders: RxCollection<PosOrder> | undefined; failed: boolean } {
  // With its store, not a flag: the first render with another store must not get what nobody corrected.
  const [run, setRun] = useState<{ of: RxCollection<PosOrder>; ended: boolean }>();
  // Not inputs of the effect: a change of them must not withhold the store again.
  const atStart = useRef({ parkedCarts, sessionsOn });
  atStart.current = { parkedCarts, sessionsOn };
  useEffect(() => {
    if (!opened) return;
    let current = true;
    const limit = setTimeout(() => setRun({ of: opened, ended: false }), ORDER_STORE_OPEN_LIMIT_MS);
    const correct = async () => {
      const { collections } = opened.database;
      await applyTenderVoids(collections.drafts, collections.tender_voids, opened, collections, () => current);
    };
    void (async () => {
      try { await correct(); } catch {
        if (!current) return;
        // Once more: the last write of the page that was left can land between the read and the patch, which is then refused.
        try { await correct(); } catch (error) {
          // Without the store no sale could be made at all.
          if (current) console.warn('The stored drafts could not be checked for cancelled payments', error);
        }
      }
      if (!current) return;
      clearTimeout(limit);
      await oneCopyAtStart(opened, atStart.current.parkedCarts, atStart.current.sessionsOn);
      if (current) setRun({ of: opened, ended: true });
    })();
    // Forgotten when left: the same store waits for a new run when it comes back.
    return () => { current = false; clearTimeout(limit); setRun(undefined); };
  }, [opened]);
  const own = run && run.of === opened ? run : undefined;
  return { orders: own?.ended ? own.of : undefined, failed: own?.ended === false };
}
