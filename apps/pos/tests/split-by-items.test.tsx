import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import type { TenderPicker } from '@tallyui/components';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope, ServerCapabilities, StoreSettings } from '@tallyui/core';
import type { CommandTransport, PosOrder, useSale } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { pickableUnits } from '../components/checkout-order-lines';
import { SaleScreen } from '../components/sale-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import { SCAN_CLEARED } from '../lib/scan/use-scan-clears-amount';
import { WEDGE_END_OF_SCAN_MS } from '../lib/scan/wedge';
import { setLineQuantity } from './cart-line-helpers';
import { classesOf } from './classes-of';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { openCartTab, paneShown } from './phone-tabs-helpers';
import { takeLeg } from './tender-helpers';

// PARITY 109: with Split on, a payment is made up of picked items. The row numbers are those of the job's case table.
type Sale = ReturnType<typeof useSale>;

/** `over` lies on the real sale, for the app and the library pane alike; `real` is the sale under it, with spies on its money calls. */
const till = vi.hoisted(() => ({
  over: {} as Partial<Sale>, listeners: new Set<() => void>(), real: undefined as Sale | undefined, addTender: vi.fn(), complete: vi.fn(),
}));
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => { till.listeners.add(listener); return () => { till.listeners.delete(listener); }; };
  const useSale: typeof pos.useSale = (settings, opts) => {
    const sale = pos.useSale(settings, opts);
    const over = useSyncExternalStore(subscribe, () => till.over);
    till.real = sale;
    return { ...sale, ...over,
      addTender: tender => { till.addTender(tender); return sale.addTender(tender); },
      complete: () => { till.complete(); return sale.complete(); },
    };
  };
  return { ...pos, useSale };
});
const lay = (over: Partial<Sale>) => act(() => { till.over = over; till.listeners.forEach(listener => listener()); });

const CHARGES: ServerCapabilities = { orderCreate: 5, lineTax: { none: true, classes: true },
  taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false } };
/** The US shop of cart-tax-exempt.test.tsx: 10 % tax is added to its prices, and it takes a tax exempt sale. */
const TAXED: StoreSettings = {
  ...noTaxSettings, taxBasedOn: 'billing', taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
  baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
  taxRatesPpm: { default: 100000 },
  taxRates: { standard: [{ id: 1, code: 'US-TAX-1', label: 'Tax', rate: '10.0000', priority: 1, compound: false, shipping: true }] },
  taxRateTable: [{ id: 1, country: 'US', state: '', postcode: '', city: '', postcodes: [], cities: [], rate: '10.0000', name: 'Tax', class: 'standard',
    priority: 1, compound: false, shipping: true, order: 0 }],
};
const EXEMPTS: ServerCapabilities = { orderCreate: 14, taxExempt: true };
const WIDE = 1024;
const PHONE = 390;
const innerHeight = window.innerHeight;
let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];

function windowOf(width: number) {
  const height = width === PHONE ? 844 : 800;
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  window.innerHeight = height;
}

beforeEach(() => {
  till.over = {};
  till.addTender.mockClear();
  till.complete.mockClear();
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  vi.stubGlobal('fetch', async () => { throw new TypeError('No network in this test.'); });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  forgetPaymentMethods();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.innerHeight = innerHeight;
});

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  return <span>Order store ready</span>;
}

const text = (testId: string) => screen.getByTestId(testId).textContent;
const press = (testId: string) => { fireEvent.click(screen.getByTestId(testId)); };
const idOf = (name: string) => till.real!.order.lineItems.find(line => line.name === name)!.id;
const row = (name: string) => within(screen.getByTestId(`checkout-order-line-${idOf(name)}`));
/** The stepper's "n of m"; undefined when the line has none. */
const units = (name: string) => screen.queryByTestId(`cart-line-${idOf(name)}-pick-units`)?.textContent;
const paidMark = (name: string) => screen.queryByTestId(`checkout-order-line-${idOf(name)}-paid`)?.textContent;
const plus = (name: string) => press(`cart-line-${idOf(name)}-pick-plus`);
/** A press on the line's name. */
const pickAll = (name: string) => press(`checkout-order-line-${idOf(name)}-pick`);
const legs = () => till.real!.order.payments.map(({ methodId, amountMinor, units: of }) => ({ methodId, amountMinor, units: of }));
const due = () => text('checkout-ledger-balance');
const takeOff = () => screen.getByTestId('tender-take').getAttribute('aria-disabled') === 'true';
const byCard = () => press('tender-method-pos_card');
async function take() {
  press('tender-take');
  await act(async () => {});
}
/** No stepper and no pressable name, on a screen that has drawn `drawn`. */
function expectNoPicker(drawn: 'checkout-order-lines' | 'tender-keypad' | 'cancel-payment' = 'checkout-order-lines') {
  expect(screen.queryByTestId(drawn)).not.toBeNull();
  expect(screen.queryAllByTestId(/^cart-line-.+-pick-/)).toEqual([]);
  expect(screen.queryAllByTestId(/^checkout-order-line-.+-pick$/)).toEqual([]);
}
/** What shows that the sale is drawn: the lines beside the tender, or the phone's keypad. */
const drawnAt = (width: number) => width === PHONE ? 'tender-keypad' : 'checkout-order-lines';
/** Presses a key of the keyboard or of the screen's keypad, and reads the amount. */
function enter(way: string, key: string) {
  if (way === 'keyboard') fireEvent.keyDown(screen.getByTestId('split-tender'), { key: { backspace: 'Backspace', clear: 'Clear' }[key] ?? key });
  else press(`tender-keypad-key-${key}`);
  return text('tender-entry-amount');
}
/** Opens Split and, on the phone, the list in the keypad's place. */
function openPicks(width = WIDE) {
  press('tender-split-chip');
  if (width === PHONE) press('tender-pick-items');
}
/** The one saved order. */
async function savedOrder() {
  let saved: PosOrder[] = [];
  await waitFor(async () => {
    saved = (await orders!.find().exec()).map(found => found.toJSON() as PosOrder);
    expect(saved).toHaveLength(1);
  });
  return saved[0];
}
/** The amounts of its payments. */
const savedAmounts = async () => (await savedOrder()).payments.map(({ amountMinor }) => amountMinor);

