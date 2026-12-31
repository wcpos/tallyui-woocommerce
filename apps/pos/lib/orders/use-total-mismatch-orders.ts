import { useEffect, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { knownWarnings } from '@tallyui/core';
import { watchFresh, type PosOrder } from '@tallyui/pos';
import { plainMoney, type FormatStoreMoney } from '../money/store-money';

export type TotalMismatch = { expectedMinor: number; serverMinor: number };
export type TotalMismatchRow = TotalMismatch & { order: PosOrder };

/** Both totals from the order's `total_mismatch` warning, when it holds a valid one. */
export function totalMismatchOf(order: Pick<PosOrder, 'warnings'>): TotalMismatch | undefined {
  const warning = knownWarnings(order.warnings).find(w => w.code === 'total_mismatch');
  return warning?.code === 'total_mismatch' ? { expectedMinor: warning.expectedMinor, serverMinor: warning.serverMinor } : undefined;
}

export function totalChangedText({ expectedMinor, serverMinor }: TotalMismatch, currency: string, fmt: FormatStoreMoney): string {
  const money = (amount: number) => fmt({ amount, currency }) ?? plainMoney({ amount, currency });
  return `The store recorded ${money(serverMinor)} for this sale, but the till charged ${money(expectedMinor)}.`;
}

/**
 * The sales a WCPOS 1.10.x store accepted at a different total, newest first: `expectedMinor` is what the till charged,
 * `serverMinor` what the store recorded. Only a valid warning counts (`knownWarnings`). A row marked handled for the
 * order's current `commandId` is left out (ADR-092 6f); an applied order is never requeued, so for these rows Handled
 * is final. The WooCommerce connector never sends `bridgeMinor` (a server surcharge that makes the totals meet), so
 * this reads every kept warning as a real difference. A failed read shows none: the band has no error state.
 */
export function useTotalMismatchOrders(orders: RxCollection<PosOrder> | null): TotalMismatchRow[] {
  const [rows, setRows] = useState<TotalMismatchRow[]>([]);
  useEffect(() => {
    if (!orders) { setRows([]); return; }
    const selector = { syncStatus: 'applied', warnings: { $elemMatch: { code: 'total_mismatch' } } } as const;
    const subscription = watchFresh(orders, { selector, sort: [{ createdAt: 'desc' }] }).subscribe({
      next: next => setRows(next.flatMap(order => {
        const mismatch = totalMismatchOf(order);
        const handled = order.attentionHandledFor !== undefined && order.attentionHandledFor === order.commandId;
        return mismatch && !handled ? [{ order, ...mismatch }] : [];
      })),
      error: () => setRows([]),
    });
    return () => subscription.unsubscribe();
  }, [orders]);
  return rows;
}
