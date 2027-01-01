import { daysOf, orderFiltersQuery, type DatePreset, type DayRange, type PosOrder } from '@tallyui/pos';
import { zoneParts } from '../time/store-zone';
import type { PeriodRefunds } from './period-refunds';
import { roomOrdersFromLocal, type RoomOrder } from './room-orders';

/** A device-local store day (`yyyy-MM-dd`) at midnight, `plus` days on. */
const localDay = (day: string, plus = 0) => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date + plus);
};
export const storeDay = (at: Date, zone?: string) => zoneParts(at, zone).key;
export function inStoreRange(at: Date, range: DayRange, zone?: string): boolean {
  if (Number.isNaN(at.getTime())) return false;
  const day = storeDay(at, zone);
  return range.from <= day && day <= range.to;
}
/** A range's instants: its first day's midnight up to the midnight after its last day. */
export const rangeBounds = (range: DayRange, zone?: string) => {
  if (zone) try {
    const { after, before } = orderFiltersQuery({ dateRange: range }, zone).dateRange!;
    return { startIso: after!, endIso: before! };
  } catch (error) { if (!(error instanceof RangeError)) throw error; }
  return { startIso: localDay(range.from).toISOString(), endIso: localDay(range.to, 1).toISOString() };
};
/** A week or month preset (v2 context `period` other than `day`), or any range longer than a day. */
export const isMultiDay = (range: DayRange, preset?: DatePreset) =>
  preset ? preset !== 'today' && preset !== 'yesterday' : range.from !== range.to;

/** The day a live day is compared with: yesterday, or the same weekday a week before (v2 reports/context.tsx `cmp`). */
export type Compare = 'yesterday' | 'lastweek';
export type MethodTile = { method: string; label: string; count: number; totalMinor: number };
export type TaxRateRow = { ratePpm: number; code?: string; label: string; netMinor: number | null; taxMinor: number; grossMinor: number | null };
/** One tax's identity in a period: two taxes can share a percentage, so the store's rate code tells them apart. */
export const taxRowKey = ({ ratePpm, code }: Pick<TaxRateRow, 'ratePpm' | 'code'>) => code ? `${ratePpm}-${code}` : String(ratePpm);
export type CashierFigure = { cashierRef: string; count: number; totalMinor: number };
export type Period = {
  count: number; totalMinor: number; taxMinor: number; averageMinor: number;
  /** Units sold: the sum of line quantities. */
  items: number;
  /** The median order total; an even count averages the middle two (v2 aggregate.ts ordersSummary). 0 with no orders. */
  medianMinor: number;
  /** The largest order total; null with no orders. */
  largestMinor: number | null;
  /** The sum of the orders' discountMinor. */
  discountMinor: number;
  refundedMinor: number; refundedOrders: number;
  refundsUnknown?: string; refundsNotCounted?: number; refundedOutside?: number; refundsByDay?: true;
  /** Orders with a refund that are not counted sales (cancelled, on hold; `refunded` too unless refunds have their own day): their full totals, not the part given back. */
  uncountedRefundedTotalMinor: number; uncountedRefundedOrders: number;
  pending: number; rejected: number; splitCount: number;
  /** The cash payments of the refused orders `rejected` counts (unreplaced only): money the drawer still holds. */
  rejectedCashMinor: number;
  byMethod: MethodTile[]; taxRates: TaxRateRow[];
  /** Sorted by totalMinor, largest first; an order with no cashierRef counts under ''. */
  byCashier: CashierFigure[];
};
export type HourBucket = {
  /** The hour of day of `minute`; on a multi-day period, the day's index in the period. */
  hour: number;
  /** The bucket's start in minutes after the store day's midnight; 0 on a multi-day period. */
  minute: number;
  /** A multi-day period's store day; absent on an hourly bucket. */
  day?: string;
  today: { count: number; totalMinor: number };
  yesterday: { count: number; totalMinor: number };
};
export type SalesRoom = {
  today: Period;
  /** The comparison day (yesterday, or the same weekday last week); the names keep the default's. */
  yesterday: Period;
  yesterdaySoFar: { count: number; totalMinor: number; averageMinor: number; items: number };
  delta: { totalMinor: number; percentTenths: number | null; count: number; averageMinor: number; items: number };
  hours: HourBucket[];
};

/** v2 reports/chart/utils.ts NICE_MINUTE_INTERVALS: a single day's bar sizes in minutes, for at most 12 bars. */
const NICE_STEPS = [30, 60, 90, 120, 180, 240, 300, 360];
const emptyBucket = (hour: number, minute: number): HourBucket =>
  ({ hour, minute, today: { count: 0, totalMinor: 0 }, yesterday: { count: 0, totalMinor: 0 } });

export type SalesRoomOptions = { now: Date; currency: string; range: DayRange; preset?: DatePreset; comparison: DayRange; zone?: string; refunds?: PeriodRefunds };

