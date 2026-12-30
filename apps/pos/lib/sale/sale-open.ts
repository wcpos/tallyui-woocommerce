import type { Order } from '@tallyui/pos';

/** Whether a sale is open, so a change of the store's settings must wait for the next one: anything in the cart that is
 *  taxed or paid, or a checkout under way. The library drops discounts, coupons and the note from an empty cart when
 *  settings change. The receipt stage shows a finished sale, which no longer reads the settings. */
export function isSaleOpen(stage: { kind: string }, order: Pick<Order, 'lineItems' | 'fees' | 'shipping' | 'payments' | 'discounts' | 'coupons' | 'note' | 'meta'>): boolean {
  if (stage.kind === 'receipt') return false;
  if (stage.kind !== 'cart' || order.note.length > 0) return true;
  return [order.lineItems, order.fees, order.shipping, order.payments, order.discounts, order.coupons, order.meta].some(entries => (entries?.length ?? 0) > 0);
}
