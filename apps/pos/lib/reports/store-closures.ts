// The store's closures in the Closures room: read through the connector, listed beside this till's own.
import type { StoreClosure, SyncContext } from '@tallyui/core';
import { formatClosureDate, settledOf, type Closure, type ClosureListRow } from '@tallyui/pos';
import { namedRegister, type RegisterFacts } from '../register/sale-register';

/** A closure of this till, or a store's in the same shape. `withheld`: the amounts are not known, so the maps are empty and never read as 0. */
export type ListedClosure = Closure & { withheld?: true; store?: StoreClosure };

/** `useClosureRows` takes a 401 for a missing right and stops. Here it is a token about to be renewed, so it fails as any read does and can be tried again. */
export function closuresContext(context: SyncContext): SyncContext {
  return { connectorId: context.connectorId, baseUrl: context.baseUrl,
    get headers() { return context.headers; },
    fetch: async (input, init) => {
      const response = await globalThis.fetch(input, init);
      if (response.status === 401) throw new Error('Store closures: the sign-in has expired');
      return response;
    } };
}

export function listedClosure({ closure, day }: ClosureListRow, facts: RegisterFacts | null): ListedClosure {
  const { openingFloat: float } = closure;
  // settledOf reads an absent variance as none, which would say Exact.
  const settled = closure.variance && !closure.currencyMismatch ? settledOf(closure) : null;
  return {
    id: closure.id, number: closure.number, session_id: closure.sessionId, register_id: closure.registerId, business_day: day,
    opened_at: closure.openedAt, closed_at: closure.closedAt, closed_by: closure.closedBy?.id ?? null, corrections_count: closure.correctionsCount,
    expected: settled?.expected ?? {}, counted: settled?.counted ?? {}, variance: settled?.variance ?? {}, ...(!settled && { withheld: true as const }),
    breakdowns: {
      closed_by_name: closure.closedBy?.name,
      register_name: (facts && namedRegister(facts, closure.registerId).name) ?? 'Another register',
      ...(float && { opening_float: { counted_minor: float.counted, expected_minor: float.expected } }),
    },
    // Not taken from the store: no screen shows these for a store row.
    till_expected: {}, period_sales_total_minor: 0, period_refunds_total_minor: 0, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0,
    unsynced_count: 0, unsynced_total_minor: 0, software_version: '', order_ids: [], movement_ids: [], print_count: 0,
    store: closure,
  };
}

/** `allOwn`: every closure of this device, also outside the period, so the store's copy of one is never listed beside it. */
export function mergeClosures(own: Closure[], storeRows: readonly ClosureListRow[], allOwn: readonly Closure[], facts: RegisterFacts | null, timezone: string, locale: string): ListedClosure[] {
  const held = new Set(allOwn.map(row => row.server_closure_id ?? row.id));
  const others = storeRows.filter(({ closure }) => !held.has(closure.id));
  if (others.length === 0) return own;
  const dayOf = (row: Closure) => row.business_day ?? formatClosureDate(row.opened_at, { timezone, locale }).date_ymd;
  return [...own, ...others.map(row => listedClosure(row, facts))]
    .sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || b.closed_at.localeCompare(a.closed_at));
}
