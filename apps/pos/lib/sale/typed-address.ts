import type { Order } from '@tallyui/pos';

/** The cashier typed an address on this sale, and some of it is still there. A picked customer's own does not count. */
export const typedAddress = ({ addresses, addressSource }: Pick<Order, 'addresses' | 'addressSource'>): boolean =>
  addressSource === 'entered' && [addresses?.billing, addresses?.shipping].some(address => Object.values(address ?? {}).some(Boolean));

/** The cashier typed an address or changed the customer's tax ids on this sale: something only this sale has. */
export const typedOnSale = (order: Pick<Order, 'addresses' | 'addressSource'> & { customer?: Pick<NonNullable<Order['customer']>, 'taxIdSource'> | null }): boolean =>
  typedAddress(order) || order.customer?.taxIdSource === 'sale';

/** Beside its address the sale holds a fee, a shipping line, a discount, a coupon, a note or a custom field. */
export const moreThanAddress = ({ fees, shipping, discounts, coupons, note, meta }: Pick<Order, 'fees' | 'shipping' | 'discounts' | 'coupons' | 'note' | 'meta'>): boolean =>
  [fees, shipping, discounts, coupons, meta].some(entries => !!entries?.length) || !!note.trim();

const named = (name: string, entries: readonly unknown[] = []) => entries.length > 1 ? `${name}s` : entries.length && `a ${name}`;
const listed = (names: unknown[]) => names.filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1');
type Unshown = Pick<Order, 'discounts' | 'coupons'>;
const unshown = ({ discounts, coupons }: Unshown) => [named('discount', discounts), named('coupon', coupons)];

/** What + says once it cleared a sale without products: no control shows a discount or a coupon there. Undefined when it held neither. */
export const clearedWithoutProducts = (order: Unshown): string | undefined =>
  unshown(order).some(Boolean) ? `Cleared from the empty sale: ${listed(unshown(order))}.` : undefined;

/** Why a sale without products, nothing typed, stays open; null when it need not. No control shows a discount or a coupon there, so + (`clearing`) may take them. */
export function heldWithoutProducts({ fees, shipping, discounts, coupons, note, meta }: Parameters<typeof moreThanAddress>[0], clearing: boolean): string | null {
  const names = listed([named('fee', fees), shipping?.length && 'shipping', ...unshown({ discounts, coupons }), note.trim() && 'a note', named('custom field', meta)]);
  const shown = !!(fees?.length || shipping?.length || note.trim() || meta?.length);
  if (!names || (clearing && !shown)) return null;
  const way = shown ? ' to park it' : `, or press + to clear ${discounts.length + (coupons?.length ?? 0) > 1 ? 'them' : 'it'}`;
  return `This sale has ${names} but no products yet. Add a product${way}.`;
}

/**
 * + has something to do on a sale without products: clear it, or say why it stays. Not the rule for a parked sale taking its
 * place: a tax exempt mark alone is no reason to refuse that.
 */
export const holdsSomething = (order: Parameters<typeof typedOnSale>[0] & Parameters<typeof moreThanAddress>[0] & Pick<Order, 'taxExempt'>): boolean =>
  typedOnSale(order) || order.taxExempt === true || moreThanAddress(order);
