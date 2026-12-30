import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { backToSelling, startCounting } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import * as TenderStart from '../lib/sale/use-tender-start';
import { sessionsOff } from './cart-head-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';
import { openCartTab, openProductsTab, paneShown } from './phone-tabs-helpers';

// The till's two columns from 900 wide AND 480 tall (v2's 480 height rule, the app's recorded 900 width); anything
// smaller gets the phone tabs.
const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

const innerHeight = window.innerHeight;

// useIsWide reads window.innerHeight on web, so a window size sets both it and the mocked dimensions.
function windowOf(width: number, height: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  window.innerHeight = height;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  status = 'online-website-available';
  extra = {};
});

afterEach(() => {
  cleanup();
  forgetPaymentMethods();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.innerHeight = innerHeight;
});

function expectColumns() {
  expect(screen.getByTestId('pos-products-panel')).toBeTruthy();
  expect(screen.getByTestId('pos-cart-panel')).toBeTruthy();
  expect(screen.queryByTestId('pos-pane-products')).toBeNull();
}

function expectPhoneTabs() {
  expect(screen.getByTestId('pos-pane-products')).toBeTruthy();
  expect(screen.queryByTestId('pos-products-panel')).toBeNull();
}

test('B1: 1024 × 600 shows products and cart side by side', () => {
  windowOf(1024, 600);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectColumns();
});

test('B2: 900 × 480, the boundary itself, shows the two columns', () => {
  windowOf(900, 480);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectColumns();
});

test('B3: 899 × 800 shows the phone tabs (the 900 width)', () => {
  windowOf(899, 800);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});

test('B4: 932 × 430, a large phone on its side, shows the phone tabs', () => {
  windowOf(932, 430);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});

test('B5: 1280 × 479 shows the phone tabs (the 480 height)', () => {
  windowOf(1280, 479);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});

// #907: the window crosses the two-pane width, as a tablet turned on its side does.
function till(tree = () => <><SaleScreen {...props} /><PortalHost /></>, width = 1000) {
  windowOf(width, 800);
  const { rerender } = render(tree());
  return (next: number) => { windowOf(next, 800); rerender(tree()); (next >= 900 ? expectColumns : expectPhoneTabs)(); };
}
const field = () => screen.getByTestId<HTMLInputElement>('catalogue-search');
const tiles = () => screen.queryAllByTestId(/^(variable-)?product-tile-\d+$/).map(tile => tile.dataset.testid);
const store = (position: string) => localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', position }));
// The stored position is the products' side.
const sides = [{ cart: 'right', position: 'left' }, { cart: 'left', position: 'right' }];

test.each(sides)('907: the search text and its results stay when two columns become tabs, and back (cart on the $cart)', async ({ position }) => {
  store(position);
  const resize = till();
  const first = field();
  expect(tiles().length).toBeGreaterThan(1);
  fireEvent.change(first, { target: { value: 'Espresso' } });
  await waitFor(() => expect(tiles()).toEqual(['product-tile-80']));
  for (const width of [880, 1000]) {
    resize(width);
    expect(field().value).toBe('Espresso');
    expect(tiles()).toEqual(['product-tile-80']);
    expect(field()).toBe(first);
  }
});

test.each(sides)('907: the focus stays in the search field (cart on the $cart)', ({ position }) => {
  store(position);
  const resize = till();
  const first = field();
  first.focus();
  for (const width of [1000, 880, 1000]) {
    resize(width);
    expect(document.activeElement).toBe(first);
  }
});

// Without an outbox the checkout's own way back is this button. Hidden included: the Products tab hides the cart pane.
const backToCart = { name: 'Back to cart', hidden: true };

async function checkoutInColumns() {
  store('left');
  const resize = till();
  fireEvent.click(screen.getByTestId('product-tile-80'));
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await screen.findByRole('button', backToCart);
  return resize;
}

test('907: a checkout opened in two columns shows the Cart tab when the columns become tabs', async () => {
  const resize = await checkoutInColumns();
  resize(880);
  expect([paneShown('cart'), paneShown('products')]).toEqual([true, false]);
  expect(screen.getByTestId('pos-pane-cart').contains(screen.getByRole('button', backToCart))).toBe(true);
});

