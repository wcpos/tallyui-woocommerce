import { useRef } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Loader, OrderEditForm, Text } from '@tallyui/components';
import type { StoreOrder, SyncContext } from '@tallyui/core';
import { orderEditLock, useOrderEdit, type OrderEditFormRows, type UseOrderEditOptions } from '@tallyui/pos';
import { useIsOnline } from '../lib/online/online-status';
import { useOutbox } from '../lib/sale/outbox-context';

export function OrderEditTab({ connector, context, order, storageDegraded }: {
  connector: UseOrderEditOptions['connector']; context: SyncContext; order: StoreOrder; storageDegraded: boolean;
}) {
  const outbox = useOutbox();
  const options = {
    connector, context, orderId: order.id, order,
    lock: {
      online: useIsOnline(), storageDegraded, rows: outbox.enabled ? outbox.recent : [],
      // This app cannot reopen a store order yet (PARITY 154), so no sale here can hold one.
      heldHere: false,
    },
  };
  const { edit, refresh } = useOrderEdit(options);
  // A failed save reads the order again. When that read fails too, the last form stays: it holds the typed note.
  const lastForm = useRef<OrderEditFormRows | undefined>(undefined);
  const form = edit.kind === 'open' ? edit.form : edit.kind === 'read_failed' ? lastForm.current : undefined;
  lastForm.current = form;

  if (form) return (
    <ScrollView className="flex-1" keyboardShouldPersistTaps="handled">
      {/* The other edit rows are not built yet. A kept form's own lock is old, so the lock is worked out here. */}
      <OrderEditForm note={form.note} locked={orderEditLock({ ...options.lock, storeOrderId: order.id }) ?? undefined} />
    </ScrollView>
  );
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
