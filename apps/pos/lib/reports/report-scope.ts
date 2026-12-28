// The reports screen's two scopes (reports-screen.tsx): the sales period and the closures list.
import { clampClosureScope, comparisonRange, daysOf, presetRange, selectClosureRows, type Closure, type DatePreset, type DayRange, type RegisterSession } from '@tallyui/pos';
import { libraryZone, zoneParts } from '../time/store-zone';
import { isMultiDay, rangeBounds, type Compare } from './sales-room';

/** The Sales room's period: the preset's range from the day the screen opened, the comparison range (yesterday or the
 *  same weekday last week for one day; the period before for several days), and the comparison's name. */
export function salesPeriod(period: DatePreset | DayRange, compare: Compare, opened: Date, locale: string, zone?: string): {
  range: DayRange; multiDay: boolean; comparison: DayRange; bounds: ReturnType<typeof rangeBounds>;
  since: string; weekday: string; comparisonName: string; chartName: string;
} {
  const preset = typeof period === 'string' ? period : undefined;
  try { if (zone !== undefined) new Intl.DateTimeFormat('en-US', { timeZone: zone }); }
  catch (error) { if (!(error instanceof RangeError)) throw error; zone = undefined; }
  const range = typeof period === 'string' ? presetRange(period, opened, zone ?? 'device') : period;
  const multiDay = isMultiDay(range, preset);
  const comparison = comparisonRange(range, !multiDay && compare === 'lastweek' ? 'week' : 'previous', preset);
  const bounds = rangeBounds(range, zone);
  const since = rangeBounds(comparison, zone).startIso;
  const weekday = new Date(range.from).toLocaleDateString(locale, { weekday: 'long', timeZone: 'UTC' });
  const month = preset ? preset.endsWith('Month') : daysOf(range).length > 7;
  const day = compare === 'yesterday' ? 'yesterday' : `last ${weekday}`;
  // v2 hero/index.tsx:476-481 names the period before "the week/month before"; v2 chart.tsx:150-158 calls it last week/month.
  const comparisonName = multiDay ? (month ? 'the month before' : 'the week before') : day;
  const chartName = multiDay ? (month ? 'last month' : 'last week') : day;
  return { range, multiDay, comparison, bounds, since, weekday, comparisonName, chartName };
}

/** A live period's buckets after now are the future. Returns live = the period ends today, and nowKey = now's minute
 *  of the day, or today's index in the period's days; with no live period, nowKey = +Infinity. */
export function periodNow(range: DayRange, multiDay: boolean, now: Date, zone?: string): { live: boolean; nowKey: number } {
  const { key, hour, minute } = zoneParts(now, zone);
  const live = range.to === key;
  const nowKey = !live ? Number.POSITIVE_INFINITY
    : multiDay ? daysOf(range).indexOf(key) : hour * 60 + minute;
  return { live, nowKey };
}

/** The Closures room's rows (every register this till was at: the closures were all made on this device), and the open register session that counts beside them. */
export function closuresScope(rows: Closure[], scope: {
  range: DayRange; storeKey: string; cashier: string | null; today: string; active: RegisterSession | null; zone?: string;
}): { closures: Closure[]; openSession: RegisterSession | null } {
  const { range: closuresRange, storeKey, cashier: closuresCashier, today, active, zone } = scope;
  // `selectClosureRows` matches `cashier` against a closure's `closed_by`, the user id as a string; All passes none.
  const closures = selectClosureRows(rows, clampClosureScope({
    from: closuresRange.from, to: closuresRange.to, registerId: '', storeKey,
    cashier: closuresCashier ?? undefined,
  }, today), libraryZone(zone));
  // v2 closures/index.tsx: an open session has no closer yet, so its opener stands in for the cashier;
  // v2 closure-list.tsx `inPeriod`: it counts only when the period spans today.
  const openSession = active && (closuresCashier === null || active.opened_by === closuresCashier)
    && closuresRange.from <= today && today <= closuresRange.to ? active : null;
  return { closures, openSession };
}
