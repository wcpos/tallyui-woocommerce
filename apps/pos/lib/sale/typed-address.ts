import type { Order } from '@tallyui/pos';

/** The cashier typed an address on this sale, and some of it is still there. A picked customer's own does not count. */
export const typedAddress = ({ addresses, addressSource }: Pick<Order, 'addresses' | 'addressSource'>): boolean =>
  addressSource === 'entered' && [addresses?.billing, addresses?.shipping].some(address => Object.values(address ?? {}).some(Boolean));

/** Beside its address the sale holds a fee, a shipping line, a discount, a coupon or a note. */
export const moreThanAddress = ({ fees, shipping, discounts, coupons, note }: Pick<Order, 'fees' | 'shipping' | 'discounts' | 'coupons' | 'note'>): boolean =>
  [fees, shipping, discounts, coupons].some(entries => !!entries?.length) || !!note.trim();
