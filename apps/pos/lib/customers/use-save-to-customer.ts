import { useLayoutEffect, useRef, useState } from 'react';
import type { Order } from '@tallyui/pos';
import { shownAddresses } from '../../components/cart-address-dialog';
import { useIsOnline } from '../online/online-status';
import { typedAddress } from '../sale/typed-address';
import { toast } from '../toast/toast';
import { customerErrorMessage } from './customer-error';
import type { CustomerSource } from './customer-source';
import { saveSaleAddress, type Addresses } from './save-sale-address';

/** "Also save to customer". Called by the till, which stays mounted through checkout and receipt; the cart's chip does not.
 *  `who` is the store and the cashier: a save they leave behind writes nothing more and says nothing to the next one. */
export function useSaveToCustomer({ source, order, canEdit, who }: {
  source: CustomerSource | null | undefined; order: Order; canEdit: boolean; who: string;
}): { disabled: boolean; onPress(): void } | undefined {
  const online = useIsOnline();
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  // What the last save sent, for its sale only: another sale shows the address its customer was picked with.
  const sent = useRef<{ orderId: string; customerId: string; seen: Addresses } | null>(null);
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
      const last = sent.current, sale = shownAddresses(order);
      const seen = last?.orderId === order.id && last.customerId === customer.id ? last.seen : customer;
      const result = await saveSaleAddress({ source: { get, update }, customerId: customer.id, seen, sale, live });
      if (result.status === 'saved') sent.current = { orderId: order.id, customerId: customer.id, seen: sale };
      if (result.status === 'left' || !live()) return;
      if (result.status === 'saved') toast({ type: 'success', title: `${result.customer.name || result.customer.email} saved` });
      else toast({ type: 'warning', title: 'Customer not updated', description: result.status === 'gone' ? "This customer isn't in the store any more."
        : "The store holds an address for this customer that isn't the one shown here. Check it in Customers and change it there." });
    } catch (cause) {
      if (live()) toast({ type: 'error', title: 'Failed to save customer', description: customerErrorMessage(cause, 'save') });
    } finally {
      running.current = false;
      setSaving(false);
    }
  };
  return { disabled: !online || saving || !typedAddress(order), onPress };
}
