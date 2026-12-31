import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { RxCollection } from 'rxdb';
import type { PosOrder } from '@tallyui/pos';
import { Text } from '@tallyui/components';

/** Live number of this session's sales the store has not answered yet: the ones the closure counts as unsynced. */
function useUnsyncedSales(orders: RxCollection<PosOrder> | null | undefined, sessionId: string | undefined): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!orders || !sessionId) return;
    const subscription = orders.find({ selector: { sessionId, syncStatus: 'pending' } }).$.subscribe(docs => setCount(docs.length));
    return () => subscription.unsubscribe();
  }, [orders, sessionId]);
  return orders && sessionId ? count : 0;
}

/** v2's two notices of the count (register-count.tsx:448-461). They inform only. @tallyui/components has no Notice. */
export function CountNotices({ orders, sessionId, openCarts }: { orders?: RxCollection<PosOrder> | null; sessionId?: string; openCarts: number }) {
  const unsynced = useUnsyncedSales(orders, sessionId);
  return <>
    {unsynced > 0 && <View testID="count-unsynced" className="rounded-lg border border-border bg-card px-3 py-2.5">
      <Text className="font-medium text-foreground">{unsynced === 1
        ? '1 record not yet on the server — the closure will carry it'
        : `${unsynced} records not yet on the server — the closure will carry them`}</Text>
    </View>}
    {openCarts > 0 && <View testID="count-open-carts" className="rounded-lg border border-warning/45 bg-warning/15 px-3 py-2.5">
      <Text className="font-medium text-foreground">{openCarts === 1
        ? '1 cart still open · it waits for its cashier'
        : `${openCarts} carts still open · they wait for their cashier`}</Text>
    </View>}
  </>;
}
