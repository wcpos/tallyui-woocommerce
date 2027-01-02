import { useEffect, useMemo, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { combineLatest } from 'rxjs';
import { parkedOrderSummaries$, type Order } from '@tallyui/pos';
import { saveOpenCartCount } from './open-cart-counts';
import { parkCart, type ParkedCart } from './parked-carts';

type DraftRow = { id: string; data: string; parkedAt?: string };
/** What the library keeps beside the order in a draft's `data`. */
export type DraftData = Order & { live?: { sessionId: string; registerId?: string; at: string }; open?: { at?: string }; enteredPayment?: unknown; discarded?: unknown; unfinished?: { at?: string } };
type Unfinished = { sessionsOn: boolean; registerId: string; cartId: string };

export type ListedSale = ParkedCart & {
  paidMinor?: number; balanceDueMinor?: number;
  /** Nobody parked this sale. It was still open when its till went away. */
  leftOpen?: true;
};

export function hasLiveMark(order: DraftData): boolean {
  const { live } = order;
  return !!live && typeof live === 'object' && typeof live.sessionId === 'string' && !!live.sessionId &&
    typeof live.at === 'string' && !!live.at &&
    (live.registerId === undefined || (typeof live.registerId === 'string' && live.registerId !== ''));
}

export function showsLiveDraft(order: DraftData, registerId: string): boolean {
  const { live, enteredPayment } = order;
  if (!hasLiveMark(order) || (live?.registerId !== undefined && live.registerId !== registerId)) return false;
  const entered = enteredPayment !== null && typeof enteredPayment === 'object' && !Array.isArray(enteredPayment);
  // Payments that cannot be read may hold money, so the sale stays listed.
  return entered || !Array.isArray(order.payments) || order.payments.some(leg => leg?.reopened !== true);
}

function parkedRow({ id, data, parkedAt }: DraftRow, listed: boolean, registerId?: string): ListedSale[] {
  try {
    const order: DraftData = JSON.parse(data);
    if (order.discarded) return [];
    const { live } = order;
    if (live) {
      if (registerId === undefined || !showsLiveDraft(order, registerId)) return [];
      parkedAt = live.at;
    } else if (!listed) return [];
    return [{ ...parkCart(order, undefined, parkedAt ?? order.unfinished?.at), id, paidMinor: order.paidMinor, balanceDueMinor: order.balanceDueMinor,
      ...(order.live || order.open || order.unfinished ? { leftOpen: true } : {}) }];
  } catch { return []; }
}

/** The sales the library parked in the order store's `drafts`, as the strip and the list draw a parked cart. */
export function useParkedDrafts(drafts: RxCollection | undefined, unfinished?: Unfinished): ListedSale[] {
  const [read, setRead] = useState<{ drafts: RxCollection; rows: DraftRow[]; listed: Set<string> }>();
  useEffect(() => {
    if (!drafts) return;
    // The library knows which copy a mounted sale holds open, but says nothing when only a field it does not summarise changes.
    const subscription = combineLatest([drafts.find().$, parkedOrderSummaries$(drafts)]).subscribe(([docs, summaries]) => {
      const listed = new Set(summaries.map(({ id }) => id));
      setRead({ drafts, rows: docs.map(doc => doc.toJSON() as DraftRow), listed });
    });
    return () => { subscription.unsubscribe(); setRead(undefined); };
  }, [drafts]);
  const registerId = unfinished?.sessionsOn === false ? unfinished.registerId : undefined;
  const cartId = unfinished?.cartId;
  const parked = useMemo(() => {
    if (!read || read.drafts !== drafts) return [];
    return read.rows.flatMap(row => row.id === cartId ? [] : parkedRow(row, read.listed.has(row.id), registerId));
  }, [read, drafts, registerId, cartId]);
  useEffect(() => {
    if (read && read.drafts === drafts) saveOpenCartCount(drafts.database.name, parked.length);
  }, [read, drafts, parked]);
  return parked;
}