/** Sale A, unless told otherwise: Espresso at $3.00 and one Cold Brew at $4.00, on the wide till. */
async function openCart({ espresso = 2, coldBrew = true, status = 'online-website-available', capabilities, storeSettings = noTaxSettings }: {
  espresso?: number; coldBrew?: boolean; status?: OnlineStatus; capabilities?: ServerCapabilities; storeSettings?: StoreSettings;
} = {}) {
  windowOf(WIDE);
  const connector = { ...createWooCommerceConnector(), paymentMethods: async () => [...APP_PAYMENT_METHODS] };
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 1000 } })) }));
  const transport = { send };
  const storage = getRxStorageMemory();
  const tree = () => (
    <OnlineStatusContext.Provider value={{ status }}>
      <SessionProvider>
        <OutboxProvider transportFor={() => transport} storage={storage}>
          <OrderStoreReady />
          <SaleScreen storeSettings={storeSettings} connector={connector} currency={stores[0].currency} products={products} capabilities={capabilities}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments />
          <PortalHost />
        </OutboxProvider>
      </SessionProvider>
    </OnlineStatusContext.Provider>
  );
  const { rerender } = render(tree());
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  if (coldBrew) fireEvent.click(screen.getByText('Cold Brew'));
  setLineQuantity('Espresso', espresso);
  return Object.assign((width: number) => { windowOf(width); rerender(tree()); }, { send });
}
async function openCheckout() {
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
}
/** The phone's till starts on Products with the tender hidden, where a test could still press it: the cashier opens Cart. */
function toPhone(resize: (width: number) => void) {
  resize(PHONE);
  openCartTab();
  expect([paneShown('cart'), paneShown('products')]).toEqual([true, false]);
}
/** The cart's checkout, drawn at `width`. */
async function checkout(width = WIDE, options?: Parameters<typeof openCart>[0]) {
  const resize = await openCart(options);
  await openCheckout();
  if (width === PHONE) toPhone(resize);
}

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** From here on the test moves the clock: the detector reads the time between two keys. */
const holdClock = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); };
/** Presses each key on `testId`, 5 ms apart as a scanner does. */
function scan(testId: string, keys: string) {
  for (const key of keys) {
    fireEvent.keyDown(screen.getByTestId(testId), { key });
    advance(5);
  }
}
/** The Enter that ends a scan. It is stopped before it presses anything. */
async function scanEnter(testId: string) {
  expect(fireEvent.keyDown(screen.getByTestId(testId), { key: 'Enter' })).toBe(false);
  fireEvent.keyUp(screen.getByTestId(testId), { key: 'Enter' });
  advance(WEDGE_END_OF_SCAN_MS);
  await act(async () => {});
}

test('before Split the lines are as they were: a quantity, a total and nothing to press', async () => {
  await checkout();
  const lines = within(screen.getByTestId('checkout-order-lines'));
  expect(lines.getAllByTestId(/^checkout-order-line-/)).toHaveLength(2);
  expect(lines.queryAllByRole('button')).toEqual([]);
  expect(screen.getByTestId(`checkout-order-line-${idOf('Espresso')}`).textContent).toBe('Espresso× 2$6.00');
  expect(screen.getByTestId(`checkout-order-line-${idOf('Cold Brew')}`).textContent).toBe('Cold Brew$4.00');
}, 20_000);

// jsdom has no layout: these hold which elements share a row, so that the name keeps the width of a narrow column.
test('907: with Split open the name shares its row with the total, and the stepper stands under them', async () => {
  await checkout();
  openPicks();
  const line = screen.getByTestId(`checkout-order-line-${idOf('Espresso')}`);
  const nameRow = screen.getByTestId(`checkout-order-line-${idOf('Espresso')}-pick`).parentElement!.parentElement!;
  const stepper = screen.getByTestId(`cart-line-${idOf('Espresso')}-pick-plus`);
  expect(nameRow.contains(row('Espresso').getByText('$6.00'))).toBe(true);
  expect(nameRow.contains(stepper)).toBe(false);
  expect(line.contains(nameRow) && line.contains(stepper)).toBe(true);
}, 20_000);

test('907: with Split closed the name, the quantity and the total share one row', async () => {
  await checkout();
  expect(row('Espresso').getByText('Espresso').parentElement!.textContent).toBe('Espresso× 2$6.00');
}, 20_000);

