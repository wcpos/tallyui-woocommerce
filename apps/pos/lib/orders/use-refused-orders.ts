import { useEffect, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { catchError, combineLatest, connect, map, merge, of, switchMap, takeUntil, timer, type Observable } from 'rxjs';
import { isReopened, REOPENABLE_CODES, saleLogger, storeOrderLeft, watchFresh, type PosOrder } from '@tallyui/pos';
import { plainMoney, type FormatStoreMoney } from '../money/store-money';

/** `standsFor`: the ids of the rows that replaced an earlier refused order which is still stored; absent when there is none. */
export type RefusedOrdersRead = { rows: PosOrder[]; readError: boolean; standsFor?: ReadonlySet<string> };

/** How long the list waits for the two reads below before it shows what it has. */
export const LOST_SALES_LIMIT_MS = 2_000;
const lateFor = new WeakSet<object>();

/** The refused sales to list: a reopened one only when neither its draft nor an order that replaced it is on this device. */
function withLostSales(orders: RxCollection<PosOrder>, refused: PosOrder[]): Observable<PosOrder[]> {
  const drafts: RxCollection<{ id: string }> | undefined = orders.database?.collections?.drafts;
  const reopened = refused.filter(order => isReopened(order) && order.storeOrderId === undefined && REOPENABLE_CODES.includes(order.error?.code ?? ''));
  const oldest = reopened.at(-1)?.createdAt;
  const list = (lost: string[]) => refused.filter(order => !isReopened(order) || lost.includes(order.id));
  if (!drafts || oldest === undefined) return of(list([]));
  const ids = reopened.map(order => order.id);
  return combineLatest([
    watchFresh(drafts, { selector: { id: { $in: ids } } }),
    // `saleId` has no index, `createdAt` has: a sale is finished later than it was refused.
    watchFresh(orders, { selector: { createdAt: { $gte: oldest }, saleId: { $in: ids } } }),
  ]).pipe(
    map(([held, later]) => ids.filter(id => !held.some(draft => draft.id === id) && !later.some(order => order.saleId === id && order.id !== id))),
    // A list that could not be checked must not hide taken money; the library refuses a wrong press by itself.
    catchError(() => of(ids)),
    // A read that never answers must not empty the list either. An answer that comes later still counts.
    connect(checked => merge(checked, timer(LOST_SALES_LIMIT_MS).pipe(takeUntil(checked), map(() => {
      if (!lateFor.has(orders)) {
        lateFor.add(orders);
        saleLogger.warn('The check for lost reopened sales is late, so all of them are listed', { limitMs: LOST_SALES_LIMIT_MS });
      }
      return ids;
    })))),
    map(list),
  );
}

/** A reopened sale keeps the refused order's id as its sale id, so only a `saleId` that names another stored order counts. */
function replacements(rows: PosOrder[], refused: PosOrder[]): Pick<RefusedOrdersRead, 'standsFor'> {
  const ids = rows.filter(row => refused.some(order => order.id === row.saleId && order.id !== row.id)).map(row => row.id);
  return ids.length ? { standsFor: new Set(ids) } : {};
}

/**
 * The sales the store refused, newest first, or the fact that they could not be read (v2 use-rejected-mutations.ts:109-129:
 * "cannot read" must never look like "none refused"). A failed read carries no rows; the next good emission clears it.
 * A reopened refusal is left out while its sale is held as a draft or replaced by another order (ADR-077 d4b). It comes back
 * when neither is there: the library removes the draft of a resumed sale whose payments are all reopened, so a reload loses it.
 */
export function useRefusedOrdersRead(orders: RxCollection<PosOrder> | null): RefusedOrdersRead {
  const [read, setRead] = useState<RefusedOrdersRead>({ rows: [], readError: false });
  useEffect(() => {
    if (!orders) { setRead({ rows: [], readError: false }); return; }
    const subscription = watchFresh(orders, { selector: { syncStatus: 'rejected' }, sort: [{ createdAt: 'desc' }] }).pipe(
      switchMap(refused => withLostSales(orders, refused).pipe(map(rows => ({ rows, readError: false, ...replacements(rows, refused) })))),
    ).subscribe({
      next: setRead,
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
  return order.syncStatus === 'rejected' && order.reopenedAt === undefined && order.totalMinor === 0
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
