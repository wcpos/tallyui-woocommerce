import { useEffect, useRef, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { watchFresh, type PosOrder } from '@tallyui/pos';

/**
 * Leaves the receipt of a refused sale that was deleted from this device, once, and not while the receipt is `held`.
 * Only an order that was last stored as refused counts: one that was never seen here, waits or was applied stays on screen.
 */
export function useLeaveDeletedReceipt(orders: RxCollection<PosOrder> | null, orderId: string | null, held: boolean, leave: () => void): void {
  const [deleted, setDeleted] = useState<string | null>(null);
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    if (!orders || orderId === null) return;
    let refused = false;
    const subscription = watchFresh(orders, { selector: { id: orderId } }).subscribe({
      next: ([order]) => {
        if (!order && refused) setDeleted(orderId);
        refused = order?.syncStatus === 'rejected';
      },
      error: () => {}, // A failed read says nothing about the order, so the receipt stays.
    });
    return () => { subscription.unsubscribe(); setDeleted(null); };
  }, [orders, orderId]);
  const due = deleted !== null && deleted === orderId && !held;
  useEffect(() => {
    if (due) { setDeleted(null); latest.current(); }
  }, [due]);
}
