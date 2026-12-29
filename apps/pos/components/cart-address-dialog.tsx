import { useState } from 'react';
import type { JSX } from 'react';
import { ScrollView, View } from 'react-native';
import type { CustomerAddress } from '@tallyui/core';
import { INFORMATIONAL_EXTRAS_ORDER_CREATE_VERSION, UNTAXED_ADDRESS_ORDER_CREATE_VERSION, type Order, type useSale } from '@tallyui/pos';
import { AddressFields, Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, ShippingAddressFields, Text } from '@tallyui/components';
import { PARTS } from '../lib/customers/save-sale-address';
import { hasPayment } from '../lib/sale/use-park-and-resume';
import { WOO_COUNTRY_OPTIONS, wooStatesFor } from '../lib/settings/woo-region-options';
import { CartTaxIds } from './cart-tax-ids';

type Sale = ReturnType<typeof useSale>;

/** The addresses the sale uses: the typed ones, else the customer's own. */
export const shownAddresses = (order: Order): { billing?: CustomerAddress; shipping?: CustomerAddress } =>
  order.addresses ?? { billing: order.customer?.billing, shipping: order.customer?.shipping };

// The library's picker cannot empty a picked country, and a wrong one taxes a guest's sale at the wrong rates.
// It drops an empty country from the address itself.
const COUNTRIES = [{ value: '', label: 'No country' }, ...WOO_COUNTRY_OPTIONS];

// ShippingAddressFields' own rule for "Same as billing"; email is not compared.
const sameAsBilling = ({ billing, shipping }: ReturnType<typeof shownAddresses>) =>
  !PARTS.some(part => shipping?.[part]) || PARTS.every(part => (shipping?.[part] ?? '') === (billing?.[part] ?? ''));

// Email is left out, as above.
const textOf = ({ billing, shipping }: ReturnType<typeof shownAddresses>) =>
  JSON.stringify([billing, shipping].map(address => PARTS.map(part => address?.[part] ?? '')));

const filled = (address: CustomerAddress | undefined) => address && Object.values(address).some(Boolean) ? address : undefined;

// The library cuts each part at 255 when the sale is finished, after the tax: cut here, the sale is taxed as it is sent.
const limited = (address: CustomerAddress | undefined): CustomerAddress | undefined => address && Object.fromEntries(
  Object.entries(address).map(([part, value]) => [part, value?.replaceAll('\0', '').slice(0, 255).replace(/[\uD800-\uDBFF]$/, '')]));

function lockReason(sale: Sale, orderCreate: number): string | null {
  if (hasPayment(sale.order)) return "This sale has a payment on it, so its address and tax IDs can't change.";
  // 3 is also what an unread store status gives.
  if (orderCreate <= 3) return "The till could not read whether this store takes an address with a sale. Check the connection, then reload the till. If this stays, update the store's WCPOS plugin.";
  if (orderCreate <= 7) return 'An address or tax ID on a sale needs WCPOS 2.0.7 or newer on this store.';
  return null;
}

