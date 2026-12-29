import { useRef, useState } from 'react';
import type { JSX } from 'react';
import type { CustomerSummary, useSale } from '@tallyui/pos';
import { customerErrorMessage } from '../lib/customers/customer-error';
import type { CustomerSource } from '../lib/customers/customer-source';
import { saveSaleAddress, type Addresses } from '../lib/customers/save-sale-address';
import { useIsOnline } from '../lib/online/online-status';
import { typedAddress } from '../lib/sale/typed-address';
import { toast } from '../lib/toast/toast';
import { CartAddressDialog, shownAddresses } from './cart-address-dialog';
import { CustomerPicker } from './customer-picker';
import { AddressIcon } from './icons';

/** The cart's customer chip with v2's pin, which opens the addresses of this sale. A guest has the pin too. */
export function CartCustomer({ sale, source, onChange, orderCreate, canEditCustomers = false }: {
  sale: ReturnType<typeof useSale>;
  source: CustomerSource;
  onChange(customer: CustomerSummary | null): void;
  orderCreate: number;
  canEditCustomers?: boolean;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const { billing } = shownAddresses(sale.order);
  const online = useIsOnline();
  // The save outlives the dialog, which unmounts on Close.
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  // The store's answer to the last save, for its sale only: another sale shows the address its customer was picked with.
  const answered = useRef<{ orderId: string; customerId: string; seen: Addresses } | null>(null);
  const { order } = sale, { customer } = order, { get, update } = source;

  const save = customer && canEditCustomers && get && update ? async () => {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    try {
      const last = answered.current;
      const seen = last?.orderId === order.id && last.customerId === customer.id ? last.seen : customer;
      const result = await saveSaleAddress({ source: { get, update }, customerId: customer.id, seen, sale: shownAddresses(order) });
      if (result.status === 'saved') {
        answered.current = { orderId: order.id, customerId: customer.id, seen: result.customer };
        toast({ type: 'success', title: `${result.customer.name || result.customer.email} saved` });
      } else if (result.status === 'gone') {
        toast({ type: 'warning', title: "Saved to the order. This customer isn't in the store any more, so no profile was updated." });
      } else toast({ type: 'warning', title: 'Saved to the order only',
        description: "The store holds an address for this customer that isn't the one shown here. Check it in Customers and change it there." });
    } catch (cause) {
      toast({ type: 'error', title: 'Failed to save customer', description: customerErrorMessage(cause, 'save') });
    }
    running.current = false;
    setSaving(false);
  } : undefined;

  return <>
    <CustomerPicker source={source} customer={sale.order.customer ?? null} onChange={onChange}
      action={{ label: 'Edit Customer Address', testID: 'cart-customer-address', icon: AddressIcon,
        muted: !billing?.address1 && !billing?.city && !billing?.postcode, onPress: () => setEditing(true) }} />
    {editing ? <CartAddressDialog sale={sale} orderCreate={orderCreate} onClose={() => setEditing(false)}
      save={save && { disabled: !online || saving || !typedAddress(order), onPress: save }} /> : null}
  </>;
}
