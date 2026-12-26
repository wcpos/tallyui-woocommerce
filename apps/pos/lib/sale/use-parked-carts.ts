import { useEffect, useMemo, useState } from 'react';
import { useIsOnline } from '../online/online-status';
import type { ParkedCart, ParkedCartCollection } from './parked-carts';

export interface ParkedCartStore {
  parked: ParkedCart[];
  /** Stores a parked cart. */
  park(cart: ParkedCart): Promise<void>;
  /** Deletes the parked cart with this id. */
  discard(id: string): Promise<void>;
  /** Hides a sale open or finished elsewhere, even if deleting its record rejects. */
  retire(id: string): Promise<void>;
}

/** Keeps parked carts in a collection or local React state. */
export function useParkedCarts(collection?: ParkedCartCollection): ParkedCartStore {
  const [parked, setParked] = useState<ParkedCart[]>([]);
  const online = useIsOnline();
  const { key, pending, retired, removing } = useMemo(() => {
    // No schema change for a nearly always empty list. It must be per database: removing a missing
    // record resolves, so another cashier's till would clear the mark.
    const key = collection && `tallywoo.parked-left-over.${collection.database.name}`;
    const pending = new Set<string>();
    if (key) try {
      const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) ids.forEach(id => pending.add(id));
    } catch {}
    return { key, pending, retired: new Set(pending), removing: new Map<string, Promise<void>>() };
  }, [collection]);

  function save() {
    if (!key) return;
    try {
      if (pending.size) localStorage.setItem(key, JSON.stringify([...pending]));
      else localStorage.removeItem(key);
    } catch {}
  }
  async function discard(id: string) {
    if (collection) await collection.findOne(id).remove();
    else setParked(carts => carts.filter(cart => cart.id !== id));
  }
  async function retire(id: string) {
    if (!collection) return discard(id);
    const underway = removing.get(id);
    if (underway) return underway;
    if (!pending.has(id)) {
      retired.add(id);
      setParked(carts => carts.filter(cart => cart.id !== id));
      pending.add(id);
      save();
    }
    const removal = discard(id).then(() => {
      // Keep it retired until unmount: the collection can still send the old list.
      pending.delete(id);
      save();
    }).finally(() => removing.delete(id));
    removing.set(id, removal);
    return removal;
  }
  function retry() {
    for (const id of pending) void retire(id).catch(() => {});
  }
  useEffect(() => {
    if (!collection) return;
    retry();
    const subscription = collection.find({ sort: [{ parkedAt: 'desc' }] }).$.subscribe(docs => {
      setParked(docs.filter(doc => !retired.has(doc.id)).map(doc => doc.toJSON() as ParkedCart));
    });
    return () => subscription.unsubscribe();
  }, [collection]);
  useEffect(() => { if (online) retry(); }, [online]);
  return {
    parked,
    async park(cart) {
      if (collection) await collection.insert(cart);
      else setParked(carts => [cart, ...carts]);
    },
    discard,
    retire,
  };
}