/** Holds no draft of the addresses: the fields show the sale, and each change is written to it at once. */
function AddressForm({ sale, orderCreate, storeCountry = '' }: { sale: Sale; orderCreate: number; storeCountry?: string }): JSX.Element {
  const shown = shownAddresses(sale.order);
  const [linked, setLinked] = useState(() => sameAsBilling(shown));
  // The sentence is read at render: `sale.error` changes one render after the refused call.
  const [refused, setRefused] = useState(false);
  const [mounts, setMounts] = useState(0);
  const now = textOf(shown);
  // The dialog's portal passes the sale on one render late, so what this form wrote and has not been shown yet is kept, oldest first.
  const [known, setKnown] = useState<{ shown: string; written: readonly string[] }>({ shown: now, written: [] });
  if (now !== known.shown) {
    const own = known.written.indexOf(now);
    // Texts before the match were skipped by a render that took several writes at once.
    setKnown({ shown: now, written: own < 0 ? [] : known.written.slice(own + 1) });
    // Not this form's write: a parked sale's own addresses arrive one render after its customer, so the link is read again.
    if (own < 0 && sameAsBilling(shown) !== linked) { setLinked(!linked); setMounts(count => count + 1); }
  }
  const locked = lockReason(sale, orderCreate);
  const addressUsed = sale.taxLocation?.addressUsed;
  const untaxed = !locked && addressUsed !== 'billing' && addressUsed !== 'shipping';
  const couponDropsIt = untaxed && sale.order.coupons?.some(coupon => !coupon.carried && !coupon.lines);
  const versionDropsIt = untaxed && !couponDropsIt && orderCreate < UNTAXED_ADDRESS_ORDER_CREATE_VERSION
    && PARTS.some(part => shown.billing?.[part] || shown.shipping?.[part]);

  function write(billing: CustomerAddress | undefined, shipping: CustomerAddress | undefined, link: boolean) {
    // A country list opened before the lock still picks.
    if (locked) return;
    const { email: _email, ...copy } = billing ?? {};
    const next = { billing: filled(limited(billing)), shipping: filled(limited(link ? copy : shipping)) };
    const accepted = sale.setAddresses(next.billing, next.shipping);
    setRefused(!accepted);
    setLinked(accepted ? link : sameAsBilling(shown));
    if (accepted) setKnown(({ shown, written }) => ({ shown, written: [...written, textOf(next)] }));
    // The shipping block reads its link only when it mounts.
    else setMounts(count => count + 1);
  }

  const regions = { countries: COUNTRIES, statesFor: wooStatesFor, disabled: locked !== null };
  return (
    <ScrollView className="min-h-0 flex-1" contentContainerClassName="gap-6 px-1 py-1" keyboardShouldPersistTaps="handled">
      {locked ? <Text testID="cart-address-locked" className="text-muted-foreground">{locked}</Text> : null}
      {couponDropsIt ? <Text testID="cart-address-coupon" className="text-muted-foreground">
        {"This sale has a coupon, so the store's order won't carry the address."}</Text> : null}
      {versionDropsIt ? <Text testID="cart-address-version" className="text-muted-foreground">
        {"This store's plugin only takes an address that sets the tax, so its order won't carry this one."}</Text> : null}
      {refused ? <Text testID="cart-address-error" accessibilityRole="alert" className="text-destructive">
        {sale.error || 'The address was not saved to this sale.'}</Text> : null}
      <View className="gap-3">
        <Text className="text-sm font-medium text-foreground">Billing address</Text>
        <AddressFields testID="cart-billing" value={shown.billing ?? {}} {...regions}
          onChange={billing => write(billing, shown.shipping, linked)} />
      </View>
      <CartTaxIds sale={sale} country={shown.billing?.country || storeCountry} locked={locked !== null}
        tooOld={!locked && orderCreate < INFORMATIONAL_EXTRAS_ORDER_CREATE_VERSION} />
      {/* Draws its own "Shipping Address" heading. */}
      <ShippingAddressFields key={mounts} testID="cart-shipping" billing={shown.billing} value={shown.shipping} {...regions}
        onChange={shipping => write(shown.billing, shipping, shipping === undefined)} />
    </ScrollView>
  );
}

// v2 pos/cart/edit-cart-customer.tsx, the addresses and the tax ids: the billing email is not here yet.
export function CartAddressDialog({ sale, orderCreate, storeCountry, onClose, save }: {
  sale: Sale; orderCreate: number; storeCountry?: string; onClose(): void; save?: { disabled: boolean; onPress(): void };
}): JSX.Element {
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent side="right" testID="customer-address-dialog" className="max-w-[560px]">
        <DialogHeader><DialogTitle>Edit Customer Address</DialogTitle></DialogHeader>
        {/* Per sale and customer: a refused change and the "Same as billing" link never carry over to the next. */}
        <AddressForm key={`${sale.order.id}|${sale.order.customer?.id ?? ''}`} sale={sale} orderCreate={orderCreate} storeCountry={storeCountry} />
        <DialogFooter className="gap-2 sm:flex-wrap sm:items-center">
          <Text testID="cart-address-autosaves" className="text-sm text-muted-foreground sm:mr-auto">Changes save to this order</Text>
          {save ? <Button testID="cart-address-update-customer" variant="outline" {...save}><Text>Also save to customer</Text></Button> : null}
          <Button testID="customer-address-close" variant="outline" onPress={onClose}><Text>Close</Text></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
