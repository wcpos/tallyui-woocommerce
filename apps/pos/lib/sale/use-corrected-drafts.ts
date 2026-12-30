import { useEffect, useState } from 'react';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { applyTenderVoids } from './voided-drafts';

/**
 * The stored drafts of `orders`, once this mount has taken the cancelled payments off them (#964); undefined until then, as
 * while the order store opens. The store stays open between two mounts, so its own correction does not cover a return here.
 */
export function useCorrectedDrafts(orders: RxCollection<PosOrder> | null | undefined): RxCollection | undefined {
  // The store, not a flag: the first render with another store must not get drafts that nobody corrected.
  const [corrected, setCorrected] = useState<RxCollection<PosOrder>>();
  useEffect(() => {
    if (!orders) return;
    let current = true;
    const correct = async () => {
      const { collections } = orders.database;
      await applyTenderVoids(collections.drafts, collections.tender_voids, orders, collections);
    };
    void (async () => {
      try { await correct(); } catch {
        if (!current) return;
        // Once more: the last write of the page that was left can land between the read and the patch, which is then refused.
        try { await correct(); } catch (error) {
          // Without the drafts the open sale would not be saved at all.
          if (current) console.warn('The stored drafts could not be checked for cancelled payments', error);
        }
      }
      if (current) setCorrected(orders);
    })();
    return () => { current = false; };
  }, [orders]);
  return orders && corrected === orders ? orders.database.collections.drafts : undefined;
}
