import type { Customer, CustomerAddress, CustomerTaxId } from '@tallyui/core';
import type { CustomerSource } from './customer-source';
import { saleTaxIds } from './sale-tax-ids';

export interface Addresses { billing?: CustomerAddress; shipping?: CustomerAddress }

/** The parts of an address the cart's dialog shows. It never shows the billing email. */
export const PARTS = ['firstName', 'lastName', 'company', 'phone', 'address1', 'address2', 'city', 'postcode', 'country', 'state'] as const;

const same = (a: Addresses, b: Addresses) => (['billing', 'shipping'] as const).every(side =>
  PARTS.every(part => (a[side]?.[part] ?? '') === (b[side]?.[part] ?? '')));
const filledParts = (address: CustomerAddress | undefined): CustomerAddress =>
  Object.fromEntries(PARTS.flatMap(part => address?.[part] ? [[part, address[part]]] : []));

export const heldTaxIds = ({ taxIds = [], unlistedTaxIds = [] }: Customer) => [...taxIds, ...unlistedTaxIds];
/** The type and the number as the store writes it: it keeps one entry for each such pair, and takes a `gb_vat` without a country as GB. */
const entryOf = ({ type, value, country: own }: CustomerTaxId) => {
  const country = own || (type === 'gb_vat' ? 'GB' : '');
  const number = value.replace(/\s/g, '').toUpperCase();
  return JSON.stringify([type, (type === 'eu_vat' || type === 'gb_vat') && !/^[A-Z]{2}/.test(number) ? country.toUpperCase() + number : number]);
};
export const hasTaxId = (list: CustomerTaxId[], id: CustomerTaxId) => list.some(other => entryOf(other) === entryOf(id));
const numbers = (list: CustomerTaxId[]) => JSON.stringify(list.map(entryOf).sort()); // No country or label: the store fills in a blank country itself.
const entries = (list: CustomerTaxId[]) => JSON.stringify(list.map(id => JSON.stringify([entryOf(id), (id.country ?? '').toUpperCase(), id.label ?? ''])).sort());
/** The same tax ids, with the same countries and labels, in any order. */
export const sameTaxIds = (a: CustomerTaxId[], b: CustomerTaxId[]) => entries(a) === entries(b);

/** Writes the address (`sale`) and the tax ids changed on a sale to the customer's profile, all of it or nothing. An address only when
 *  the store still holds the one this till showed (`seen`), tax ids only when each one the store holds was seen or is on the sale:
 *  the connector replaces either whole, so any other one would be lost unseen. `kept`: the tax ids the store holds after the write are not the ones on the sale.
 *  `live` turns false when the cashier who pressed is gone: a call made after that would go out as the next one. */
export async function saveSaleAddress({ source, customerId, seen, sale, taxIds, live }: {
  source: Required<Pick<CustomerSource, 'get' | 'update'>>; customerId: string; seen: Addresses; sale?: Addresses; live(): boolean;
  taxIds?: { seen: CustomerTaxId[]; sale: CustomerTaxId[] };
}): Promise<{ status: 'saved' | 'kept'; customer: Customer } | { status: 'gone' | 'different' | 'taxIds' | 'taxIdsHidden' | 'left' }> {
  const stored = await source.get(customerId);
  if (!live()) return { status: 'left' };
  if (!stored) return { status: 'gone' };
  // An earlier save arrived and only its answer was lost.
  const typed = sale && !same(stored, sale) ? sale : undefined;
  if (typed && !same(stored, seen)) return { status: 'different' };
  const listed = stored.taxIds ?? [], held = heldTaxIds(stored);
  const unseen = (id: CustomerTaxId) => !!taxIds && !hasTaxId([...taxIds.seen, ...taxIds.sale], id);
  // The till shows none of a list that `saleTaxIds` refuses.
  if (held.some(unseen)) return { status: stored.unlistedTaxIds?.some(unseen) || !saleTaxIds(listed).taxIds ? 'taxIdsHidden' : 'taxIds' };
  const changed = taxIds && (held.length !== listed.length || !sameTaxIds(listed, taxIds.sale)) ? taxIds.sale : undefined;
  if (!typed && !changed) return { status: 'saved', customer: stored };
  const email = stored.billing?.email;
  const address = typed && { billing: { ...filledParts(typed.billing), ...(email ? { email } : {}) }, shipping: filledParts(typed.shipping) };
  // `update` reads the customer again and takes no expected address: a change another till makes between the two reads is overwritten.
  const customer = await source.update(customerId, { ...address, ...(changed && { taxIds: changed, seenTaxIds: held }) });
  return { status: changed && numbers(heldTaxIds(customer)) !== numbers(changed) ? 'kept' : 'saved', customer };
}
