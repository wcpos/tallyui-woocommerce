import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { RegisterProvider } from '../lib/register/register-context';
import { OutboxProvider } from '../lib/sale/outbox-context';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';
import { openProductsTab, paneShown } from './phone-tabs-helpers';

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
});

afterEach(() => {
  cleanup();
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

test('907: text typed in the cart pane survives', async () => {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const storage = getRxStorageMemory();
  const transport = { send: async () => ({ kind: 'results' as const, results: [] }) };
  // Register sessions are on by default, so the cart pane starts with the opening amount.
  const resize = till(() => <SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}><RegisterProvider>
    <SaleScreen {...props} /><PortalHost />
  </RegisterProvider></OutboxProvider></SessionProvider>);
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
