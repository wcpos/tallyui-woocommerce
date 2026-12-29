import type { Order } from '@tallyui/pos';

/** The cashier typed an address on this sale, and some of it is still there. A picked customer's own does not count. */
export const typedAddress = ({ addresses, addressSource }: Pick<Order, 'addresses' | 'addressSource'>): boolean =>
  addressSource === 'entered' && [addresses?.billing, addresses?.shipping].some(address => Object.values(address ?? {}).some(Boolean));

/** The cashier typed an address or changed the customer's tax ids on this sale: something only this sale has. */
export const typedOnSale = (order: Pick<Order, 'addresses' | 'addressSource'> & { customer?: Pick<NonNullable<Order['customer']>, 'taxIdSource'> | null }): boolean =>
  typedAddress(order) || order.customer?.taxIdSource === 'sale';

/** … or marked it tax exempt. Not in typedOnSale: a mark alone is no reason to refuse opening a parked sale. */
export const clearable = (order: Parameters<typeof typedOnSale>[0] & Pick<Order, 'taxExempt'>): boolean =>
  typedOnSale(order) || order.taxExempt === true;

/** Beside its address the sale holds a fee, a shipping line, a discount, a coupon or a note. */
export const moreThanAddress = ({ fees, shipping, discounts, coupons, note }: Pick<Order, 'fees' | 'shipping' | 'discounts' | 'coupons' | 'note'>): boolean =>
  [fees, shipping, discounts, coupons].some(entries => !!entries?.length) || !!note.trim();