export function salesRoom(orders: readonly PosOrder[], options: {
  now: Date; currency: string; range: DayRange; preset?: DatePreset; comparison: DayRange;
  zone?: string;
  replaced?: ReadonlySet<string>;
}): SalesRoom {
  return salesRoomOf(roomOrdersFromLocal(orders, options.replaced), options);
}

/**
 * The period's figures (`today`, the names kept from the one-day room) against its comparison range.
 * A range that ends today is live: the comparison's last day counts only up to now's time of day.
 */
export function salesRoomOf(orders: readonly RoomOrder[], options: SalesRoomOptions): SalesRoom {
  const { now, currency, range, preset, comparison, refunds } = options;
  const orderDay = !refunds || refunds.state === 'order-day';
  const clock = zoneParts(now, options.zone);
  const cutoff = ((clock.hour * 60 + clock.minute) * 60 + now.getSeconds()) * 1000 + now.getMilliseconds();
  const days = isMultiDay(range, preset) ? [daysOf(range), daysOf(comparison)] : null;
  const yesterdaySoFar = { count: 0, totalMinor: 0, averageMinor: 0, items: 0 };
  const buckets = new Map<number, HourBucket>();
  // A single day's sales as minutes of their own day, both days on one clock.
  const sold: { minute: number; index: number; totalMinor: number }[] = [];
  const [today, yesterday] = [range, comparison].map((span, index): Period => {
    const period: Period = {
      count: 0, totalMinor: 0, taxMinor: 0, averageMinor: 0, items: 0,
      medianMinor: 0, largestMinor: null, discountMinor: 0,
      refundedMinor: 0, refundedOrders: 0, uncountedRefundedTotalMinor: 0, uncountedRefundedOrders: 0,
      pending: 0, rejected: 0, rejectedCashMinor: 0, splitCount: 0, byMethod: [], taxRates: [],
      byCashier: [],
    };
    const unmatched = new Set<string>();
    if (index === 0 && refunds?.state === 'unknown') period.refundsUnknown = refunds.line;
    if (index === 0 && refunds?.state === 'day') {
      period.refundsByDay = true;
      period.refundsNotCounted = refunds.notCounted;
      for (const row of refunds.rows) {
        period.refundedMinor += row.amountMinor;
        unmatched.add(row.orderId);
      }
      period.refundedOrders = unmatched.size;
    }
    const totals: number[] = [];
    for (const order of orders) {
      if (order.currency !== currency || !inStoreRange(order.at, span, options.zone)) continue;
      // An order the store refused is not a sale (sheet-figures.ts); only an unreplaced one is "not accepted".
      if (order.state === 'rejected') {
        period.rejected++;
        for (const payment of order.payments) if (payment.cash) period.rejectedCashMinor += payment.amountMinor;
        continue;
      }
      if (orderDay) {
        period.refundedMinor += order.refundedMinor;
        if (order.refundedMinor > 0) period.refundedOrders++;
      }
      const refunded = orderDay ? order.refundedMinor > 0 : order.storeId !== undefined && unmatched.delete(order.storeId);
      const counted = order.counted || (refunds?.state === 'day' && order.refundedStatus);
      if (!counted && refunded) {
        period.uncountedRefundedTotalMinor += order.totalMinor;
        period.uncountedRefundedOrders++;
      }
      if (!counted) continue;
      const items = order.items;
      period.count++;
      period.totalMinor += order.totalMinor;
      totals.push(order.totalMinor);
      period.discountMinor += order.discountMinor;
      period.items += items;
      period.taxMinor += order.taxMinor;
      if (order.state === 'pending') period.pending++;
      // The Unpaid leg is what the order still owes, not a tender.
      if (order.payments.filter(payment => payment.method !== 'unpaid').length > 1) period.splitCount++;
      const cashierRef = order.cashierRef ?? '';
      let cashier = period.byCashier.find(row => row.cashierRef === cashierRef);
      if (!cashier) {
        cashier = { cashierRef, count: 0, totalMinor: 0 };
        period.byCashier.push(cashier);
      }
      cashier.count++;
      cashier.totalMinor += order.totalMinor;
      const methods = new Set<string>();
      for (const payment of order.payments) {
        let tile = period.byMethod.find(row => row.method === payment.method);
        if (!tile) {
          tile = { method: payment.method, label: payment.label, count: 0, totalMinor: 0 };
          period.byMethod.push(tile);
        }
        if (!methods.has(payment.method)) tile.count++;
        methods.add(payment.method);
        tile.totalMinor += payment.amountMinor;
      }
      for (const { ratePpm, code, label, netMinor, taxMinor } of order.taxRates) {
        let row = period.taxRates.find(row => taxRowKey(row) === taxRowKey({ ratePpm, code }));
        if (!row) {
          row = { ratePpm, code, label, netMinor: 0, taxMinor: 0, grossMinor: 0 };
          period.taxRates.push(row);
        }
        if (row.label === `Tax ${ratePpm / 1e4}%`) row.label = label;
        row.netMinor = row.netMinor === null || netMinor === null ? null : row.netMinor + netMinor;
        row.taxMinor += taxMinor;
        row.grossMinor = row.netMinor === null ? null : row.netMinor + row.taxMinor;
      }
      const sale = zoneParts(order.at, options.zone);
      const minute = sale.hour * 60 + sale.minute;
      const time = (minute * 60 + order.at.getSeconds()) * 1000 + order.at.getMilliseconds();
      if (index === 1 && (range.to !== clock.key || sale.key !== comparison.to || time < cutoff)) {
        yesterdaySoFar.count++;
        yesterdaySoFar.totalMinor += order.totalMinor;
        yesterdaySoFar.items += items;
      }
      if (!days) {
        sold.push({ minute, index, totalMinor: order.totalMinor });
        continue;
      }
      // A multi-day period buckets by the day's place in its range, so the comparison's days line up with the period's.
      const hour = days[index].indexOf(sale.key);
      if (hour >= days[0].length) continue;
      let bucket = buckets.get(hour);
      if (!bucket) {
        bucket = emptyBucket(hour, 0);
        buckets.set(hour, bucket);
      }
      const hourly = index === 0 ? bucket.today : bucket.yesterday;
      hourly.count++;
      hourly.totalMinor += order.totalMinor;
    }
    if (period.refundsByDay) period.refundedOutside = unmatched.size;
    period.averageMinor = period.count === 0 ? 0 : Math.round(period.totalMinor / period.count);
    totals.sort((a, b) => a - b);
    const middle = Math.floor(totals.length / 2);
    period.medianMinor = totals.length === 0 ? 0
      : totals.length % 2 ? totals[middle] : Math.round((totals[middle - 1] + totals[middle]) / 2);
    period.largestMinor = totals.length === 0 ? null : totals[totals.length - 1];
    period.taxRates.sort((a, b) => a.ratePpm - b.ratePpm || (a.code ?? '').localeCompare(b.code ?? ''));
    // Taxes that read the same take their code; the labels are compared before any code is added.
    const alike = period.taxRates.filter(row => row.code && period.taxRates.some(other =>
      other !== row && other.ratePpm === row.ratePpm && other.label === row.label));
    for (const row of alike) row.label = `${row.label} (${row.code})`;
    period.byCashier.sort((a, b) => b.totalMinor - a.totalMinor);
    return period;
  });
  yesterdaySoFar.averageMinor = yesterdaySoFar.count === 0 ? 0 : Math.round(yesterdaySoFar.totalMinor / yesterdaySoFar.count);
  const totalMinor = today.totalMinor - yesterdaySoFar.totalMinor;
  const hours: HourBucket[] = [];
  if (days) {
    // One column per day of the period, the days to come empty; v2 aggregateData draws every day, sales or none.
    days[0].forEach((day, hour) => hours.push({ ...buckets.get(hour) ?? emptyBucket(hour, 0), day }));
  } else {
    // v2 getEffectiveDailyRange: the first sale's hour to the end of the last sale's, both days counted; no sale, the whole day.
    const minutes = sold.map(sale => sale.minute);
    const from = minutes.length ? Math.floor(Math.min(...minutes) / 60) * 60 : 0;
    const to = minutes.length ? Math.floor(Math.max(...minutes) / 60) * 60 + 60 : 24 * 60;
    // getNiceMinuteInterval: the smallest nice step that keeps the span to 12 bars.
    const step = NICE_STEPS.find(nice => nice >= (to - from) / 12) ?? NICE_STEPS[NICE_STEPS.length - 1];
    // generateAllDates: whole steps from midnight, the first at or before the span's start.
    for (let minute = Math.floor(from / step) * step; minute < to; minute += step) hours.push(emptyBucket(Math.floor(minute / 60), minute));
    for (const sale of sold) {
      const bucket = hours[Math.floor((sale.minute - hours[0].minute) / step)];
      const side = sale.index === 0 ? bucket.today : bucket.yesterday;
      side.count++;
      side.totalMinor += sale.totalMinor;
    }
  }
  return {
    today, yesterday, yesterdaySoFar,
    delta: {
      totalMinor,
      percentTenths: yesterdaySoFar.totalMinor === 0 ? null : Math.round(totalMinor * 1000 / yesterdaySoFar.totalMinor),
      count: today.count - yesterdaySoFar.count,
      averageMinor: today.averageMinor - yesterdaySoFar.averageMinor,
      items: today.items - yesterdaySoFar.items,
    },
    hours,
  };
}
