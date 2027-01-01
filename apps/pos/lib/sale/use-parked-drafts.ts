import { useEffect, useMemo, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { combineLatest } from 'rxjs';
import { legStatus, parkedOrderSummaries$, watchFresh, type Order, type PaymentLegStatus, type PosOrder } from '@tallyui/pos';
import { saveOpenCartCount } from './open-cart-counts';
import { parkCart, type ParkedCart } from './parked-carts';

type DraftRow = { id: string; data: string; parkedAt?: string };
/** What the library keeps beside the order in a draft's `data`. */
export type DraftData = Order & { live?: { sessionId: string; registerId?: string; at: string }; enteredPayment?: unknown; discarded?: unknown; unfinished?: { at?: string } };
type Unfinished = { sessionsOn: boolean; registerId: string; cartId: string; orders?: RxCollection<PosOrder> | null };

export type ListedSale = ParkedCart & { paidMinor?: number; balanceDueMinor?: number };
/** `live` is the draft of a sale that was left open, not parked. */
type Row = { sale: ListedSale; live?: DraftData };

export function hasLiveMark(order: DraftData): boolean {
  const { live } = order;
  return !!live && typeof live === 'object' && typeof live.sessionId === 'string' && !!live.sessionId &&
    typeof live.at === 'string' && !!live.at &&
    (live.registerId === undefined || (typeof live.registerId === 'string' && live.registerId !== ''));
}

// The same checks as the library's own enteredPaymentOf (@tallyui/pos order/order-drafts.ts), which it does not export.
function isEnteredPayment(note: unknown): note is { paymentId: string } {
  if (!note || typeof note !== 'object') return false;
  const { paymentId, registerId, method, methodId, amountMinor, reference, at } = note as Record<string, unknown>;
  const optional = [registerId, methodId, reference].every(value => value === undefined || typeof value === 'string');
  return optional && typeof paymentId === 'string' && !!paymentId && (method === 'cash' || method === 'external') &&
    Number.isInteger(amountMinor) && (amountMinor as number) > 0 && typeof at === 'string' && !!at;
}

export function showsLiveDraft(order: DraftData, registerId: string): boolean {
  const { live, enteredPayment } = order;
  if (!hasLiveMark(order) || (live?.registerId !== undefined && live.registerId !== registerId)) return false;
  return isEnteredPayment(enteredPayment) || order.payments.some(leg => leg.reopened !== true);
}

/** Whether the stored orders that finished this sale hold every payment of its draft. In doubt it is not finished, so the row stays.
 *  The note counts like a payment: the till completes an amount it only filled in under the note's payment id.
 *  A payment the till took must have the stored one's time too (the library's heldByStoredOrder goes by it); a reader's, or one without a time, is known by its id. */
function isFinished({ enteredPayment, payments }: DraftData, saleId: string, finished: PosOrder[]): boolean {
  const own = finished.filter(order => order.saleId === saleId);
  // The library stores captured payments only, without a status; one that does carry another status is not taken for captured.
  const captured = own.flatMap(order => order.payments.filter((leg: { status?: PaymentLegStatus; id: string }) => legStatus(leg) === 'captured'));
  const holds = (id: string, takenAt?: string) => captured.some(leg => leg.id === id && (takenAt === undefined || leg.takenAt === takenAt));
  const noteHeld = enteredPayment == null || (isEnteredPayment(enteredPayment) && holds(enteredPayment.paymentId));
  return noteHeld && own.length > 0 && Array.isArray(payments) &&
    payments.every(leg => !!leg && (legStatus(leg) === 'voided' || holds(leg.id, leg.captureMode === 'server' ? undefined : leg.takenAt)));
}

function parkedRow({ id, data, parkedAt }: DraftRow, listed: boolean, registerId?: string): Row[] {
  try {
    const order: DraftData = JSON.parse(data);
    if (order.discarded) return [];
    const { live } = order;
    if (live) {
      if (registerId === undefined || !showsLiveDraft(order, registerId)) return [];
      parkedAt = live.at;
    } else if (!listed) return [];
    const sale = { ...parkCart(order, undefined, parkedAt ?? order.unfinished?.at), id, paidMinor: order.paidMinor, balanceDueMinor: order.balanceDueMinor };
    return [{ sale, live: live && order }];
  } catch { return []; }
}

/** The sales the library parked in the order store's `drafts`, as the strip and the list draw a parked cart. */
export function useParkedDrafts(drafts: RxCollection | undefined, unfinished?: Unfinished): ListedSale[] {
  const [read, setRead] = useState<{ drafts: RxCollection; rows: DraftRow[]; listed: Set<string> }>();
  useEffect(() => {
    if (!drafts) return;
    // The library knows which copy a mounted sale holds open, but says nothing when only a field it does not summarise changes.
    const subscription = combineLatest([drafts.find().$, parkedOrderSummaries$(drafts)]).subscribe(([docs, summaries]) => {
      const listed = new Set(summaries.map(({ id }) => id));
      setRead({ drafts, rows: docs.map(doc => doc.toJSON() as DraftRow), listed });
    });
    return () => { subscription.unsubscribe(); setRead(undefined); };
  }, [drafts]);
  const registerId = unfinished?.sessionsOn === false ? unfinished.registerId : undefined;
  const cartId = unfinished?.cartId;
  const orders = unfinished?.orders;
  const rows = useMemo(() => {
    if (!read || read.drafts !== drafts) return [];
    return read.rows.flatMap(row => row.id === cartId ? [] : parkedRow(row, read.listed.has(row.id), registerId));
  }, [read, drafts, registerId, cartId]);
  // The sales that may be finished already; a string, so a new watch of the orders starts when the set changes and not at every keystroke.
  const candidates = JSON.stringify(rows.flatMap(({ sale, live }) => live ? [sale.id] : []).sort());
  const [stored, setStored] = useState<{ orders: RxCollection<PosOrder>; candidates: string; finished: PosOrder[] }>();
  useEffect(() => {
    const ids: string[] = JSON.parse(candidates);
    if (!orders || !ids.length) return;
    const subscription = watchFresh(orders, { selector: { saleId: { $in: ids } } }).subscribe({
      // As in the library, an order under the sale's own id is not taken for the one that finished it.
      next: found => setStored({ orders, candidates, finished: found.filter(order => order.id !== order.saleId) }),
      error: () => setStored(undefined), // Unread is not finished: every row stays.
    });
    return () => subscription.unsubscribe();
  }, [orders, candidates]);
  const parked = useMemo(() => {
    // An answer for another set of sales says nothing about this one.
    const finished = stored && stored.orders === orders && stored.candidates === candidates ? stored.finished : [];
    return rows.filter(({ sale, live }) => !live || !isFinished(live, sale.id, finished)).map(({ sale }) => sale);
  }, [rows, stored, orders, candidates]);
  useEffect(() => {
    if (read && read.drafts === drafts) saveOpenCartCount(drafts.database.name, parked.length);
  }, [read, drafts, parked]);
  return parked;
}
