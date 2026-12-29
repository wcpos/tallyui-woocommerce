import type { Customer, CustomerAddress } from '@tallyui/core';
import type { CustomerSource } from './customer-source';

export interface Addresses { billing?: CustomerAddress; shipping?: CustomerAddress }

/** The parts of an address the cart's dialog shows. It never shows the billing email. */
export const PARTS = ['firstName', 'lastName', 'company', 'phone', 'address1', 'address2', 'city', 'postcode', 'country', 'state'] as const;

const same = (a: Addresses, b: Addresses) => (['billing', 'shipping'] as const).every(side =>
  PARTS.every(part => (a[side]?.[part] ?? '') === (b[side]?.[part] ?? '')));
const filledParts = (address: CustomerAddress | undefined): CustomerAddress =>
  Object.fromEntries(PARTS.flatMap(part => address?.[part] ? [[part, address[part]]] : []));

/** Writes a sale's address to the customer's profile, only when the store still holds the address this till showed (`seen`):
 *  the connector replaces a stored address whole, so any other one would be lost unseen.
 *  `live` turns false when the cashier who pressed is gone: a call made after that would go out as the next one. */
export async function saveSaleAddress({ source, customerId, seen, sale, live }: {
  source: Required<Pick<CustomerSource, 'get' | 'update'>>; customerId: string; seen: Addresses; sale: Addresses; live(): boolean;
}): Promise<{ status: 'saved'; customer: Customer } | { status: 'gone' | 'different' | 'left' }> {
  const stored = await source.get(customerId);
  if (!live()) return { status: 'left' };
  if (!stored) return { status: 'gone' };
  // An earlier save arrived and only its answer was lost.
  if (same(stored, sale)) return { status: 'saved', customer: stored };
  if (!same(stored, seen)) return { status: 'different' };
  const email = stored.billing?.email;
  const billing = { ...filledParts(sale.billing), ...(email ? { email } : {}) };
  // `update` reads the customer again and takes no expected address: a change another till makes between the two reads is overwritten.
  return { status: 'saved', customer: await source.update(customerId, { billing, shipping: filledParts(sale.shipping) }) };
}
