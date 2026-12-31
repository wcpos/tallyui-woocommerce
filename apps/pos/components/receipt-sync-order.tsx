import { useEffect, useRef, useState, type JSX } from 'react';
import { Button, Text } from '@tallyui/components';
import { isRequeueableOrder, type PosOrder } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { totalsApart, totalsApartReason } from '../lib/orders/use-refused-orders';
import { LONG_MESSAGE_DURATION } from '../lib/toast/till-message';
import { toast } from '../lib/toast/toast';

// v2 common.failed_to_save_order (core.json:657); v2 pos_cart.order_synced is core.json:34, :38.
export const SYNC_FAILED_TITLE = 'Failed to save order';
// totalsApartReason's last step where the button below is drawn.
export const PRESS_SAVE = 'press Save to store';

type SyncState = Pick<PosOrder, 'syncStatus' | 'serverRefs' | 'error' | 'storeOrderId' | 'storeSettlement'>;

/** v2 use-receipt-document.ts:100-102 shows the button when the sale is unsaved; here only a refusal requeue can resend. */
export function canSyncOrder(order: SyncState | undefined): boolean {
  return !!order && order.syncStatus === 'rejected' && !order.serverRefs?.orderId && isRequeueableOrder(order);
}

/** Refused for good with no order on the store: its email could never go out, so a receipt offers none. */
export function isNeverStored(order: SyncState | undefined): boolean {
  return order?.syncStatus === 'rejected' && !order.serverRefs?.orderId && !canSyncOrder(order);
}

// v2 receipt-actions.tsx:24-38: "Save to store", disabled while it works; v2 hooks/use-sync-order.ts pushes the order again.
export function ReceiptSyncOrder({ posOrder, onRequeue, storageRefuses }: {
  posOrder: Pick<PosOrder, 'id' | 'commandId' | 'updatedAt' | 'syncStatus' | 'serverRefs' | 'error' | 'currency' | 'storeOrderId' | 'storeSettlement'> | undefined;
  onRequeue(orderIds: string[]): Promise<number>;
  /** True, with a toast, while the local database is stopped (`useStorageStop`). */
  storageRefuses?: () => boolean;
}): JSX.Element | null {
  const guard = useRef(false);
  const fmt = useFormatStoreMoney();
  const [busy, setBusy] = useState(false);
  // The updatedAt at the press: requeue keeps the commandId for some refusals (SAME_COMMAND_CODES, @tallyui/pos 6.19.0)
  // but always writes a new updatedAt, so a copy still carrying it is stale.
  const [watching, setWatching] = useState<string | null>(null);

  useEffect(() => {
    if (watching === null || !posOrder || posOrder.updatedAt === watching) return;
    const id = `sync-order-${posOrder.id}`;
    if (posOrder.syncStatus === 'applied' && posOrder.serverRefs?.orderId) {
      toast({ id, type: 'success', title: `Order #${posOrder.serverRefs.displayId ?? posOrder.serverRefs.orderId} synced` });
    } else if (posOrder.syncStatus === 'rejected') {
      const apart = totalsApart(posOrder);
      toast({ id, type: 'error', title: SYNC_FAILED_TITLE, ...(apart && { description: totalsApartReason(apart, fmt, PRESS_SAVE), duration: LONG_MESSAGE_DURATION }) });
    } else return; // pending: the store line already says "Awaiting store".
    guard.current = false;
    setWatching(null);
    setBusy(false);
  }, [watching, posOrder, fmt]);

  async function press() {
    if (guard.current || !posOrder || storageRefuses?.()) return;
    guard.current = true;
    setBusy(true);
    const { id, updatedAt } = posOrder;
    let count = 0;
    try { count = await onRequeue([id]); } catch { count = 0; }
    if (count > 0) { setWatching(updatedAt); return; }
    toast({ id: `sync-order-${id}`, type: 'error', title: SYNC_FAILED_TITLE });
    guard.current = false;
    setBusy(false);
  }

  // v2 use-receipt-document.ts:100-102: hidden while the order awaits the store; shown only for the call in flight.
  if (!canSyncOrder(posOrder) && !(busy && watching === null)) return null;
  return (
    <Button testID="receipt-sync-order-button" disabled={busy} onPress={() => { void press(); }}>
      <Text>Save to store</Text>
    </Button>
  );
}
