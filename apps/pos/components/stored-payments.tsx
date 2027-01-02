import { useEffect, useState, type ReactNode } from 'react';
import type { RxCollection } from 'rxdb';
import { SalePayments, type SalePaymentsProps } from '@tallyui/components';
import type { StoreOrder } from '@tallyui/core';
import { watchFresh, type PosOrder } from '@tallyui/pos';
import { StoreMoneyFor } from '../lib/money/store-money-for';
import { useIsOnline } from '../lib/online/online-status';
import { tillSession, useRegister } from '../lib/register/register-context';
import { useOutbox } from '../lib/sale/outbox-context';

/** Whether the store's payments are the sale's, one for one: a row the till cannot name, or names with another amount, is not its to change. */
function samePayments(order: StoreOrder, sale: PosOrder): boolean {
  if (order.payments.length !== sale.payments.length) return false;
  // Each change of method gives the payment a new id at the store; the list on screen may still have an earlier one.
  const left = sale.payments.map(({ id, amountMinor, correctedFrom = [] }) =>
    ({ amountMinor, ids: [id, ...correctedFrom.map(change => change.storePaymentId)].map(known => known.toLowerCase()) }));
  return order.payments.every(({ id, amountMinor }) => {
    const at = id ? left.findIndex(payment => payment.ids.includes(id.toLowerCase())) : -1;
    return at >= 0 && left.splice(at, 1)[0].amountMinor === amountMinor;
  });
}

/** The payments of a store order this till sold, where their method can be changed; `children` for every other order. */
export function StoredPayments({ order, orders, children, canChange, paymentMethods, cashier, onChanged }: {
  order: StoreOrder;
  orders: RxCollection<PosOrder> | null;
  /** The rows to show when nothing can be changed here. */
  children: ReactNode;
  /** The cashier may change a payment's method, and this device can store it. */
  canChange: boolean;
  paymentMethods: SalePaymentsProps['paymentMethods'];
  cashier?: SalePaymentsProps['cashier'];
  /** The store confirmed a change, so its order is no longer the one on screen. */
  onChanged?(): void;
}) {
  const outbox = useOutbox();
  const online = useIsOnline();
  const till = tillSession(useRegister());
  const saleId = order.clientOrderId;
  // The sale itself, and the sales that took its place.
  const [rows, setRows] = useState<PosOrder[]>([]);
  useEffect(() => {
    setRows([]);
    if (!orders || !saleId) return;
    const subscription = watchFresh(orders, { selector: { $or: [{ id: saleId }, { saleId }] } })
      .subscribe({ next: setRows, error: () => setRows([]) });
    return () => subscription.unsubscribe();
  }, [orders, saleId]);

  // A copied order carries the first one's client id, but it is not the order this sale became.
  const sale = rows.find(row => row.id === saleId && row.serverRefs?.orderId === order.id);
  const offered = canChange && outbox.enabled && outbox.tenderCorrectionReady;
  if (!outbox.enabled || !sale || !(sale.payments.some(payment => payment.correction) || (offered && samePayments(order, sale)))) return <>{children}</>;
  const told = <Input, Answer extends { kind: string }>(ask: (input: Input) => Promise<Answer>) => async (input: Input) => {
    const answer = await ask(input);
    if (answer.kind === 'done') onChanged?.();
    return answer;
  };
  return (
    <StoreMoneyFor currency={order.currency}>
      <SalePayments order={sale} paymentMethods={paymentMethods} offered={offered} online={online} till={till}
        refunded={order.refunds.reduce((sum, refund) => sum + refund.amountMinor, 0) > 0} replaced={rows.some(row => row.id !== saleId)}
        cashier={cashier} onChange={told(outbox.correctTender)} onCheck={told(outbox.checkTenderCorrection)} />
    </StoreMoneyFor>
  );
}
