// #1016: v2's packages/components/src/quantity-keypad/LEDGER.md. A close of a cart line's keypad keeps the typed number
// (Done, Enter, a press outside); only Escape, which a scan sends too, drops it.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import type { CashierCapabilities } from '../lib/auth/capabilities';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { SCAN_SETTINGS_KEY } from '../lib/scan/scan-settings';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { openLineQuantity } from './cart-line-helpers';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';
import { openCartTab } from './phone-tabs-helpers';

const props: SaleScreenProps = {
  storeSettings: noTaxSettings, connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2', status: 'ready', onSignOut: () => {},
};

const till = (more: Partial<SaleScreenProps> = {}) => <><SaleScreen {...props} {...more} /><PortalHost /></>;

function windowWidth(width: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
}

beforeEach(() => {
  windowWidth(1000);
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
});

afterEach(() => {
  act(() => { for (const toast of getToasts()) dismissToast(toast.id); });
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Kind = 'quantity' | 'price';
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const type = (kind: Kind, digits: string) => { for (const digit of digits) press(`${kind}-popover-keypad-key-${digit}`); };
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
const keypad = (kind: Kind) => screen.queryByTestId(`${kind}-popover`);
const quantity = (name = 'Espresso') => screen.getByLabelText(`Edit quantity of ${name}`).textContent;
const price = () => screen.getByLabelText('Edit price of Espresso').textContent;
const openPrice = () => fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
const total = () => within(within(screen.getByTestId('cart-footer')).getByText('Total').parentElement!);

/** The till with one Espresso ($3.00) in the cart. */
function renderTill(more?: Partial<SaleScreenProps>) {
  const view = render(till(more));
  fireEvent.click(screen.getByText('Espresso'));
  act(() => dismissToast());
  return view;
}

test('K-1: a press outside the quantity keypad keeps the typed quantity, and Escape drops it', () => {
  renderTill();
  openLineQuantity('Espresso');
  type('quantity', '3');
  press('quantity-popover-overlay');
  expect(quantity()).toBe('3');
  expect(keypad('quantity')).toBeNull();
  openLineQuantity('Espresso');
  type('quantity', '5');
  escape();
  expect(quantity()).toBe('3');
  expect(keypad('quantity')).toBeNull();
});

test('K-2: a press outside the price keypad keeps the typed price, and Escape drops it', () => {
  renderTill();
  openPrice();
  type('price', '2');
  press('price-popover-overlay');
  expect(price()).toBe('$2.00');
  expect(total().getByText('$2.00')).not.toBeNull();
  expect(keypad('price')).toBeNull();
  openPrice();
  type('price', '5');
  escape();
  expect(price()).toBe('$2.00');
  expect(total().getByText('$2.00')).not.toBeNull();
  expect(keypad('price')).toBeNull();
});

test('K-3: + and − write at once, and at 1 the − removes the line, with an Undo', () => {
  renderTill();
  openLineQuantity('Espresso');
  press('quantity-popover-step-up');
  expect(quantity()).toBe('2');
  expect(keypad('quantity')).not.toBeNull();
  expect(screen.queryByTestId('quantity-popover-remove')).toBeNull();
  press('quantity-popover-step-down');
  expect(quantity()).toBe('1');
  expect(keypad('quantity')).not.toBeNull();
  expect(screen.queryByTestId('quantity-popover-step-down')).toBeNull();
  press('quantity-popover-remove');
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  expect(keypad('quantity')).toBeNull();
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'success', title: 'Espresso removed from cart' })]);
  act(() => getToasts()[0].action!.onPress());
  expect(quantity()).toBe('1');
});

test.each([
  { scan: 'a barcode', code: '2000000000015' },
  // Too short for the keypad's own scan guard: the till's scanner closes the keypad (#794).
  { scan: 'a four-digit code', code: '4711' },
])('K-4: $scan scanned over a typed quantity rings up once and leaves the line as it was', ({ code }) => {
  localStorage.setItem(SCAN_SETTINGS_KEY, JSON.stringify({ threshold: 24, minChars: 4, prefix: '', suffix: '' }));
  render(till({ scanActive: true, products: products.map(product => product.id === 80 ? { ...product, global_unique_id: code } : product) }));
  fireEvent.click(screen.getByText('Cold Brew'));
  openLineQuantity('Cold Brew');
  vi.useFakeTimers();
  // Each key goes to what has the focus at that moment: the keypad closes during the scan.
  const key = (name: string, thenMs: number) => {
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });
    act(() => { vi.advanceTimersByTime(thenMs); });
  };
  key('3', 300);
  expect(screen.getByTestId('quantity-popover-qty-value').textContent).toBe('3');
  for (const digit of code) key(digit, 5);
  key('Enter', 200);
  vi.useRealTimers();
  expect(keypad('quantity')).toBeNull();
  expect(screen.getAllByLabelText(/^Edit quantity of /)).toHaveLength(2);
  expect(quantity('Cold Brew')).toBe('1');
  expect(quantity('Espresso')).toBe('1');
});

test('K-5: a quantity past the stock is refused on a press outside, with one toast', () => {
  renderTill({ storeSettings: { ...noTaxSettings, preventOverselling: true }, products: [{ ...products[0], stock_quantity: 5 }] });
  openLineQuantity('Espresso');
  type('quantity', '9');
  press('quantity-popover-overlay');
  expect(quantity()).toBe('1');
  expect(keypad('quantity')).toBeNull();
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'warning', title: 'Only 5 available for Espresso' })]);
});

test('K-6: a price the till refuses on a press outside changes nothing and says so under the line', () => {
  renderTill();
  openPrice();
  type('price', '9007199254740992');
  press('price-popover-overlay');
  expect(keypad('price')).toBeNull();
  expect(screen.getByTestId('cart-line-price-error').textContent).toBe('That number is too large. Nothing was changed.');
  expect(price()).toBe('$3.00');
  expect(total().getByText('$3.00')).not.toBeNull();
});

test('K-7: on a narrow cart the quantity keypad offers Discount and Price, and Price drops the typed quantity', () => {
  windowWidth(600);
  renderTill();
  openCartTab();
  expect(screen.queryByTestId('price-popover-trigger')).toBeNull();
  openLineQuantity('Espresso');
  expect(screen.getByTestId('quantity-popover-action-discount')).not.toBeNull();
  type('quantity', '4');
  press('quantity-popover-action-price');
  expect(keypad('quantity')).toBeNull();
  expect(screen.getByRole('group', { name: 'Price for Espresso' })).not.toBeNull();
  expect(quantity()).toBe('1');
});

test('K-8: the price keypad closes unwritten when the discount permission goes', () => {
  const PRICES = 'edit_woocommerce_pos_prices';
  const cashier = (...granted: string[]): CashierCapabilities => ({ known: true, registry: true, granted });
  const view = renderTill({ cashier: cashier(PRICES, 'apply_woocommerce_pos_discounts') });
  openPrice();
  type('price', '9');
  expect(screen.getByTestId('price-popover-value').textContent).toBe('9');
  view.rerender(till({ cashier: cashier(PRICES) }));
  expect(keypad('price')).toBeNull();
  expect(price()).toBe('$3.00');
  expect(total().getByText('$3.00')).not.toBeNull();
});
