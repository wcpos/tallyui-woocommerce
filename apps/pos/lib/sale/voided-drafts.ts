import { countsTowardPaid, findCashReturn } from '@tallyui/pos';
import type { Order, Payment, PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import type { TenderVoidCollection } from './tender-voids';

const list = <T>(items: readonly T[] | undefined): T[] => (Array.isArray(items) ? items.filter(Boolean) : []);

/** The draft's order; undefined when it cannot be read or the sale was discarded. */
function readDraft(data: string): Order | undefined {
  try {
    const draft = JSON.parse(data);
    return draft && typeof draft === 'object' && !draft.discarded ? draft : undefined;
  } catch { return undefined; }
}

/** The payments a void row or a payout can still take off; an exempt sale keeps each a second time in its taxed copy. */
function voidable(draft: Order): Payment[] {
  const closed = new Set(list(draft.afterClose?.payments).map(payment => payment.id));
  return [...list(draft.payments), ...list(draft.exemptedFrom?.payments)].filter(payment =>
    typeof payment.id === 'string' && countsTowardPaid(payment) && (payment.method === 'cash' || payment.method === 'external')
    && (payment.captureMode ?? 'manual') === 'manual' && !payment.locked && !payment.reopened && !closed.has(payment.id));
}

/** finalizeOrder may give a payment a new id, never a new time. */
const holds = (order: PosOrder, payment: Payment) => order.payments.some(({ id, method, takenAt }) =>
  id === payment.id || (takenAt !== undefined && takenAt === payment.takenAt && method === payment.method));

/** A session's register and its place there: its closure's number (a closure has its session's id), above them all while it is live. */
async function rankOf(sessionId: string, books: Record<string, RxCollection>): Promise<{ register: string; rank: number } | undefined> {
  const [closure] = await books.closures.storageInstance.findDocumentsById([sessionId], false);
  if (closure) return { register: closure.register_id, rank: closure.number };
  const [session] = await books.register_sessions.storageInstance.findDocumentsById([sessionId], false);
  return session?.status === 'open' || session?.status === 'counting' ? { register: session.register_id, rank: Infinity } : undefined;
}

/** Whether the payment was taken after its cancel: by the order of their sessions, else by the device's clock (#965). */
async function takenAfter({ sessionId, takenAt }: Payment, cancelSession: string | undefined, cancelled: string, books: Record<string, RxCollection>): Promise<boolean> {
  if (sessionId && cancelSession && sessionId !== cancelSession) {
    const [taken, cancel] = [await rankOf(sessionId, books), await rankOf(cancelSession, books)];
    if (taken && cancel && taken.register === cancel.register && taken.rank !== cancel.rank) return taken.rank > cancel.rank;
  }
  return !!takenAt && Date.parse(takenAt) > Date.parse(cancelled);
}

/** The payout's id is derived from the payment's; the sale is named only at the end of its reason. */
async function paidOut(payment: Payment, saleId: string, books: Record<string, RxCollection>): Promise<boolean> {
  if (payment.method !== 'cash') return false;
  const found = await findCashReturn(books.cash_movements, books.register_sessions, books.closures, undefined, payment.id);
  if (found.state !== 'recorded' || !found.row.reason.endsWith(`sale ${saleId}`)) return false;
  const { session_id, created_at_gmt } = found.row;
  // The library pays no cash out in the session that took it: a payment of the payout's session was taken again in it.
  return payment.sessionId !== session_id && !await takenAfter(payment, session_id, created_at_gmt, books);
}

/**
 * Voids in the stored drafts what a void row (#932) or a recorded payout naming payment and sale (#939) cancelled before a draft
 * write failed. Runs when the store opens and when the sale screen mounts, before it reads the drafts; a payment the till journalled
 * but then kept (VOID_RECORDED_KEPT) follows its row too. settleEnteredPayment can take a payment again under the id that was cancelled:
 * the sessions tell. The clock still decides for a void row of the payment's own session, a session that is not known (no id, no
 * closure and not live) and two sessions of different registers or both live. `wanted` is asked before each write: once it says no,
 * nothing more is written.
 */
export async function applyTenderVoids(
  drafts: RxCollection<{ id: string; data: string }>, tenderVoids: TenderVoidCollection, orders: RxCollection<PosOrder>, books: Record<string, RxCollection>,
  wanted: () => boolean = () => true,
): Promise<void> {
  const open = (await drafts.find().exec()).flatMap(doc => {
    const draft = readDraft(doc.data);
    const payments = draft ? voidable(draft) : [];
    return payments.length ? [{ doc, draft, payments }] : [];
  });
  if (!open.length) return;
  const voids = await tenderVoids.findByIds([...new Set(open.flatMap(({ payments }) => payments.map(({ id }) => id)))]).exec();
  for (const { doc, draft, payments } of open) {
    const hits: Payment[] = [];
    for (const payment of payments) {
      const row = voids.get(payment.id);
      if ((row?.saleId === doc.id && !await takenAfter(payment, row.sessionId, row.deviceTime, books)) || await paidOut(payment, doc.id, books)) hits.push(payment);
    }
    if (!hits.length) continue;
    const stored = await orders.find({ selector: { saleId: doc.id } }).exec();
    const left = hits.filter(payment => !stored.some(order => holds(order, payment)));
    if (!left.length) continue;
    for (const payment of left) payment.status = 'voided';
    if (!wanted()) return;
    await doc.patch({ data: JSON.stringify(draft) });
  }
}
