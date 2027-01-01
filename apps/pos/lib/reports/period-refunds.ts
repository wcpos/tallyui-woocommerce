import { refundRowAmount, type StoreRefundsInRange } from '@tallyui/pos';

/** One refund given in the period. */
export type RefundRow = { id: string; orderId: string; at: Date; amountMinor: number; reference?: string; reason?: string };
export type PeriodRefunds =
  /** The store's plugin has no dated refunds: each refund counts on its order's day. */
  | { state: 'order-day' }
  /** Not known: `line` says why. */
  | { state: 'unknown'; line: string }
  | { state: 'day'; rows: RefundRow[]; notCounted: number };

export function periodRefunds(read: StoreRefundsInRange, leftOutIds: ReadonlySet<string>): PeriodRefunds {
  if (read.error !== null) return { state: 'unknown', line: "The store's refunds could not be read" };
  if (!read.complete) {
    if (!read.progress) return { state: 'unknown', line: 'Reading refunds' };
    const { downloaded, total } = read.progress;
    return { state: 'unknown', line: 'Reading refunds ' + downloaded + (total === null ? '' : ' of ' + total) };
  }
  if (read.refunds === undefined) return { state: 'order-day' };
  const rows: RefundRow[] = [];
  let notCounted = read.unreadable
    + read.orphans.filter(row => !leftOutIds.has(row.orderId)).length
    + read.unscoped.filter(row => !leftOutIds.has(row.orderId)).length;
  for (const refund of read.refunds) {
    const { id, orderId, at, orderReference, reason } = refund;
    if (leftOutIds.has(orderId)) continue;
    const amountMinor = refundRowAmount(refund);
    if (amountMinor === undefined) notCounted++;
    else if (amountMinor !== 0) rows.push({ id, orderId, at: new Date(at), amountMinor, reference: orderReference, reason });
  }
  return { state: 'day', rows, notCounted };
}
