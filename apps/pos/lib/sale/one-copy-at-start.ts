import { legStatus, readFresh, saleLogger, type PaymentLegStatus, type PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { REGISTER_ID } from '../register/register-id';
import { copiedOrderId, parkCart, sameSale, type ParkedCart, type ParkedCartCollection } from './parked-carts';
import { hasLiveMark, showsLiveDraft, type DraftData } from './use-parked-drafts';

/** This page load: the pass of each order database, and the ids of the carts this page stored. */
export const startPass = { runs: new Map<string, Promise<void>>(), storedHere: new Set<string>() };

/** A read or removal that hangs must not keep the till from its order store. */
export const START_PASS_LIMIT_MS = 2_000;

export const leftOverKey = (databaseName: string) => `tallywoo.parked-left-over.${databaseName}`;
/** The ids of the parked carts whose removal has not been confirmed. */
export function readLeftOver(databaseName: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(leftOverKey(databaseName)) ?? '[]');
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) return ids;
  } catch {}
  return [];
}

// Skip discarded drafts and entered payments. Every payment on the draft must be voided.
// With sessions on the library opens or lists a live draft. With sessions off this till must list it.
function asCopy(data: string, sessionsOn: boolean): ParkedCart | undefined {
  try {
    const order: DraftData = JSON.parse(data);
    if (order.discarded || order.enteredPayment) return undefined;
    if (!Array.isArray(order.payments) || !order.payments.every(payment => legStatus(payment) === 'voided')) return undefined;
    const shown = sessionsOn ? hasLiveMark(order) : showsLiveDraft(order, REGISTER_ID);
    return shown ? parkCart(order) : undefined;
  } catch { return undefined; }
}

/** The order finished the sale: it has an id of its own, was made after the parking, and holds money that was taken. */
function finished({ id, saleId, createdAt, payments }: PosOrder, sale: string, parkedAt: string): boolean {
  // A sale that is being corrected has the id of its refused order, so an order under the sale's own id is no proof.
  return saleId === sale && id !== sale && createdAt >= parkedAt &&
    Array.isArray(payments) && payments.every(leg => !!leg && typeof leg === 'object') &&
    payments.some((leg: { id: string; status?: PaymentLegStatus }) => legStatus(leg) === 'captured');
}

async function pass(
  orders: RxCollection<PosOrder>, drafts: RxCollection<{ id: string; data: string }>,
  parkedCarts: ParkedCartCollection, sessionsOn: boolean, over: () => boolean,
): Promise<void> {
  // Before the rows: a removal that ends between the two reads would leave a row here that no list names any more.
  const leftOver = new Set(readLeftOver(parkedCarts.database.name));
  const copies = (await readFresh(parkedCarts, { selector: {} }))
    .filter(({ id }) => copiedOrderId(id) && !leftOver.has(id) && !startPass.storedHere.has(id));
  if (!copies.length) return;
  const stored = new Map((await readFresh(drafts, { selector: {} })).map(({ id, data }) => [id, data]));
  const left: ParkedCart[] = [];
  for (const copy of copies) {
    const data = stored.get(copiedOrderId(copy.id)!);
    const draft = data === undefined ? undefined : asCopy(data, sessionsOn);
    if (!draft || !sameSale(copy, draft)) { left.push(copy); continue; }
    if (over()) return;
    if (!startPass.storedHere.has(copy.id)) await parkedCarts.findOne(copy.id).remove();
  }
  if (!left.length || over()) return;
  // Only createdAt has an index, so the oldest parking time keeps the read short.
  const oldest = left.map(({ parkedAt }) => parkedAt).sort()[0];
  const sales = [...new Set(left.map(({ id }) => copiedOrderId(id)!))];
  const sold = await readFresh(orders, { selector: { createdAt: { $gte: oldest }, saleId: { $in: sales } } });
  for (const { id, parkedAt } of left) {
    // The content is not compared: the sale may have been changed before it was paid, and it is the same sale.
    if (!sold.some(order => finished(order, copiedOrderId(id)!, parkedAt))) continue;
    if (over()) return;
    if (!startPass.storedHere.has(id)) await parkedCarts.findOne(id).remove();
  }
}

/**
 * Removes the parked copies of a sale that a page left in both places when it stopped between storing the copy and removing the
 * draft (#1052). Once per page load and order database, before the library has the drafts. In doubt everything stays; never rejects.
 * A start that cannot open the parked sales does not see such a copy, and the draft is sold. So a second step removes the copies of a
 * sale that a stored order finished: an unpaid parked sale would be charged a second time (#1116).
 */
export function oneCopyAtStart(orders: RxCollection<PosOrder>, parkedCarts: ParkedCartCollection | undefined, sessionsOn: boolean): Promise<void> {
  const { name, collections } = orders.database;
  let run = startPass.runs.get(name);
  if (!run) {
    let over = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    run = !parkedCarts ? Promise.resolve() : Promise.race([
      pass(orders, collections.drafts, parkedCarts, sessionsOn, () => over)
        .catch(error => console.warn('The parked sales could not be checked for copies of stored drafts', error)),
      new Promise<void>(resolve => { limit = setTimeout(() => {
        over = true;
        resolve(); // first: a log sink that throws must not keep the till waiting
        saleLogger.warn('The check for copies of paid sales ran out of time, so such a copy may still be parked', { limitMs: START_PASS_LIMIT_MS });
      }, START_PASS_LIMIT_MS); }),
    ]).finally(() => clearTimeout(limit));
    startPass.runs.set(name, run);
  }
  return run;
}
