import { useEffect, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { isReopened, storeOrderLeft, watchFresh, type PosOrder } from '@tallyui/pos';
import { plainMoney, type FormatStoreMoney } from '../money/store-money';

export type RefusedOrdersRead = { rows: PosOrder[]; readError: boolean };

/**
 * The sales the store refused, newest first, or the fact that they could not be read (v2 use-rejected-mutations.ts:109-129:
 * "cannot read" must never look like "none refused"). A failed read carries no rows; the next good emission clears it.
 * A reopened refusal lives on as a parked sale and is left out (ADR-077 d4b).
 */
export function useRefusedOrdersRead(orders: RxCollection<PosOrder> | null): RefusedOrdersRead {
  const [read, setRead] = useState<RefusedOrdersRead>({ rows: [], readError: false });
  useEffect(() => {
    if (!orders) { setRead({ rows: [], readError: false }); return; }
    const subscription = watchFresh(orders, { selector: { syncStatus: 'rejected' }, sort: [{ createdAt: 'desc' }] }).subscribe({
      next: next => setRead({ rows: next.filter(order => !isReopened(order)), readError: false }),
      error: () => setRead({ rows: [], readError: true }),
    });
    return () => subscription.unsubscribe();
  }, [orders]);
  return read;
}

/** The sales the store refused, newest first. */
export function useRefusedOrders(orders: RxCollection<PosOrder> | null): PosOrder[] { return useRefusedOrdersRead(orders).rows; }

// A refused sale may be deleted only when it holds no money and the store holds no order of it (desk, 2 Jan 2027).
// The outbox's discard() does not look at the payments; every stored payment is money, and a released one may still be held.
export function isDiscardableOrder(order: PosOrder): boolean {
  return order.syncStatus === 'rejected' && order.reopenedAt === undefined
    && order.storeOrderId === undefined && order.serverRefs?.orderId === undefined && storeOrderLeft(order) === undefined
    && order.payments.length === 0 && !order.releasedPayments?.length && !order.paymentOutcomes?.length
    && order.storeSettlement === undefined;
}

export interface TotalsApart { reference: string; tillMinor: number; serverMinor: number; currency: string }

export function totalsApart(order: Pick<PosOrder, 'error' | 'currency'>): TotalsApart | undefined {
  const data = order.error?.data;
  if (data?.storeCode !== 'total_mismatch') return;
  const { displayId, orderId, tillMinor, serverMinor } = data;
  const reference = typeof displayId === 'string' && displayId ? displayId : orderId;
  if (typeof reference !== 'string' || !reference || typeof tillMinor !== 'number' || !Number.isSafeInteger(tillMinor)
    || typeof serverMinor !== 'number' || !Number.isSafeInteger(serverMinor)) return;
  return { reference, tillMinor, serverMinor, currency: order.currency };
}

/** `resend`: how the cashier sends the sale again from the screen that shows this. */
export function totalsApartReason(apart: TotalsApart, fmt: FormatStoreMoney, resend = 'send this sale again'): string {
  const till = { amount: apart.tillMinor, currency: apart.currency };
  const server = { amount: apart.serverMinor, currency: apart.currency };
  const charged = fmt(till) ?? plainMoney(till);
  return `Order #${apart.reference} comes to ${fmt(server) ?? plainMoney(server)} in WooCommerce, but this till charged ${charged}, so the store refused this sale. Correct the order in WooCommerce until it comes to ${charged}, but do not mark it paid or change its status, then ${resend}.`;
}

export function refusedReason(order: PosOrder, fmt: FormatStoreMoney): string {
  const apart = totalsApart(order);
  if (apart) return totalsApartReason(apart, fmt);
  return (order.error && [order.error.code, order.error.message].filter(Boolean).join(' · ')) || 'Your server refused it without saying why.';
}
