import { useCallback, useEffect, useState } from 'react';

// v2's RECEIPT_SETTLE_DEADLINE_MS: a receipt that never settles must not keep the cashier.
export const PRINT_HOLD_LIMIT_MS = 8_000;

/** v2's autoPrintPending (receipt/use-receipt-document.ts): the receipt's exits wait for its automatic print, up to the limit. */
export function usePrintHold(orderId: string | null, autoPrint: boolean): { held: boolean; attempted(orderId: string): void } {
  // The orders whose print was attempted or whose limit ran out. Keyed by order, so the next receipt is held in its first render.
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const attempted = useCallback((id: string) => setSettled(ids => ids.has(id) ? ids : new Set(ids).add(id)), []);
  // Counted from the receipt's appearance, whatever the setting does meanwhile.
  useEffect(() => {
    if (orderId === null) return;
    const limit = setTimeout(() => attempted(orderId), PRINT_HOLD_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [orderId, attempted]);
  return { held: autoPrint && orderId !== null && !settled.has(orderId), attempted };
}
