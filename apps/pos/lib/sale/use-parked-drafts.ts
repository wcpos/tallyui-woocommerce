import { useEffect, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { combineLatest } from 'rxjs';
import { parkedOrderSummaries$, type Order } from '@tallyui/pos';
import { saveOpenCartCount } from './open-cart-counts';
import { parkCart, type ParkedCart } from './parked-carts';

type DraftRow = { id: string; data: string; parkedAt?: string };
/** What the library keeps beside the order in a draft's `data`. */
type DraftData = Order & { live?: unknown; discarded?: unknown; unfinished?: { at?: string } };

// The open sale's own draft and a discarded one are no parked sales; one draft that cannot be read must not hide the others.
function parkedRow({ id, data, parkedAt }: DraftRow): ParkedCart[] {
  try {
    const order: DraftData = JSON.parse(data);
    if (order.live || order.discarded) return [];
    return [{ ...parkCart(order, undefined, parkedAt ?? order.unfinished?.at), id }];
  } catch { return []; }
}

/** The sales the library parked in the order store's `drafts`, as the strip and the list draw a parked cart. */
export function useParkedDrafts(drafts: RxCollection | undefined): ParkedCart[] {
  const [parked, setParked] = useState<ParkedCart[]>([]);
  useEffect(() => {
    if (!drafts) return;
    // The library knows which copy a mounted sale holds open, but says nothing when only a field it does not summarise changes.
    const subscription = combineLatest([drafts.find().$, parkedOrderSummaries$(drafts)]).subscribe(([docs, summaries]) => {
      const listed = new Set(summaries.map(({ id }) => id));
      const carts = docs.flatMap(doc => listed.has(doc.id) ? parkedRow(doc.toJSON() as DraftRow) : []);
      saveOpenCartCount(drafts.database.name, carts.length);
      setParked(carts);
    });
    return () => { subscription.unsubscribe(); setParked([]); };
  }, [drafts]);
  return parked;
}
