import { readFresh, type Order, type PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { copiedOrderId, parkCart, sameSale, type ParkedCart, type ParkedCartCollection } from './parked-carts';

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

/** The draft as a parked cart; undefined when it holds more than a cart can, or the till would not show it. */
function asCopy(data: string, sessionsOn: boolean): ParkedCart | undefined {
  try {
    const order: Order & { live?: unknown; discarded?: unknown; enteredPayment?: unknown } = JSON.parse(data);
    const unpaid = Array.isArray(order.payments) && !order.payments.length && !order.enteredPayment;
    return unpaid && !order.discarded && (!order.live || sessionsOn) ? parkCart(order) : undefined;
  } catch { return undefined; }
}

async function pass(
  drafts: RxCollection<{ id: string; data: string }>, parkedCarts: ParkedCartCollection, sessionsOn: boolean, over: () => boolean,
): Promise<void> {
  // Before the rows: a removal that ends between the two reads would leave a row here that no list names any more.
  const leftOver = new Set(readLeftOver(parkedCarts.database.name));
  const copies = (await readFresh(parkedCarts, { selector: {} }))
    .filter(({ id }) => copiedOrderId(id) && !leftOver.has(id) && !startPass.storedHere.has(id))
    .sort((a, b) => a.parkedAt < b.parkedAt || (a.parkedAt === b.parkedAt && a.id < b.id) ? 1 : -1);
  if (!copies.length) return;
  const stored = new Map((await readFresh(drafts, { selector: {} })).map(({ id, data }) => [id, data]));
  const stays = new Map<string, ParkedCart | undefined>();
  for (const copy of copies) {
    const orderId = copiedOrderId(copy.id)!;
    if (!stays.has(orderId)) {
      const data = stored.get(orderId);
      stays.set(orderId, data === undefined ? copy : asCopy(data, sessionsOn));
    }
    const other = stays.get(orderId);
    if (!other || other === copy || !sameSale(copy, other)) continue;
    if (over()) return;
    if (!startPass.storedHere.has(copy.id)) await parkedCarts.findOne(copy.id).remove();
  }
}

/**
 * Removes the parked copies of a sale that a page left in both places when it stopped between storing the copy and removing the
 * draft (#1052). Once per page load and order database, before the library has the drafts. In doubt everything stays; never rejects.
 */
export function oneCopyAtStart(orders: RxCollection<PosOrder>, parkedCarts: ParkedCartCollection | undefined, sessionsOn: boolean): Promise<void> {
  const { name, collections } = orders.database;
  let run = startPass.runs.get(name);
  if (!run) {
    let over = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    run = !parkedCarts ? Promise.resolve() : Promise.race([
      pass(collections.drafts, parkedCarts, sessionsOn, () => over)
        .catch(error => console.warn('The parked sales could not be checked for copies of stored drafts', error)),
      new Promise<void>(resolve => { limit = setTimeout(() => { over = true; resolve(); }, START_PASS_LIMIT_MS); }),
    ]).finally(() => clearTimeout(limit));
    startPass.runs.set(name, run);
  }
  return run;
}
