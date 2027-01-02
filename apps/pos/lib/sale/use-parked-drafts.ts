import { useEffect, useMemo, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { combineLatest } from 'rxjs';
import { legStatus, parkedOrderSummaries$, watchFresh, type Order, type PaymentLegStatus, type PosOrder } from '@tallyui/pos';
import { saveOpenCartCount } from './open-cart-counts';
import { parkCart, type ParkedCart } from './parked-carts';

type DraftRow = { id: string; data: string; parkedAt?: string };
/** What the library keeps beside the order in a draft's `data`. */
export type DraftData = Order & { live?: { sessionId: string; registerId?: string; at: string }; open?: { at?: string }; enteredPayment?: unknown; discarded?: unknown; unfinished?: { at?: string } };
type Unfinished = { sessionsOn: boolean; registerId: string; cartId: string; orders?: RxCollection<PosOrder> | null };
/** The order collection and the sales asked about: their ids, sorted, as JSON. */
export type OrdersAsked = { orders: RxCollection<PosOrder> | null | undefined; sales: string };
export type OrdersRead = OrdersAsked & { found: PosOrder[] };

export type ListedSale = ParkedCart & {
  paidMinor?: number; balanceDueMinor?: number;
  /** Nobody parked this sale. It was still open when its till went away. */
  leftOpen?: true;
  /** Part of its stored data cannot be read: it is listed, but cannot be opened. */
  damaged?: true;
};
/** `live` is the draft of a sale that was left open, not parked. */
type Row = { sale: ListedSale; live?: DraftData };

export function hasLiveMark(order: DraftData): boolean {
  const { live } = order;
  return !!live && typeof live === 'object' && typeof live.sessionId === 'string' && !!live.sessionId &&
    typeof live.at === 'string' && !!live.at &&
    (live.registerId === undefined || (typeof live.registerId === 'string' && live.registerId !== ''));
}

export function showsLiveDraft(order: DraftData, registerId: string): boolean {
  const { live, enteredPayment } = order;
  if (!hasLiveMark(order) || (live?.registerId !== undefined && live.registerId !== registerId)) return false;
  const entered = enteredPayment !== null && typeof enteredPayment === 'object' && !Array.isArray(enteredPayment);
  // Payments that cannot be read may hold money, so the sale stays listed.
  return entered || !Array.isArray(order.payments) || order.payments.some(leg => leg?.reopened !== true);
}

// The same checks as the library's own enteredPaymentOf (@tallyui/pos order/order-drafts.ts), which it does not export.
function isEnteredPayment(note: unknown): note is { paymentId: string } {
  if (!note || typeof note !== 'object') return false;
  const { paymentId, registerId, method, methodId, amountMinor, reference, at } = note as Record<string, unknown>;
  const optional = [registerId, methodId, reference].every(value => value === undefined || typeof value === 'string');
  return optional && typeof paymentId === 'string' && !!paymentId && (method === 'cash' || method === 'external') &&
    Number.isInteger(amountMinor) && (amountMinor as number) > 0 && typeof at === 'string' && !!at;
}

/** The only rule that hides a sale left open: the stored orders that finished it, read for just these sales, hold all its money.
 *  A sale hidden wrongly is money no cashier can find, one listed wrongly costs a press: whatever is in doubt is not proof. */
export function provesFinished(draft: DraftData, saleId: string, answer: OrdersRead | undefined, asked: OrdersAsked): boolean {
  try {
    if (!answer || !asked.orders || answer.orders !== asked.orders || answer.sales !== asked.sales) return false;
    // As in the library, an order under the sale's own id is not taken for the one that finished it.
    const own = answer.found.filter(order => order.saleId === saleId && order.id !== saleId);
    const { enteredPayment: note } = draft;
    // A tax-exempt draft holds its payments twice, and the library opens it from the inner copy. An exempt draft without one throws here: no proof.
    const copies = draft.taxExempt || draft.exemptedFrom !== undefined ? [draft, draft.exemptedFrom!] : [draft];
    const readable = [...copies, ...own].every(order => Array.isArray(order.payments) && order.payments.every(leg => !!leg && typeof leg === 'object'));
    if (!own.length || !readable) return false;
    const captured = own.flatMap(order => order.payments).filter((leg: { id: string; status?: PaymentLegStatus }) => legStatus(leg) === 'captured');
    const holds = (id: unknown, takenAt?: string) => typeof id === 'string' && !!id &&
      captured.some(leg => leg.id === id && (takenAt === undefined || leg.takenAt === takenAt));
    return copies.flatMap(order => order.payments).every(leg => legStatus(leg) === 'voided' || holds(leg.id, leg.captureMode === 'server' ? undefined : leg.takenAt)) &&
      (note === undefined || (isEnteredPayment(note) && holds(note.paymentId)));
  } catch { return false; }
}

/** A sale that cannot be read whole may hold money: it is listed with what can be read, each part only in the type the list draws. */
function damagedSale(order: DraftData, id: string, parkedAt: string | undefined): ListedSale {
  const { totalMinor, currency, createdAt, paidMinor, balanceDueMinor }: Partial<Record<keyof DraftData, unknown>> = order;
  const customer = order.customer as { id?: unknown; name?: unknown } | null | undefined;
  const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
  const isWhole = (value: unknown): value is number => Number.isInteger(value);
  return {
    id, parkedAt: [parkedAt, order.unfinished?.at, createdAt].find(isText) ?? '',
    lines: [], orderDiscounts: [], itemCount: 0, totalMinor: isWhole(totalMinor) ? totalMinor : 0, damaged: true,
    ...(isText(currency) ? { currency } : {}),
    ...(typeof customer?.id === 'string' && typeof customer.name === 'string' ? { customer: { id: customer.id, name: customer.name } } : {}),
    ...(isWhole(paidMinor) ? { paidMinor } : {}), ...(isWhole(balanceDueMinor) ? { balanceDueMinor } : {}),
  };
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
    let sale: ListedSale;
    try {
      sale = { ...parkCart(order, undefined, parkedAt ?? order.unfinished?.at), id, paidMinor: order.paidMinor, balanceDueMinor: order.balanceDueMinor };
    } catch {
      if (typeof order !== 'object' || Array.isArray(order)) return [];
      sale = damagedSale(order, id, parkedAt);
    }
    if (live || order.open || order.unfinished) sale.leftOpen = true;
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
  // A string: the orders are read again when the set of sales changes, not at every change of a draft.
  const sales = JSON.stringify(rows.flatMap(({ sale, live }) => live ? [sale.id] : []).sort());
  const [answer, setAnswer] = useState<OrdersRead>();
  useEffect(() => {
    const ids: string[] = JSON.parse(sales);
    if (!orders || !ids.length) return;
    const forget = () => setAnswer(undefined);
    const watch = watchFresh(orders, { selector: { saleId: { $in: ids } } })
      .subscribe({ next: found => setAnswer({ orders, sales, found }), error: forget });
    // The next read can hang, so a removed order stops counting at once.
    watch.add(orders.remove$.subscribe(({ documentId }) => setAnswer(last => last?.found.some(({ id }) => id === documentId) ? undefined : last)));
    return () => { watch.unsubscribe(); forget(); };
  }, [orders, sales]);
  const parked = useMemo(() => rows.filter(({ sale, live }) => !live || !provesFinished(live, sale.id, answer, { orders, sales }))
    .map(({ sale }) => sale), [rows, answer, orders, sales]);
  useEffect(() => {
    if (read && read.drafts === drafts) saveOpenCartCount(drafts.database.name, parked.length);
  }, [read, drafts, parked]);
  return parked;
}