test('907: Products pressed during a checkout stays, also over a change to two columns and back', async () => {
  const resize = await checkoutInColumns();
  resize(880);
  expect([paneShown('cart'), paneShown('products')]).toEqual([true, false]);
  openProductsTab();
  expect([paneShown('cart'), paneShown('products')]).toEqual([false, true]);
  resize(1000);
  resize(880);
  expect([paneShown('cart'), paneShown('products')]).toEqual([false, true]);
  expect(screen.getByRole('button', backToCart)).toBeTruthy();
});

let register: ReturnType<typeof useRegister>;
let outbox: ReturnType<typeof useOutbox>;
/** Read at each draw of `storeTill`: set it, then draw again. */
let status: OnlineStatus;
let extra: Partial<SaleScreenProps>;
function Probe() { register = useRegister(); outbox = useOutbox(); return null; }

/** A till with an order store. Register sessions are on by default, so the cart pane starts with the opening amount. */
function storeTill(width = 1000, multiplePayments = false) {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const storage = getRxStorageMemory();
  const transport = { send: async () => ({ kind: 'results' as const, results: [] }) };
  const connector = { ...createWooCommerceConnector(), paymentMethods: async () => [...APP_PAYMENT_METHODS] };
  return till(() => <OnlineStatusContext.Provider value={{ status }}><SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}><RegisterProvider>
    <Probe /><SaleScreen {...props} connector={connector} multiplePayments={multiplePayments} {...extra} /><PortalHost />
  </RegisterProvider></OutboxProvider></SessionProvider></OnlineStatusContext.Provider>, width);
}

test('907: text typed in the cart pane survives', async () => {
  const resize = storeTill();
  const amount = await screen.findByTestId<HTMLInputElement>('open-register-amount');
  fireEvent.change(amount, { target: { value: '123.45' } });
  for (const width of [880, 1000]) {
    resize(width);
    expect(screen.getByTestId<HTMLInputElement>('open-register-amount').value).toBe('123.45');
    expect(screen.getByTestId('open-register-amount')).toBe(amount);
  }
});

// react-native-web observes only a view that has its onLayout when it is first drawn, and the handle's drag needs the row's width.
test('907: the row of a till that starts with the tabs is measured once it has two columns', () => {
  const observed = new Set<Element>();
  vi.stubGlobal('ResizeObserver', class {
    observe(node: Element) { observed.add(node); }
    unobserve(node: Element) { observed.delete(node); }
    disconnect() {}
  });
  till(undefined, 880)(1000);
  expect(observed.has(screen.getByTestId('pos-resize-handle').parentElement!)).toBe(true);
});

// #907: the checkout has its own place in the row, so a payment being typed stays over a width change.
const moves = sides.flatMap(side => [{ ...side, from: 1000, to: 880 }, { ...side, from: 880, to: 1000 }]);
const PANES = {
  split: { multi: true, pane: 'split-tender', card: 'tender-method-pos_card', amount: 'tender-entry-amount', take: 'tender-take' },
  single: { multi: false, pane: 'checkout-tender', card: 'checkout-method-pos_card', amount: 'checkout-entry', take: 'checkout-commit' },
};
const press = (testId: string) => { fireEvent.click(screen.getByTestId(testId)); };
const reference = () => screen.getByLabelText<HTMLInputElement>('Terminal reference');
/** Whether an element and everything around it is drawn. */
function drawn(node: Element | null): boolean {
  for (let at = node; at; at = at.parentElement) if ((at as HTMLElement).style.display === 'none') return false;
  return node !== null;
}

/** An Espresso ($3.00) and the checkout opened; with `withRegister` the register is opened first. */
async function openPayment(kind: keyof typeof PANES, position: string, width: number, withRegister = false) {
  vi.stubGlobal('fetch', async () => { throw new TypeError('No network in this test.'); });
  store(position);
  if (!withRegister) sessionsOff();
  const resize = storeTill(width, PANES[kind].multi);
  await waitFor(() => expect(outbox.enabled && outbox.orders).toBeTruthy());
  if (withRegister) {
    fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
    press('open-register-button');
    await screen.findByTestId('cart-empty');
    await act(async () => {});
  }
  press('product-tile-80');
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await screen.findByTestId(PANES[kind].amount);
  return resize;
}

/** Card is picked and "12" stands in the reference, which has the focus. */
function typeReference(kind: keyof typeof PANES) {
  press(PANES[kind].card);
  const input = reference();
  input.focus();
  fireEvent.change(input, { target: { value: '12' } });
  return input;
}

