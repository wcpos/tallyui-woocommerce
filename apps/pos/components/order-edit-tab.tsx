import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Loader, OrderEditForm, Text } from '@tallyui/components';
import type { StoreOrder, SyncContext } from '@tallyui/core';
import { useOrderEdit, type OrderEditRowProps, type UseOrderEditOptions } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { useIsOnline } from '../lib/online/online-status';
import { totalsApartReason } from '../lib/orders/use-refused-orders';
import { useUnsentSale } from '../lib/orders/use-unsent-sale';
import { useOutbox } from '../lib/sale/outbox-context';
import { toast } from '../lib/toast/toast';

// The store recalculates these on address changes (WooCommerce is_editable plus the plugin's pos-partial).
// This till never makes a pos-open order.
const UNPAID_STATUSES = ['pending', 'on-hold', 'pos-partial'];

export function OrderEditTab({ connector, context, order, storageDegraded, canEditOrderStatus, onOrder, onSaving }: {
  connector: UseOrderEditOptions['connector']; context: SyncContext; order: StoreOrder; storageDegraded: boolean; canEditOrderStatus: boolean; onOrder(order: StoreOrder): void; onSaving(saving: boolean): void;
}) {
  const outbox = useOutbox();
  const sale = useUnsentSale(order.clientOrderId);
  const fmt = useFormatStoreMoney();
  const saleReason = sale === null || (order.createdVia !== 'woocommerce-pos' && (sale === 'absent' || sale === 'unknown')) ? null
    : typeof sale === 'object' ? `${totalsApartReason(sale, fmt)} Send again is in Health, under Database.`
    : {
      unsent: 'This till has not finished sending this sale. Its status can be changed after that.',
      refused: 'The store refused this sale. Send it again from Health, Database first.',
      absent: "This till has no record of taking this sale. Its payment may still be waiting on another till or under another cashier, so check there first.",
      unknown: "This till can't check its own sales right now. Try again in a moment.",
    }[sale];
  const statusReason = canEditOrderStatus ? saleReason : "Your account can't change the status of an order.";
  const options = {
    connector, context, orderId: order.id, order,
    lock: {
      online: useIsOnline(), storageDegraded, rows: outbox.enabled ? outbox.recent : [],
      // This app cannot reopen a store order yet (PARITY 154), so no sale here can hold one.
      heldHere: false,
    },
  };
  const { edit, order: fresh, orderRead, refresh } = useOrderEdit(options);
  // The hook starts with the order it was given. Only one it read goes up, once, so it never undoes a later Sync.
  const given = useRef(order);
  useLayoutEffect(() => { if (fresh && fresh !== given.current) onOrder(fresh); }, [fresh]); // Before the paint that enables Receipt.
  // The hook also reads after a conflict and a save that failed, so a failed read alone does not say "Saved".
  const [saves, setSaves] = useState(0);
  useEffect(() => { if (saves && orderRead === 'failed') toast({ type: 'warning',
    title: 'Saved, but this order could not be read again. What you see may be out of date. Press Sync.' }); }, [saves]);
  const counted = <T, R>(row?: OrderEditRowProps<T> & R) => row?.onSave ? { ...row,
    onSave: async (change: { from: T; to: T }) => {
      onSaving(true);
      const answer = await row.onSave!(change).finally(() => onSaving(false));
      if (answer.kind === 'saved' || answer.kind === 'already') setSaves(count => count + 1);
      return answer;
    } } : row;

  if (edit.kind === 'open') {
    const { status, billingAddress, shippingAddress } = edit.form;
    const addressReason = status && !UNPAID_STATUSES.includes(status.value) ? null
      : sale === 'unsent' ? 'This till has not finished sending this sale. Its addresses can be changed after that.'
      : saleReason;
    return <ScrollView className="flex-1" keyboardShouldPersistTaps="handled">
      {/* The customer row is not built yet. */}
      <OrderEditForm note={edit.form.note}
        billingAddress={addressReason === null
          ? counted(billingAddress && { ...billingAddress, showEmail: true }) // Empty too: it can be added, and a kept one seen.
          : billingAddress && { ...billingAddress, onSave: undefined, reason: billingAddress.reason ?? addressReason }}
        status={statusReason === null ? counted(edit.form.status) : edit.form.status && {
          ...edit.form.status, onSave: undefined, options: [],
          reason: edit.form.status.reason ?? statusReason }}
        shippingAddress={addressReason === null ? counted(shippingAddress) : shippingAddress && {
          ...shippingAddress, onSave: undefined, reason: shippingAddress.reason ?? addressReason }}
        locked={edit.form.locked} />
    </ScrollView>;
  }
  switch (edit.kind) {
    case 'reading': return <Loader testID="order-edit-reading" />;
    case 'read_failed': return (
      <View className="gap-2 p-4">
        <Text testID="order-edit-read-failed">This order couldn't be read from the store. Check your connection and try again.</Text>
        <Button testID="order-edit-retry" onPress={refresh}><Text>Try again</Text></Button>
      </View>
    );
    case 'not_found': return <Text testID="order-edit-not-found" className="p-4">The store no longer has this order.</Text>;
    default: return null;
  }
}