test('907: the paid mark grows with its text', async () => {
  await checkout();
  byCard();
  openPicks();
  plus('Espresso');
  await take();
  expect(paidMark('Espresso')).toBe('1 of 2 paid · Card');
  const classes = classesOf(`checkout-order-line-${idOf('Espresso')}-paid`);
  expect(classes).toContain('min-h-6');
  expect(classes).not.toContain('h-6');
}, 20_000);

/** Takes `percent` off a line, or off the order when `on` is null, in the cart. */
function takeOffPercent(on: string | null, percent: number) {
  let refused: string | null = 'not applied';
  act(() => { refused = till.real!.applyDiscount(on === null ? null : idOf(on), { type: 'percentage', value: percent }); });
  expect(refused).toBeNull();
}
/** What the cart prints as the line's total: the struck amount, where there is one, then the total. */
const cartTotal = (name: string) => within(screen.getAllByTestId('cart-line-block').find(block => within(block).queryByText(name))!)
  .getByTestId('cart-line-total').textContent;
const lineText = (name: string) => text(`checkout-order-line-${idOf(name)}`);
const struck = (name: string) => screen.queryByTestId(`checkout-order-line-${idOf(name)}-original`);

// The money table of #896. A line is its struck amount, or none, and its total.
test.each([
  ['1: nothing off', undefined, 0, [undefined, '$6.00'], [undefined, '$4.00'], '$10.00'],
  ['2: 10% off the Cold Brew', 'Cold Brew', 10, [undefined, '$6.00'], ['$4.00', '$3.60'], '$9.60'],
  ['3: 10% off the order', null, 10, ['$6.00', '$5.40'], ['$4.00', '$3.60'], '$9.00'],
  ['4: 100% off the Cold Brew', 'Cold Brew', 100, [undefined, '$6.00'], ['$4.00', '$0.00'], '$6.00'],
] as const)('line totals %s: the checkout prints what the cart printed', async (_row, on, percent, espresso, coldBrew, sale) => {
  await openCart({ capabilities: CHARGES });
  if (on !== undefined) takeOffPercent(on, percent);
  const lines = [['Espresso', '× 2', espresso], ['Cold Brew', '', coldBrew]] as const;
  for (const [name, , [before = '', total]] of lines) expect(cartTotal(name)).toBe(before + total);
  await openCheckout();
  for (const [name, quantity, [before, total]] of lines) {
    expect(lineText(name)).toBe(`${name}${quantity}${before ?? ''}${total}`);
    expect(struck(name)?.textContent).toBe(before);
    if (before === undefined) continue;
    expect(struck(name)!.getAttribute('aria-label')).toBe(`Before discount ${before}`);
    expect(classesOf(`checkout-order-line-${idOf(name)}-original`)).toContain('line-through');
  }
  expect(due()).toBe(sale);
}, 20_000);

test('at 390 a paid line shows its total after the discount, and the amount before it struck', async () => {
  const resize = await openCart({ capabilities: CHARGES });
  takeOffPercent('Cold Brew', 10);
  await openCheckout();
  toPhone(resize);
  byCard();
  openPicks(PHONE);
  expect(row('Cold Brew').queryByText('$3.60 each')).not.toBeNull();
  expect(struck('Cold Brew')).toBeNull();
  pickAll('Cold Brew');
  await take();
  expect(legs()).toEqual([{ methodId: 'pos_card', amountMinor: 360, units: { [idOf('Cold Brew')]: 1 } }]);
  openPicks(PHONE);
  expect(lineText('Cold Brew')).toBe('Cold Brew1 of 1 paid · Card× 1$4.00$3.60');
  expect(struck('Cold Brew')?.textContent).toBe('$4.00');
}, 20_000);

test('a line at 100% off can be picked', async () => {
  await openCart({ capabilities: CHARGES });
  takeOffPercent('Cold Brew', 100);
  await openCheckout();
  openPicks();
  expect(units('Cold Brew')).toBe('0 of 1');
}, 20_000);

test('at 1024 the lines beside the tender pick, and the pane has no list of its own', async () => {
  await checkout();
  openPicks();
  expect(screen.queryByTestId('tender-pick-items')).toBeNull();
  expect(row('Espresso').queryByText('$3.00 each')).toBeNull();
  plus('Espresso');
  expect(row('Espresso').queryByText('$3.00 each')).not.toBeNull();
  expect(row('Espresso').queryByText('$6.00')).not.toBeNull();
  expect(row('Espresso').queryByText('× 2')).toBeNull();
  expect(classesOf(`checkout-order-line-${idOf('Espresso')}`)).toContain('bg-muted');
  expect(classesOf(`checkout-order-line-${idOf('Cold Brew')}`)).not.toContain('bg-muted');
  expect(classesOf(`checkout-order-line-${idOf('Espresso')}-pick`)).toContain('min-h-11');
}, 20_000);

test('at 390 a row has the price each, and what is paid in its place', async () => {
  await checkout(PHONE);
  byCard();
  openPicks(PHONE);
  expect(within(screen.getByTestId('tender-pick-list')).getAllByRole('button', { name: /^(Espresso|Cold Brew)$/ })).toHaveLength(2);
  expect(row('Espresso').queryByText('$3.00 each')).not.toBeNull();
  pickAll('Cold Brew');
  await take();
  openPicks(PHONE);
  expect(paidMark('Cold Brew')).toBe('1 of 1 paid · Card');
  expect(row('Cold Brew').queryByText('$4.00 each')).toBeNull();
  expect(units('Cold Brew')).toBeUndefined();
  expect(row('Cold Brew').queryByRole('button')).toBeNull();
  expect(row('Cold Brew').queryByText('× 1')).not.toBeNull();
  expect(row('Cold Brew').queryByText('$4.00')).not.toBeNull();
}, 20_000);

