import { sameOrderEditTaxIds, type OrderEditAddress, type OrderEditSnapshot } from '@tallyui/core';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { deepEqual } from 'rxdb/plugins/utils';

const parts = ['firstName', 'lastName', 'company', 'address1', 'address2', 'city', 'state', 'postcode', 'country', 'phone'] as const;

function address(value?: OrderEditAddress) {
  const entries = parts.flatMap(key => value?.[key] ? [[key, value[key]]] : []);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function person(value?: OrderEditAddress) {
  return [value?.firstName?.trim(), value?.lastName?.trim()].filter(Boolean).join(' ');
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
  // A name the store had is the store's to clear. On a sale sent without its addresses,
  // a name added and then cleared in the Edit tab still prints.
  const version = held.sentVersion ?? 0;
  const codeOnly = held.coupons?.some(coupon => !coupon.carried && !coupon.lines);
  const sentAddresses = (version >= 11 && !codeOnly) || (version >= 8 && !!held.taxAddress);
  const oldName = old?.name?.trim();
  const storeHadName = sentAddresses && ((!!bill && oldName === person(old?.billing)) ||
    (!!ship && oldName === person(old?.shipping)));
  const cleared = !!bill && !billingName && !!person(old?.billing) && sentAddresses;
  const billingEmail = bill?.email?.trim().toLowerCase();
  const company = bill?.company?.trim();
  const sameGuest = billingName
    ? billingName === (old?.name?.trim() || person(old?.billing))
    : !cleared && (!billingEmail || billingEmail === old?.email?.trim().toLowerCase()) &&
      (!company || company === old?.billing?.company?.trim());
  const same = id === (old?.id ?? null) && (id !== null || sameGuest);
  const billing = address(bill), shipping = address(ship);
  if (!cleared && !storeHadName && !id && !billing && !shipping && !bill?.email &&
    held.localWarnings?.some(w => w.code === 'customer_omitted')) return old;

  const email = bill ? bill.email : same && old?.email;
  const name = billingName || (same && !cleared && !storeHadName && old?.name) || person(ship);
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
  read: (id: string) => Promise<OrderEditSnapshot | null>) {
  const mine = Symbol();
  latest.set(sale.id, mine);
  try {
    const snapshot = await read(sale.serverRefs!.orderId);
    if (!snapshot) return 'gone' as const;
    const customer = storeBuyer(sale, snapshot);
    try {
      const row = await orders?.findOne(sale.id).exec();
      if (row?.syncStatus === 'applied' && latest.get(sale.id) === mine && !deepEqual(row.toJSON().customer, customer)) {
        await row.incrementalModify(data => data.syncStatus === 'applied' && latest.get(sale.id) === mine
          ? { ...data, customer } : data);
      }
    } catch { /* The receipt can still use the store's answer. */ }
    return { customer };
  } finally {
    if (latest.get(sale.id) === mine) latest.delete(sale.id);
  }
}
