import { useEffect, useState } from 'react';
import type { RxCollection } from 'rxdb';
import type { PosOrder } from '@tallyui/pos';
import { formatStoreMoney, plainMoney, type StoreMoney } from '../money/store-money';
import { dayRange } from '../reports/today-sales';

export interface SalesTotal { count: number; totalMinor: number }

export function tillSinceTime(signedInAtMs: number): string {
  const date = new Date(signedInAtMs);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function tillAgeLabel(fromMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - fromMs) / 60000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} m` : `${minutes} m`;
}

/** This cashier's orders in [startIso, endIso) and in `currency`; orders the store refused are not sales. */
export function cashierSalesTotal(
  orders: readonly PosOrder[],
  { cashierRef, currency, startIso, endIso }: { cashierRef: string; currency: string; startIso: string; endIso: string },
): SalesTotal {
  const sales = orders.filter(order => order.cashierRef === cashierRef && order.currency === currency
    && order.syncStatus !== 'rejected' && startIso <= order.createdAt && order.createdAt < endIso);
  return { count: sales.length, totalMinor: sales.reduce((sum, order) => sum + order.totalMinor, 0) };
}

/** Live total of this cashier's sales today (device-local day, fixed when the hook mounts).
 * Called at the sheet's top level so sales are counted while closed (v2 user-sheet.tsx:496). */
export function useCashierSalesToday(orders: RxCollection<PosOrder> | null | undefined, cashierRef: string, currency: string): SalesTotal {
  const [range] = useState(() => dayRange(new Date()));
  const [total, setTotal] = useState<SalesTotal>({ count: 0, totalMinor: 0 });
  useEffect(() => {
    if (!orders) return;
    const subscription = orders.find({ selector: { createdAt: { $gte: range.startIso, $lt: range.endIso } } }).$
      .subscribe(docs => setTotal(cashierSalesTotal(docs.map(doc => doc.toMutableJSON()), { cashierRef, currency, ...range })));
    return () => subscription.unsubscribe();
  }, [orders, cashierRef, currency, range]);
  return orders ? total : { count: 0, totalMinor: 0 };
}

/** Minor units as store money (in the store's format when given and in its currency); falls back to the plain major-unit amount when formatMoney cannot format. */
export function sheetMoney(minor: number, currency: string, locale?: string, store?: StoreMoney): string {
  return formatStoreMoney({ amount: minor, currency }, store, (locale ?? 'en-US').replaceAll('_', '-')) ?? plainMoney({ amount: minor, currency });
}

/** The "In the drawer" value, or undefined when the sheet shows no drawer. */
export function drawerFigureText(
  register: {
    enabled: boolean;
    session: { status: string } | null;
    expected: Record<string, number>;
    lastClosure?: { number: number } | null;
  } | null,
  money: (minor: number) => string,
): string | undefined {
  if (!register?.enabled) return undefined;
  if (register.session?.status === 'open' || register.session?.status === 'counting') {
    return money(register.expected.cash ?? 0);
  }
  if (register.lastClosure) return `Register closed · last closure ${register.lastClosure.number}`;
  return undefined;
}

/** A `_gmt` time as device-local `HH:mm`; a stamp without a zone is UTC (WooCommerce's `_gmt` form). */
function localHourMinute(gmt: string): string {
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(gmt) ? gmt : `${gmt}Z`);
  return tillSinceTime(date.getTime());
}

/**
 * v2's DrawerDoor verbs (user-sheet.tsx; en/core.json `register.drawer_verbs`, `drawer_closed_verbs`,
 * `drawer_counting_back`) and its `register.opened_at_by` line, shown only while a session is open.
 */
export function drawerVerbs(
  register: {
    session: { status: string; opened_at_gmt: string; opened_by?: string | null; counting_started_at_gmt?: string | null } | null;
  } | null,
  nameOf?: (id: string) => string | undefined,
): { verbs: string; opener?: string; openerName?: string } {
  const session = register?.session;
  if (session?.status === 'counting') {
    const since = session.counting_started_at_gmt ? localHourMinute(session.counting_started_at_gmt) : '—';
    return { verbs: `Counting since ${since} · back to the count` };
  }
  if (session?.status === 'open') {
    const name = session.opened_by ? nameOf?.(session.opened_by) : undefined;
    const opened = `opened ${localHourMinute(session.opened_at_gmt)}`;
    // openerName feeds the opener's initials avatar (v2 user-sheet.tsx:154-158), set only when the opener has a name.
    // v2's line stops at "by" (en/core.json:241 `register.opened_at_by`): the avatar beside it names the opener.
    return name ? { verbs: 'Pay in · Pay out · Close register', opener: `${opened} by`, openerName: name }
      : { verbs: 'Pay in · Pay out · Close register', opener: opened };
  }
  return { verbs: 'Last closure · Open register' };
}