test.each([WIDE, PHONE])('rows 1 and 2, at %i: one Espresso by card, then the rest completes the sale once', async width => {
  await checkout(width);
  byCard();
  openPicks(width);
  plus('Espresso');
  expect(units('Espresso')).toBe('1 of 2');
  expect(text('tender-take')).toBe('Take $3.00 in Card');
  await take();
  expect(legs()).toEqual([{ methodId: 'pos_card', amountMinor: 300, units: { [idOf('Espresso')]: 1 } }]);
  expect(due()).toBe('$7.00');
  openPicks(width);
  expect([units('Espresso'), units('Cold Brew')]).toEqual(['0 of 1', '0 of 1']);
  const rest = { [idOf('Espresso')]: 1, [idOf('Cold Brew')]: 1 };
  pickAll('Espresso');
  pickAll('Cold Brew');
  expect(text('tender-take')).toBe('Take $7.00 in Card');
  await take();
  expect(till.addTender).toHaveBeenLastCalledWith(expect.objectContaining({ amountMinor: 700, units: rest }));
  expect(await savedAmounts()).toEqual([300, 700]);
  expect(till.complete).toHaveBeenCalledTimes(1);
}, 20_000);

test('row 3: a removed payment gives its items back', async () => {
  await checkout();
  byCard();
  openPicks();
  plus('Espresso');
  await take();
  expect(paidMark('Espresso')).toBe('1 of 2 paid · Card');
  fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(due()).toBe('$10.00'));
  expect(paidMark('Espresso')).toBeUndefined();
  openPicks();
  expect(units('Espresso')).toBe('0 of 2');
}, 20_000);

test('row 4: cash handed over for a picked item gives change', async () => {
  await checkout();
  openPicks();
  plus('Espresso');
  for (const key of '500') press(`tender-keypad-key-${key}`);
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  await take();
  expect(till.real!.order.payments).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300, tenderedMinor: 500, changeMinor: 200,
    units: { [idOf('Espresso')]: 1 } })]);
  expect(text(`checkout-tendered-leg-${till.real!.order.payments[0].id}`)).toBe('Tendered $5.00 · change $2.00');
  expect(due()).toBe('$7.00');
}, 20_000);

test('row 5: a card amount other than the picked items cannot be taken', async () => {
  await checkout();
  byCard();
  openPicks();
  plus('Espresso');
  for (const key of '500') press(`tender-keypad-key-${key}`);
  expect(takeOff()).toBe(true);
  await take();
  expect(legs()).toEqual([]);
}, 20_000);

test.each([WIDE, PHONE])('row 6, at %i: everything picked after a payment by amount takes what is due', async width => {
  await checkout(width);
  await takeLeg(500, 'pos_card');
  openPicks(width);
  const all = { [idOf('Espresso')]: 2, [idOf('Cold Brew')]: 1 };
  pickAll('Espresso');
  pickAll('Cold Brew');
  expect(text('tender-take')).toBe('Take $5.00 in Card');
  await take();
  expect(till.addTender).toHaveBeenLastCalledWith(expect.objectContaining({ amountMinor: 500, units: all }));
  expect(await savedAmounts()).toEqual([500, 500]);
}, 20_000);

test('row 7: three units for $10.00, one at a time, add up to it', async () => {
  await openCart({ espresso: 3, coldBrew: false, capabilities: CHARGES });
  // 3 × 3.34 less 0.02.
  act(() => { till.real!.setUnitPrice(idOf('Espresso'), 334); });
  act(() => { till.real!.applyDiscount(idOf('Espresso'), { type: 'fixed', value: 2 }); });
  await openCheckout();
  byCard();
  expect(text('tender-take')).toBe('Take $10.00 in Card');
  for (const amount of ['$3.33', '$3.33', '$3.34']) {
    openPicks();
    plus('Espresso');
    expect(text('tender-take')).toBe(`Take ${amount} in Card`);
    await take();
  }
  expect(await savedAmounts()).toEqual([333, 333, 334]);
}, 20_000);

test('row 8: a picked item costs its discounted price, and the pane says so', async () => {
  await openCart({ capabilities: CHARGES });
  act(() => { till.real!.applyDiscount(idOf('Espresso'), { type: 'percentage', value: 10 }); });
  await openCheckout();
  openPicks();
  plus('Espresso');
  expect(text('tender-take')).toBe('Take $2.70 in Cash');
  expect(row('Espresso').queryByText('$2.70 each')).not.toBeNull();
  expect(text('tender-discount-note')).toBe('Prices include the discount');
}, 20_000);

test('row 9: a fee stays due after every item is picked', async () => {
  await openCart();
  act(() => { till.real!.addFee({ name: 'Delivery', amountMinor: 500 }); });
  await openCheckout();
  byCard();
  openPicks();
  pickAll('Espresso');
  pickAll('Cold Brew');
  expect(text('tender-take')).toBe('Take $10.00 in Card');
  await take();
  expect(legs().map(({ amountMinor }) => amountMinor)).toEqual([1000]);
  expect(due()).toBe('$5.00');
}, 20_000);

