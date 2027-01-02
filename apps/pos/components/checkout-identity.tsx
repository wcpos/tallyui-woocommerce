import type { JSX } from 'react';
import { View } from 'react-native';
import { Text } from '@tallyui/components';
import type { useSale } from '@tallyui/pos';
import { orderCustomerName } from '../lib/orders/customer-name';
import { dateTimeLabel } from '../lib/orders/order-days';

/**
 * v2's identity line over the stilled cart (cart-header.tsx `StilledCartHeader`): whose sale it is and when it was opened.
 * No number and no placeholder for one: the store numbers a sale only when it is sent, so the till has none here.
 */
export function CheckoutIdentity({ order, openedAt, zone }: {
  order: Pick<ReturnType<typeof useSale>['order'], 'customer' | 'addresses' | 'createdAt'>; openedAt?: string; zone?: string;
}): JSX.Element {
  const opened = dateTimeLabel(openedAt ?? order.createdAt, new Date(), zone);
  // gap-1: the web drops the space a one-line text starts with.
  return <View testID="checkout-ledger-header" className="min-h-11 flex-row items-center gap-1 border-b border-border px-2 py-2">
    <Text testID="checkout-ledger-customer" numberOfLines={1} className="min-w-0 shrink font-semibold text-foreground">
      {orderCustomerName({ ...order.customer, ...order.addresses })}</Text>
    {opened ? <Text testID="checkout-ledger-time" numberOfLines={1} className="shrink-0 text-muted-foreground">{` · ${opened}`}</Text> : null}
  </View>;
}
