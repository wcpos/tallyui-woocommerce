import type { PosOrder } from '@tallyui/pos';

/** Whether the sale has a coupon with only a code, no amounts per line: such a sale goes to the store in an older form. */
export const codeOnlyCoupon = ({ coupons }: Pick<PosOrder, 'coupons'>): boolean =>
  !!coupons?.some(coupon => !coupon.carried && !coupon.lines);

/** Whether the store got the sale's addresses. A sale with a code-only coupon goes in an older form without them, unless one taxed it. */
export function addressesSent(order: PosOrder): boolean {
  const version = order.sentVersion ?? 0;
  return (version >= 11 && !codeOnlyCoupon(order)) || (version >= 8 && !!order.taxAddress);
}