test.each([WIDE, PHONE])('row 10, at %i: a sale with a returned item is not paid by items', async width => {
  const resize = await openCart();
  act(() => { till.real!.addCustomLine({ name: 'Returned cup', priceMinor: -200 }); });
  await openCheckout();
  if (width === PHONE) toPhone(resize);
  press('tender-split-chip');
  expectNoPicker(drawnAt(width));
  expect(screen.queryByTestId('tender-pick-items')).toBeNull();
  await takeLeg(300);
  expect(legs()).toEqual([{ methodId: 'pos_cash', amountMinor: 300, units: undefined }]);
  // The library nets a returned line to 0 (TallyUI#2464), so $10.00 is charged.
  expect(due()).toBe('$7.00');
}, 20_000);

test('row 11: a part quantity is not picked, the other lines are', async () => {
  await checkout();
  // The till's own sale refuses a part quantity, so the line is laid over it.
  const { order } = till.real!;
  lay({ order: { ...order, lineItems: order.lineItems.map(line => line.name === 'Cold Brew' ? { ...line, quantity: 0.5 } : line) } });
  openPicks();
  expect(units('Cold Brew')).toBeUndefined();
  expect(row('Cold Brew').queryByRole('button')).toBeNull();
  expect(screen.getByTestId(`checkout-order-line-${idOf('Cold Brew')}`).textContent).toBe('Cold Brew× 0.5$4.00');
  plus('Espresso');
  expect(units('Espresso')).toBe('1 of 2');
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
}, 20_000);

test.each([WIDE, PHONE])('row 12, at %i: Split off drops the picks', async width => {
  await checkout(width);
  openPicks(width);
  plus('Espresso');
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  press('tender-split-chip');
  expectNoPicker(drawnAt(width));
  expect(screen.queryByTestId('tender-keypad')).not.toBeNull();
  expect(text('tender-take')).toBe('Take $10.00 in Cash');
  openPicks(width);
  expect(units('Espresso')).toBe('0 of 2');
}, 20_000);

test.each([WIDE, PHONE])('row 13, at %i: nothing is picked under the cancel question or a save, and the pick stands after', async width => {
  await checkout(width);
  byCard();
  openPicks(width);
  plus('Espresso');
  await take();
  openPicks(width);
  plus('Espresso');
  expect(units('Espresso')).toBe('1 of 1');
  const expectPickStands = () => {
    expect(text('tender-take')).toBe('Take $3.00 in Card');
    expect(screen.queryByTestId('tender-pick-list')).toBeNull();
    expect(screen.queryByTestId('tender-keypad')).not.toBeNull();
    if (width === PHONE) press('tender-pick-items');
    expect(units('Espresso')).toBe('1 of 1');
  };
  press('checkout-cancel-payment');
  expectNoPicker('cancel-payment');
  press('checkout-cancel-keep-going');
  expectPickStands();
  lay({ saving: true });
  expectNoPicker(drawnAt(width));
  lay({});
  expectPickStands();
}, 20_000);

test('nothing is picked once nothing is due', async () => {
  await checkout();
  openPicks();
  plus('Espresso');
  lay({ order: { ...till.real!.order, balanceDueMinor: 0 } });
  expectNoPicker();
}, 20_000);

test.each([WIDE, PHONE])('row 14, at %i: a scan that does not reach the amount leaves the pick alone', async width => {
  await checkout(width);
  openPicks(width);
  plus('Espresso');
  const focus = width === PHONE ? 'split-tender' : `cart-line-${idOf('Espresso')}-pick-plus`;
  act(() => screen.getByTestId(focus).focus());
  holdClock();
  scan(focus, '00001500');
  await scanEnter(focus);
  expect(units('Espresso')).toBe('1 of 2');
  expect(screen.queryByTestId('checkout-scan-cleared')).toBeNull();
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  expect(takeOff()).toBe(false);
  expect(legs()).toEqual([]);
}, 20_000);

test.each([WIDE, PHONE])('row 15, at %i: a scan that reaches the amount clears it and keeps the pick', async width => {
  await checkout(width);
  byCard();
  openPicks(width);
  plus('Espresso');
  act(() => screen.getByTestId('split-tender').focus());
  expect(document.activeElement).toBe(screen.getByTestId('split-tender'));
  holdClock();
  scan('split-tender', '0000');
  // The phone's list is still open: these four reached nothing.
  if (width === PHONE) press('tender-pick-items');
  scan('split-tender', '1500');
  expect(text('tender-entry-amount')).toBe('$15.00');
  await scanEnter('split-tender');
  expect(text('tender-entry-amount')).toBe('$0.00');
  expect(text('checkout-scan-cleared')).toBe(SCAN_CLEARED);
  expect(screen.queryByTestId(`tender-picked-${idOf('Espresso')}`)?.textContent).toBe('1 Espresso');
  expect(takeOff()).toBe(true);
  vi.useRealTimers();
  press('tender-quick-balance');
  expect(text('tender-take')).toBe('Take $3.00 in Card');
  await take();
  expect(legs()).toEqual([{ methodId: 'pos_card', amountMinor: 300, units: { [idOf('Espresso')]: 1 } }]);
}, 20_000);

