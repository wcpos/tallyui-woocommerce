import type { StoreOrder } from '@tallyui/core';
import { dateTimeLabel } from './order-days';
import { WOO_CREATED_VIA_OPTIONS } from './order-history';

/** The names this till can put to an order's ids: its own store and the signed-in cashier. */
export interface KnownIdentity {
  store?: { id: string; name: string };
  cashier?: { id: string; name: string };
}

/**
 * v2's OrderIdentity (orders/edit/view.tsx): when · store · cashier · created via. An id this till has no name for is
 * shown as the id, never as the name it knows. v2 draws created via as an icon with the word in a tooltip; this writes the word.
 */
export function orderIdentity(order: Pick<StoreOrder, 'placedAt' | 'storeId' | 'cashierId' | 'createdVia'>, known: KnownIdentity, now: Date): string {
  const { storeId, cashierId, createdVia } = order;
  const nameOf = (id: string, who?: { id: string; name: string }) => who && String(who.id) === String(id) ? who.name : '';
  return [
    dateTimeLabel(order.placedAt, now),
    storeId && Number(storeId) > 0 ? nameOf(storeId, known.store) || String(storeId) : '',
    cashierId && String(cashierId) !== '0' ? nameOf(cashierId, known.cashier) || `Cashier #${cashierId}` : '',
    WOO_CREATED_VIA_OPTIONS.find(option => option.value === createdVia)?.label ?? (createdVia || 'Unknown'),
  ].filter(Boolean).join(' · ');
}
