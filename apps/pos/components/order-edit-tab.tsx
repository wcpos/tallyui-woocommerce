import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Loader, OrderEditForm, Text, type OrderEditCustomer, type OrderEditRowName } from '@tallyui/components';
import type { Customer, StoreOrder, SyncContext } from '@tallyui/core';
import { useOrderEdit, type OrderEditFormRows, type OrderEditRowProps, type UseOrderEditOptions } from '@tallyui/pos';
import type { CustomerSource } from '../lib/customers/customer-source';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { useIsOnline } from '../lib/online/online-status';
import { totalsApartReason } from '../lib/orders/use-refused-orders';
import { useUnsentSale } from '../lib/orders/use-unsent-sale';
import { useOutbox } from '../lib/sale/outbox-context';
import { WOO_COUNTRY_OPTIONS_OR_NONE, wooStatesFor } from '../lib/settings/woo-region-options';
import { toast } from '../lib/toast/toast';
import { CustomerPicker } from './customer-picker';

// The store recalculates these on address changes (WooCommerce is_editable plus the plugin's pos-partial).
// pos-open is handled apart: this till never makes one, so an open order without a sale here is another till's and stays
// editable. Only a sale still waiting here locks it.
const UNPAID_STATUSES = ['pending', 'on-hold', 'pos-partial'];
const rowNames = {
  customer: 'customer', status: 'status', note: 'note', billingAddress: 'billing address', shippingAddress: 'shipping address',
};

function orderCustomer(customer: Customer | null): OrderEditCustomer {
  const billingAddress = { ...customer?.billing };
  for (const key of ['firstName', 'lastName', 'email'] as const) {
    const value = billingAddress[key] || customer?.[key];
    if (value) billingAddress[key] = value;
    else delete billingAddress[key];
  }
  return { id: customer?.id ?? null, label: customer?.name ?? 'Guest', billingAddress,
    shippingAddress: customer?.shipping ?? {}, taxIds: customer?.taxIds ?? [] };
}

const holds = (value?: object) => Object.values(value ?? {}).some(Boolean);
/** What a staged customer change writes and drops besides the customer. Only the parts useOrderEdit sends are named. */
function CustomerNotice({ picked, form: { customer, billingAddress: billing, shippingAddress: shipping }, unsaved }: {
  picked: OrderEditCustomer; form: OrderEditFormRows; unsaved: readonly OrderEditRowName[];
}) {
  if (picked.id === customer?.value.id) return null;
  const parts = [
    { row: 'billingAddress', name: 'billing address', sent: billing?.onSave, from: billing?.value, to: picked.billingAddress },
    // An order's shipping address has no email: useOrderEdit leaves the customer's out.
    { row: 'shippingAddress', name: 'shipping address', sent: shipping?.onSave, from: shipping?.value, to: { ...picked.shippingAddress, email: '' } },
    { row: 'taxIds', name: 'tax IDs', sent: customer?.taxIds, from: customer?.taxIds, to: picked.taxIds },
  ].filter(part => part.sent);
  const lines = Object.entries({
    "Also replaced with this customer's": parts.filter(part => holds(part.to)),
    'Also cleared': parts.filter(part => !holds(part.to) && holds(part.from)),
    'What you typed but did not save is lost': parts.filter(part => unsaved.some(name => name === part.row)),
  }).filter(([, named]) => named.length);
  return lines.length ? <View testID="order-edit-customer-notice" className="gap-1">
    {lines.map(([what, named]) => <Text key={what} className="text-sm text-muted-foreground">{`${what}: ${named.map(part => part.name).join(', ')}.`}</Text>)}
  </View> : null;
}

export function OrderEditTab({ connector, context, customers, order, storageDegraded, canEditOrderStatus, onOrder, onSaving, onUnsaved }: {
  onUnsaved(rows: readonly string[]): void;
  customers: CustomerSource | null;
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
  const [unsaved, setUnsaved] = useState<readonly OrderEditRowName[]>([]);
  const [saving, setSaving] = useState<OrderEditRowName | null>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; onUnsaved([]); };
  }, [onUnsaved]);
  useEffect(() => {
    onUnsaved(unsaved.filter(name => name !== saving).map(name => rowNames[name]));
  }, [unsaved, saving, onUnsaved]);
  const counted = <T, R>(name: OrderEditRowName, row?: OrderEditRowProps<T> & R) => row?.onSave ? { ...row,
    onSave: async (change: { from: T; to: T }) => {
      onSaving(true);
      setSaving(name);
      let saved = false;
      try {
        const answer = await row.onSave!(change);
        saved = answer.kind === 'saved' || answer.kind === 'already';
        if (saved && name !== 'note') setSaves(count => count + 1);
        return answer;
      } finally {
        onSaving(false);
        setSaving(null);
        if (!mounted.current && !saved) toast({ type: 'error', title: `Order #${order.reference}: the ${rowNames[name]} was not saved.`,
          description: 'Open the order again to check it.' });
      }
    } } : row;

  if (edit.kind === 'open') {
    const { status, billingAddress, shippingAddress, customer: row } = edit.form;
    const openWithSale = status?.value === 'pos-open' && sale !== null && sale !== 'absent' && sale !== 'unknown';
    const addressReason = status && !openWithSale && !UNPAID_STATUSES.includes(status.value) ? null
      : sale === 'unsent' ? 'This till has not finished sending this sale. Its addresses can be changed after that.'
      : saleReason;
    const customer = addressReason === null ? counted('customer', row) : row && {
      ...row, onSave: undefined, reason: row.reason ?? (sale === 'unsent'
        ? 'This till has not finished sending this sale. Its customer can be changed after that.'
        : addressReason) };
    return <ScrollView className="flex-1" keyboardShouldPersistTaps="handled">
      <OrderEditForm note={counted('note', edit.form.note)} onUnsavedChange={setUnsaved} countries={WOO_COUNTRY_OPTIONS_OR_NONE} statesFor={wooStatesFor}
        shippingFollowsBilling
        billingAddress={addressReason === null
          ? counted('billingAddress', billingAddress && { ...billingAddress, showEmail: true }) // Empty too: it can be added, and a kept one seen.
          : billingAddress && { ...billingAddress, onSave: undefined, reason: billingAddress.reason ?? addressReason }}
        customer={customer ? { ...customer, renderPicker: customers ? ({ selected, onSelect, disabled }) => (<>
          <CustomerPicker source={customers} face="select" label="Customer" testID="order-edit-customer-select" disabled={disabled}
            customer={selected.id === null ? null : { id: selected.id, name: selected.label }}
            onPick={picked => onSelect(orderCustomer(picked))} onChange={() => onSelect(orderCustomer(null))} />
          <CustomerNotice picked={selected} form={edit.form} unsaved={unsaved} />
        </>) : undefined } : undefined}
        status={statusReason === null ? counted('status', edit.form.status) : edit.form.status && {
          ...edit.form.status, onSave: undefined, options: [],
          reason: edit.form.status.reason ?? statusReason }}
        shippingAddress={addressReason === null ? counted('shippingAddress', shippingAddress) : shippingAddress && {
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
