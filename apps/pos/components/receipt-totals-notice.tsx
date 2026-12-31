import { useEffect, useState, type JSX } from 'react';
import { View } from 'react-native';
import type { RxCollection } from 'rxdb';
import { Text } from '@tallyui/components';
import { watchFresh, type PosOrder } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { totalsApart, totalsApartReason, useRefusedOrders } from '../lib/orders/use-refused-orders';
import { totalChangedText, totalMismatchOf, useTotalMismatchOrders } from '../lib/orders/use-total-mismatch-orders';
import { PRESS_SAVE } from './receipt-sync-order';

// v2's STORE_LEVEL_DIVERGENCE_THRESHOLD: from this many sales on, the cause is the store's set-up, not one sale.
const STORE_LEVEL_DIVERGENCE_THRESHOLD = 3;

// Its own component, so that a receipt without the notice does not count the sales.
function StoreLevelBlock({ orders }: { orders: RxCollection<PosOrder> | null }): JSX.Element | null {
  const changed = useTotalMismatchOrders(orders), refused = useRefusedOrders(orders);
  const count = changed.length + refused.filter(order => totalsApart(order)).length;
  if (count < STORE_LEVEL_DIVERGENCE_THRESHOLD) return null;
  return <View testID="receipt-totals-notice-store" className="gap-1 border-t border-warning/30 pt-2">
    <Text className="font-semibold text-foreground">{`This has happened on ${count} sales`}</Text>
    <Text className="text-foreground">Your store and the POS are calculating totals differently. Show this to whoever manages your store.</Text>
  </View>;
}

// The stored row of the sale: a receipt can hold an old copy, as `outbox.recent` keeps only the newest sales.
function useStoredSale(sale: PosOrder | undefined, orders: RxCollection<PosOrder> | null): PosOrder | undefined {
  const [row, setRow] = useState<PosOrder>();
  const id = sale?.id;
  useEffect(() => {
    setRow(undefined);
    if (!orders || !id) return;
    const subscription = watchFresh(orders, { selector: { id } }).subscribe({
      next: ([found]) => setRow(found),
      error: () => setRow(undefined),
    });
    return () => subscription.unsubscribe();
  }, [orders, id]);
  // The first render with another sale still holds the earlier one's row.
  return row && row.id === id ? row : sale;
}

/**
 * v2 cart/totals-changed-banner.tsx, on the receipt because this till sends a sale when it is paid: the store took the
 * sale at another total (WCPOS 1.10.x) or refused it over the total (2.x). Inline and not to be dismissed, so it is
 * still there when the cashier looks back from the customer; Handled on the Orders screen does not hide it here.
 * It is drawn as ReceiptZoom's `above`: the top margin clears the zoom buttons over that corner.
 * `canSave`: is "Save to store" under this receipt; without it a refused sale is sent again in Health.
 */
export function ReceiptTotalsNotice({ order: opened, orders, canSave }: {
  order: PosOrder | undefined; orders: RxCollection<PosOrder> | null; canSave: boolean;
}): JSX.Element | null {
  const fmt = useFormatStoreMoney(), order = useStoredSale(opened, orders);
  // A reopened sale's figures are being changed, and a pending one has no answer to them yet: the old answer is stale.
  if (!order || order.reopenedAt !== undefined) return null;
  const changed = order.syncStatus === 'applied' ? totalMismatchOf(order) : undefined;
  const refused = order.syncStatus === 'rejected' ? totalsApart(order) : undefined;
  const text = changed ? totalChangedText(changed, order.currency, fmt)
    : refused && totalsApartReason(refused, fmt, canSave ? PRESS_SAVE : 'send this sale again in Health, under Database');
  if (!text) return null;
  return <View testID="receipt-totals-notice" className="border-warning/45 bg-warning-bg mb-3 mt-8 gap-1 rounded-lg border p-2">
    {/* The count below arrives later: outside the alert, so that it does not read the warning out again. */}
    <View role="alert" className="gap-1">
      <Text testID="receipt-totals-notice-title" className="font-bold text-foreground">
        {changed ? "Your store changed this order's totals" : "Your store and this till disagree on this order's total"}</Text>
      <Text testID="receipt-totals-notice-text" className="text-foreground">{text}</Text>
      {changed && <Text testID="receipt-totals-notice-advice" className="text-foreground">
        The store's amounts are the ones that count. Check the total before handing over goods.</Text>}
    </View>
    <StoreLevelBlock orders={orders} />
  </View>;
}
