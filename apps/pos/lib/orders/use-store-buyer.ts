import { useEffect, useState } from 'react';
import type { PosOrder } from '@tallyui/pos';
import type { RxCollection } from 'rxdb';
import { useIsOnline } from '../online/online-status';
import type { OrderHistorySource } from './order-history';
import { refreshBuyer } from './store-buyer';

// Let the cashier reprint before the request times out, but keep listening for its answer.
const CHECK_LIMIT_MS = 5_000;
const UNREAD = 'This till could not check this order in WooCommerce. The receipt names the customer this till last knew.';
const GONE = 'This order is no longer in WooCommerce. It may be in the trash. The receipt names the customer this till last knew.';
const NO_ACCOUNT = "This till could not read this customer's account in WooCommerce. The receipt names the customer this till last knew.";

type Opening = { posOrder?: PosOrder };
type Buyer = { checking?: boolean; customer?: PosOrder['customer']; note?: string };

export function useStoreBuyer(opened: Opening | null, orders: RxCollection<PosOrder> | null, read: OrderHistorySource['buyer'],
  account: OrderHistorySource['account']): Buyer {
  const online = useIsOnline();
  const [answer, setAnswer] = useState<{ opened: Opening; buyer: Buyer } | null>(null);
  const sale = opened?.posOrder;
  const eligible = sale?.syncStatus === 'applied' && sale.serverRefs?.orderId && read;
  useEffect(() => {
    if (!opened || !eligible) {
      setAnswer(opened ? { opened, buyer: {} } : null);
      return;
    }
    if (!online) return;
    let active = true;
    const show = (buyer: Buyer) => {
      clearTimeout(timer);
      if (active) setAnswer({ opened, buyer });
    };
    const timer = setTimeout(() => show({ note: UNREAD }), CHECK_LIMIT_MS);
    void refreshBuyer(orders, sale, read, account).then(
      result => show(result === 'gone' ? { note: GONE }
        : { customer: result.customer, ...(result.accountUnread ? { note: NO_ACCOUNT } : {}) }),
      () => show({ note: UNREAD }),
    );
    return () => { active = false; clearTimeout(timer); };
  }, [opened]); // Start at most one read per opening, including a reprint of the same sale.

  useEffect(() => {
    if (opened && !online) {
      setAnswer(current => current?.opened === opened ? current : { opened, buyer: { note: UNREAD } });
    }
  }, [opened, online]);

  if (answer?.opened === opened) return answer.buyer;
  return !eligible ? {} : online ? { checking: true } : { note: UNREAD };
}
