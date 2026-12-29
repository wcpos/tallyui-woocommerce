import { useState } from 'react';
import type { JSX } from 'react';
import type { CustomerSummary, useSale } from '@tallyui/pos';
import type { CustomerSource } from '../lib/customers/customer-source';
import { CartAddressDialog, shownAddresses } from './cart-address-dialog';
import { CustomerPicker } from './customer-picker';
import { AddressIcon } from './icons';

/** The cart's customer chip with v2's pin, which opens the addresses and tax ids of this sale. A guest has the pin too. */
export function CartCustomer({ sale, source, onChange, orderCreate, storeCountry, save }: {
  sale: ReturnType<typeof useSale>;
  source: CustomerSource;
  onChange(customer: CustomerSummary | null): void;
  orderCreate: number;
  storeCountry?: string;
  save?: { disabled: boolean; onPress(): void };
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const { billing } = shownAddresses(sale.order);
  return <>
    <CustomerPicker source={source} customer={sale.order.customer ?? null} onChange={onChange}
      action={{ label: 'Edit Customer Address', testID: 'cart-customer-address', icon: AddressIcon,
        muted: !billing?.address1 && !billing?.city && !billing?.postcode, onPress: () => setEditing(true) }} />
    {editing ? <CartAddressDialog sale={sale} orderCreate={orderCreate} storeCountry={storeCountry} onClose={() => setEditing(false)} save={save} /> : null}
  </>;
}
