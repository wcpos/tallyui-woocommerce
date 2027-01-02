import { useEffect, useRef, useState } from 'react';
import type { RxCollection } from 'rxdb';
import { filter, firstValueFrom, map, merge, timer } from 'rxjs';
import { countsTowardPaid, isInMotion, legStatus, type ParkedOrderSummary, type useSale } from '@tallyui/pos';
import { parkCart, type ParkedCart } from './parked-carts';
import type { ParkedCartStore } from './use-parked-carts';
import type { ListedSale } from './use-parked-drafts';
import { clearedWithoutProducts, heldWithoutProducts, moreThanAddress, typedAddress, typedOnSale } from './typed-address';
import type { CartRestore } from './use-cart-restore';

const STUCK = "This till can't open parked sales right now.";
const UNBOUND = 'This device has no register yet. The sale is in Parked sales: choose a register, then resume it.';
const BUSY = 'Another sale is being parked or resumed. Try again in a moment.';
const CHANGED = 'The sale changed while it was being parked. Try again.';
const CHANGED_RESUME = 'The sale could not be resumed: the open sale changed meanwhile. It is still in the parked sales.';
const MISSING = "Parked sales could not be opened, so this sale can't be parked. Finish or void it first.";
const MISSING_CLOSED = "Parked sales could not be opened, so this sale can't be parked. "
  + 'Open the register and finish it before this page is closed or reloaded.';
// Without the stored list an undone void is kept in memory only.
const UNTIL_RELOAD = 'It stays in the list until this page is closed or reloaded.';
const DAMAGED = "This sale can't be opened: part of it can't be read. It stays in the list, and nothing was changed.";
const PAYING = 'Finish or cancel the payment first.';
const NOT_LEFT = 'The open sale could not be left. Try again in a moment.';
const ADDRESS_ONLY = 'This sale has an address but no products yet. Add a product, or press + to clear it.';
const ADDRESS_AND_MORE = 'This sale has an address and more on it, but no products yet. Add a product to park it.';
const ADDRESS_AND_TAX_IDS = 'This sale has an address and changed tax IDs but no products yet. Add a product, or press + to clear them.';
const TAX_IDS_ONLY = 'This sale has changed tax IDs but no products yet. Add a product, or press + to clear them.';
const TAX_IDS_AND_MORE = 'This sale has changed tax IDs and more on it, but no products yet. Add a product to park it.';
export const FINISHED_CLEARED = 'This sale was already finished as another order, so it was cleared.';

/** The sale holds money: a captured, pending or authorized payment, with or without `takenAt`. */
export const hasPayment = (order: ReturnType<typeof useSale>['order']) => order.payments.some(payment => countsTowardPaid(payment) || isInMotion(payment));

// A failed payment counts here too, although it holds no money: #815, to settle before the app takes card terminals.
export function hasPaymentInProgress(sale: ReturnType<typeof useSale>) {
  return (sale.stage.kind !== 'receipt' && !!sale.enteredPayment)
    || (sale.stage.kind === 'cart' && sale.order.payments.some(payment => legStatus(payment) !== 'voided'));
}

// A removal that hangs must not keep the cashier on the till.
const DRAFT_GONE_MS = 2_000;

/** Resolves true once the draft `id` is out of `drafts`, false after DRAFT_GONE_MS or on an error. */
async function draftGone(drafts: RxCollection | undefined, id: string): Promise<boolean> {
  if (!drafts) return true;
  try {
    const gone = drafts.findOne(id).$.pipe(filter(doc => !doc), map(() => true));
    return await firstValueFrom(merge(gone, timer(DRAFT_GONE_MS).pipe(map(() => false))));
  } catch { return false; }
}

