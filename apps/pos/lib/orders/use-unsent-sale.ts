import { useEffect, useState } from 'react';
import { isRequeueableOrder, watchFresh } from '@tallyui/pos';
import { useOutbox } from '../sale/outbox-context';
import { totalsApart, type TotalsApart } from './use-refused-orders';

type SaleState = 'unsent' | 'refused' | TotalsApart | 'absent' | 'unknown' | null;

export function useUnsentSale(saleId: string | undefined): SaleState {
  const outbox = useOutbox();
  const orders = outbox.enabled ? outbox.orders : null;
  const [answer, setAnswer] = useState<{ orders: typeof orders; saleId: string; state: SaleState } | null>(null);

  useEffect(() => {
    setAnswer(null);
    if (!orders || !saleId) return;
    const subscription = watchFresh(orders, { selector: { id: saleId } }).subscribe({
      next: ([row]) => {
        const state = !row ? 'absent' : row.syncStatus === 'pending' ? 'unsent'
          : row.syncStatus === 'rejected' && isRequeueableOrder(row) ? totalsApart(row) ?? 'refused' : null;
        setAnswer({ orders, saleId, state });
      },
      error: () => setAnswer(null),
    });
    return () => subscription.unsubscribe();
  }, [orders, saleId]);

  if (!outbox.enabled || !saleId) return 'absent';
  if (!orders || answer?.orders !== orders || answer.saleId !== saleId) return 'unknown';
  return answer.state;
}
