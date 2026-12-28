import type { StoreOrder } from '@tallyui/core';
import { cashierNameFor, type CashierName } from '../auth/cashier-name';
import { dateTimeLabel } from './order-days';
import { WOO_CREATED_VIA_OPTIONS } from './order-history';

/** The names this till can put to an order's ids: its own store and the cashiers signed in on this device. */
export interface KnownIdentity {
  store?: { id: string; name: string };
  cashiers?: readonly CashierName[];
}

/** Where an order was made, in the words of the Orders filter; a word it has no name for as it is, and none is Unknown. */
export const createdViaLabel = (createdVia?: string): string =>
  WOO_CREATED_VIA_OPTIONS.find(option => option.value === createdVia)?.label ?? (createdVia || 'Unknown');

/**
 * v2's OrderIdentity (orders/edit/view.tsx): when · store · cashier · created via. An id this till has no name for is
 * shown as the id, never as the name it knows. v2 draws created via as an icon with the word in a tooltip; this writes the word.
 */
export function orderIdentity(order: Pick<StoreOrder, 'placedAt' | 'storeId' | 'cashierId' | 'createdVia'>, known: KnownIdentity, now: Date, zone?: string): string {
  const { storeId, cashierId, createdVia } = order;
  return [
    dateTimeLabel(order.placedAt, now, zone),
    storeId && Number(storeId) > 0 ? (String(known.store?.id) === String(storeId) && known.store?.name) || String(storeId) : '',
    cashierId && String(cashierId) !== '0' ? cashierNameFor(known.cashiers ?? [], String(cashierId)) : '',
    createdViaLabel(createdVia),
  ].filter(Boolean).join(' · ');
}
