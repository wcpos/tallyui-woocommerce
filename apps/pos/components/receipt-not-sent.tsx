import type { JSX } from 'react';
import { View } from 'react-native';
import { Text } from '@tallyui/components';
import { extrasNotSent, type PosOrder } from '@tallyui/pos';
import { addressesSent, codeOnlyCoupon } from '../lib/orders/sent-addresses';

export function notSentLines(order: PosOrder | undefined): string[] {
  if (order?.syncStatus !== 'applied') return [];
  const lines: string[] = [];
  for (const warning of order.localWarnings ?? []) {
    if (warning.code === 'customer_omitted') {
      lines.push(`The customer's ${warning.field} couldn't be sent to the store, so the order isn't linked to them.`);
    }
  }
  if (order.localWarnings?.some(warning => warning.code === 'payment_reference_dropped')) {
    lines.push("The terminal's payment reference couldn't be kept; the payment is recorded without it.");
  }
  const { taxIds, taxIdsRemoval, meta, skuLineIds, virtualLineIds, downloadableLineIds } = extrasNotSent(order);
  const names = (ids: string[]) => order.lines.filter(line => ids.includes(line.id)).map(line => line.name).join(', ');
  if (taxIds) lines.push("The customer's tax IDs couldn't be sent to the store.");
  if (taxIdsRemoval) lines.push("The tax IDs removed from this sale couldn't be removed from the store's order.");
  const { customer } = order;
  const hasAddress = [customer?.billing, customer?.shipping].some(address => address && Object.values(address).some(Boolean));
  // Without a code-only coupon nothing was left out: a sale without an address goes in an older form too.
  if (hasAddress && codeOnlyCoupon(order) && !addressesSent(order)) {
    lines.push("The address on this sale couldn't be sent to the store, because the sale has a coupon.");
  }
  if (meta) lines.push("The order's custom fields couldn't be sent to the store.");
  if (skuLineIds.length) lines.push(`The edited ${skuLineIds.length === 1 ? 'SKU' : 'SKUs'} of ${names(skuLineIds)} couldn't be sent to the store.`);
  if (virtualLineIds.length) lines.push(`${names(virtualLineIds)} couldn't be sent to the store as virtual.`);
  if (downloadableLineIds.length) lines.push(`${names(downloadableLineIds)} couldn't be sent to the store as downloadable.`);
  return lines;
}

export function ReceiptNotSent({ order }: { order: PosOrder | undefined }): JSX.Element | null {
  const lines = notSentLines(order);
  if (!lines.length) return null;
  return (
    <View testID="receipt-not-sent" dataSet={{ print: 'hide' }}>
      {lines.map((line, index) => (
        <Text key={index} testID={`receipt-not-sent-${index}`} className="text-sm text-muted-foreground">{line}</Text>
      ))}
    </View>
  );
}