test('row 16: a pick goes with its tender, and paid items with their sale', async () => {
  await checkout();
  openPicks();
  plus('Espresso');
  press('checkout-close');
  await openCheckout();
  expect(text('tender-take')).toBe('Take $10.00 in Cash');
  openPicks();
  expect(units('Espresso')).toBe('0 of 2');
  pickAll('Espresso');
  pickAll('Cold Brew');
  await take();
  await screen.findByTestId('receipt-order');
  expect(await savedAmounts()).toEqual([1000]);
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await waitFor(() => expect(screen.queryByTestId('receipt-order')).toBeNull());
  fireEvent.click(await screen.findByText('Espresso'));
  await openCheckout();
  expect(paidMark('Espresso')).toBeUndefined();
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  openPicks();
  expect(units('Espresso')).toBe('0 of 1');
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
}, 20_000);

test('row 17: Cancel on the offline question keeps the pick', async () => {
  await checkout(WIDE, { status: 'offline' });
  byCard();
  openPicks();
  plus('Espresso');
  await take();
  expect(screen.getByTestId('checkout-offline-dialog').textContent).toContain('Take $3.00 in Card while offline?');
  press('checkout-offline-cancel');
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  expect(legs()).toEqual([]);
  expect(units('Espresso')).toBe('1 of 2');
  expect(row('Espresso').queryByText('$3.00 each')).not.toBeNull();
  expect(text('tender-take')).toBe('Take $3.00 in Card');
}, 20_000);

const WAYS = ['keyboard', 'keypad'];
const espressoTaken = () => [expect.objectContaining({ method: 'cash', amountMinor: 300, units: { [idOf('Espresso')]: 1 } })];

test.each(WAYS.flatMap(way => [[way, WIDE], [way, PHONE]] as const))('row 18, by %s at %i: Backspace edits the picked amount the line shows', async (way, width) => {
  await checkout(width);
  openPicks(width);
  plus('Espresso');
  if (width === PHONE) press('tender-pick-items');
  expect(text('tender-entry-amount')).toBe('$3.00');
  expect(['backspace', '0'].map(key => enter(way, key))).toEqual(['$0.30', '$3.00']);
  await take();
  expect(till.real!.order.payments).toEqual(espressoTaken());
  expect(till.real!.order.payments[0].changeMinor ?? 0).toBe(0);
  expect(due()).toBe('$7.00');
}, 20_000);

test.each(WAYS)('rows 19 and 20, by %s: a digit replaces the picked amount, and the clear key empties it', async way => {
  await checkout();
  openPicks();
  plus('Espresso');
  expect(['5', 'backspace', 'clear'].map(key => enter(way, key))).toEqual(['$0.05', '$0.00', '$0.00']);
  // Row 20 starts from an amount nobody typed.
  press('tender-split-chip');
  openPicks();
  plus('Espresso');
  expect(text('tender-entry-amount')).toBe('$3.00');
  expect(['clear', '3', '0', '0'].map(key => enter(way, key))).toEqual(['$0.00', '$0.03', '$0.30', '$3.00']);
  await take();
  expect(till.real!.order.payments).toEqual(espressoTaken());
}, 20_000);

test.each(WAYS)('row 21, by %s: a digit after the chip of the card goes on from the picked amount', async way => {
  await checkout();
  byCard();
  press('tender-quick-balance');
  press('tender-method-pos_cash');
  openPicks();
  plus('Espresso');
  expect(text('tender-entry-amount')).toBe('$3.00');
  expect(enter(way, '5')).toBe('$30.05');
}, 20_000);

test.each(WAYS)('row 22, by %s: with nothing picked Backspace edits the balance', async way => {
  await checkout();
  openPicks();
  expect(enter(way, 'backspace')).toBe('$1.00');
}, 20_000);

test.each([['authorized', '1 of 2 paid · Card', '0 of 1'], ['pending', '1 of 2 paid · Card', '0 of 1'], ['failed', undefined, '0 of 2'],
  ['voided', undefined, '0 of 2']] as const)('a payment that is %s: the paid mark is %s and the stepper says %s', async (status, mark, left) => {
  await checkout();
  lay({ order: { ...till.real!.order, payments: [{ id: crypto.randomUUID(), method: 'external', methodId: 'pos_card', amountMinor: 300, status,
    takenAt: new Date().toISOString(), units: { [idOf('Espresso')]: 1 } }] } });
  openPicks();
  expect(paidMark('Espresso')).toBe(mark);
  expect(units('Espresso')).toBe(left);
}, 20_000);

test('a press on the name picks every unpaid unit, also after one was paid', async () => {
  await checkout(WIDE, { espresso: 3 });
  byCard();
  openPicks();
  pickAll('Espresso');
  expect(units('Espresso')).toBe('3 of 3');
  press(`cart-line-${idOf('Espresso')}-pick-minus`);
  press(`cart-line-${idOf('Espresso')}-pick-minus`);
  await take();
  openPicks();
  pickAll('Espresso');
  expect(units('Espresso')).toBe('2 of 2');
  expect(text('tender-take')).toBe('Take $6.00 in Card');
}, 20_000);

