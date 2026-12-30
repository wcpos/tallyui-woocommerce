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

const takenAfter = ({ takenAt }: Payment, cancelled: string) => !!takenAt && Date.parse(takenAt) > Date.parse(cancelled);

/** The payout's id is derived from the payment's; the sale is named only at the end of its reason. */
async function paidOut(payment: Payment, saleId: string, books: Record<string, RxCollection>): Promise<boolean> {
  if (payment.method !== 'cash') return false;
  const found = await findCashReturn(books.cash_movements, books.register_sessions, books.closures, undefined, payment.id);
  return found.state === 'recorded' && found.row.reason.endsWith(`sale ${saleId}`) && !takenAfter(payment, found.row.created_at_gmt);
}

/**
 * Voids in the stored drafts what a void row (#932) or a recorded payout naming payment and sale (#939) cancelled before a draft
 * write failed. Runs only when the store opens, not when the till remounts; a payment the till journalled but then kept
 * (VOID_RECORDED_KEPT) follows its row too. Times: settleEnteredPayment can take a payment again under the id that was cancelled.
 */
export async function applyTenderVoids(
  drafts: RxCollection<{ id: string; data: string }>, tenderVoids: TenderVoidCollection, orders: RxCollection<PosOrder>, books: Record<string, RxCollection>,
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
      if ((row?.saleId === doc.id && !takenAfter(payment, row.deviceTime)) || await paidOut(payment, doc.id, books)) hits.push(payment);
    }
    if (!hits.length) continue;
    const stored = await orders.find({ selector: { saleId: doc.id } }).exec();
    const left = hits.filter(payment => !stored.some(order => holds(order, payment)));
    if (!left.length) continue;
    for (const payment of left) payment.status = 'voided';
    await doc.patch({ data: JSON.stringify(draft) });
  }
}
