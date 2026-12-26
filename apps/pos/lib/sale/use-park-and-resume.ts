import { useEffect, useRef, useState } from 'react';
import type { ParkedOrderSummary, useSale } from '@tallyui/pos';
import { parkCart, type ParkedCart } from './parked-carts';
import type { ParkedCartStore } from './use-parked-carts';
import type { CartRestore } from './use-cart-restore';

const BUSY = 'Another sale is being parked or resumed. Try again in a moment.';
const CHANGED = 'The sale changed while it was being parked. Try again.';

export interface ParkAndResume {
  /** Excludes the cart being resumed and retired copies, even when their deletion failed. */
  parked: ParkedCart[];
  /** The parked carts as the Parked sales list shows them. */
  summaries: ParkedOrderSummary[];
  /** Parks the open cart and starts a new sale; resolves null, or the failure message. */
  park(): Promise<string | null>;
  /** Resumes the parked cart with this id once the catalogue is ready; resolves null, or the message. */
  resume(id: string): Promise<string | null>;
  /** Restores `cart` out of the parked list, parking a non-empty open cart in its place; while not ready, keeps it parked.
   *  It stays out of the list once every line is back, even if deletion fails. A broken restore puts it back.
   *  Resolves null, or one message with everything that went wrong. */
  resumeCart(cart: ParkedCart): Promise<string | null>;
  /** Parks a non-empty open cart and records it under heldCartKey so it comes back after a redirect.
   *  Resolves the parked cart, undefined for an empty cart, or the failure message. */
  hold(): Promise<ParkedCart | undefined | string>;
  /** Forgets the heldCartKey record and resumes `held` as resumeCart does (a cashier switch that failed). */
  unhold(held: ParkedCart): Promise<string | null>;
  /** Deletes a parked cart; a failure is said, not thrown. */
  discard(id: string): Promise<void>;
  /** The open cart's first parking time, its place in the strip; undefined for a cart never parked. */
  currentOpenedAt: string | undefined;
}
export interface ParkAndResumeContext {
  store: ParkedCartStore;
  cartRestore: CartRestore;
  /** Where a held cart's id is kept across a redirect; undefined turns holding-for-later off. */
  heldCartKey: string | undefined;
  /** props.status === 'ready': the catalogue has synced. */
  catalogueReady: boolean;
  say(message: string | undefined): void;
}
/** Parking, resuming and holding the open cart. */
export function useParkAndResume(sale: ReturnType<typeof useSale>, context: ParkAndResumeContext): ParkAndResume {
  // Null on the receipt stage, where the builder still holds the finished sale: a resume must never park that one.
  const currentOrder = useRef<typeof sale.order | null>(null);
  currentOrder.current = sale.stage.kind === 'receipt' ? null : sale.order;
  // The same order on every stage: it tells whether the till has left a sale, which its receipt has not.
  const latestOrder = useRef(sale.order);
  latestOrder.current = sale.order;
  // The Undo toast calls the resumeCart of the render that voided, so what may have changed since is read from here.
  const latest = useRef(context);
  latest.current = context;
  // The id being resumed, or 'park'.
  const running = useRef<string | undefined>(undefined);
  const [resumingId, setResumingId] = useState<string>();
  const heldAtMount = useRef<string | null>(null);
  // Keyed to the order id: every new, completed or voided sale has a new id, which clears it.
  const [opened, setOpened] = useState<{ id: string; at: string }>();
  const currentOpenedAt = context.cartRestore.restoring?.parkedAt ?? (opened?.id === sale.order.id ? opened.at : undefined);
  const openedAtNow = useRef(currentOpenedAt);
  openedAtNow.current = currentOpenedAt;
  useEffect(() => {
    try { heldAtMount.current = context.heldCartKey ? localStorage.getItem(context.heldCartKey) : null; } catch {}
  }, []);
  const parked = context.store.parked.filter(cart => cart.id !== resumingId);
  const summaries: ParkedOrderSummary[] = parked.map(cart => ({
    id: cart.id, customerName: cart.customer?.name, itemCount: cart.itemCount,
    totalMinor: cart.totalMinor, parkedAt: cart.parkedAt, source: 'local',
  }));

  // One park, hold or resume at a time: a half-restored sale must never be parked or replaced.
  async function alone<T>(work: () => Promise<T>, name = 'park'): Promise<T | string> {
    if (running.current) return BUSY;
    running.current = name;
    try { return await work(); } finally { running.current = undefined; }
  }

  // Stores a copy of the open sale. Every change makes a new order object, so when `order` is no longer the open one it was
  // paid, finished or edited meanwhile: the copy is out of date, is deleted again, and undefined is resolved.
  async function storeCopy(order: typeof sale.order, store: ParkedCartStore): Promise<ParkedCart | undefined> {
    const copy = parkCart(order, undefined, openedAtNow.current);
    await store.park(copy);
    if (currentOrder.current === order) return copy;
    await store.retire(copy.id);
    return undefined;
  }

  async function park() {
    try {
      if (!await storeCopy(latestOrder.current, context.store)) return CHANGED;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    sale.newSale();
    return null;
  }

  async function resume(id: string) {
    // The 3.3.0 product schema v2 resyncs the catalogue once; resuming before it finishes would drop lines.
    if (!context.catalogueReady) {
      return 'The catalogue is still syncing. Try again in a moment.';
    }
    return resumeCart(context.store.parked.find(cart => cart.id === id)!);
  }

  // `held`: the cart was just parked, though the parked list may not have rendered it yet.
  async function resumeCart(selected: ParkedCart, held = false): Promise<string | null> {
    const { id } = selected;
    const { store, catalogueReady } = latest.current;
    // Pressed again while this same sale comes back: storing it again would leave it both open and parked.
    if (running.current === id) return BUSY;
    const refusal = running.current ? 'Another sale is being parked or resumed.' : catalogueReady ? '' : 'The catalogue is still syncing.';
    if (refusal) {
      try {
        if (!held && !store.parked.some(cart => cart.id === id)) await store.park(selected);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      return `${refusal} The sale is in Parked sales: resume it in a moment.`;
    }
    setResumingId(id);
    const failure = await alone(() => swapIn(selected, held), id);
    if (failure !== null) setResumingId(undefined);
    return failure;
  }

  // Both sales are stored until every line of `selected` is back; only then its record goes.
  async function swapIn(selected: ParkedCart, held: boolean) {
    const { store, cartRestore } = latest.current;
    const notRemoved: string[] = [];
    try {
      if (!held && !store.parked.some(cart => cart.id === selected.id)) await store.park(selected);
      const open = currentOrder.current?.lineItems.length ? currentOrder.current : undefined;
      const copy = open && await storeCopy(open, store);
      if (open && !copy) return 'The sale could not be resumed: the open sale changed meanwhile. It is still in the parked sales.';
      // The till could not leave the open sale (a payment on it, or a newSale that threw): its copy would be the same sale twice.
      const dropCopy = async () => { if (copy && latestOrder.current.id === open.id) await store.retire(copy.id); };
      const result = await cartRestore.restore(selected, async () => {
        if (currentOrder.current) setOpened({ id: currentOrder.current.id, at: selected.parkedAt });
        await store.retire(selected.id).catch(error => {
          const reason = error instanceof Error ? error.message : String(error);
          notRemoved.push(`The parked copy of the resumed sale could not be removed: ${reason.replace(/\.$/, '')}. The till tries again by itself.`);
        });
      }).catch(async (error: unknown) => {
        await dropCopy().catch(() => {});
        throw error;
      });
      if (!result.restored) {
        await dropCopy();
        return `${result.message} It is still in the parked sales.`;
      }
      // An older message goes before this resolves: the caller says the answer after it, and must not have it cleared.
      latest.current.say(undefined);
      return [...result.problems, ...notRemoved].join(' ') || null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  // Parks a non-empty cart and records it under heldCartKey so it comes back after a redirect.
  // Resolves the parked cart, undefined for an empty cart, or the failure message.
  async function hold(): Promise<ParkedCart | undefined | string> {
    // Only an open cart is parked: on the receipt stage the builder still holds the finished sale, which must never come back.
    const open = currentOrder.current;
    if (sale.stage.kind !== 'cart' || !open?.lineItems.length) return undefined;
    let held: ParkedCart | undefined;
    try {
      held = await storeCopy(open, context.store);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (!held) return CHANGED;
    try { if (context.heldCartKey) localStorage.setItem(context.heldCartKey, held.id); } catch {}
    sale.newSale();
    currentOrder.current = null;
    return held;
  }

  useEffect(() => {
    if (!context.heldCartKey || !heldAtMount.current || !context.catalogueReady
      || sale.stage.kind !== 'cart' || sale.order.lineItems.length || context.cartRestore.restoring) return;
    const cart = context.store.parked.find(cart => cart.id === heldAtMount.current);
    if (!cart) return;
    heldAtMount.current = null;
    try { localStorage.removeItem(context.heldCartKey); } catch {}
    void resumeCart(cart).then(error => { if (typeof error === 'string') context.say(error); });
  }, [context.store.parked, context.catalogueReady, sale.stage.kind, sale.order.lineItems.length, context.cartRestore.restoring]);

  async function discard(id: string) {
    try {
      await context.store.discard(id);
    } catch (error) {
      context.say(error instanceof Error ? error.message : String(error));
    }
  }

  async function unhold(held: ParkedCart) {
    try { if (context.heldCartKey) localStorage.removeItem(context.heldCartKey); } catch {}
    return resumeCart(held, true);
  }

  return { parked, summaries, park: () => alone(park), resume, resumeCart, hold: () => alone(hold), unhold, discard, currentOpenedAt };
}