test('the paid mark names each method once, in payment order, also with Split off', async () => {
  await checkout(WIDE, { espresso: 3 });
  const marks: unknown[] = [];
  for (const method of ['pos_card', 'pos_cash', 'pos_card']) {
    press(`tender-method-${method}`);
    openPicks();
    plus('Espresso');
    await take();
    expectNoPicker();
    marks.push(paidMark('Espresso'));
  }
  expect(marks).toEqual(['1 of 3 paid · Card', '2 of 3 paid · Card + Cash', '3 of 3 paid · Card + Cash']);
  press(`checkout-remove-leg-${till.real!.order.payments.find(leg => leg.method === 'cash')!.id}`);
  await waitFor(() => expect(paidMark('Espresso')).toBe('2 of 3 paid · Card'));
  openPicks();
  expect(units('Espresso')).toBe('0 of 1');
  expect(paidMark('Espresso')).toBe('2 of 3 paid · Card');
}, 20_000);

test('at 390 the keyboard changes the amount only while the keypad is shown', async () => {
  await checkout(PHONE);
  byCard();
  openPicks(PHONE);
  plus('Espresso');
  const type = (key: string) => { fireEvent.keyDown(screen.getByTestId('split-tender'), { key }); return text('tender-entry-amount'); };
  expect(['5', '0', '0', 'Backspace'].map(type)).toEqual(['$3.00', '$3.00', '$3.00', '$3.00']);
  expect(takeOff()).toBe(false);
  press('tender-pick-items');
  expect(screen.queryByTestId('tender-pick-list')).toBeNull();
  expect(['5', '0', '0', 'Backspace'].map(type)).toEqual(['$0.05', '$0.50', '$5.00', '$0.50']);
}, 20_000);

const pickOne = () => plus('Espresso');
/** Every way the phone's list closes but "Back to keypad" (above): what is done with the list open, then a key and the amount it leaves. */
const CLOSES: [string, () => void | Promise<void>, string, string][] = [
  ['Split off', () => { pickOne(); press('tender-split-chip'); }, 'backspace', '$1.00'],
  ['a payment taken', async () => { pickOne(); await take(); }, 'backspace', '$0.70'],
  ['a plan', () => { pickOne(); press('tender-split-even-2'); }, 'backspace', '$0.50'],
  ['percent entry', () => press('tender-percent'), '5', '$0.50'],
  ['a save that ends', () => { pickOne(); lay({ saving: true }); lay({}); }, 'backspace', '$0.30'],
  ['a returned item', () => {
    pickOne();
    const { order } = till.real!;
    lay({ order: { ...order, lineItems: order.lineItems.map(line => line.name === 'Cold Brew' ? { ...line, unitPriceMinor: -400 } : line) } });
  }, 'backspace', '$1.00'],
  ['a removed payment', async () => {
    pickOne();
    await take();
    openPicks(PHONE);
    fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
    await waitFor(() => expect(due()).toBe('$10.00'));
  }, 'backspace', '$1.00'],
  ['the cancel question', async () => {
    pickOne();
    await take();
    openPicks(PHONE);
    pickOne();
    press('checkout-cancel-payment');
    press('checkout-cancel-keep-going');
  }, 'backspace', '$0.30'],
];
test.each(CLOSES)('at 390 the keyboard works again once the list was closed by %s', async (_way, close, key, amount) => {
  await checkout(PHONE);
  openPicks(PHONE);
  expect(screen.queryByTestId('tender-pick-list')).not.toBeNull();
  await close();
  expect(screen.queryByTestId('tender-pick-list')).toBeNull();
  expect(enter('keyboard', key)).toBe(amount);
}, 20_000);

/** The sale with one card payment of `amountMinor` that nobody has settled yet. */
const layPending = (amountMinor: number) => lay({ order: { ...till.real!.order, payments: [{ id: crypto.randomUUID(), method: 'external',
  methodId: 'pos_card', amountMinor, status: 'pending', takenAt: new Date().toISOString() }] } });
/** The keypad is the library's rule and the keyboard is our copy of it: each state, the amount shown before the key, and the one after it. */
const EDITS: [string, () => void, string | undefined, string][] = [
  ['cash, nothing touched', () => {}, '$10.00', '$1.00'],
  ['cash with a pick', () => { openPicks(); pickOne(); }, '$3.00', '$0.30'],
  ['card with a pick', () => { byCard(); openPicks(); pickOne(); }, undefined, '$1.00'],
  ['a plan', () => { press('tender-split-chip'); press('tender-split-even-2'); }, '$5.00', '$0.50'],
  ['a returned item', () => {
    openPicks();
    pickOne();
    const { order } = till.real!;
    lay({ order: { ...order, lineItems: order.lineItems.map(line => line.name === 'Cold Brew' ? { ...line, unitPriceMinor: -400 } : line) } });
  }, undefined, '$1.00'],
  ['money in motion', () => layPending(300), '$7.00', '$0.70'],
];
test.each(EDITS.flatMap(([state, steps, before, after]) => WAYS.map(way => [state, way, after, steps, before] as const)))(
  '#903: %s, Backspace by %s leaves %s', async (_state, way, after, steps, before) => {
    await checkout();
    steps();
    if (before) expect(text('tender-entry-amount')).toBe(before);
    expect(enter(way, 'backspace')).toBe(after);
  }, 20_000);

test.each(WAYS)('#903: a percent takes its own digits, also when less money than the number is left, by %s', async way => {
  await checkout();
  layPending(970);
  press('tender-split-chip');
  press('tender-percent');
  press('tender-percent-50');
  enter(way, 'backspace');
  // 50 less its last digit. The $0.30 that can still be paid is a smaller number than 50.
  expect(text('tender-entry-hint')).toBe('5 % of $0.30 · type another share');
}, 20_000);