for (const kind of ['split', 'single'] as const) {
  test.each(moves)(`907: a card reference being typed stays with its focus, ${kind} pane, $from to $to (cart on the $cart)`, async ({ position, from, to }) => {
    const resize = await openPayment(kind, position, from);
    const input = typeReference(kind);
    resize(to);
    await act(async () => {});
    expect(reference()).toBe(input);
    expect(input.value).toBe('12');
    expect(document.activeElement).toBe(input);
  }, 20_000);

  test.each(moves)(`907: an amount typed on the pane stays with its focus, ${kind} pane, $from to $to (cart on the $cart)`, async ({ position, from, to }) => {
    const { pane, amount } = PANES[kind];
    const resize = await openPayment(kind, position, from);
    const typedOn = screen.getByTestId(pane);
    expect(document.activeElement).toBe(typedOn);
    for (const key of '500') fireEvent.keyDown(typedOn, { key });
    expect(screen.getByTestId(amount).textContent).toBe('$5.00');
    resize(to);
    await act(async () => {});
    expect(screen.getByTestId(amount).textContent).toBe('$5.00');
    expect(screen.getByTestId(pane)).toBe(typedOn);
    expect(document.activeElement).toBe(typedOn);
  }, 20_000);
}

test.each(sides)('907: with the tabs the checkout is what the Cart tab shows, and Products keeps it (cart on the $cart)', async ({ position }) => {
  await openPayment('split', position, 880);
  const pane = screen.getByTestId('split-tender');
  const expectOnce = () => {
    expect([screen.getAllByTestId('pos-pane-cart').length, screen.getAllByTestId('cart-pane').length]).toEqual([1, 1]);
    expect(within(screen.getByTestId('pos-pane-cart')).getByTestId('cart-pane').contains(pane)).toBe(true);
  };
  expectOnce();
  expect([drawn(pane), paneShown('products')]).toEqual([true, false]);
  openProductsTab();
  expectOnce();
  expect([drawn(pane), drawn(screen.getByTestId('product-tile-80'))]).toEqual([false, true]);
  openCartTab();
  expect(screen.getByTestId('split-tender')).toBe(pane);
  expect([drawn(pane), paneShown('products')]).toEqual([true, false]);
}, 20_000);

/** Written to the stored session, as from elsewhere: the till's own action refuses to count during a payment. */
async function countStarts() {
  const sessions = outbox.enabled ? outbox.orders!.database.collections.register_sessions : undefined;
  const id = register!.session!.id;
  await act(async () => { await startCounting(sessions!, id); });
  const count = await screen.findByTestId('register-count');
  const resume = async () => {
    await act(async () => { await backToSelling(sessions!, id); });
    await waitFor(() => expect(screen.queryByTestId('register-count')).toBeNull());
  };
  return { count, resume };
}

test.each(sides)('907: with the tabs the register count ends the payment pane, which is drawn anew with the focus after it (cart on the $cart)', async ({ position }) => {
  await openPayment('split', position, 880, true);
  typeReference('split');
  const { count, resume } = await countStarts();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  expect(screen.getAllByTestId('pos-pane-cart')).toHaveLength(1);
  expect(screen.getByTestId('pos-pane-cart').contains(count)).toBe(true);
  expect([drawn(count), paneShown('products')]).toEqual([true, false]);
  await resume();
  expect(screen.getAllByTestId('split-tender')).toHaveLength(1);
  const pane = within(screen.getByTestId('pos-pane-cart')).getByTestId('split-tender');
  expect([drawn(pane), document.activeElement === pane]).toEqual([true, true]);
  expect(screen.getByTestId('checkout-ledger-empty')).toBeTruthy();
}, 20_000);

