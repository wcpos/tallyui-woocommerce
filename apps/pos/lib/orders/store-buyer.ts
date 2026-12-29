import { sameOrderEditTaxIds, type Customer, type OrderEditAddress, type OrderEditSnapshot } from '@tallyui/core';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { deepEqual } from 'rxdb/plugins/utils';
import { person } from './customer-name';
import { addressesSent, codeOnlyCoupon } from './sent-addresses';

const parts = ['firstName', 'lastName', 'company', 'address1', 'address2', 'city', 'state', 'postcode', 'country', 'phone'] as const;

function address(value?: OrderEditAddress) {
  const entries = parts.flatMap(key => value?.[key] ? [[key, value[key]]] : []);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function storeBuyer(held: PosOrder, snapshot: OrderEditSnapshot): PosOrder['customer'] {
  const { readOnly } = snapshot;
  const customer = snapshot.customer ?? readOnly?.customer?.value;
  const bill = snapshot.billingAddress ?? readOnly?.billingAddress?.value;
  const ship = snapshot.shippingAddress ?? readOnly?.shippingAddress?.value;
  const old = held.customer;
  if (!customer && !bill && !ship) return old;

  const id = customer?.id ?? null;
  const billingName = person(bill);
  // A guest's name from the store stays only in the address, so clearing it there clears it here.
  // A name the store had is the store's to clear. On a sale sent without its addresses,
  // a name the till had, typed again in the Edit tab and then cleared, is kept: it still prints for a guest,
  // and for a registered customer whose account could not be read (refreshBuyer reads it).
  const sentAddresses = addressesSent(held);
  const oldName = old?.name?.trim();
  const storeHadName = sentAddresses && ((!!bill && oldName === person(old?.billing)) ||
    (!!ship && oldName === person(old?.shipping)));
  const cleared = !!bill && !billingName && !!person(old?.billing) && sentAddresses;
  const billingEmail = bill?.email?.trim().toLowerCase();
  const company = bill?.company?.trim();
  const sameGuest = billingName
    ? billingName === (old?.name?.trim() || person(old?.billing) || person(old?.shipping))
    : !cleared && (!billingEmail || billingEmail === old?.email?.trim().toLowerCase()) &&
      (!company || company === old?.billing?.company?.trim());
  const same = id === (old?.id ?? null) && (id !== null || sameGuest);
  const billing = address(bill), shipping = address(ship);
  // The till keeps a buyer it had to leave out, unless the store had an address of theirs: that is the store's to clear.
  // A guest's address left out for a code-only coupon gives no `customer_omitted`, so the coupon says it. Without such a
  // coupon nothing was left out: a sale without an address goes in an older form too, and what it has now came from the store.
  if (!(sentAddresses && (old?.billing || old?.shipping)) && !storeHadName && !id && !billing && !shipping && !bill?.email &&
    (held.localWarnings?.some(w => w.code === 'customer_omitted') ||
      (!sentAddresses && codeOnlyCoupon(held) && !old?.id && (old?.billing || old?.shipping)))) return old;

  const email = bill ? bill.email : same && old?.email;
  const kept = same && !cleared && !storeHadName && old?.name;
  const name = id ? billingName || kept || person(ship) : kept;
  const taxIds = snapshot.taxIds === undefined ? (same ? old?.taxIds : undefined)
    : sameOrderEditTaxIds(snapshot.taxIds, old?.taxIds ?? []) ? old?.taxIds
    : snapshot.taxIds.map(({ type, value, country, label }) => ({ type, value,
      ...(country !== undefined ? { country } : {}), ...(label !== undefined ? { label } : {}) }));
  const result = {
    ...(id ? { id } : {}), ...(name ? { name } : {}), ...(email ? { email } : {}),
    ...(billing ? { billing } : {}), ...(shipping ? { shipping } : {}),
    ...(taxIds?.length ? { taxIds } : {}),
  };
  return Object.keys(result).length ? result : null;
}

// The Edit tab and a reprint can read the same sale concurrently.
const latest = new Map<string, symbol>();

export async function refreshBuyer(orders: RxCollection<PosOrder> | null, sale: PosOrder,
  read: (id: string) => Promise<OrderEditSnapshot | null>, account?: (id: string) => Promise<Customer | null>) {
  const mine = Symbol();
  latest.set(sale.id, mine);
  try {
    const snapshot = await read(sale.serverRefs!.orderId);
    if (!snapshot) return 'gone' as const;
    let customer = storeBuyer(sale, snapshot), accountUnread = false;
    // A registered customer's name in neither address is the till's memory: the account has the name.
    // Only a customer the store's order names: storeBuyer can also give the till's own buyer back.
    const named = snapshot.customer ?? snapshot.readOnly?.customer?.value;
    if (account && customer?.id && named?.id === customer.id && customer.name &&
      !person(customer.billing) && !person(customer.shipping)) {
      const name = await account(customer.id).then(found => found?.name, () => undefined);
      if (name?.trim()) customer = { ...customer, name };
      else accountUnread = true;
    }
    try {
      const row = await orders?.findOne(sale.id).exec();
      if (row?.syncStatus === 'applied' && latest.get(sale.id) === mine && !deepEqual(row.toJSON().customer, customer)) {
        await row.incrementalModify(data => data.syncStatus === 'applied' && latest.get(sale.id) === mine
          ? { ...data, customer } : data);
      }
    } catch { /* The receipt can still use the store's answer. */ }
    return { customer, ...(accountUnread ? { accountUnread } : {}) };
  } finally {
    if (latest.get(sale.id) === mine) latest.delete(sale.id);
  }
}