export interface ParkAndResume {
  /** The stored carts and the library's parked drafts. Excludes the cart being resumed, the open sale's own draft, and retired
   *  copies, even when their deletion failed. */
  parked: ParkedCart[];
  /** The parked carts as the Parked sales list shows them. */
  summaries: ParkedOrderSummary[];
  /** Parks the open cart, or clears one without lines, and starts a new sale; resolves null, or the failure message. */
  park(): Promise<string | null>;
  /** Resumes the parked cart with this id once the catalogue is ready, or the parked draft, which holds its own prices, at once;
   *  resolves null, or the message. */
  resume(id: string): Promise<string | null>;
  /** Restores `cart` out of the parked list, parking a non-empty open cart in its place; while not ready, keeps it parked.
   *  It stays out of the list once every line is back, even if deletion fails. A broken restore puts it back.
   *  Resolves null, or one message with everything that went wrong. */
  resumeCart(cart: ParkedCart): Promise<string | null>;
  /** Parks a non-empty open cart and records it under heldCartKey so it comes back after a redirect.
   *  Resolves the parked cart, undefined for an empty cart, or the failure message. */
  hold(): Promise<ParkedCart | undefined | string>;
  /** Deletes a parked cart; a failure is said, not thrown. */
  discard(id: string): Promise<void>;
  /** The open cart's first parking time, its place in the strip; undefined for a cart never parked. */
  currentOpenedAt: string | undefined;
  /** A parked sale is taking the open one's place: until its lines are back, or the resume has ended. */
  resuming: boolean;
}
export interface ParkAndResumeContext {
  store: ParkedCartStore;
  cartRestore: CartRestore;
  /** The library's drafts of this till's order store, and the parked ones among them; undefined without an order store. */
  drafts?: { collection: RxCollection | undefined; parked: ListedSale[] };
  /** Where a held cart's id is kept across a redirect; undefined turns holding-for-later off. */
  heldCartKey: string | undefined;
  /** `opening`: the order store is not handed over yet; `stuck`: it is open, but the check of its drafts has not ended in time;
   *  undefined: it is there, could not be opened at all, or there is none. The wait ends by itself when the check ends, late or
   *  with an error; when it never answers, a reload opens the store anew. */
  storeWait: 'opening' | 'stuck' | undefined;
  /** props.status === 'ready': the catalogue has synced. */
  catalogueReady: boolean;
  /** Register sessions are on and none can take a sale, also after an interrupted close: an unpaid sale left in the cart is parked. */
  registerClosed: boolean;
  /** Register sessions are on and the till has no register, so nothing would store a sale brought into the cart. */
  registerUnbound: boolean;
  /** This start could not open the stored parked sales: nothing may be parked, for it would be gone at the next load. */
  parkedCartsMissing?: boolean;
  say(message: string | undefined): void;
}
/** Parking, resuming and holding the open cart. */
export function useParkAndResume(sale: ReturnType<typeof useSale>, context: ParkAndResumeContext): ParkAndResume {
  // Null on the receipt stage, where the builder still holds the finished sale: a resume must never park that one.
  const currentOrder = useRef<typeof sale.order | null>(null);
  currentOrder.current = sale.stage.kind === 'receipt' ? null : sale.order;
  // Opening the checkout makes no new order object, so the stage is watched beside the order.
  const currentStage = useRef(sale.stage.kind);
  currentStage.current = sale.stage.kind;
  // A parked cart has no payments, so a sale with one is never copied. An opened checkout has its own refusals.
  const paying = useRef(false);
  paying.current = hasPaymentInProgress(sale);
  const finished = useRef(false);
  finished.current = !!sale.finishedElsewhere;
  // The same order on every stage: it tells whether the till has left a sale, which its receipt has not.
  const latestOrder = useRef(sale.order);
  latestOrder.current = sale.order;
  // newSale() gives the default customer of its own render, and one can arrive while a copy is stored: it is asked of this.
  const latestSale = useRef(sale);
  latestSale.current = sale;
  // The Undo toast calls the resumeCart of the render that voided, so what may have changed since is read from here.
  const latest = useRef(context);
  latest.current = context;
  // The id being resumed, or 'park'.
  const running = useRef<string | undefined>(undefined);
  const [resumingId, setResumingId] = useState<string>();
  // resumingId stays set after a success, so it does not tell this.
  const [resuming, setResuming] = useState(false);
  // The order the closed register tried to park, whatever came of it: every change makes a new one.
  const triedClosed = useRef<typeof sale.order | undefined>(undefined);
  const toldClosed = useRef(false);
  // The closed register found other work running: its end renders once more.
  const closedWaits = useRef(false);
  const [, renderAgain] = useState(0);
  const heldAtMount = useRef<string | null>(null);
  // Keyed to the order id: every new, completed or voided sale has a new id, which clears it.
  const [opened, setOpened] = useState<{ id: string; at: string }>();
  const currentOpenedAt = context.cartRestore.restoring?.parkedAt ?? (opened?.id === sale.order.id ? opened.at : undefined);
  const openedAtNow = useRef(currentOpenedAt);
  openedAtNow.current = currentOpenedAt;
  useEffect(() => {
    try { heldAtMount.current = context.heldCartKey ? localStorage.getItem(context.heldCartKey) : null; } catch {}
  }, []);
  const drafts = context.drafts?.parked.filter(cart => cart.id !== sale.order.id) ?? [];
  const parked = [...context.store.parked, ...drafts].filter(cart => cart.id !== resumingId);
  const summaries: ParkedOrderSummary[] = parked.map(cart => ({
    id: cart.id, customerName: cart.customer?.name, itemCount: cart.itemCount,
    totalMinor: cart.totalMinor, parkedAt: cart.parkedAt, source: 'local',
  }));

  // One park, hold or resume at a time: a half-restored sale must never be parked or replaced.
  async function alone<T>(work: () => Promise<T>, name = 'park'): Promise<T | string> {
    if (running.current) return BUSY;
    running.current = name;
    try { return await work(); } finally {
      running.current = undefined;
      if (closedWaits.current) {
        closedWaits.current = false;
        renderAgain(count => count + 1);
      }
    }
  }
  // Clears a sale another order finished. No copy of it is stored: its new id would bring it back as an unpaid sale.
  function clearFinished(): boolean {
    if (!finished.current) return false;
    latestSale.current.newSale();
    if (latestSale.current.registerView().saleId === latestOrder.current.id) throw new Error(NOT_LEFT);
    latest.current.say(FINISHED_CLEARED);
    return true;
  }

  // Stores a copy of the open sale. Every change makes a new order object, so when `order` is no longer the open one it was
  // paid, finished or edited meanwhile; when only the stage is another one, a checkout was opened or closed on it. Either
  // way the copy is out of date, is deleted again, and undefined is resolved.
  async function storeCopy(order: typeof sale.order, store: ParkedCartStore): Promise<ParkedCart | undefined> {
    const stage = currentStage.current;
    const copy = parkCart(order, undefined, openedAtNow.current);
    await store.park(copy);
    if (currentOrder.current === order && currentStage.current === stage && !finished.current) return copy;
    await store.retire(copy.id);
    return undefined;
  }

  async function leave(open: typeof sale.order, copy: ParkedCart, store: ParkedCartStore, resuming = false) {
    let left = false;
    try {
      latestSale.current.newSale();
      left = latestSale.current.registerView().saleId !== open.id;
    } catch (error) {
      if (resuming) throw error;
    } finally {
      // Refused, or thrown: the open sale is still there, and its copy would be the same sale twice.
      if (!left) await store.retire(copy.id);
    }
    return left;
  }

  // A parked cart needs lines, so what is on a cart without products cannot be parked: another sale may not take its place.
  // Nor may + clear what the cashier can take off there. `alone` is the answer when a typed address is all there is: null for +, which clears it.
  const heldOpen = (alone: string | null) => {
    const open = currentOrder.current;
    if (!open || open.lineItems.length) return null;
    if (!typedOnSale(open)) return heldWithoutProducts(open, !alone);
    const address = typedAddress(open);
    if (moreThanAddress(open)) return address ? ADDRESS_AND_MORE : TAX_IDS_AND_MORE;
    if (!address) return alone && TAX_IDS_ONLY;
    return alone && open.customer?.taxIdSource === 'sale' ? ADDRESS_AND_TAX_IDS : alone;
  };

  /** `quiet`: nobody pressed +, so what the till is saying stays. */
  async function park(quiet = false) {
    if (paying.current) return PAYING;
    try {
      if (clearFinished()) return null;
      const open = latestOrder.current;
      let cleared: string | undefined;
      if (!open.lineItems.length) {
        const held = heldOpen(null);
        if (held) return held;
        cleared = clearedWithoutProducts(open);
        latestSale.current.newSale();
        if (latestSale.current.registerView().saleId === open.id) return NOT_LEFT;
      } else {
        if (latest.current.parkedCartsMissing) return MISSING;
        const copy = await storeCopy(open, context.store);
        if (!copy) return CHANGED;
        if (!await leave(open, copy, context.store)) return NOT_LEFT;
      }
      if (!quiet) context.say(cleared);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  async function resume(id: string) {
    const draft = drafts.find(cart => cart.id === id);
    // Before the open sale is parked for it: the library would throw only after that.
    if (draft?.damaged) return DAMAGED;
    if (draft) return resumeDraft(draft);
    if (paying.current) return PAYING;
    // Only an undone void is in the list then, and a reload would lose it: resumeCart has the words for that.
    if (context.parkedCartsMissing) return resumeCart(context.store.parked.find(cart => cart.id === id)!);
    // Its parked copy would be gone before the library can store the open sale.
    if (context.storeWait === 'opening') return 'The till is still starting. Try again in a moment.';
    if (context.storeWait) {
      return `${STUCK} Reload the page, then resume the sale.`
        + (currentOrder.current?.lineItems.length ? ' The items in this cart will have to be added again.' : '');
    }
    // The 3.3.0 product schema v2 resyncs the catalogue once; resuming before it finishes would drop lines.
    if (!context.catalogueReady) {
      return 'The catalogue is still syncing. Try again in a moment.';
    }
    return resumeCart(context.store.parked.find(cart => cart.id === id)!);
  }

  // The library restores its own draft whole, with its payments; it needs an empty cart, so a non-empty one is parked first.
  async function resumeDraft({ id, parkedAt }: ParkedCart): Promise<string | null> {
    if (running.current) return BUSY;
    setResumingId(id);
    const failure = await alone(async () => {
      const { store } = latest.current;
      if (paying.current) return PAYING;
      const held = heldOpen(ADDRESS_ONLY);
      if (held) return held;
      const cleared = finished.current;
      setResuming(true);
      try {
        const open = clearFinished() ? null : currentOrder.current?.lineItems.length ? currentOrder.current : undefined;
        if (open && latest.current.parkedCartsMissing) return MISSING;
        const copy = open && await storeCopy(open, store);
        if (open && !copy) return CHANGED_RESUME;
        if (copy && !await leave(open, copy, store, true)) {
          return 'The sale could not be resumed: the open sale could not be left. It is still in the parked sales.';
        }
        const refusal = await latestSale.current.resume(id);
        if (refusal !== null) return refusal;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        setResuming(false);
      }
      setOpened({ id, at: parkedAt });
      if (!cleared) latest.current.say(undefined);
      return null;
    }, id);
    if (failure !== null) setResumingId(undefined);
    return failure;
  }

  async function resumeCart(selected: ParkedCart): Promise<string | null> {
    const { id } = selected;
    const { store, storeWait, registerUnbound, catalogueReady, parkedCartsMissing } = latest.current;
    // Pressed again while this same sale comes back: storing it again would leave it both open and parked.
    if (running.current === id) return BUSY;
    const refusal = running.current ? 'Another sale is being parked or resumed.' : paying.current ? PAYING
      : storeWait ? storeWait === 'stuck' ? STUCK : 'The till is still starting.'
      : registerUnbound ? UNBOUND : catalogueReady ? '' : 'The catalogue is still syncing.';
    if (refusal) {
      try {
        if (!store.parked.some(cart => cart.id === id)) await store.park(selected);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      if (parkedCartsMissing) return `${refusal === UNBOUND ? 'This device has no register yet.' : refusal} ${UNTIL_RELOAD}`;
      if (refusal === PAYING || refusal === UNBOUND) return refusal;
      return refusal === STUCK ? `${STUCK} The sale is in Parked sales: reload the page, then resume it.`
          + (currentOrder.current?.lineItems.length ? ' The items in this cart will have to be added again.' : '')
        : `${refusal} The sale is in Parked sales: resume it in a moment.`;
    }
    setResumingId(id);
    const failure = await alone(() => swapIn(selected), id);
    if (failure !== null) setResumingId(undefined);
    return failure;
  }

  // Both sales are stored until every line of `selected` is back; only then its record goes.
  async function swapIn(selected: ParkedCart) {
    const { store, cartRestore, parkedCartsMissing } = latest.current;
    const notBack = (reason: string, stored = '') => [reason, parkedCartsMissing ? UNTIL_RELOAD : stored].filter(Boolean).join(' ');
    const notRemoved: string[] = [];
    setResuming(true);
    try {
      if (!store.parked.some(cart => cart.id === selected.id)) await store.park(selected);
      if (paying.current) return notBack(PAYING);
      const held = heldOpen(ADDRESS_ONLY);
      if (held) return notBack(held);
      const open = clearFinished() ? null : currentOrder.current?.lineItems.length ? currentOrder.current : undefined;
      if (open && parkedCartsMissing) return `${MISSING} ${UNTIL_RELOAD.replace('It', 'The other sale')}`;
      const copy = open && await storeCopy(open, store);
      if (open && !copy) return CHANGED_RESUME;
      // The till could not leave the open sale (a payment on it, or a newSale that threw): its copy would be the same sale twice.
      const dropCopy = async () => { if (copy && latestOrder.current.id === open.id) await store.retire(copy.id); };
      const result = await cartRestore.restore(selected, async () => {
        if (currentOrder.current) setOpened({ id: currentOrder.current.id, at: selected.parkedAt });
        setResuming(false); // before the coupons, which can take the store seconds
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
        return notBack(result.message, 'It is still in the parked sales.');
      }
      // An older message goes before this resolves: the caller says the answer after it, and must not have it cleared.
      if (open !== null) latest.current.say(undefined);
      return [...result.problems, ...notRemoved].join(' ') || null;
    } catch (error) {
      return notBack(error instanceof Error ? error.message : String(error));
    } finally {
      setResuming(false);
    }
  }

  // Parks a non-empty cart and records it under heldCartKey so it comes back after a redirect.
  // Resolves the parked cart, undefined for an empty cart, or the failure message.
  async function hold(): Promise<ParkedCart | undefined | string> {
    if (paying.current) return PAYING;
    // Only an open cart is parked: on the receipt stage the builder still holds the finished sale, which must never come back.
    const open = currentOrder.current;
    if (sale.stage.kind !== 'cart' || !open?.lineItems.length) return undefined;
    let held: ParkedCart | undefined;
    try {
      if (clearFinished()) return void await draftGone(context.drafts?.collection, open.id);
      if (latest.current.parkedCartsMissing) return MISSING;
      held = await storeCopy(open, context.store);
      if (!held) return CHANGED;
      if (!await leave(open, held, context.store)) return NOT_LEFT;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    currentOrder.current = null;
    // The next till would find the sale twice: held, and in the draft the library is still removing. While that draft is there,
    // no key brings the held copy back into the cart.
    const gone = await draftGone(context.drafts?.collection, open.id);
    try { if (gone && context.heldCartKey) localStorage.setItem(context.heldCartKey, held.id); } catch {}
    return held;
  }

  useEffect(() => {
    if (!context.heldCartKey || !heldAtMount.current || context.storeWait || context.registerUnbound || !context.catalogueReady
      || sale.stage.kind !== 'cart' || sale.order.lineItems.length || context.cartRestore.restoring || sale.switching) return;
    const cart = context.store.parked.find(cart => cart.id === heldAtMount.current);
    if (!cart) return;
    heldAtMount.current = null;
    try { localStorage.removeItem(context.heldCartKey); } catch {}
    void resumeCart(cart).then(error => { if (typeof error === 'string') context.say(error); });
  }, [context.store.parked, context.storeWait, context.registerUnbound, context.catalogueReady, sale.stage.kind, sale.order.lineItems.length, context.cartRestore.restoring, sale.switching]);

  // The library keeps an unpaid open sale only while the register has a session (#1057). Not an event: a held or voided sale
  // can also come back to a register that is closed already.
  useEffect(() => {
    // The next close tries the same order again.
    if (!context.registerClosed) {
      triedClosed.current = undefined;
      toldClosed.current = false;
    }
    if (!context.registerClosed || sale.stage.kind !== 'cart' || !sale.order.lineItems.length || sale.order.payments.length
      || hasPaymentInProgress(sale) || sale.finishedElsewhere || sale.switching || context.cartRestore.restoring
      || triedClosed.current === sale.order) return;
    if (running.current) {
      closedWaits.current = true;
      return;
    }
    if (context.parkedCartsMissing) {
      if (!toldClosed.current) context.say(MISSING_CLOSED);
      toldClosed.current = true;
      return;
    }
    triedClosed.current = sale.order;
    void alone(() => park(true)).then(failure => { if (failure !== null && failure !== CHANGED) latest.current.say(failure); });
  });

  async function discard(id: string) {
    try {
      await context.store.discard(id);
    } catch (error) {
      context.say(error instanceof Error ? error.message : String(error));
    }
  }

  return { parked, summaries, park: () => alone(park), resume, resumeCart, hold: () => alone(hold), discard, currentOpenedAt, resuming };
}
