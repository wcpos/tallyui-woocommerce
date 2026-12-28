import type { PosOrder } from '@tallyui/pos';

/** Whether the store got the sale's addresses. A sale with a code-only coupon goes in an older form without them, unless one taxed it. */
export function addressesSent(order: PosOrder): boolean {
  const version = order.sentVersion ?? 0;
  const codeOnly = order.coupons?.some(coupon => !coupon.carried && !coupon.lines);
  return (version >= 11 && !codeOnly) || (version >= 8 && !!order.taxAddress);
}
