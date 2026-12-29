import type { Order } from '@tallyui/pos';

/** The cashier typed an address on this sale, and some of it is still there. A picked customer's own does not count. */
export const typedAddress = ({ addresses, addressSource }: Pick<Order, 'addresses' | 'addressSource'>): boolean =>
  addressSource === 'entered' && [addresses?.billing, addresses?.shipping].some(address => Object.values(address ?? {}).some(Boolean));