test('a scan that begins with a digit right after a pick clears the amount and says so', async () => {
  await checkout();
  // Row 21's state: a digit goes on from the picked amount, so the first key of the scan sets the amount before it types.
  byCard();
  press('tender-quick-balance');
  press('tender-method-pos_cash');
  openPicks();
  pickOne();
  expect(text('tender-entry-amount')).toBe('$3.00');
  holdClock();
  scan('split-tender', '5ABCDEFGH');
  await scanEnter('split-tender');
  expect(text('tender-entry-amount')).toBe('$0.00');
  expect(text('checkout-scan-cleared')).toBe(SCAN_CLEARED);
}, 20_000);

/** Sale A on the store with tax, made tax exempt in Order details when `exempt` is set, at its checkout with Card chosen. */
async function taxedCheckout(exempt: boolean) {
  const { send } = await openCart({ storeSettings: TAXED, capabilities: EXEMPTS });
  expect(text('cart-checkout')).toBe('Checkout $11.00');
  if (exempt) {
    press('cart-foot-more');
    fireEvent.click(screen.getByText('Order details'));
    press('order-details-tax-exempt-switch');
    press('order-details-close');
    expect(text('cart-checkout')).toBe('Checkout $10.00');
  }
  await openCheckout();
  byCard();
  return send;
}
/** S1's first payment: one Espresso by card. */
async function payOneEspresso() {
  openPicks();
  plus('Espresso');
  expect(text('tender-take')).toBe('Take $3.00 in Card');
  await take();
  expect(legs()).toEqual([{ methodId: 'pos_card', amountMinor: 300, units: { [idOf('Espresso')]: 1 } }]);
  expect(due()).toBe('$7.00');
}
function pickRest() {
  openPicks();
  pickAll('Espresso');
  pickAll('Cold Brew');
}
// S5, the cart of an exempt sale that is partly paid, has no test: Close asks to cancel the payments first.

test('85 S1: an exempt sale is paid by items without their tax, and is stored and sent as exempt', async () => {
  const send = await taxedCheckout(true);
  await payOneEspresso();
  pickRest();
  expect(text('tender-take')).toBe('Take $7.00 in Card');
  await take();
  const { payments, totalMinor, taxExempt } = await savedOrder();
  expect({ amounts: payments.map(({ amountMinor }) => amountMinor), totalMinor, taxExempt }).toEqual({ amounts: [300, 700], totalMinor: 1000, taxExempt: true });
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(send.mock.calls[0][0].map(({ payload }) => payload.taxExempt)).toEqual([true]);
}, 20_000);

test('85 S2: an exempt sale is split into two equal parts without tax', async () => {
  await taxedCheckout(true);
  press('tender-method-pos_cash');
  press('tender-split-chip');
  press('tender-split-even-2');
  for (const part of ['1 of 2', '2 of 2']) {
    expect(text('tender-plan')).toBe(part);
    expect(text('tender-take')).toBe('Take $5.00 in Cash');
    await take();
  }
  expect((await savedOrder()).payments.map(({ method, amountMinor }) => [method, amountMinor])).toEqual([['cash', 500], ['cash', 500]]);
}, 20_000);

test('85 S3: the rest of an exempt sale in cash gives change on the exempt balance', async () => {
  await taxedCheckout(true);
  await payOneEspresso();
  press('tender-method-pos_cash');
  pickRest();
  for (const key of '1000') press(`tender-keypad-key-${key}`);
  expect(text('tender-entry-hint')).toBe('Change $3.00');
  expect(text('tender-take')).toBe('Take $7.00 in Cash');
  await take();
  expect((await savedOrder()).payments).toEqual([expect.objectContaining({ amountMinor: 300 }),
    expect.objectContaining({ method: 'cash', amountMinor: 700, tenderedMinor: 1000, changeMinor: 300 })]);
  expect((await screen.findByTestId('receipt-change-due')).textContent).toBe('Change $3.00');
}, 20_000);

test('85 S4: on the same store a sale that is not exempt is paid by items with their tax', async () => {
  await taxedCheckout(false);
  openPicks();
  plus('Espresso');
  expect(text('tender-take')).toBe('Take $3.30 in Card');
  await take();
  expect(legs()).toEqual([{ methodId: 'pos_card', amountMinor: 330, units: { [idOf('Espresso')]: 1 } }]);
  expect(due()).toBe('$7.70');
}, 20_000);

test('pickableUnits: a whole, positive quantity less its paid units, on a line that is not a return', () => {
  const picker: TenderPicker = { picked: {}, paid: { paid: 1, over: 5 }, unitMinor: () => 0, onPick: () => {} };
  const of = (id: string, quantity: number, amountMinor = 600) => pickableUnits(picker, { id, quantity }, amountMinor);
  expect(pickableUnits(undefined, { id: 'new', quantity: 2 }, 600)).toBe(0);
  expect([of('new', 2), of('paid', 2), of('over', 2), of('new', 2, 0)]).toEqual([2, 1, 0, 2]);
  expect([of('new', 0.5), of('new', 1.5), of('new', 0), of('new', -1), of('new', 2, -600)]).toEqual([0, 0, 0, 0, 0]);
});
