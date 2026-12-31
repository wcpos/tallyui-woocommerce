import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { StoreOrder } from '@tallyui/core';
import { laterCopy, type OrderHistorySource } from './order-history';

// v2's use-rendered-order-refresh.ts: at most 100 orders a pass, one pass a minute.
const REFRESH_MS = 60_000, REFRESH_IDS = 100;
// A tick can come a little early by the clock; without this a pass nobody answered would block it for another minute.
const TICK_TOLERANCE_MS = 1_000;

/** Reads the listed orders again while `active`: at once, each minute, and when the browser tab comes to the front.
 *  `request` goes up with every page load: an answer asked for before one is dropped. */
export function useOrderRefresh({ active, history, orders, request, setOrders }: {
  active: boolean; history: OrderHistorySource | null; orders: readonly StoreOrder[];
  request: RefObject<number>; setOrders: Dispatch<SetStateAction<StoreOrder[]>>;
}): void {
  // Each pass reads these as they are then; a change must not start the timer again.
  const latest = useRef({ history, orders });
  useEffect(() => { latest.current = { history, orders }; });
  const running = useRef<{ since: number } | null>(null);
  const live = useRef<(() => void) | null>(null); // The pass of the present turn on screen; null while there is none.
  const on = active && !!history?.getMany;
  useEffect(() => {
    if (!on) return;
    const tab = typeof document === 'undefined' ? null : document;
    const pass = () => {
      const { history, orders } = latest.current;
      if (!history?.getMany || !orders.length || (tab && tab.visibilityState !== 'visible')) return;
      if (running.current && Math.abs(Date.now() - running.current.since) < REFRESH_MS - TICK_TOLERANCE_MS) return;
      const mine = running.current = { since: Date.now() }, asked = request.current;
      history.getMany(orders.slice(0, REFRESH_IDS).map(({ id }) => id)).then(answer => {
        if (live.current !== pass || running.current !== mine || request.current !== asked) return;
        const fresh = new Map(answer.map(order => [order.id, order]));
        setOrders(current => current.map(order => laterCopy(order, fresh.get(order.id) ?? order)));
      }).catch(() => { /* The rows stay; the next pass asks again. */ }).finally(() => {
        if (running.current !== mine) return;
        running.current = null;
        if (live.current !== pass) live.current?.(); // An earlier turn's pass held up this turn's first one.
      });
    };
    live.current = pass;
    pass();
    const timer = setInterval(pass, REFRESH_MS);
    tab?.addEventListener('visibilitychange', pass);
    return () => { live.current = null; clearInterval(timer); tab?.removeEventListener('visibilitychange', pass); };
  }, [on, request, setOrders]);
}
