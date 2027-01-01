import { useEffect, useState } from 'react';
import { watchFresh, type PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { plainMoney, useFormatStoreMoney } from '../money/store-money';
import type { LogRecord } from './log-store';

type Orders = RxCollection<PosOrder> | null | undefined;

const orderIdOf = ({ syncRecord }: LogRecord) => syncRecord?.collection === 'pos_orders' ? syncRecord.recordId : undefined;

/**
 * v2 use-record-label.ts: the name of the order a log row was written for, kept current while the screen is open. The
 * outbox writes the order's own id, so a name is only ever the name of the order with exactly that id.
 */
export function useRecordNames(orders: Orders, rows: LogRecord[]): (row: LogRecord) => string | undefined {
  const format = useFormatStoreMoney();
  const ids = [...new Set(rows.map(orderIdOf).filter(id => id !== undefined))];
  // The ids being watched change only when one joins or none is left, so other log rows do not read the orders again.
  const [watched, setWatched] = useState<{ orders: Orders; ids: string[] }>({ orders, ids });
  if (watched.orders !== orders || ids.some(id => !watched.ids.includes(id)) || (!ids.length && watched.ids.length)) {
    setWatched({ orders, ids });
  }
  // An id that was read and is not in the store is kept as undefined.
  const [answer, setAnswer] = useState<{ orders: Orders; found: Map<string, PosOrder | undefined> } | null>(null);
  useEffect(() => {
    const { orders, ids } = watched;
    if (!orders || !ids.length) return;
    const subscription = watchFresh(orders, { selector: { id: { $in: ids } } }).subscribe({
      next: read => {
        const byId = new Map(read.map(order => [order.id, order]));
        setAnswer({ orders, found: new Map(ids.map(id => [id, byId.get(id)])) });
      },
      error: () => setAnswer(null),
    });
    return () => subscription.unsubscribe();
  }, [watched]);

  return row => {
    const id = orderIdOf(row);
    if (id === undefined) return undefined;
    if (!orders || answer?.orders !== orders || !answer.found.has(id)) return 'Order';
    const order = answer.found.get(id);
    if (!order) return 'Order (not on this device)';
    const money = { amount: order.totalMinor, currency: order.currency };
    const number = order.serverRefs?.displayId ?? order.serverRefs?.orderId;
    // v2 record-handle.ts: an order without a number reads as its customer and total.
    const handle = number ? `#${number}` : order.customer?.name?.trim();
    return `Order: ${[handle, format(money) ?? plainMoney(money)].filter(Boolean).join(' · ')}`;
  };
}
