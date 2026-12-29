import { useLayoutEffect, useRef, useState } from 'react';
import type { CustomerTaxId } from '@tallyui/core';
import type { Order } from '@tallyui/pos';
import { shownAddresses } from '../../components/cart-address-dialog';
import { useIsOnline } from '../online/online-status';
import { typedAddress, typedOnSale } from '../sale/typed-address';
import { toast } from '../toast/toast';
import { customerErrorMessage } from './customer-error';
import type { CustomerSource } from './customer-source';
import { hasTaxId, heldTaxIds, sameTaxIds, saveSaleAddress, type Addresses } from './save-sale-address';

const WARNINGS = {
  gone: "This customer isn't in the store any more.",
  different: "The store holds an address for this customer that isn't the one shown here. Check it in Customers and change it there.",
  taxIds: "The store holds a tax ID for this customer that wasn't on the sale. Pick the customer again to see it, then make your changes and save, or change it in the store's admin.",
  taxIdsHidden: "The store holds a tax ID for this customer that this till can't show. Check it in the store's admin and change it there.",
  kept: "The tax IDs the store holds now are not the ones on the sale. Check them in the store's admin.",
};

/** "Also save to customer". Called by the till, which stays mounted through checkout and receipt; the cart's chip does not.
 *  `who` is the store and the cashier: a save they leave behind writes nothing more and says nothing to the next one. */
export function useSaveToCustomer({ source, order, canEdit, who }: {
  source: CustomerSource | null | undefined; order: Order; canEdit: boolean; who: string;
}): { disabled: boolean; onPress(): void } | undefined {
  const online = useIsOnline();
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  // What the last save sent: the typed address started from it only while it has stayed on that sale without a break (`run`).
  // Without a typed address the sale shows its customer's own copy again, which can be older than the save.
  const sent = useRef<{ run: object; orderId: string; customerId: string; seen: Addresses } | null>(null);
  const run = useRef<object>({});
  useLayoutEffect(() => { if (!order.addresses) run.current = {}; });
  // The customer's own tax ids as this sale last showed them, before any was changed on it. A resumed sale with changed ones has none.
  // After a save it has the ones the store answered with that were seen before or sent, and `sent`: the sale's list, when the store took it as it was.
  const own = useRef<{ orderId: string; customerId: string; taxIds: CustomerTaxId[]; sent?: CustomerTaxId[] } | null>(null);
  useLayoutEffect(() => {
    const shown = order.customer;
    if (shown && shown.taxIdSource !== 'sale') own.current = { orderId: order.id, customerId: shown.id, taxIds: shown.taxIds ?? [] };
  });
  const onScreen = useRef<string | null>(null);
  useLayoutEffect(() => {
    onScreen.current = who;
    return () => { onScreen.current = null; };
  }, [who]);

  const { customer } = order, get = source?.get, update = source?.update;
  if (!customer || !canEdit || !get || !update) return undefined;

  const onPress = async () => {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    const live = () => onScreen.current === who;
    try {
      const names = { orderId: order.id, customerId: customer.id };
      const ofThis = <T extends typeof names>(ref: T | null) => ref?.orderId === order.id && ref.customerId === customer.id ? ref : null;
      const last = ofThis(sent.current), pressed = run.current, sale = typedAddress(order) ? shownAddresses(order) : undefined;
      const before = own.current, shown = ofThis(before), list = customer.taxIds ?? [];
      const changed = customer.taxIdSource === 'sale' && !(shown?.sent && sameTaxIds(shown.sent, list)) ? list : undefined;
      const seen = last?.run === pressed ? last.seen : customer, taxIds = changed && { seen: shown?.taxIds ?? [], sale: changed };
      // This list can reach the store without an answer, so the one sent before it may not be what the store holds any more.
      if (changed && shown) delete shown.sent;
      const result = await saveSaleAddress({ source: { get, update }, customerId: customer.id, seen, sale, taxIds, live });
      if ('customer' in result && sale) sent.current = { ...names, run: pressed, seen: sale };
      // A customer picked again during the save has made a new `own`, and that one stays.
      if ('customer' in result && changed && own.current === before) {
        const known = [...shown?.taxIds ?? [], ...changed];
        own.current = { ...names, taxIds: heldTaxIds(result.customer).filter(id => hasTaxId(known, id)), ...(result.status === 'saved' && { sent: changed }) };
      }
      if (result.status === 'left' || !live()) return;
      const title = 'customer' in result ? `${result.customer.name || result.customer.email} saved` : `${customer.name || customer.email || 'Customer'} not updated`;
      toast(result.status === 'saved' ? { type: 'success', title } : { type: 'warning', title, description: WARNINGS[result.status] });
    } catch (cause) {
      if (live()) toast({ type: 'error', title: 'Failed to save customer', description: customerErrorMessage(cause, 'save') });
    } finally {
      running.current = false;
      setSaving(false);
    }
  };
  return { disabled: !online || saving || !typedOnSale(order), onPress };
}
