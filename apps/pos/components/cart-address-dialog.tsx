import { useState } from 'react';
import type { JSX } from 'react';
import { ScrollView, View } from 'react-native';
import type { CustomerAddress } from '@tallyui/core';
import type { Order, useSale } from '@tallyui/pos';
import { AddressFields, Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, ShippingAddressFields, Text } from '@tallyui/components';
import { hasPayment } from '../lib/sale/use-park-and-resume';
import { WOO_COUNTRY_OPTIONS, wooStatesFor } from '../lib/settings/woo-region-options';

type Sale = ReturnType<typeof useSale>;

/** The addresses the sale uses: the typed ones, else the customer's own. */
export const shownAddresses = (order: Order): { billing?: CustomerAddress; shipping?: CustomerAddress } =>
  order.addresses ?? { billing: order.customer?.billing, shipping: order.customer?.shipping };

// The library's picker cannot empty a picked country, and a wrong one taxes a guest's sale at the wrong rates.
// It drops an empty country from the address itself.
const COUNTRIES = [{ value: '', label: 'No country' }, ...WOO_COUNTRY_OPTIONS];

// ShippingAddressFields' own rule for "Same as billing"; email is not compared.
const PARTS = ['firstName', 'lastName', 'company', 'phone', 'address1', 'address2', 'city', 'postcode', 'country', 'state'] as const;
const sameAsBilling = ({ billing, shipping }: ReturnType<typeof shownAddresses>) =>
  !PARTS.some(part => shipping?.[part]) || PARTS.every(part => (shipping?.[part] ?? '') === (billing?.[part] ?? ''));

const filled = (address: CustomerAddress | undefined) => address && Object.values(address).some(Boolean) ? address : undefined;

function lockReason(sale: Sale, orderCreate: number): string | null {
  if (hasPayment(sale.order)) return "This sale has a payment on it, so its address can't change.";
  // 3 is also what an unread store status gives.
  if (orderCreate <= 3) return "The till could not read whether this store takes an address with a sale. Check the connection, then reload the till. If this stays, update the store's WCPOS plugin.";
  if (orderCreate <= 7) return 'An address on a sale needs WCPOS 2.0.7 or newer on this store.';
  return null;
}

/** Holds no draft: the fields show the sale, and each change is written to it at once. */
function AddressForm({ sale, orderCreate }: { sale: Sale; orderCreate: number }): JSX.Element {
  const shown = shownAddresses(sale.order);
  const [linked, setLinked] = useState(() => sameAsBilling(shown));
  // The sentence is read at render: `sale.error` changes one render after the refused call.
  const [refused, setRefused] = useState(false);
  const [mounts, setMounts] = useState(0);
  const locked = lockReason(sale, orderCreate);
  const addressUsed = sale.taxLocation?.addressUsed;
  const couponDropsIt = !locked && addressUsed !== 'billing' && addressUsed !== 'shipping'
    && sale.order.coupons?.some(coupon => !coupon.carried && !coupon.lines);

  function write(billing: CustomerAddress | undefined, shipping: CustomerAddress | undefined, link: boolean) {
    const { email: _email, ...copy } = billing ?? {};
    const accepted = sale.setAddresses(filled(billing), filled(link ? copy : shipping));
    setRefused(!accepted);
    setLinked(accepted ? link : sameAsBilling(shown));
    // The shipping block reads its link only when it mounts.
    if (!accepted) setMounts(count => count + 1);
  }

  const regions = { countries: COUNTRIES, statesFor: wooStatesFor, disabled: locked !== null };
  return (
    <ScrollView className="min-h-0 flex-1" contentContainerClassName="gap-6 px-1 py-1" keyboardShouldPersistTaps="handled">
      {locked ? <Text testID="cart-address-locked" className="text-muted-foreground">{locked}</Text> : null}
      {couponDropsIt ? <Text testID="cart-address-coupon" className="text-muted-foreground">
        {"This sale has a coupon, so the store's order won't carry the address."}</Text> : null}
      {refused ? <Text testID="cart-address-error" accessibilityRole="alert" className="text-destructive">
        {sale.error || 'The address was not saved to this sale.'}</Text> : null}
      <View className="gap-3">
        <Text className="text-sm font-medium text-foreground">Billing address</Text>
        <AddressFields testID="cart-billing" value={shown.billing ?? {}} {...regions}
          onChange={billing => write(billing, shown.shipping, linked)} />
      </View>
      {/* Draws its own "Shipping Address" heading. */}
      <ShippingAddressFields key={mounts} testID="cart-shipping" billing={shown.billing} value={shown.shipping} {...regions}
        onChange={shipping => write(shown.billing, shipping, shipping === undefined)} />
    </ScrollView>
  );
}

// v2 pos/cart/edit-cart-customer.tsx, the addresses only: "Also save to customer" and the tax ids are not here yet.
export function CartAddressDialog({ sale, orderCreate, onClose }: { sale: Sale; orderCreate: number; onClose(): void }): JSX.Element {
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent side="right" testID="customer-address-dialog" className="max-w-[560px]">
        <DialogHeader><DialogTitle>Edit Customer Address</DialogTitle></DialogHeader>
        <AddressForm key={sale.order.id} sale={sale} orderCreate={orderCreate} />
        <DialogFooter className="gap-2 sm:items-center sm:justify-between">
          <Text testID="cart-address-autosaves" className="text-sm text-muted-foreground">Changes save to this order</Text>
          <Button testID="customer-address-close" variant="outline" onPress={onClose}><Text>Close</Text></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
