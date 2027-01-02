import { createElement, useState, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { catalogueEntries, createOrderBuilder, orderDraftSchema, SALE_PARTLY_PAID, SALE_SAVING, TaxProvider, useSale, type CustomerSummary } from '@tallyui/pos';
import { parkCart, parkedCartSchema, parkedCartMigrationStrategies, type ParkedCart, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { useCartRestore } from '../lib/sale/use-cart-restore';
import { useLateDefault } from '../lib/sale/use-late-default';
import { useParkAndResume } from '../lib/sale/use-park-and-resume';
import { useParkedCarts } from '../lib/sale/use-parked-carts';
import { useParkedDrafts } from '../lib/sale/use-parked-drafts';
import { sayAtTill } from '../lib/toast/till-message';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';
import products from './fixtures/products.json';

addRxPlugin(RxDBMigrationSchemaPlugin);
const traits = createWooCommerceConnector().traits.product;
const brokenTraits: typeof traits = { ...traits, getId: () => { throw new Error('broken product'); } };
const parkedSale: ParkedCart = {
  id: 'parked', parkedAt: '2026-11-15T10:00:00.000Z', orderDiscounts: [], itemCount: 3, totalMinor: 1000, currency: 'USD',
  lines: [
    { productId: '80', variantId: '80', quantity: 2, name: 'Espresso', discounts: [], price: { unitMinor: 300, taxInclusive: false } },
    { productId: '84', variantId: '84', quantity: 1, name: 'Cold Brew', discounts: [], price: { unitMinor: 400, taxInclusive: false } },
  ],
};
const otherSale: ParkedCart = {
  ...parkedSale, id: 'other', parkedAt: '2026-11-15T11:00:00.000Z', itemCount: 1, totalMinor: 400, lines: [parkedSale.lines[1]],
};
const CHANGED = 'The sale changed while it was being parked. Try again.';
const CHANGED_RESUME = 'The sale could not be resumed: the open sale changed meanwhile. It is still in the parked sales.';
const BUSY = 'Another sale is being parked or resumed. Try again in a moment.';
const BUSY_PARKED = 'Another sale is being parked or resumed. The sale is in Parked sales: resume it in a moment.';
const CLEARED = 'This sale was already finished as another order, so it was cleared.';
const NOT_REMOVED = 'The parked copy of the resumed sale could not be removed: disk full. The till tries again by itself.';
/** Lays the library's mark over the open sale; as there it belongs to that one sale id. */
function useMark(real: ReturnType<typeof useSale>) {
  const [marked, setMarked] = useState<string>();
  return { sale: { ...real, finishedElsewhere: marked === real.order.id ? 'Order 115 finished this sale.' : null }, setMarked };
}
/** One object for every render: a new one is new tax settings, on which the library restarts a cart without products. */
const noRates = {};
const said = () => getToasts().map(({ title }) => title);
let db: RxDatabase;
let collection: ParkedCartCollection;

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  db = await createRxDatabase({
    name: `resume_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  const { parked_carts } = await db.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  collection = parked_carts;
});
afterEach(async () => {
  dismissToast();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.remove();
});

async function setup(carts: ParkedCart[], { productTraits = traits, applyCoupon, newSale, heldCartKey, coupons, inMemory = false, till: ready = {} }: {
  productTraits?: typeof traits; applyCoupon?: (code: string) => Promise<string | null>; newSale?: () => string | null; heldCartKey?: string;
  /** On the first sale, by hand: the builder prices a coupon only on lines. */
  coupons?: ReturnType<typeof useSale>['order']['coupons'];
  /** No stored list at all, as without a catalogue. */
  inMemory?: boolean;
  /** Read by every render: change it, then `rerender`. */
  till?: { storeWait?: 'opening' | 'stuck'; catalogueReady?: boolean; registerClosed?: boolean; registerUnbound?: boolean; parkedCartsMissing?: boolean };
} = {}) {
  for (const cart of carts) await collection.insert(cart);
  const lineCounts: number[] = [];
  const parkedRenders: ParkedCart[][] = [];
  const resumingRenders: boolean[] = [];
  const say = vi.fn(sayAtTill);
  let firstId: string | undefined;
  const { result, rerender, unmount } = renderHook(() => {
    const { sale: real, setMarked } = useMark(useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2 } }));
    const sale = { ...real, ...(applyCoupon ? { applyCoupon } : {}), ...(newSale ? { newSale } : {}) };
    firstId ??= real.order.id;
    if (coupons && real.order.id === firstId) sale.order = { ...real.order, coupons };
    lineCounts.push(sale.order.lineItems.length);
    const store = useParkedCarts(inMemory || ready.parkedCartsMissing ? undefined : collection);
    const cartRestore = useCartRestore(sale, products, productTraits, 'USD');
    const till = useParkAndResume(sale, { store, cartRestore, heldCartKey, storeWait: undefined, catalogueReady: true, registerClosed: false, registerUnbound: false, ...ready, say });
    parkedRenders.push(till.parked);
    resumingRenders.push(till.resuming);
    return { sale, setMarked, store, ...till };
  }, {
    wrapper: ({ children }: { children: ReactNode }) => {
      const [gone, setGone] = useState(false);
      leaveTill = () => setGone(true);
      return createElement(TaxProvider, { ratesPpm: noRates, pricesIncludeTax: false, children: gone ? null : children });
    },
  });
  // The list is read; a held sale comes back by itself and may have left it already, for the cart.
  await waitFor(() => expect(result.current.store.parked.length + result.current.sale.order.lineItems.length).toBeGreaterThanOrEqual(carts.length));
  const addProduct = (product: (typeof products)[number]) =>
    act(() => { result.current.sale.add(catalogueEntries([product], traits, { currency: 'USD' })[0], traits); });
  const openLine = () => addProduct(products[0]);
  const addColdBrew = () => addProduct(products.find(({ id }) => id === 84)!);
  const payCash = (amountMinor: number) => {
    act(() => result.current.sale.startTender('cash'));
    act(() => { result.current.sale.addTender({ method: 'cash', amountMinor }); });
  };
  const lines = () => result.current.sale.order.lineItems.map(line => [line.productId, line.quantity]);
  const finishElsewhere = () => act(() => result.current.setMarked(result.current.sale.order.id));
  return { result, rerender, openLine, addColdBrew, payCash, lines, lineCounts, parkedRenders, resumingRenders, say, unmount, finishElsewhere };
}
/** Takes the till off the screen, as a sign-out does. */
let leaveTill: () => void;
// Not awaited inside act, which would hold back the renders the restore steps wait for.
function press<T>(work: () => Promise<T>) {
  let answer: { value: T } | undefined;
  act(() => { void work().then(value => { answer = { value }; }); });
  return async () => {
    await waitFor(() => expect(answer).toBeDefined());
    return answer!.value;
  };
}
function byHand<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
/** Holds every delete of a parked record until the returned promise is settled. */
function holdDelete() {
  const gate = byHand<void>();
  const asked = vi.fn();
  const findOne = collection.findOne.bind(collection);
  vi.spyOn(collection, 'findOne').mockImplementation(((id: string) => ({
    remove: async () => { asked(id); await gate.promise; return findOne(id).remove(); },
  })) as unknown as typeof collection.findOne);
  return { ...gate, asked };
}
/** Holds every insert of a parked record until the returned promise is settled. */
function holdInsert() {
  const gate = byHand<void>();
  const insert = collection.insert.bind(collection);
  const asked = vi.spyOn(collection, 'insert').mockImplementation(async cart => { await gate.promise; return insert(cart); });
  return { ...gate, asked };
}
const stored = async () => (await collection.find().exec()).map(doc => doc.toJSON() as ParkedCart);

const ESPRESSO_AND_COLD_BREW = [['80', 2], ['84', 1]];

test('a successful park closes the till message', async () => {
  const { result, openLine, say } = await setup([]);
  openLine();
  expect(await press(() => result.current.park())()).toBeNull();
  expect(say).toHaveBeenCalledExactlyOnceWith(undefined);
});

test('a failed park returns the failure without closing the till message', async () => {
  const { result, openLine, say } = await setup([]);
  openLine();
  vi.spyOn(collection, 'insert').mockRejectedValue(new Error('disk full'));
  expect(await press(() => result.current.park())()).toBe('disk full');
  expect(say).not.toHaveBeenCalledWith(undefined);
});

const COUPON = { coupons: [{ code: 'save10', couponId: '1', discountMinor: 0, discountTaxMinor: 0 }] };

test('885 row 7b: park clears a sale with only a coupon, and the till says so', async () => {
  const { result } = await setup([], COUPON);
  const { id } = result.current.sale.order;
  expect(await press(() => result.current.park())()).toBeNull();
  expect(result.current.sale.order.id).not.toBe(id);
  expect([said(), await stored()]).toEqual([['Cleared from the empty sale: a coupon.'], []]);
});

test('885: a sale with only a coupon that could not be left is not said to be cleared', async () => {
  const { result } = await setup([], { ...COUPON, newSale: () => SALE_SAVING });
  expect(await press(() => result.current.park())()).toBe('The open sale could not be left. Try again in a moment.');
  expect(said()).toEqual([]);
});

test('P1: a resume that breaks leaves the parked sale stored beside the open one', async () => {
  const { result, openLine, lines } = await setup([parkedSale], { productTraits: brokenTraits });
  openLine();
  expect(await press(() => result.current.resume('parked'))()).toBe('The sale could not be resumed: broken product. It is still in the parked sales.');
  const carts = await stored();
  expect(carts).toHaveLength(2);
  expect(carts.find(cart => cart.id === parkedSale.id)).toEqual(parkedSale);
  expect(carts.find(cart => cart.id !== parkedSale.id)).toMatchObject({ totalMinor: 300, lines: [{ productId: '80', quantity: 1 }] });
  expect(lines()).toEqual([]);
  // It is drawn again, and the next park is not refused.
  await waitFor(() => expect(result.current.parked).toHaveLength(2));
  openLine();
  expect(await press(() => result.current.park())()).toBeNull();
  expect(await stored()).toHaveLength(3);
});

test('a parked sale whose customer is refused is resumed and leaves the parked list', async () => {
  const { result, lines } = await setup([{
    ...parkedSale, customer: { id: '7', name: 'Gee Four', email: `${'a'.repeat(243)}@example.com` },
  }]);
  expect(await press(() => result.current.resume('parked'))()).toEqual(expect.stringMatching(/^Gee Four was refused:/));
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(result.current.sale.order.totalMinor).toBe(parkedSale.totalMinor);
  expect(await stored()).toEqual([]);
});

test('P2: an open sale that cannot be parked stays open, and the other one stays parked', async () => {
  const { result, openLine, lines } = await setup([parkedSale]);
  openLine();
  const { id } = result.current.sale.order;
  vi.spyOn(collection, 'insert').mockRejectedValue(new Error('disk full'));
  expect(await press(() => result.current.resume('parked'))()).toBe('disk full');
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1]]);
  expect(await stored()).toEqual([parkedSale]);
  expect(result.current.parked).toEqual([parkedSale]);
});

test('P3: a till that goes away while the lines come back leaves the sale parked', async () => {
  const threeLines = { ...parkedSale, lines: [...parkedSale.lines, { ...parkedSale.lines[0], quantity: 1 }], itemCount: 4, totalMinor: 1300 };
  const looked: unknown[] = [];
  const { result, lineCounts } = await setup([threeLines], { productTraits: { ...traits, getId: product => {
    // The second line is being added: the render that shows it is the one that takes the till away.
    if (looked.push(product.id) && product.id === 84) leaveTill();
    return traits.getId(product);
  } } });
  act(() => { void result.current.resume('parked'); });
  await waitFor(() => expect(looked).toContain(84));
  expect(Math.max(...lineCounts)).toBe(1);
  expect(await stored()).toEqual([threeLines]);
});

test('P4: the till reports a failed deletion and keeps the resumed sale out of Parked sales', async () => {
  const { result, lines } = await setup([parkedSale]);
  const { asked, reject } = holdDelete();
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(asked).toHaveBeenCalledExactlyOnceWith('parked'));
  // The lines are back and the record is still stored, but it is not drawn beside its own sale.
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(await stored()).toEqual([parkedSale]);
  expect(result.current.parked).toEqual([]);
  expect(result.current.summaries).toEqual([]);
  reject(new Error('disk full'));
  expect(await answer()).toBe(NOT_REMOVED);
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(await stored()).toEqual([parkedSale]);
  expect(result.current.parked).toEqual([]);
  expect(result.current.summaries).toEqual([]);
});

test('P5: of two sales resumed in the same moment the first comes back and the second stays parked', async () => {
  const { result, lines } = await setup([parkedSale, otherSale]);
  let second: Promise<string | null>;
  const first = press(() => {
    const resumed = result.current.resume('parked');
    second = result.current.resume('other');
    return resumed;
  });
  expect(await first()).toBeNull();
  expect(await second!).toBe(BUSY_PARKED);
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(await stored()).toEqual([otherSale]);
  await waitFor(() => expect(result.current.parked).toEqual([otherSale]));
});

test('P6: Park and a hold are refused until the last coupon of the sale coming back is checked', async () => {
  const coupon = byHand<string | null>();
  const applyCoupon = vi.fn(() => coupon.promise);
  const { result, lines } = await setup([{ ...parkedSale, coupons: ['ten'] }], { applyCoupon });
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(applyCoupon).toHaveBeenCalledTimes(1));
  await waitFor(async () => expect(await stored()).toEqual([]));
  expect(await press(() => result.current.park())()).toBe(BUSY);
  expect(await press(() => result.current.hold())()).toBe(BUSY);
  coupon.resolve(null);
  expect(await answer()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(await stored()).toEqual([]);
});

test('P7: a voided sale is stored before it comes back', async () => {
  const { result, lines } = await setup([]);
  const { asked, resolve } = holdDelete();
  const answer = press(() => result.current.resumeCart(parkedSale));
  await waitFor(() => expect(asked).toHaveBeenCalledExactlyOnceWith('parked'));
  expect(await stored()).toEqual([parkedSale]);
  resolve();
  expect(await answer()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(await stored()).toEqual([]);
});

test('P8 and P9: while a sale comes back, a voided one is stored and the same one pressed again is not', async () => {
  const coupon = byHand<string | null>();
  const applyCoupon = vi.fn(() => coupon.promise);
  const comingBack = { ...otherSale, coupons: ['ten'] };
  const { result, lines } = await setup([comingBack], { applyCoupon });
  const answer = press(() => result.current.resume('other'));
  await waitFor(() => expect(applyCoupon).toHaveBeenCalledTimes(1));
  expect(await press(() => result.current.resumeCart(comingBack))()).toBe(BUSY);
  expect(await stored()).toEqual([]);
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(BUSY_PARKED);
  coupon.resolve(null);
  expect(await answer()).toBeNull();
  expect(lines()).toEqual([['84', 1]]);
  expect(await stored()).toEqual([parkedSale]);
});

test('P10: a payment taken on the open sale while its copy is stored keeps it open, and once', async () => {
  const { result, openLine, payCash, lines } = await setup([parkedSale]);
  openLine();
  const { id } = result.current.sale.order;
  const { asked, resolve } = holdInsert();
  const answer = press(() => result.current.resume('parked'));
  expect(asked).toHaveBeenCalledTimes(1);
  payCash(100);
  expect(result.current.sale.order.payments).toHaveLength(1);
  // The sale coming back is not drawn, though its record is still stored.
  expect(result.current.parked).toEqual([]);
  expect(await stored()).toEqual([parkedSale]);
  resolve();
  expect(await answer()).toBe(CHANGED_RESUME);
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1]]);
  expect(result.current.sale.order.payments).toMatchObject([{ method: 'cash', amountMinor: 100 }]);
  expect(await stored()).toEqual([parkedSale]);
  await waitFor(() => expect(result.current.parked).toEqual([parkedSale]));
});

test('P11: a voided sale brought back over the receipt of a later one does not park the finished sale', async () => {
  const { result, openLine, lines } = await setup([]);
  openLine();
  const voided = parkCart(result.current.sale.order);
  act(() => result.current.sale.newSale());
  openLine();
  openLine();
  act(() => result.current.sale.startTender('cash'));
  act(() => { result.current.sale.addTender({ method: 'cash', amountMinor: 600 }); });
  await act(() => result.current.sale.complete());
  expect(result.current.sale.stage.kind).toBe('receipt');
  // The finished sale is still the order the builder holds.
  expect(lines()).toEqual([['80', 2]]);
  expect(await press(() => result.current.resumeCart(voided))()).toBeNull();
  expect(result.current.sale.stage.kind).toBe('cart');
  expect(lines()).toEqual([['80', 1]]);
  expect(result.current.sale.order.payments).toEqual([]);
  expect(await stored()).toEqual([]);
});

test('P10b: a sale that was partly paid before the press stays open, and once', async () => {
  const { result, openLine, payCash, lines } = await setup([parkedSale]);
  openLine();
  const { id } = result.current.sale.order;
  payCash(100);
  expect(await press(() => result.current.resume('parked'))()).toBe(`The sale could not be resumed: ${SALE_PARTLY_PAID} It is still in the parked sales.`);
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1]]);
  expect(result.current.sale.order.payments).toMatchObject([{ method: 'cash', amountMinor: 100 }]);
  expect(result.current.sale.stage.kind).toBe('tender');
  expect(await stored()).toEqual([parkedSale]);
});

test.each([
  ['P12: a resume', 'resume', [parkedSale], CHANGED_RESUME, 'after'],
  ['P15: a park', 'park', [], CHANGED, 'after'],
  // Finishing a sale that is already paid makes no new order object: only the receipt stage tells that the copy is out of date.
  ['P12b: a resume, pressed once the sale is paid,', 'resume', [parkedSale], CHANGED_RESUME, 'before'],
  ['P15b: a park, pressed once the sale is paid,', 'park', [], CHANGED, 'before'],
] as const)('%s keeps the receipt of a sale finished while its copy is stored, and no copy', async (_name, action, carts, sentence, paid) => {
  const { result, openLine, payCash, lines } = await setup([...carts]);
  openLine();
  if (paid === 'before') payCash(300);
  const { id } = result.current.sale.order;
  const { asked, resolve } = holdInsert();
  const answer = press(() => action === 'park' ? result.current.park() : result.current.resume('parked'));
  expect(asked).toHaveBeenCalledTimes(1);
  if (paid === 'after') payCash(300);
  await act(() => result.current.sale.complete());
  expect(result.current.sale.stage.kind).toBe('receipt');
  resolve();
  expect(await answer()).toBe(sentence);
  expect(result.current.sale.stage.kind).toBe('receipt');
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1]]);
  expect(result.current.sale.order.payments).toMatchObject([{ method: 'cash', amountMinor: 300 }]);
  expect(await stored()).toEqual(carts);
});

test.each([
  ['P13: a resume', 'resume', [parkedSale], CHANGED_RESUME],
  ['P16: a hold', 'hold', [], CHANGED],
] as const)('%s keeps the line added while the copy of the open sale is stored, and no copy', async (_name, action, carts, sentence) => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem, removeItem: () => {} });
  const { result, openLine, addColdBrew, lines } = await setup([...carts], { heldCartKey: 'held' });
  openLine();
  const { id } = result.current.sale.order;
  const { asked, resolve } = holdInsert();
  const answer = press<unknown>(() => action === 'hold' ? result.current.hold() : result.current.resume('parked'));
  expect(asked).toHaveBeenCalledTimes(1);
  addColdBrew();
  resolve();
  expect(await answer()).toBe(sentence);
  expect(result.current.sale.stage.kind).toBe('cart');
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1], ['84', 1]]);
  expect(result.current.sale.order.payments).toEqual([]);
  expect(await stored()).toEqual(carts);
  expect(setItem).not.toHaveBeenCalledWith('held', expect.anything());
});

// Opening a cash checkout makes no new order object: only the stage tells that the copy is out of date.
test.each([
  ['a resume', 'resume', [parkedSale], CHANGED_RESUME],
  ['a park', 'park', [], CHANGED],
  ['a hold', 'hold', [], CHANGED],
] as const)('%s keeps the checkout opened while the copy of the open sale is stored, and no copy', async (_name, action, carts, sentence) => {
  const { result, openLine, lines } = await setup([...carts], { heldCartKey: 'held' });
  openLine();
  if (action === 'park') sayAtTill('Still here');
  const { id } = result.current.sale.order;
  const { asked, resolve } = holdInsert();
  const answer = press<unknown>(() => action === 'resume' ? result.current.resume('parked') : result.current[action]());
  expect(asked).toHaveBeenCalledTimes(1);
  act(() => result.current.sale.startTender('cash'));
  resolve();
  expect(await answer()).toBe(sentence);
  if (action === 'park') expect(getToasts()).toMatchObject([{ title: 'Still here' }]);
  expect(result.current.sale.stage.kind).toBe('tender');
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1]]);
  expect(await stored()).toEqual(carts);
  expect(localStorage.getItem('held')).toBeNull();
});

test.each([
  ['its copy is deleted', false],
  ['the message is the same when its copy cannot be deleted', true],
])('P14: a new sale that throws keeps the open one, and %s', async (_name, deleteFails) => {
  // The real newSale() has no input that makes it throw, so the sale given to the hook is wrapped.
  const newSale = vi.fn(() => { throw new Error('no new sale'); });
  const { result, openLine, lines } = await setup([parkedSale], { newSale });
  openLine();
  const { id } = result.current.sale.order;
  const remove = vi.fn().mockRejectedValue(new Error('disk full'));
  if (deleteFails) {
    vi.spyOn(collection, 'findOne').mockReturnValue({ remove } as unknown as ReturnType<typeof collection.findOne>);
  }
  expect(await press(() => result.current.resume('parked'))()).toBe('no new sale');
  expect(newSale).toHaveBeenCalledTimes(1);
  expect(result.current.sale.stage.kind).toBe('cart');
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual([['80', 1]]);
  expect(result.current.sale.order.payments).toEqual([]);
  if (deleteFails) {
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await stored()).toHaveLength(2);
    expect(result.current.parked).toEqual([parkedSale]);
  } else expect(await stored()).toEqual([parkedSale]);
});

test('P17: paying and starting a new sale does not bring back the undeleted copy', async () => {
  const { result, payCash } = await setup([parkedSale]);
  const deletion = holdDelete();
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledWith('parked'));
  deletion.reject(new Error('disk full.'));
  expect(await answer()).toBe(NOT_REMOVED);
  payCash(parkedSale.totalMinor);
  await act(() => result.current.sale.complete());
  expect(result.current.sale.stage.kind).toBe('receipt');
  act(() => result.current.sale.newSale());
  expect(result.current.sale.stage.kind).toBe('cart');
  expect(result.current.parked).toEqual([]);
  expect(await stored()).toEqual([parkedSale]);
});

test('P18: resuming another sale over the receipt leaves neither sale in Parked sales', async () => {
  const { result, payCash, lines } = await setup([parkedSale, otherSale]);
  const deletion = holdDelete();
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledWith('parked'));
  deletion.reject(new Error('disk full'));
  expect(await answer()).toBe(NOT_REMOVED);
  vi.restoreAllMocks();
  expect(result.current.parked).toEqual([otherSale]);
  payCash(parkedSale.totalMinor);
  await act(() => result.current.sale.complete());
  expect(result.current.sale.stage.kind).toBe('receipt');
  expect(await press(() => result.current.resume('other'))()).toBeNull();
  expect(lines()).toEqual([['84', 1]]);
  expect(result.current.parked).toEqual([]);
  expect(await stored()).toEqual([parkedSale]);
});

test('P19: the coupon is checked during deletion but completion and the answer wait for it', async () => {
  const cart = { ...parkedSale, coupons: ['ten'] };
  const applyCoupon = vi.fn(async () => null);
  const { result, say } = await setup([cart], { applyCoupon });
  const deletion = holdDelete();
  const answered = vi.fn();
  const answer = press(() => result.current.resume('parked').then(value => { answered(value); return value; }));
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledExactlyOnceWith('parked'));
  await waitFor(() => expect(applyCoupon).toHaveBeenCalledExactlyOnceWith('ten'));
  expect(await stored()).toEqual([cart]);
  expect(result.current.parked).toEqual([]);
  expect(say).not.toHaveBeenCalled();
  expect(answered).not.toHaveBeenCalled();
  deletion.resolve();
  expect(await answer()).toBeNull();
  expect(say).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(await stored()).toEqual([]);
});

test('P20: restarting deletes the leftover copy without drawing it even once', async () => {
  const { result, unmount } = await setup([parkedSale]);
  const deletion = holdDelete();
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledWith('parked'));
  deletion.reject(new Error('disk full'));
  expect(await answer()).toBe(NOT_REMOVED);
  expect(await stored()).toEqual([parkedSale]);
  unmount();
  vi.restoreAllMocks();
  const { parkedRenders } = await setup([]);
  await waitFor(async () => expect(await stored()).toEqual([]));
  expect(parkedRenders.flat()).toEqual([]);
});

test('P21: a changed open sale stays open and its undeleted copy is hidden', async () => {
  const { result, openLine, addColdBrew, lines } = await setup([parkedSale]);
  openLine();
  const insert = holdInsert();
  const deletion = holdDelete();
  const answer = press(() => result.current.resume('parked'));
  expect(insert.asked).toHaveBeenCalledTimes(1);
  addColdBrew();
  insert.resolve();
  const copy = insert.asked.mock.calls[0][0] as ParkedCart;
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledExactlyOnceWith(copy.id));
  deletion.reject(new Error('disk full'));
  expect(await answer()).toBe('disk full');
  expect(lines()).toEqual([['80', 1], ['84', 1]]);
  expect(await stored()).toHaveLength(2);
  expect(result.current.parked).toEqual([parkedSale]);
});

const TEN_REMOVED = 'Coupon ten was removed: it has expired.';
const GONE = 'Flat White is no longer in the catalogue.';
const goneLine = { ...parkedSale.lines[0], productId: '9999', variantId: '9999', name: 'Flat White' };
const refuseCoupon = async () => 'it has expired';

test.each([
  ['P22: a refused coupon', parkedSale.lines, `${TEN_REMOVED} ${NOT_REMOVED}`],
  ['P23: a product that is gone, a refused coupon', [goneLine, ...parkedSale.lines], `${GONE} ${TEN_REMOVED} ${NOT_REMOVED}`],
])('%s and a failed deletion are one answer, after the older message is cleared', async (_name, cartLines, sentences) => {
  const cart = { ...parkedSale, lines: cartLines, coupons: ['ten'] };
  const { result, openLine, lines, parkedRenders, say } = await setup([cart], { applyCoupon: refuseCoupon });
  openLine();
  const deletion = holdDelete();
  const saidAtAnswer = vi.fn();
  const before = parkedRenders.length;
  const answer = press(() => result.current.resume('parked').then(value => { saidAtAnswer(say.mock.calls.slice()); return value; }));
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledExactlyOnceWith('parked'));
  expect(say).not.toHaveBeenCalled();
  deletion.reject(new Error('disk full'));
  expect(await answer()).toBe(sentences);
  expect(saidAtAnswer).toHaveBeenCalledExactlyOnceWith([[undefined]]);
  expect(say).toHaveBeenCalledTimes(1);
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  // The sale that was open is still parked, and the one that came back was not drawn for even one render.
  expect(await stored()).toHaveLength(2);
  expect(result.current.parked).toMatchObject([{ totalMinor: 300, lines: [{ productId: '80', quantity: 1 }] }]);
  expect(parkedRenders.slice(before).flat().filter(({ id }) => id === 'parked')).toEqual([]);
});

test('P24: a held sale that comes back by itself says both troubles in one message', async () => {
  localStorage.setItem('held', 'parked');
  const deletion = holdDelete();
  const { say, lines } = await setup([{ ...parkedSale, coupons: ['ten'] }], { applyCoupon: refuseCoupon, heldCartKey: 'held' });
  await waitFor(() => expect(deletion.asked).toHaveBeenCalledExactlyOnceWith('parked'));
  deletion.reject(new Error('disk full'));
  await waitFor(() => expect(say).toHaveBeenCalledTimes(2));
  expect(say.mock.calls).toEqual([[undefined], [`${TEN_REMOVED} ${NOT_REMOVED}`]]);
  expect(getToasts()).toMatchObject([{ title: `${TEN_REMOVED} ${NOT_REMOVED}` }]);
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
});

test('P25: a new sale started while a coupon is checked hears of the product and the copy, not of the coupon', async () => {
  const coupon = byHand<string | null>();
  const applyCoupon = vi.fn(() => coupon.promise);
  const { result } = await setup([{ ...parkedSale, lines: [goneLine, ...parkedSale.lines], coupons: ['ten'] }], { applyCoupon });
  const deletion = holdDelete();
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(applyCoupon).toHaveBeenCalledTimes(1));
  deletion.reject(new Error('disk full'));
  act(() => result.current.sale.newSale());
  coupon.resolve('the sale has changed');
  expect(await answer()).toBe(`${GONE} ${NOT_REMOVED}`);
});

/** A $10 sale the library parked, `more` beside it; `payments` is what it holds. */
function draftOf(id: string, more: object = {}) {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  for (const { productId, variantId, name, quantity, price } of parkedSale.lines) {
    builder.addLine({ productId, variantId, name, quantity, unitPrice: { amount: price!.unitMinor, currency: 'USD' } });
  }
  return { id, data: JSON.stringify({ ...builder.getSnapshot(), id, ...more }), parkedAt: parkedSale.parkedAt };
}
const four = { id: 'four', method: 'cash', amountMinor: 400, tenderedMinor: 400, changeMinor: 0, currency: 'USD', takenAt: parkedSale.parkedAt };
const HELD = { payments: [four] };
const ENTERED = { enteredPayment: { paymentId: 'four', method: 'cash', amountMinor: 400, at: parkedSale.parkedAt } };
const PAYING = 'Finish or cancel the payment first.';

test.each([
  [28, 'park', 'refuses'], [28, 'park', 'throws'], [29, 'hold', 'refuses'], [29, 'hold', 'throws'],
] as const)('row %i: %s retires the copy when newSale %s', async (_, action, failure) => {
  const newSale = vi.fn(() => { if (failure === 'throws') throw new Error('busy'); return SALE_SAVING; });
  const { result, openLine, addColdBrew, lines } = await setup([], { newSale, heldCartKey: 'held' });
  openLine(); openLine(); addColdBrew();
  if (action === 'park') sayAtTill('Still here');
  const id = result.current.sale.order.id;
  const write = vi.spyOn(localStorage, 'setItem');
  let answer: unknown;
  await act(async () => { answer = await result.current[action](); });
  expect(newSale).toHaveBeenCalledOnce();
  expect(await stored()).toEqual([]);
  expect(answer).toBe('The open sale could not be left. Try again in a moment.');
  if (action === 'park') expect(getToasts()).toMatchObject([{ title: 'Still here' }]);
  expect(write).not.toHaveBeenCalledWith('held', expect.anything());
  expect(localStorage.getItem('held')).toBeNull();
  expect(result.current.sale.order.id).toBe(id);
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
});

/** The till with the library's drafts beside the stored carts. The default customer is Guest until `setDefault`. */
async function setupDrafts(rows: ReturnType<typeof draftOf>[], catalogueReady = true, customerTaxIdsCopied?: true, registerClosed = false, heldCartKey?: string,
  parkedCartsMissing = false) {
  const { drafts } = await db.addCollections({ drafts: { schema: orderDraftSchema } });
  await drafts.bulkInsert(rows);
  const resumingRenders: boolean[] = [];
  const { result } = renderHook(() => {
    const [defaultCustomer, setDefaultCustomer] = useState<CustomerSummary | null>(null);
    const lateDefault = useLateDefault(defaultCustomer);
    const { sale, setMarked } = useMark(useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2, customerTaxIdsCopied }, drafts,
      defaultCustomer: lateDefault.given }));
    const store = useParkedCarts(parkedCartsMissing ? undefined : collection);
    const cartRestore = useCartRestore(sale, products, traits, 'USD');
    const till = useParkAndResume(sale, { store, cartRestore, heldCartKey, storeWait: undefined, catalogueReady, registerClosed, registerUnbound: false, parkedCartsMissing, say: sayAtTill,
      drafts: { collection: drafts, parked: useParkedDrafts(drafts) } });
    lateDefault.follow(sale, till.currentOpenedAt !== undefined);
    resumingRenders.push(till.resuming);
    return { sale, setMarked, setDefaultCustomer, given: lateDefault.given, ...till };
  }, { wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, { ratesPpm: {}, pricesIncludeTax: false, children }) });
  await waitFor(() => expect(result.current.parked).toHaveLength(rows.length));
  return { result, drafts, resumingRenders,
    setDefault: (customer: CustomerSummary) => act(() => result.current.setDefaultCustomer(customer)),
    finishElsewhere: () => act(() => result.current.setMarked(result.current.sale.order.id)),
    draftIds: async () => (await drafts.find().exec()).map(doc => doc.id).sort(),
    addColdBrew: () => act(() => { result.current.sale.add(catalogueEntries([products.find(({ id }) => id === 84)!], traits, { currency: 'USD' })[0], traits); }),
    lines: () => result.current.sale.order.lineItems.map(line => [line.productId, line.quantity]) };
}

test('D1: a parked draft comes back into an empty cart with its payment, before the catalogue is ready', async () => {
  const { result, lines, draftIds } = await setupDrafts([draftOf('draft', HELD)], false);
  expect(result.current.summaries).toMatchObject([{ id: 'draft', itemCount: 3, totalMinor: 1000 }]);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(result.current.sale.order.payments.map(p => p.amountMinor)).toEqual([400]);
  expect([result.current.parked, result.current.currentOpenedAt, await draftIds()]).toEqual([[], parkedSale.parkedAt, ['draft']]);
});

test('resuming a parked draft into an empty cart dismisses the old till message', async () => {
  const { result } = await setupDrafts([draftOf('draft')]);
  sayAtTill('Old message');
  expect(said()).toEqual(['Old message']);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect(said()).toEqual([]);
});

test('D2: a parked draft takes the place of the open sale, which is parked', async () => {
  const { result, lines, addColdBrew, draftIds } = await setupDrafts([draftOf('draft')]);
  addColdBrew();
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  await waitFor(() => expect(result.current.parked).toMatchObject([{ totalMinor: 400 }]));
  expect([await stored(), await draftIds()]).toMatchObject([[{ totalMinor: 400 }], []]);
});

test('D3: the refusal of a draft is the answer, and both sales are kept', async () => {
  const { result, addColdBrew, draftIds } = await setupDrafts([draftOf('draft', { currency: 'EUR' })]);
  addColdBrew();
  expect(await press(() => result.current.resume('draft'))()).toBe('That parked sale is in another currency');
  await waitFor(() => expect(result.current.parked.map(cart => cart.totalMinor).sort()).toEqual([1000, 400]));
  expect([await stored(), await draftIds()]).toMatchObject([[{ totalMinor: 400 }], ['draft']]);
});

test('885 row 12: opening a stored draft is refused while the open sale holds only a fee', async () => {
  const { result, lines, addColdBrew, draftIds } = await setupDrafts([draftOf('draft')]);
  act(() => { result.current.sale.addFee({ name: 'Service', amountMinor: 500 }); });
  const { id } = result.current.sale.order;
  expect(await press(() => result.current.resume('draft'))()).toBe('This sale has a fee but no products yet. Add a product to park it.');
  expect(result.current.sale.order).toMatchObject({ id, fees: [{ name: 'Service', amountMinor: 500 }] });
  expect(await draftIds()).toEqual(['draft']);
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['draft']));
  // The sentence's way forward works: with a product the open sale is parked and the draft opens.
  addColdBrew();
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
});

test('81t row 23: a new default customer waits while the blank sale has typed tax ids', async () => {
  const typedId = [{ type: 'eu_vat', value: 'DE123456789', country: 'DE' }];
  const { result, setDefault } = await setupDrafts([], true, true);
  setDefault({ id: '7', name: 'Bob' });
  const { id } = result.current.sale.order;
  act(() => { expect(result.current.sale.setTaxIds(typedId)).toBe(true); });
  setDefault({ id: '9', name: 'Cy' });
  expect(result.current.sale.order.customer).toStrictEqual({ id: '7', name: 'Bob', taxIds: typedId, taxIdSource: 'sale' });
  expect(result.current.sale.order.id).toBe(id);
  // The next sale has the new default, and none of the ids.
  act(() => result.current.sale.newSale());
  expect(result.current.sale.order.customer).toStrictEqual({ id: '9', name: 'Cy' });
});

test('#873 row 24: a draft that cannot be deleted leaves a fresh sale with the default customer of now, and of later', async () => {
  const bob = { id: '7', name: 'Bob' };
  const { result, drafts, lines, addColdBrew, draftIds, setDefault } = await setupDrafts([draftOf('draft')]);
  const removing = vi.fn(async (_row: { id: string }) => {}).mockRejectedValueOnce(new Error('disk full'));
  drafts.preRemove(removing, false);
  addColdBrew();
  const { id } = result.current.sale.order;
  const { asked, resolve } = holdInsert();
  const answer = press(() => result.current.resume('draft'));
  expect(asked).toHaveBeenCalledOnce();
  setDefault(bob);
  // Bob is drawn while the open sale is still a Guest's, and still there: its copy is not stored yet.
  expect(result.current.given).toEqual(bob);
  expect([result.current.sale.order.id, result.current.sale.order.customer ?? null, lines()]).toEqual([id, null, [['84', 1]]]);
  expect([await stored(), removing.mock.calls]).toEqual([[], []]);
  resolve();
  expect(await answer()).toBe('disk full');
  expect(removing.mock.calls.map(([row]) => row.id)).toEqual(['draft']);
  expect(await stored()).toMatchObject([{ totalMinor: 400, lines: [{ productId: '84', quantity: 1 }] }]);
  expect(await draftIds()).toEqual(['draft']);
  expect(lines()).toEqual([]);
  expect([id, 'draft']).not.toContain(result.current.sale.order.id);
  expect(result.current.sale.order.customer?.id).toBe('7');
  // Nobody touched the fresh sale, so it follows the next default too.
  setDefault({ id: '9', name: 'Cy' });
  expect(result.current.sale.order.customer?.id).toBe('9');
  expect(lines()).toEqual([]);
});

test('row 44: park leaves the till message during a payment', async () => {
  const { result } = await setupDrafts([draftOf('draft', ENTERED)]);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  sayAtTill('Still here');
  expect(await press(() => result.current.park())()).toBe(PAYING);
  expect(getToasts()).toMatchObject([{ title: 'Still here' }]);
});

test.each([['held', HELD], ['entered', ENTERED]])('D4: with a payment %s, the open sale is never parked, held or replaced', async (_kind, more) => {
  const { result, lines, draftIds } = await setupDrafts([draftOf('draft', more), draftOf('waiting')]);
  await collection.insert(otherSale);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  await waitFor(() => expect(result.current.parked).toHaveLength(2));
  for (const leave of [() => result.current.park(), () => result.current.hold(), () => result.current.resume('waiting'),
    () => result.current.resume('other')]) {
    expect(await press<unknown>(leave)()).toBe(PAYING);
  }
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect([await stored(), await draftIds()]).toEqual([[otherSale], ['draft', 'waiting']]);
  expect(result.current.parked.map(cart => cart.id)).not.toContain('draft');
});

test.each([['held', HELD], ['entered', ENTERED]])('row 38: %s takes precedence over sync, including Undo', async (_, more) => {
  const { result, lines } = await setupDrafts([draftOf('draft', more)], false);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  await act(async () => { await collection.insert(otherSale); });
  await waitFor(() => expect(result.current.parked).toHaveLength(1));
  expect(await press(() => result.current.resume('other'))()).toBe(PAYING);
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(PAYING);
  expect(await stored()).toEqual(expect.arrayContaining([parkedSale, otherSale]));
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
});

test('D5: the open sale is not listed as parked, and hold() answers once its draft is gone', async () => {
  const { result, drafts, addColdBrew } = await setupDrafts([]);
  addColdBrew();
  const { id } = result.current.sale.order;
  await act(async () => { await drafts.bulkInsert([draftOf(id), draftOf('waiting')]); });
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['waiting']));
  const answered = vi.fn();
  const answer = press(() => result.current.hold().then(held => { answered(); return held; }));
  await waitFor(() => expect(result.current.sale.order.lineItems).toEqual([]));
  expect(await stored()).toHaveLength(1);
  expect(answered).not.toHaveBeenCalled();
  await act(async () => { await drafts.findOne(id).remove(); });
  expect(await answer()).toMatchObject({ totalMinor: 400 });
});

test('D6: hold() waits two seconds at most for a draft that stays', async () => {
  const { result, drafts, addColdBrew } = await setupDrafts([]);
  addColdBrew();
  await act(async () => { await drafts.insert(draftOf(result.current.sale.order.id)); });
  const started = performance.now();
  expect(await new Promise(resolve => { act(() => { void result.current.hold().then(resolve); }); })).toMatchObject({ totalMinor: 400 });
  expect(performance.now() - started).toBeGreaterThan(1_900);
}, 4_500);

// #817b: a sale finished as another order is cleared, never stored. The row numbers are the money table of its spec.
test.each([
  ['row 1: no payment', false], ['row 2: only a voided payment', true],
])('817b %s: New order clears the finished sale', async (_name, voided) => {
  const { result, openLine, payCash, lines, finishElsewhere } = await setup([]);
  openLine();
  if (voided) {
    payCash(100);
    act(() => { result.current.sale.voidTender(result.current.sale.order.payments[0].id); });
    act(() => result.current.sale.cancelTender());
    expect(result.current.sale.order.payments).toMatchObject([{ status: 'voided' }]);
  }
  const { id } = result.current.sale.order;
  finishElsewhere();
  expect(await press(() => result.current.park())()).toBeNull();
  expect([said(), await stored(), lines(), result.current.sale.order.payments]).toEqual([[CLEARED], [], [], []]);
  expect(result.current.sale.order.id).not.toBe(id);
});

test.each(['park', 'hold', 'other', 'waiting'] as const)('817b row 3: with $4.00 held on the finished sale, %s is refused and changes nothing', async way => {
  const { result, lines, draftIds, finishElsewhere } = await setupDrafts([draftOf('draft', HELD), draftOf('waiting')]);
  await collection.insert(otherSale);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  await waitFor(() => expect(result.current.parked).toHaveLength(2));
  finishElsewhere();
  expect(await press<unknown>(() => way === 'park' || way === 'hold' ? result.current[way]() : result.current.resume(way))()).toBe(PAYING);
  expect([said(), await stored(), await draftIds(), lines()]).toEqual([[], [otherSale], ['draft', 'waiting'], ESPRESSO_AND_COLD_BREW]);
  expect(result.current.parked.map(cart => cart.id)).not.toContain('draft');
  expect(result.current.sale.order).toMatchObject({ id: 'draft', payments: [{ amountMinor: 400 }] });
});

test('817b row 4: a parked cart comes back over the finished sale, which is cleared', async () => {
  const { result, openLine, lines, finishElsewhere } = await setup([parkedSale]);
  openLine();
  finishElsewhere();
  expect(await press(() => result.current.resume('parked'))()).toBeNull();
  expect([said(), await stored(), lines()]).toEqual([[CLEARED], [], ESPRESSO_AND_COLD_BREW]);
});

test('817b row 5: a parked draft comes back over the finished sale, which is cleared', async () => {
  const { result, addColdBrew, lines, finishElsewhere } = await setupDrafts([draftOf('draft')]);
  addColdBrew();
  finishElsewhere();
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect([said(), await stored(), lines()]).toEqual([[CLEARED], [], ESPRESSO_AND_COLD_BREW]);
  expect(result.current.sale.order.id).toBe('draft');
});

test('817b row 6: hold() clears the finished sale and leaves nothing to come back', async () => {
  const { result, openLine, lines, finishElsewhere } = await setup([], { heldCartKey: 'held' });
  openLine();
  finishElsewhere();
  expect(await press(() => result.current.hold())()).toBeUndefined();
  expect([said(), await stored(), lines(), localStorage.getItem('held')]).toEqual([[CLEARED], [], [], null]);
});

test('817b row 6: hold() of a finished sale answers once its draft is gone', async () => {
  const { result, drafts, addColdBrew, finishElsewhere } = await setupDrafts([]);
  addColdBrew();
  const { id } = result.current.sale.order;
  await act(async () => { await drafts.insert(draftOf(id)); });
  finishElsewhere();
  const answered = vi.fn();
  const answer = press(() => result.current.hold().then(answered));
  await waitFor(() => expect(result.current.sale.order.lineItems).toEqual([]));
  expect(await stored()).toEqual([]);
  expect(answered).not.toHaveBeenCalled();
  await act(async () => { await drafts.findOne(id).remove(); });
  await answer();
  expect(answered).toHaveBeenCalledExactlyOnceWith(undefined);
  expect([said(), await stored()]).toEqual([[CLEARED], []]);
});

test('817b row 9: a sale finished while its copy is stored keeps no copy, and the next press clears it', async () => {
  const { result, openLine, lines, finishElsewhere } = await setup([]);
  openLine();
  const { id } = result.current.sale.order;
  const { asked, resolve } = holdInsert();
  const answer = press(() => result.current.park());
  expect(asked).toHaveBeenCalledTimes(1);
  finishElsewhere();
  resolve();
  expect(await answer()).toBe(CHANGED);
  expect([said(), await stored(), lines(), result.current.sale.order.id]).toEqual([[], [], [['80', 1]], id]);
  expect(await press(() => result.current.park())()).toBeNull();
  expect([said(), await stored(), lines()]).toEqual([[CLEARED], [], []]);
  expect(asked).toHaveBeenCalledTimes(1);
});

test('817b row 10: a finished sale the till cannot leave stays open, and no copy is stored', async () => {
  const { result, openLine, lines, finishElsewhere } = await setup([], { newSale: () => SALE_SAVING });
  openLine();
  const { id } = result.current.sale.order;
  finishElsewhere();
  expect(await press(() => result.current.park())()).toBe('The open sale could not be left. Try again in a moment.');
  expect([said(), await stored(), lines(), result.current.sale.order.id]).toEqual([[], [], [['80', 1]], id]);
});

const STARTING = 'The till is still starting. Try again in a moment.';
const STARTING_PARKED = 'The till is still starting. The sale is in Parked sales: resume it in a moment.';
const UNBOUND_PARKED = 'This device has no register yet. The sale is in Parked sales: choose a register, then resume it.';

test('#1062 U-1: a held sale waits for a register, then comes back by itself', async () => {
  localStorage.setItem('held', 'parked');
  const till = { registerUnbound: true };
  const { lines, rerender, say } = await setup([parkedSale], { heldCartKey: 'held', till });
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
  expect([lines(), await stored(), localStorage.getItem('held'), say.mock.calls]).toEqual([[], [parkedSale], 'parked', []]);
  till.registerUnbound = false;
  rerender();
  await waitFor(() => expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW));
  await waitFor(async () => expect(await stored()).toEqual([]));
  expect(localStorage.getItem('held')).toBeNull();
});

test.each(['an empty cart', 'a line in the cart'])('#1062 U-2: without a register Undo parks the sale with %s', async cart => {
  const { result, lines, openLine } = await setup([], { till: { registerUnbound: true } });
  if (cart === 'a line in the cart') openLine();
  const before = lines();
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(UNBOUND_PARKED);
  expect([lines(), await stored()]).toEqual([before, [parkedSale]]);
});

test('#1062 U-3 guard: the opening store takes precedence over the missing register', async () => {
  const { result } = await setup([], { till: { registerUnbound: true, storeWait: 'opening' } });
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(STARTING_PARKED);
});

test('#1062 U-4: the missing register takes precedence over the syncing catalogue', async () => {
  const { result } = await setup([], { till: { registerUnbound: true, catalogueReady: false } });
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(UNBOUND_PARKED);
});

test('#964 P-1: while the order store is not there a parked sale is not taken up', async () => {
  const { result, lines } = await setup([parkedSale], { till: { storeWait: 'opening' } });
  expect(await press(() => result.current.resume('parked'))()).toBe(STARTING);
  expect([lines(), await stored(), result.current.parked]).toEqual([[], [parkedSale], [parkedSale]]);
});

test('#964 P-2: while the order store is not there Undo of a void stores the sale in Parked sales', async () => {
  const { result, lines } = await setup([], { till: { storeWait: 'opening' } });
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(STARTING_PARKED);
  expect([lines(), await stored()]).toEqual([[], [parkedSale]]);
});

test('#964 P-3: a held sale waits for the order store, then comes back by itself', async () => {
  localStorage.setItem('held', 'parked');
  const till: { storeWait?: 'opening' | 'stuck' } = { storeWait: 'opening' };
  const { lines, rerender, say } = await setup([parkedSale], { heldCartKey: 'held', till });
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
  expect([lines(), await stored(), localStorage.getItem('held'), say.mock.calls]).toEqual([[], [parkedSale], 'parked', []]);
  till.storeWait = undefined;
  rerender();
  await waitFor(() => expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW));
  await waitFor(async () => expect(await stored()).toEqual([]));
  expect(localStorage.getItem('held')).toBeNull();
});

test('#964 P-4: with the order store and the catalogue both not there the till is what waits', async () => {
  const { result } = await setup([parkedSale], { till: { storeWait: 'opening', catalogueReady: false } });
  expect(await press(() => result.current.resume('parked'))()).toBe(STARTING);
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(STARTING_PARKED);
});

const STUCK = "This till can't open parked sales right now.";
test.each([['an empty cart', ''], ['a line in the cart', ' The items in this cart will have to be added again.']])(
  '#964 P-5: while the check of the drafts is stuck a parked sale is not taken up, with %s', async (_cart, tail) => {
  const { result, lines, openLine } = await setup([parkedSale], { till: { storeWait: 'stuck' } });
  if (tail) openLine();
  expect(await press(() => result.current.resume('parked'))()).toBe(`${STUCK} Reload the page, then resume the sale.${tail}`);
  expect([lines(), await stored(), result.current.parked]).toEqual([tail ? [['80', 1]] : [], [parkedSale], [parkedSale]]);
});

test.each([['an empty cart', ''], ['a line in the cart', ' The items in this cart will have to be added again.']])(
  '#964 P-6: while the check of the drafts is stuck Undo of a void stores the sale in Parked sales, with %s', async (_cart, tail) => {
  const { result, lines, openLine } = await setup([], { till: { storeWait: 'stuck' } });
  if (tail) openLine();
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBe(`${STUCK} The sale is in Parked sales: reload the page, then resume it.${tail}`);
  expect([lines(), await stored()]).toEqual([tail ? [['80', 1]] : [], [parkedSale]]);
});

test('#964 P-7: a held sale waits while the store opens and while the check is stuck, then comes back by itself', async () => {
  localStorage.setItem('held', 'parked');
  const till: { storeWait?: 'opening' | 'stuck' } = { storeWait: 'opening' };
  const page = await setup([parkedSale], { heldCartKey: 'held', till });
  for (const wait of ['opening', 'stuck'] as const) {
    till.storeWait = wait;
    page.rerender();
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
    expect([wait, page.lines(), await stored(), localStorage.getItem('held'), page.say.mock.calls]).toEqual([wait, [], [parkedSale], 'parked', []]);
  }
  till.storeWait = undefined;
  page.rerender();
  await waitFor(() => expect(page.lines()).toEqual(ESPRESSO_AND_COLD_BREW));
  await waitFor(async () => expect(await stored()).toEqual([]));
  expect(localStorage.getItem('held')).toBeNull();
});

// #1060: the strip of open orders waits with scrolling while `resuming`.
/** The values one after another, each run of the same one once. */
const changes = (values: boolean[]) => values.filter((value, index) => value !== values[index - 1]);

test('#1060 H-1: resuming holds while the open sale is empty, and ends with the last line, before the coupon is answered', async () => {
  const coupon = byHand<string | null>();
  const applyCoupon = vi.fn(() => coupon.promise);
  const { result, openLine, lines, lineCounts, resumingRenders } = await setup([{ ...parkedSale, coupons: ['ten'] }], { applyCoupon });
  openLine();
  const from = lineCounts.length;
  const answer = press(() => result.current.resume('parked'));
  await waitFor(() => expect(applyCoupon).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(result.current.resuming).toBe(false));
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  const whileEmpty = resumingRenders.slice(from).filter((_, index) => lineCounts[from + index] === 0);
  expect(whileEmpty.length).toBeGreaterThan(0);
  expect(whileEmpty).not.toContain(false);
  coupon.resolve(null);
  expect(await answer()).toBeNull();
  expect(changes(resumingRenders.slice(from))).toEqual([true, false]);
});

test('#1060 H-2: a resume that breaks ends resuming', async () => {
  const { result, openLine, resumingRenders } = await setup([parkedSale], { productTraits: brokenTraits });
  openLine();
  const from = resumingRenders.length;
  expect(await press(() => result.current.resume('parked'))()).toContain('broken product');
  await waitFor(() => expect(result.current.resuming).toBe(false));
  expect(changes(resumingRenders.slice(from))).toEqual([true, false]);
});

test('#1060 H-3: a second resume is refused and leaves resuming as it is until the first sale is back', async () => {
  const { result, openLine, lines, resumingRenders } = await setup([parkedSale, otherSale]);
  openLine();
  const { resolve } = holdInsert();
  const from = resumingRenders.length;
  const first = press(() => result.current.resume('parked'));
  expect(await press(() => result.current.resume('other'))()).toBe(BUSY_PARKED);
  expect(result.current.resuming).toBe(true);
  resolve();
  expect(await first()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(changes(resumingRenders.slice(from))).toEqual([true, false]);
});

test('guard: #1060 H-4: parking is not resuming, also not when a resume is refused meanwhile', async () => {
  const { result, openLine, lines, resumingRenders } = await setup([parkedSale]);
  openLine();
  const { resolve } = holdInsert();
  const parking = press(() => result.current.park());
  expect(await press(() => result.current.resume('parked'))()).toBe(BUSY_PARKED);
  resolve();
  expect(await parking()).toBeNull();
  expect(lines()).toEqual([]);
  expect(resumingRenders).not.toContain(true);
});

test('#1060 H-5: resuming holds while a parked draft takes the place of the open sale', async () => {
  const { result, addColdBrew, lines, resumingRenders } = await setupDrafts([draftOf('draft')]);
  addColdBrew();
  const from = resumingRenders.length;
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect(lines()).toEqual(ESPRESSO_AND_COLD_BREW);
  expect(changes(resumingRenders.slice(from))).toEqual([true, false]);
});

/** Long enough for a park that should not happen to reach the store. */
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));

test('#1057: a register that closes parks the unpaid sale, and nothing is said', async () => {
  const till = { registerClosed: false };
  const { result, rerender, openLine, addColdBrew, lines } = await setup([], { till });
  openLine(); openLine(); addColdBrew();
  till.registerClosed = true;
  rerender();
  await waitFor(() => expect(result.current.parked).toHaveLength(1));
  await settle();
  expect(await stored()).toMatchObject([{ totalMinor: 1000, lines: [{ productId: '80', quantity: 2 }, { productId: '84', quantity: 1 }] }]);
  expect([lines(), said()]).toEqual([[], []]);
});

test('#1057 D-1: the automatic park leaves the till\'s message alone', async () => {
  const till = { registerClosed: false };
  const { rerender, openLine, lines, say } = await setup([], { till });
  openLine();
  act(() => { sayAtTill('Open the register to take payment.'); });
  till.registerClosed = true;
  rerender();
  await waitFor(async () => expect(await stored()).toHaveLength(1));
  await waitFor(() => expect(lines()).toEqual([]));
  await settle();
  expect([say.mock.calls, said()]).toEqual([[], ['Open the register to take payment.']]);
});

test('#1057 D-3: a sale refused at one close is tried again at the next', async () => {
  const till = { registerClosed: true };
  const { result, rerender, openLine, lines, say } = await setup([], { till });
  const insert = vi.spyOn(collection, 'insert').mockRejectedValueOnce(new Error('disk full'));
  openLine();
  const { order } = result.current.sale;
  await waitFor(() => expect(say.mock.calls).toEqual([['disk full']]));
  rerender();
  await settle();
  expect([insert.mock.calls.length, await stored()]).toEqual([1, []]);
  till.registerClosed = false;
  rerender();
  await settle();
  expect(result.current.sale.order).toBe(order);
  till.registerClosed = true;
  rerender();
  await waitFor(() => expect(lines()).toEqual([]));
  await settle();
  expect(await stored()).toMatchObject([{ totalMinor: 300 }]);
  expect([insert.mock.calls.length, say.mock.calls]).toEqual([2, [['disk full']]]);
});

test('#1057 C-4: counting, loading or an open register park nothing', async () => {
  const { rerender, openLine, lines, say } = await setup([], { till: { registerClosed: false } });
  openLine();
  rerender();
  await settle();
  expect([await stored(), lines(), say.mock.calls]).toEqual([[], [['80', 1]], []]);
});

test('#1057 C-5: a closed register parks the sale once the running park or resume has ended', async () => {
  const till = { registerClosed: false };
  const { result, rerender, addColdBrew, lines } = await setup([parkedSale], { till });
  addColdBrew();
  const { asked, resolve } = holdInsert();
  const answer = press(() => result.current.resume('parked'));
  expect(asked).toHaveBeenCalledTimes(1);
  till.registerClosed = true;
  rerender();
  await settle();
  expect([asked.mock.calls.length, lines()]).toEqual([1, [['84', 1]]]);
  resolve();
  expect(await answer()).toBeNull();
  await waitFor(() => expect(result.current.parked.map(cart => cart.totalMinor).sort()).toEqual([1000, 400]));
  await settle();
  expect((await stored()).map(cart => cart.lines.map(line => [line.productId, line.quantity])))
    .toEqual(expect.arrayContaining([[['84', 1]], ESPRESSO_AND_COLD_BREW]));
  expect([(await stored()).length, asked.mock.calls.length, lines(), said()]).toEqual([2, 2, [], []]);
});

test('#1057 C-6: a store that refuses the copy says so once and keeps the sale', async () => {
  const till = { registerClosed: false };
  const { result, rerender, openLine, addColdBrew, lines, say } = await setup([], { till });
  openLine();
  const { id } = result.current.sale.order;
  const insert = vi.spyOn(collection, 'insert').mockRejectedValue(new Error('disk full'));
  till.registerClosed = true;
  rerender();
  await waitFor(() => expect(say).toHaveBeenCalled());
  for (let i = 0; i < 3; i++) { rerender(); await settle(); }
  expect([say.mock.calls, insert.mock.calls.length]).toEqual([[['disk full']], 1]);
  expect([result.current.sale.order.id, lines(), await stored()]).toEqual([id, [['80', 1]], []]);
  insert.mockRestore();
  addColdBrew();
  await waitFor(async () => expect(await stored()).toMatchObject([{ totalMinor: 700 }]));
  await waitFor(() => expect(lines()).toEqual([]));
});

test.each([['standing', HELD], ['entered', ENTERED]])('#1057 C-7: a sale with a payment stays in the till (%s)', async (_kind, more) => {
  const { result, lines } = await setupDrafts([draftOf('draft', more)], true, undefined, true);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  await settle();
  expect([result.current.sale.order.id, lines(), await stored(), said()]).toEqual(['draft', ESPRESSO_AND_COLD_BREW, [], []]);
});

test('#1057 C-7: a sale with a payment stays in the till (voided)', async () => {
  const till = { registerClosed: false };
  const { result, rerender, openLine, payCash, lines, say } = await setup([], { till });
  openLine();
  payCash(100);
  act(() => { result.current.sale.voidTender(result.current.sale.order.payments[0].id); });
  act(() => result.current.sale.cancelTender());
  expect(result.current.sale.order.payments).toMatchObject([{ status: 'voided' }]);
  till.registerClosed = true;
  rerender();
  await settle();
  expect([result.current.sale.stage.kind, lines(), await stored(), say.mock.calls]).toEqual(['cart', [['80', 1]], [], []]);
});

test.each(['note', 'fee'])('#1057 C-8: a cart without products stays in the till (%s)', async kind => {
  const till = { registerClosed: false };
  const { result, rerender, say } = await setup([], { till });
  act(() => {
    if (kind === 'note') result.current.sale.setNote('Call first');
    else result.current.sale.addFee({ name: 'Service', amountMinor: 500 });
  });
  const { order } = result.current.sale;
  till.registerClosed = true;
  rerender();
  await settle();
  expect(result.current.sale.order).toBe(order);
  expect([await stored(), say.mock.calls]).toEqual([[], []]);
});

test('#1057 G-1: a sale at the payment step is parked only once it is back in the cart', async () => {
  const till = { registerClosed: false };
  const { result, rerender, openLine, lines, say } = await setup([], { till });
  openLine();
  const { id } = result.current.sale.order;
  act(() => result.current.sale.startTender('cash'));
  till.registerClosed = true;
  rerender();
  await settle();
  expect([result.current.sale.stage.kind, result.current.sale.order.id, lines()]).toEqual(['tender', id, [['80', 1]]]);
  expect([await stored(), say.mock.calls]).toEqual([[], []]);
  act(() => result.current.sale.cancelTender());
  await waitFor(() => expect(lines()).toEqual([]));
  await settle();
  expect(await stored()).toMatchObject([{ totalMinor: 300 }]);
});

test('#1057 G-2: a sale that was finished as another order stays in the till', async () => {
  const till = { registerClosed: false };
  const { rerender, openLine, finishElsewhere, lines, say } = await setup([], { till });
  openLine();
  finishElsewhere();
  till.registerClosed = true;
  rerender();
  await settle();
  expect([lines(), await stored(), say.mock.calls, said()]).toEqual([[['80', 1]], [], [], []]);
});

test('#1057 G-3: a register that closes during a park the store refuses parks the sale by itself', async () => {
  const till = { registerClosed: false };
  const { result, rerender, openLine, lines } = await setup([], { till });
  openLine();
  const gate = byHand<never>();
  const insert = vi.spyOn(collection, 'insert').mockImplementationOnce(() => gate.promise);
  const answer = press(() => result.current.park());
  till.registerClosed = true;
  rerender();
  await settle();
  expect([insert.mock.calls.length, lines()]).toEqual([1, [['80', 1]]]);
  // From here the test renders nothing itself.
  gate.reject(new Error('disk full'));
  expect(await answer()).toBe('disk full');
  await waitFor(() => expect(lines()).toEqual([]));
  await settle();
  expect(await stored()).toMatchObject([{ totalMinor: 300, lines: [{ productId: '80', quantity: 1 }] }]);
  expect(insert).toHaveBeenCalledTimes(2);
});

test('#1057 G-4: a product added during the automatic park is parked with the sale, and nothing is said', async () => {
  const till = { registerClosed: false };
  const { rerender, openLine, addColdBrew, lines, say } = await setup([], { till });
  openLine();
  const { asked, resolve } = holdInsert();
  till.registerClosed = true;
  rerender();
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  addColdBrew();
  resolve();
  await waitFor(() => expect(lines()).toEqual([]));
  await settle();
  expect((await stored()).map(cart => cart.lines.map(line => [line.productId, line.quantity]))).toEqual([[['80', 1], ['84', 1]]]);
  expect([say.mock.calls, said()]).toEqual([[], []]);
});

test('#1052 F-4: a draft that stays past the two seconds: the sale is held, and no key brings it back', async () => {
  const { result, drafts, addColdBrew } = await setupDrafts([], true, undefined, false, 'held');
  addColdBrew();
  await act(async () => { await drafts.insert(draftOf(result.current.sale.order.id)); });
  const setItem = vi.spyOn(localStorage, 'setItem');
  expect(await new Promise(resolve => { act(() => { void result.current.hold().then(resolve); }); })).toMatchObject({ totalMinor: 400 });
  expect([setItem.mock.calls.filter(([key]) => key === 'held'), (await stored()).length, said()]).toEqual([[], 1, []]);
}, 4_500);

test('#1052 F-5: the key of a held sale is written once its draft is gone', async () => {
  const { result, drafts, addColdBrew } = await setupDrafts([], true, undefined, false, 'held');
  addColdBrew();
  const { id } = result.current.sale.order;
  await act(async () => { await drafts.insert(draftOf(id)); });
  const answer = press(() => result.current.hold());
  await waitFor(() => expect(result.current.sale.order.lineItems).toEqual([]));
  expect([(await stored()).length, localStorage.getItem('held')]).toEqual([1, null]);
  await act(async () => { await drafts.findOne(id).remove(); });
  expect(await answer()).toMatchObject({ totalMinor: 400 });
  expect(localStorage.getItem('held')).toBe((await stored())[0].id);
});

test('#1052 F-6 guard: without a drafts collection the key is written', async () => {
  const { result, openLine } = await setup([], { heldCartKey: 'held' });
  openLine();
  expect(await press(() => result.current.hold())()).toMatchObject({ totalMinor: 300 });
  expect(localStorage.getItem('held')).toBe((await stored())[0].id);
});

test('#1052 F-7: a drafts collection that is closed does not keep the sale from being held, and no key is written', async () => {
  const { result, drafts, addColdBrew } = await setupDrafts([], true, undefined, false, 'held');
  addColdBrew();
  const findOne = drafts.findOne.bind(drafts);
  const closed = vi.fn(() => { throw new Error('collection closed'); });
  vi.spyOn(drafts, 'findOne').mockImplementation(id => Object.defineProperty(findOne(id), '$', { configurable: true, get: closed }));
  const held = new Promise((resolve, reject) => { act(() => { void result.current.hold().then(resolve, reject); }); });
  await expect(held).resolves.toMatchObject({ totalMinor: 400 });
  expect(closed).toHaveBeenCalled();
  expect(await stored()).toHaveLength(1);
  expect(localStorage.getItem('held')).toBeNull();
});

// #1076: this start could not open the stored parked sales. Nothing may be parked then, for it would be gone at the next load.
const MISSING = "Parked sales could not be opened, so this sale can't be parked. Finish or void it first.";
const MISSING_CLOSED = "Parked sales could not be opened, so this sale can't be parked. Open the register and finish it before this page is closed or reloaded.";
const UNTIL_RELOAD = 'stays in the list until this page is closed or reloaded.';
const withoutList = () => ({ parkedCartsMissing: true, registerClosed: false });
const localStorageNow = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map(key => [key, localStorage.getItem(key)]);

test('#1076 P-1: without the stored list a sale with lines is not parked', async () => {
  const { result, openLine, lines } = await setup([], { till: withoutList() });
  openLine();
  const { order } = result.current.sale;
  expect(await press(() => result.current.park())()).toBe(MISSING);
  expect(result.current.sale.order).toBe(order);
  expect([lines(), result.current.parked, await stored()]).toEqual([[['80', 1]], [], []]);
});

test('#1076 P-2: without the stored list a new sale from an empty cart works as before', async () => {
  const { result, openLine, lines } = await setup([], { till: withoutList() });
  expect(await press(() => result.current.park())()).toBeNull();
  openLine();
  expect([lines(), await stored(), said()]).toEqual([[['80', 1]], [], []]);
});

test('#1076 P-3: without the stored list a sale with lines is not held, and no stored mark changes', async () => {
  const { result, openLine, lines } = await setup([], { heldCartKey: 'held', till: withoutList() });
  localStorage.setItem('held', 'earlier');
  localStorage.setItem(`tallywoo.parked-left-over.${db.name}`, '["gone"]');
  const before = localStorageNow();
  openLine();
  const { order } = result.current.sale;
  expect(await press(() => result.current.hold())()).toBe(MISSING);
  expect(result.current.sale.order).toBe(order);
  expect([lines(), result.current.parked, await stored(), localStorageNow()]).toEqual([[['80', 1]], [], [], before]);
});

// The payment stands on a sale in the cart; at the checkout hold() has nothing to refuse.
test.each([['held', HELD], ['entered', ENTERED]])('#1076 P-4: without the stored list a payment in progress is still what refuses the hold (%s)', async (_kind, more) => {
  const { result, lines } = await setupDrafts([draftOf('draft', more)], true, undefined, false, undefined, true);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  await waitFor(() => expect(result.current.parked).toEqual([]));
  const now = () => { const { order, enteredPayment } = result.current.sale; return { lines: lines(), id: order.id, payments: order.payments, enteredPayment }; };
  const before = now();
  expect(before.lines).toEqual(ESPRESSO_AND_COLD_BREW);
  expect([...before.payments, before.enteredPayment].flatMap(payment => payment?.amountMinor ?? [])).toEqual([400]);
  expect(await press(() => result.current.hold())()).toBe(PAYING);
  expect(now()).toEqual(before);
  expect([result.current.parked, await stored()]).toEqual([[], []]);
});

test('#1076 P-5: without the stored list an empty cart lets the till go, and the key of a held sale stays for a later start', async () => {
  localStorage.setItem('held', 'earlier');
  const { result } = await setup([], { heldCartKey: 'held', till: withoutList() });
  expect(await press(() => result.current.hold())()).toBeUndefined();
  await settle();
  expect([localStorage.getItem('held'), await stored(), said()]).toEqual(['earlier', [], []]);
});

test('#1076 P-6: without the stored list another sale is not opened over a sale with lines', async () => {
  const { result, lines, addColdBrew, draftIds } = await setupDrafts([draftOf('draft')], true, undefined, false, undefined, true);
  addColdBrew();
  const { order } = result.current.sale;
  expect(await press(() => result.current.resume('draft'))()).toBe(MISSING);
  expect(result.current.sale.order).toBe(order);
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['draft']));
  expect([lines(), await draftIds(), await stored()]).toEqual([[['84', 1]], ['draft'], []]);
});

test('#1076 P-7: without the stored list another sale opens into an empty cart', async () => {
  const { result, lines } = await setupDrafts([draftOf('draft')], true, undefined, false, undefined, true);
  expect(await press(() => result.current.resume('draft'))()).toBeNull();
  expect([lines(), await stored()]).toEqual([ESPRESSO_AND_COLD_BREW, []]);
});

test('#1076 P-8: without the stored list a register that closes keeps the sale in the cart and says so once per close', async () => {
  const till = withoutList();
  const { result, rerender, openLine, addColdBrew, lines, say } = await setup([], { till });
  openLine();
  const { id } = result.current.sale.order;
  till.registerClosed = true;
  rerender();
  addColdBrew();
  for (let i = 0; i < 3; i++) { rerender(); await settle(); }
  expect(say.mock.calls).toEqual([[MISSING_CLOSED]]);
  till.registerClosed = false;
  rerender();
  till.registerClosed = true;
  rerender();
  await settle();
  expect(say.mock.calls).toEqual([[MISSING_CLOSED], [MISSING_CLOSED]]);
  expect([result.current.sale.order.id, lines(), result.current.parked, await stored()]).toEqual([id, [['80', 1], ['84', 1]], [], []]);
});

test('#1076 P-9: without the stored list an undone void comes back into an empty cart', async () => {
  const { result, lines } = await setup([], { till: withoutList() });
  expect(await press(() => result.current.resumeCart(parkedSale))()).toBeNull();
  expect([lines(), result.current.parked, await stored()]).toEqual([ESPRESSO_AND_COLD_BREW, [], []]);
});

test.each<[string, { productTraits?: typeof traits; till?: object }, ParkedCart, string | undefined]>([
  ['the open sale has lines', {}, parkedSale, '84'],
  ['a product cannot be read', { productTraits: brokenTraits }, parkedSale, undefined],
  ['the till has no register', { till: { registerUnbound: true } }, parkedSale, undefined],
  ['the order store is opening', { till: { storeWait: 'opening' } }, parkedSale, undefined],
])('#1076 P-10: without the stored list a void that cannot be undone never claims to be in the parked sales (%s)', async (_why, { till, ...more }, voided, open) => {
  const { result, addColdBrew, lines } = await setup([], { ...more, till: { ...withoutList(), ...till } });
  if (open) addColdBrew();
  const answer = await press(() => result.current.resumeCart(voided))();
  expect(answer).toContain(UNTIL_RELOAD);
  expect(answer).not.toMatch(/in (the )?parked sales/i);
  await waitFor(() => expect(result.current.parked.map(cart => cart.id)).toEqual(['parked']));
  expect([lines(), await stored()]).toEqual([open ? [[open, 1]] : [], []]);
});

test('#1076 P-12: without the stored list an undone void in another currency comes back into the cart and says only that', async () => {
  const { result, lines } = await setup([], { till: withoutList() });
  expect(await press(() => result.current.resumeCart({ ...parkedSale, currency: 'EUR' }))())
    .toBe("The store's currency has changed since this sale was parked: products are at today's prices.");
  expect([lines(), result.current.parked, await stored()]).toEqual([ESPRESSO_AND_COLD_BREW, [], []]);
});

test('#1076 P-11: with neither a stored list nor its absence said, parking keeps the sale in memory as before', async () => {
  const { result, openLine, lines } = await setup([], { inMemory: true });
  openLine();
  expect(await press(() => result.current.park())()).toBeNull();
  await waitFor(() => expect(result.current.parked).toMatchObject([{ totalMinor: 300 }]));
  expect([lines(), await stored()]).toEqual([[], []]);
  expect(await press(() => result.current.resume(result.current.parked[0].id))()).toBeNull();
  expect(lines()).toEqual([['80', 1]]);
});

const DAMAGED = "This sale can't be opened: part of it can't be read. It stays in the list, and nothing was changed.";

test('#1112 a sale that cannot be read is not opened, and the open sale stays', async () => {
  const row = draftOf('draft', { ...HELD, lineItems: undefined });
  const { result, drafts, lines, addColdBrew, draftIds, resumingRenders } = await setupDrafts([row]);
  addColdBrew();
  const { id } = result.current.sale.order;
  expect(await press(() => result.current.resume('draft'))()).toBe(DAMAGED);
  expect([result.current.sale.order.id, lines()]).toEqual([id, [['84', 1]]]);
  expect([await stored(), await draftIds()]).toEqual([[], ['draft']]);
  expect((await drafts.findOne('draft').exec()).data).toBe(row.data);
  expect(result.current.parked.map(cart => cart.id)).toEqual(['draft']);
  expect(resumingRenders).not.toContain(true);
});

test('#1112 the same with an empty cart', async () => {
  const { result, lines, draftIds } = await setupDrafts([draftOf('draft', { ...HELD, lineItems: undefined })]);
  expect(await press(() => result.current.resume('draft'))()).toBe(DAMAGED);
  expect([lines(), await draftIds(), result.current.parked.map(cart => cart.id)]).toEqual([[], ['draft'], ['draft']]);
});
