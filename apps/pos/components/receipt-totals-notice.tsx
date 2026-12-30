import type { JSX } from 'react';
import { View } from 'react-native';
import type { RxCollection } from 'rxdb';
import { Text } from '@tallyui/components';
import type { PosOrder } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { totalsApart, totalsApartReason, useRefusedOrders } from '../lib/orders/use-refused-orders';
import { totalChangedText, totalMismatchOf, useTotalMismatchOrders } from '../lib/orders/use-total-mismatch-orders';

// v2's STORE_LEVEL_DIVERGENCE_THRESHOLD: from this many sales on, the cause is the store's set-up, not one sale.
const STORE_LEVEL_DIVERGENCE_THRESHOLD = 3;

// Its own component, so that a receipt without the notice starts no query.
function StoreLevelBlock({ orders }: { orders: RxCollection<PosOrder> | null }): JSX.Element | null {
  const changed = useTotalMismatchOrders(orders), refused = useRefusedOrders(orders);
  const count = changed.length + refused.filter(order => totalsApart(order)).length;
  if (count < STORE_LEVEL_DIVERGENCE_THRESHOLD) return null;
  return <View testID="receipt-totals-notice-store" className="gap-1 border-t border-warning/30 pt-2">
    <Text className="font-semibold text-foreground">{`This has happened on ${count} sales`}</Text>
    <Text className="text-foreground">Your store and the POS are calculating totals differently. Show this to whoever manages your store.</Text>
  </View>;
}

/**
 * v2 cart/totals-changed-banner.tsx, on the receipt because this till sends a sale when it is paid: the store took the
 * sale at another total (WCPOS 1.10.x) or refused it over the total (2.x). Inline and not to be dismissed, so it is
 * still there when the cashier looks back from the customer; Handled on the Orders screen does not hide it here.
 */
export function ReceiptTotalsNotice({ order, orders }: {
  order: PosOrder | undefined; orders: RxCollection<PosOrder> | null;
}): JSX.Element | null {
  const fmt = useFormatStoreMoney();
  // A reopened sale's figures are being changed, and a pending one has no answer to them yet: the old answer is stale.
  if (!order || order.reopenedAt !== undefined) return null;
  const changed = order.syncStatus === 'applied' ? totalMismatchOf(order) : undefined;
  const refused = order.syncStatus === 'rejected' ? totalsApart(order) : undefined;
  const text = changed ? totalChangedText(changed, order.currency, fmt) : refused && totalsApartReason(refused, fmt);
  if (!text) return null;
  return <View testID="receipt-totals-notice" role="alert" className="border-warning/45 bg-warning-bg my-2 gap-1 rounded-lg border p-2">
    <Text testID="receipt-totals-notice-title" className="font-bold text-foreground">
      {changed ? "Your store changed this order's totals" : "Your store and this till disagree on this order's total"}</Text>
    <Text testID="receipt-totals-notice-text" className="text-foreground">{text}</Text>
    {changed && <Text testID="receipt-totals-notice-advice" className="text-foreground">
      The store's amounts are the ones that count. Check the total before handing over goods.</Text>}
    <StoreLevelBlock orders={orders} />
  </View>;
}
