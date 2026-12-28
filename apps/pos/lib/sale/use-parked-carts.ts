import { useEffect, useMemo, useState } from 'react';
import { useIsOnline } from '../online/online-status';
import { saveOpenCartCount } from './open-cart-counts';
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
  const { key, pending, retired, removing, visible } = useMemo(() => {
    // No schema change for a nearly always empty list. It must be per database: removing a missing
    // record resolves, so another cashier's till would clear the mark.
    const key = collection && `tallywoo.parked-left-over.${collection.database.name}`;
    const pending = new Set<string>();
    if (key) try {
      const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) ids.forEach(id => pending.add(id));
    } catch {}
    // A resume can retire a cart through the same store that just parked another one, before React renders.
    const visible = new Set<string>();
    return { key, pending, retired: new Set(pending), removing: new Map<string, Promise<void>>(), visible };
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
      if (visible.delete(id)) saveOpenCartCount(collection.database.name, visible.size);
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
      const carts = docs.filter(doc => !retired.has(doc.id)).map(doc => doc.toJSON() as ParkedCart);
      visible.clear();
      carts.forEach(cart => visible.add(cart.id));
      saveOpenCartCount(collection.database.name, carts.length);
      setParked(carts);
    });
    return () => subscription.unsubscribe();
  }, [collection]);
  useEffect(() => { if (online) retry(); }, [online]);
  return {
    parked,
    async park(cart) {
      if (!collection) return setParked(carts => [cart, ...carts]);
      await collection.insert(cart);
      // Hand-over can close the till before the subscription sees the insert.
      try {
        const docs = await collection.find().exec();
        visible.clear();
        for (const doc of docs) if (!retired.has(doc.id)) visible.add(doc.id);
        saveOpenCartCount(collection.database.name, visible.size);
      } catch {}
    },
    discard,
    retire,
  };
}