test.each(['split', 'single'] as const)('907: with the tabs the register count closes the offline question with nothing taken, %s pane', async kind => {
  const { pane, amount } = PANES[kind];
  // Called with the live sale at each draw of the till.
  const drawnWith = vi.spyOn(TenderStart, 'useTenderStart');
  const resize = await openPayment(kind, 'left', 880, true);
  status = 'offline';
  resize(880);
  for (const key of '500') fireEvent.keyDown(screen.getByTestId(pane), { key });
  expect(screen.getByTestId(amount).textContent).toBe('$5.00');
  press(PANES[kind].take);
  await screen.findByTestId('checkout-offline-dialog');
  expect(screen.getByTestId('checkout-offline-confirm')).toBeTruthy();
  // A payment of the whole $3.00 completes the sale, which stores its order.
  const expectNothingAskedOrTaken = async () => {
    expect(['checkout-offline-dialog', 'checkout-offline-confirm'].map(id => screen.queryByTestId(id))).toEqual([null, null]);
    expect(outbox.enabled && await outbox.orders!.find().exec()).toEqual([]);
  };
  const { resume } = await countStarts();
  await expectNothingAskedOrTaken();
  await resume();
  await expectNothingAskedOrTaken();
  expect(drawnWith.mock.lastCall![0].order).toMatchObject({ totalMinor: 300, balanceDueMinor: 300, payments: [] });
  expect(drawn(screen.getByTestId(pane))).toBe(true);
  expect(screen.getByTestId(PANES[kind].take).textContent).toBe('Take $3.00 in Cash');
}, 20_000);

test.each(sides)("907: the phone's pick list gives way to the keypad in two columns (cart on the $cart)", async ({ position }) => {
  const resize = await openPayment('split', position, 880);
  press('tender-split-chip');
  press('tender-pick-items');
  expect([screen.queryByTestId('tender-pick-list') !== null, screen.queryByTestId('tender-keypad')]).toEqual([true, null]);
  resize(1000);
  await act(async () => {});
  expect(drawn(screen.getByTestId('tender-keypad'))).toBe(true);
  expect(screen.queryByTestId('tender-pick-list')).toBeNull();
  fireEvent.keyDown(screen.getByTestId('split-tender'), { key: '2' });
  expect(screen.getByTestId('tender-entry-amount').textContent).toBe('$0.02');
}, 20_000);

/** The panes of the till's row, by its children in the document's order; a hidden pane is one of them. */
const rowOf = (row: Element) => Array.from(row.children, child => {
  const holds = (id: string) => child.matches(`[data-testid="${id}"]`) || child.querySelector(`[data-testid="${id}"]`) !== null;
  return holds('pos-resize-handle') ? 'handle' : holds('split-tender') ? 'checkout' : holds('catalogue-search') ? 'products' : 'cart';
});

test.each([
  { cart: 'right', position: 'left', selling: ['products', 'handle', 'cart'], paying: ['checkout', 'handle', 'cart'], tabs: ['products', 'checkout', 'cart'] },
  { cart: 'left', position: 'right', selling: ['cart', 'handle', 'products'], paying: ['cart', 'handle', 'checkout'], tabs: ['cart', 'products', 'checkout'] },
] as const)('the order of the panes in the row: paying in two columns, paying with the tabs, selling in two columns (cart on the $cart)', async ({ position, selling, paying, tabs }) => {
  const resize = await openPayment('split', position, 1000);
  const row = screen.getByTestId('pos-resize-handle').parentElement!;
  expect(rowOf(row)).toEqual(paying);
  // Only with the tabs are the products and the checkout both in the row.
  resize(880);
  expect(rowOf(row)).toEqual(tabs);
  resize(1000);
  press('checkout-close');
  await screen.findByTestId('cart-checkout');
  expect(rowOf(row)).toEqual(selling);
}, 20_000);

test.each(sides)('with the tabs a payment is drawn without the cart, with one message line and one sync line (cart on the $cart)', async ({ position }) => {
  extra = { cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: () => new Promise(() => {}) };
  await openPayment('split', position, 880);
  // The first sale waits for the store, which gives the sync line.
  press('tender-take');
  await screen.findByTestId('receipt-order');
  fireEvent.click(screen.getByText('New sale'));
  await screen.findByTestId('sync-status');
  press('register-bar-avatar');
  press('user-sheet-user-b');
  await act(async () => { press('switch-confirm-confirm'); });
  fireEvent.click(await screen.findByTestId('product-tile-80'));
  openCartTab();
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  const pane = await screen.findByTestId('split-tender');
  const panes = Array.from(screen.getByTestId('pos-pane-products').parentElement!.children);
  expect(panes).toHaveLength(3);
  expect(panes.filter(drawn)).toEqual([screen.getByTestId('pos-pane-cart')]);
  expect(screen.getByTestId('pos-pane-cart').contains(pane)).toBe(true);
  // The hidden products pane has a message line of its own.
  expect(screen.getAllByText('Switching cashier…').filter(drawn)).toHaveLength(1);
  expect(screen.getAllByTestId('sync-status').map(drawn)).toEqual([true]);
}, 20_000);
