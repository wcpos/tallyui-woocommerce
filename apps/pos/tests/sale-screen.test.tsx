import { openLineQuantity, setLineQuantity, removeLine, EMPTY_CART_TEXT } from './cart-line-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { Cart } from '@tallyui/components';
import * as TallyComponents from '@tallyui/components';
import * as OpenOrdersListModule from '../components/open-orders-list';
import { createTallyDatabase } from '@tallyui/database';
import { catalogueEntries, TaxProvider, useSale } from '@tallyui/pos';
import type { OutboxState } from '@tallyui/pos';
import { SaleScreen as SaleScreenWithoutHost, syncLineShown } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { VariantChooser } from '../components/variant-chooser';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { TILL_CASHIER_TOAST_ID, TILL_MESSAGE_TOAST_ID } from '../lib/toast/till-message';
import { ADDED_TO_CART_TOAST_ID } from '../lib/toast/added-to-cart-toast';
import { PortalHost } from '@tallyui/primitives';
import type { SaleScreenProps } from '../components/sale-screen';
import { parkedCartSchema, parkedCartMigrationStrategies, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { openParkedList, parkedRow, parkedTabs, resumeFromList, rowContents } from './open-orders-helpers';
import { cartPane, cartTabCount, openCartTab, openProductsTab, paneShown, productsPane } from './phone-tabs-helpers';
import * as ScanSoundModule from '../lib/scan/scan-sound';
import { SCAN_SOUND_KEY } from '../lib/scan/scan-sound';
import { scanLogger } from '../lib/scan/scan-log';
import { installFakeAudio, tones } from './fake-audio-context';
import { openAddMenuItem } from './cart-head-helpers';
import { takeCash } from './tender-helpers';

function SaleScreen(props: SaleScreenProps) {
  return <><SaleScreenWithoutHost {...props} /><PortalHost /></>;
}

// The Cart sets no testID on a line. Each line sits in its own wrapper: the CartLine row first
// (Qty, Item, Price when the cart is wide enough, Total cells), with an Edit quantity of <name> trigger in Qty.
function queryCartItem(name: string): HTMLElement | null {
  // By its aria-label, not getByRole: a role query re-reads every button's name and is slow inside waitFor.
  let node: HTMLElement | null = screen.queryByLabelText(`Edit quantity of ${name}`);
  while (node && !(node.firstElementChild && within(node.firstElementChild as HTMLElement).queryByText(name))) node = node.parentElement;
  return node;
}

function cartItem(name: string): HTMLElement {
  const item = queryCartItem(name);
  if (!item) throw new Error(`No cart line for ${name}`);
  return item;
}

// Collapses whitespace as getByText's default normalizer does (Intl puts a no-break space in "KWD 2.501").
const text = (node: Element) => node.textContent!.replace(/\s+/g, ' ').trim();

// unitPrice is undefined when the Price column folds away (a narrow cart or a phone).
function queryCartLine(name: string): { quantity: string; unitPrice: string | undefined; total: string } | null {
  const row = queryCartItem(name)?.firstElementChild;
  if (!row) return null;
  const cells = Array.from(row.children);
  return {
    quantity: text(cells[0]),
    unitPrice: cells.length === 4 ? text(cells[2].lastElementChild!) : undefined,
    total: text(cells[cells.length - 1]),
  };
}

function cartLine(name: string) {
  const line = queryCartLine(name);
  if (!line) throw new Error(`No cart line for ${name}`);
  return line;
}

// A narrow cart offers the line's Price action in its quantity popover.
function priceActions(): HTMLElement[] {
  return screen.queryAllByTestId('quantity-popover-action-price');
}

function priceAction(name: string): HTMLElement {
  openLineQuantity(name);
  return screen.getByTestId('quantity-popover-action-price');
}

// "Total" is also a cart column head; the summary row's label is the one outside the heads.
function summaryRow(label: string): HTMLElement {
  const labels = screen.getAllByText(label).filter(node => !node.closest('[role="columnheader"]'));
  expect(labels).toHaveLength(1);
  return labels[0].parentElement!;
}

addRxPlugin(RxDBMigrationSchemaPlugin);

const shirt = { ...products[2], variation_docs: variations.documents.filter(doc => doc.parent_id === products[2].id)
  .map(doc => ({ ...doc.payload, barcode: doc.payload.global_unique_id })) };
// A tap on a product whose variants are all full drills in, in the table too (catalogue-drill-in.test), so the
// chooser's cancel test adds a fourth variant, L in any colour, which keeps a table click on the chooser path.
const anyShirt = { ...shirt, attributes: [
  { id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M', 'L'] },
  { id: 0, name: 'Colour', position: 1, visible: true, variation: true, options: ['Black', 'White'] },
], variation_docs: [...shirt.variation_docs, { ...shirt.variation_docs[2], id: 107, name: 'L', sku: 'MER-TEE-L',
  barcode: undefined, global_unique_id: '', attributes: [{ id: 0, name: 'Size', slug: 'size', option: 'L' }] }] };

const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => {
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
});
// A grid tap on a product with several variants drills in (catalogue-drill-in.test); the table keeps the chooser.
const tableView = () => localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', view: 'table' }));

afterEach(() => {
  act(() => dismissToast());
  cleanup();
  forgetPaymentMethods();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A scanner's burst with no input focused. */
function wedge(code: string) {
  vi.useFakeTimers();
  try {
    act(() => {
      for (const key of [...code, 'Enter']) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      }
    });
  } finally {
    vi.useRealTimers();
  }
}

test('barcode Enter adds Espresso, shows feedback and clears search', () => {
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2000000000015' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(cartTabCount()).toBe('1');
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-added-to-cart', type: 'success', title: 'Espresso added to cart' })]);
  expect(input.value).toBe('');
});

test('submitting the same barcode twice adds two items', () => {
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products');
  for (let i = 0; i < 2; i++) {
    fireEvent.change(input, { target: { value: '2000000000015' } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }
  expect(cartTabCount()).toBe('2');
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-added-to-cart', title: '2 items added to cart' })]);
});

test('a variation barcode adds the exact option without opening the chooser', () => {
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products');
  fireEvent.change(input, { target: { value: '2000000000138' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.queryByText('Choose an option')).toBeNull();
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-added-to-cart', type: 'success', title: 'T-Shirt · S / Black added to cart' })]);
  expect(cartTabCount()).toBe('1');
});

test('a variable parent barcode warns and searches without opening the chooser', () => {
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2000000000121' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.queryByText('Choose an option')).toBeNull();
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-scan-alert', type: 'warning', title: 'Choose a variation', description: 'T-Shirt — 2000000000121' })]);
  expect(input.value).toBe('2000000000121');
  expect(cartTabCount()).toBe('New');
});

test('an unknown scanned barcode goes to search and reports no match', () => {
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  wedge('999999999');
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-scan-alert', type: 'warning', title: 'Barcode not found', description: '999999999 — not in this store' })]);
  expect(productsPane().queryByText('Barcode not found — 999999999')).toBeNull();
  expect(input.value).toBe('999999999');
  expect(cartTabCount()).toBe('New');
});

test('an unknown scanned barcode is "not in this store" only once the products are up to date', () => {
  const view = render(<SaleScreen {...props} productsDownloaded={false} />);
  wedge('999999999');
  expect(getToasts()).toEqual([expect.objectContaining({ title: 'Barcode not found', description: '999999999 — not on this device; the product list is not up to date yet' })]);
  view.rerender(<SaleScreen {...props} productsDownloaded />);
  wedge('999999999');
  expect(getToasts()).toEqual([expect.objectContaining({ title: 'Barcode not found', description: '999999999 — not in this store' })]);
});

// v2 products/index.tsx:418,578: Enter on a typed word does nothing beyond the search.
test('a typed word plus Enter filters at once, with no toast, tone or log', () => {
  const feedback = vi.spyOn(ScanSoundModule, 'scanFeedback');
  const logs = [vi.spyOn(scanLogger, 'info'), vi.spyOn(scanLogger, 'warn')];
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'cold' } });
  expect(productsPane().getByText('Espresso')).not.toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([]);
  expect(feedback).not.toHaveBeenCalled();
  expect(logs.flatMap(log => log.mock.calls)).toEqual([]);
  expect(input.value).toBe('cold');
  expect(productsPane().getByText('Cold Brew')).not.toBeNull();
  expect(productsPane().queryByText('Espresso')).toBeNull();
  expect(cartTabCount()).toBe('New');
});

/** Keys sent to the search box as a browser does, `gap` ms apart, without the Enter. Only Date is faked. */
function burstInto(input: HTMLInputElement, code: string, gap = 5) {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    for (const key of code) {
      fireEvent.keyDown(input, { key });
      fireEvent.change(input, { target: { value: input.value + key } });
      vi.setSystemTime(Date.now() + gap);
    }
  } finally {
    vi.useRealTimers();
  }
}

test('an unknown code scanned into the search box is reported and stays in it', () => {
  const feedback = vi.spyOn(ScanSoundModule, 'scanFeedback');
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  burstInto(input, '999999999');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-scan-alert', type: 'warning', title: 'Barcode not found', description: '999999999 — not in this store' })]);
  expect(feedback.mock.calls).toEqual([['failure']]);
  expect(input.value).toBe('999999999');
});

test('a scan into the search box whose Enter comes late is still reported', async () => {
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  burstInto(input, '999999999');
  await act(() => new Promise(resolve => setTimeout(resolve, 250)));
  expect(getToasts()).toEqual([]);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([expect.objectContaining({ title: 'Barcode not found' })]);
});

test('the same code typed by hand into the search box is a silent search', () => {
  const feedback = vi.spyOn(ScanSoundModule, 'scanFeedback');
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  burstInto(input, '999999999', 100);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([]);
  expect(feedback).not.toHaveBeenCalled();
  expect(input.value).toBe('999999999');
});

test('a scan in the search box that the cashier then edits is a silent search', () => {
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  burstInto(input, '999999999');
  fireEvent.keyDown(input, { key: 'Backspace' });
  fireEvent.change(input, { target: { value: '99999999' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([]);
});

test('a known barcode scanned into the search box adds its product once', () => {
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  burstInto(input, '2000000000015');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input.value).toBe('');
  openCartTab();
  expect(cartLine('Espresso').quantity).toBe('1');
});

test('a scan in the search box counts for one Enter', async () => {
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  burstInto(input, '999999999');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([expect.objectContaining({ title: 'Barcode not found' })]);
  act(() => dismissToast());
  fireEvent.change(input, { target: { value: '' } });
  await productsPane().findByText('Espresso');
  fireEvent.change(input, { target: { value: '999999999' } });
  expect(productsPane().getByText('Espresso')).not.toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(productsPane().queryByText('Espresso')).toBeNull();
  expect(getToasts()).toEqual([]);
  expect(input.value).toBe('999999999');
});

test('a keydown without a key in the search box does nothing', () => {
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => { event.preventDefault(); errors.push(event.error); };
  render(<SaleScreen {...props} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  window.addEventListener('error', onError);
  try {
    act(() => { input.dispatchEvent(new Event('keydown', { bubbles: true })); });
  } finally {
    window.removeEventListener('error', onError);
  }
  expect(errors).toEqual([]);
  burstInto(input, '2000000000015');
  fireEvent.keyDown(input, { key: 'Enter' });
  openCartTab();
  expect(cartLine('Espresso').quantity).toBe('1');
});

test('an out-of-stock barcode reports stock and adds nothing', () => {
  render(<SaleScreen {...props} products={[{ ...products[0], stock_status: 'outofstock', stock_quantity: 0 }]} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2000000000015' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-scan-alert', type: 'warning', title: 'Espresso out of stock', description: '2000000000015' })]);
  expect(productsPane().queryByText('Espresso out of stock')).toBeNull();
  expect(input.value).toBe('2000000000015');
  expect(cartTabCount()).toBe('New');
});

test('several barcode matches report the count and keep the code in search', () => {
  render(<SaleScreen {...props} products={[products[0], { ...products[0], id: 980, name: 'Espresso Twin' }]} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2000000000015' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-scan-alert', type: 'warning', title: 'Several matches', description: '2 products found locally — 2000000000015' })]);
  expect(productsPane().queryByText('Several matches: 2 products found — 2000000000015')).toBeNull();
  expect(input.value).toBe('2000000000015');
  expect(cartTabCount()).toBe('New');
});

test('R-2 a 13-digit scan of a variable product stored with 12 digits searches for the stored code and shows it', async () => {
  render(<SaleScreen {...props} products={[products[0], products[1], { ...shirt, global_unique_id: '012345678905' }]} />);
  wedge('0012345678905');
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-scan-alert', title: 'Choose a variation', description: 'T-Shirt — 0012345678905' })]);
  expect((screen.getByPlaceholderText('Search products') as HTMLInputElement).value).toBe('012345678905');
  await waitFor(() => expect(productsPane().queryByText('Espresso')).toBeNull());
  expect(productsPane().getByText('T-Shirt')).not.toBeNull();
  expect(cartTabCount()).toBe('New');
});

function scanInto(input: HTMLElement, code: string) {
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

test('with scan sound on, an added product plays success and a parent or unknown code plays failure', () => {
  installFakeAudio();
  localStorage.setItem(SCAN_SOUND_KEY, JSON.stringify({ enabled: true, theme: 'classic' }));
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products');
  scanInto(input, '2000000000015');
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-added-to-cart', type: 'success', title: 'Espresso added to cart' })]);
  expect(tones()).toEqual(['sine 880', 'sine 1320']);
  installFakeAudio();
  wedge('999999999');
  expect(getToasts()).toContainEqual(expect.objectContaining({ id: 'pos-scan-alert', description: '999999999 — not in this store' }));
  expect(productsPane().queryByText('Barcode not found — 999999999')).toBeNull();
  expect(tones()).toEqual(['square 330', 'square 220']);
  installFakeAudio();
  scanInto(input, '2000000000121');
  expect(getToasts()).toContainEqual(expect.objectContaining({ id: 'pos-scan-alert', title: 'Choose a variation', description: 'T-Shirt — 2000000000121' }));
  expect(tones()).toEqual(['square 330', 'square 220']);
});

// useSale answers its own CartErrors as a string (#796); this is an error the cart rethrows: a price whose
// minor units overflow to Infinity makes the cart builder throw a RangeError.
test('with scan sound on, a scanned product the cart refuses plays failure, not success', () => {
  installFakeAudio();
  localStorage.setItem(SCAN_SOUND_KEY, JSON.stringify({ enabled: true, theme: 'classic' }));
  render(<SaleScreen {...props} products={[{ ...products[0], price: '1e307', regular_price: '1e307', on_sale: false }]} />);
  scanInto(screen.getByPlaceholderText('Search products'), '2000000000015');
  expect(getToasts()).toContainEqual(expect.objectContaining({ id: TILL_MESSAGE_TOAST_ID, title: 'Price must be integer minor units' }));
  expect(screen.queryByText('Espresso added to cart')).toBeNull();
  expect(getToasts()).toEqual([
    expect.objectContaining({ id: 'pos-scan-alert', type: 'error', title: 'Couldn’t add to cart', description: 'Espresso' }),
    expect.objectContaining({ id: TILL_MESSAGE_TOAST_ID }),
  ]);
  expect(tones()).toEqual(['square 330', 'square 220']);
});

test('with scan sound off, a scan plays nothing', () => {
  installFakeAudio();
  render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
  const input = screen.getByPlaceholderText('Search products');
  scanInto(input, '2000000000015');
  wedge('999999999');
  expect(getToasts()).toContainEqual(expect.objectContaining({ id: 'pos-scan-alert', description: '999999999 — not in this store' }));
  expect(productsPane().queryByText('Barcode not found — 999999999')).toBeNull();
  expect(tones()).toEqual([]);
});

test('a document wedge burst adds Espresso and shows feedback', () => {
  vi.useFakeTimers();
  try {
    render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
    act(() => {
      for (const key of [...'2000000000015', 'Enter']) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      }
    });
    expect(cartTabCount()).toBe('1');
    expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-added-to-cart', type: 'success', title: 'Espresso added to cart' })]);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test('tapping tiles shows one added-to-cart toast that counts quick adds', () => {
  render(<><SaleScreen {...props} /><Toaster /></>);
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(screen.getAllByTestId('success-toast')).toHaveLength(1);
  expect(within(screen.getByTestId('success-toast')).getByText('Espresso added to cart')).not.toBeNull();
  fireEvent.click(productsPane().getByText('Cold Brew'));
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(screen.getAllByTestId('success-toast')).toHaveLength(1);
  expect(within(screen.getByTestId('success-toast')).getByText('3 items added to cart')).not.toBeNull();
});

test('with prevent overselling on, a second tap past stock is refused with Only 1 available', () => {
  render(<SaleScreen {...props} storeSettings={{ ...noTaxSettings, preventOverselling: true }}
    products={[{ ...products[0], stock_quantity: 1 }]} />);
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(cartTabCount()).toBe('1');
  act(() => dismissToast());
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(cartTabCount()).toBe('1');
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'warning', title: 'Only 1 available for Espresso' })]);
});

test('with prevent overselling on, a variation that owns its stock is refused past its own quantity', () => {
  render(<SaleScreen {...props} storeSettings={{ ...noTaxSettings, preventOverselling: true }}
    products={[{ ...shirt, variation_docs: [{ ...shirt.variation_docs[2], manage_stock: true, stock_quantity: 1 }] }]} />);
  fireEvent.click(productsPane().getByText('T-Shirt'));
  expect(cartTabCount()).toBe('1');
  act(() => dismissToast());
  fireEvent.click(productsPane().getByText('T-Shirt'));
  expect(cartTabCount()).toBe('1');
  openCartTab();
  expect(cartLine('T-Shirt · M / Black').quantity).toBe('1');
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'warning', title: 'Only 1 available for T-Shirt · M / Black' })]);
});

test('with prevent overselling off, taps past stock still add', () => {
  render(<SaleScreen {...props} storeSettings={{ ...noTaxSettings, preventOverselling: false }}
    products={[{ ...products[0], stock_quantity: 1 }]} />);
  fireEvent.click(productsPane().getByText('Espresso'));
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(cartTabCount()).toBe('2');
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'success', title: '2 items added to cart' })]);
});

test('a backorder-notify product adds and warns it will be backordered', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', showOutOfStock: true }));
  render(<SaleScreen {...props} storeSettings={{ ...noTaxSettings, preventOverselling: true }}
    products={[{ ...products[0], stock_quantity: 0, stock_status: 'onbackorder', backorders: 'notify' }]} />);
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(cartTabCount()).toBe('1');
  expect(getToasts()).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'warning', title: 'Espresso will be backordered' }),
  ]));
});

test('a repeated scan past stock shows only the guard warning', () => {
  render(<SaleScreen {...props} storeSettings={{ ...noTaxSettings, preventOverselling: true }}
    products={[{ ...products[0], stock_quantity: 1 }]} />);
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  scanInto(input, '2000000000015');
  act(() => dismissToast());
  scanInto(input, '2000000000015');
  expect(cartTabCount()).toBe('1');
  expect(input.value).toBe('2000000000015');
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'warning', title: 'Only 1 available for Espresso' })]);
});

test('the sale passes show out-of-stock products to its scan handler', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', showOutOfStock: true }));
  render(<SaleScreen {...props} products={[{ ...products[0], stock_quantity: 0, stock_status: 'outofstock' }]} />);
  scanInto(screen.getByPlaceholderText('Search products'), '2000000000015');
  expect(cartTabCount()).toBe('1');
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'success', title: 'Espresso added to cart' })]);
});

test('a variant added from a tap is named by its parent product', () => {
  render(<><SaleScreen {...props} products={[{ ...shirt, variation_docs: shirt.variation_docs.slice(2) }]} /><Toaster /></>);
  fireEvent.click(screen.getByText('T-Shirt'));
  expect(within(screen.getByTestId('success-toast')).getByText('T-Shirt added to cart')).not.toBeNull();
});

test('narrow: adds, opens, changes quantity, removes and returns to products', () => {
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  expect(cartTabCount()).toBe('1');
  openCartTab();
  expect(cartPane().getByText('Espresso')).not.toBeNull();
  expect(paneShown('products')).toBe(false);
  setLineQuantity('Espresso', 2);
  expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: undefined, total: '$6.00' });
  expect(within(screen.getByText('Subtotal').parentElement!).getByText('$6.00')).not.toBeNull();
  removeLine('Espresso');
  expect(cartPane().queryByText('Espresso')).toBeNull();
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  openProductsTab();
  expect(paneShown('products')).toBe(true);
  expect(screen.getByPlaceholderText('Search products')).not.toBeNull();
  expect(productsPane().getByText('Espresso')).not.toBeNull();
  expect(cartTabCount()).toBe('New');
});

test('variable products without options add nothing and say so in a toast, which stays when a simple product is added', () => {
  render(<><SaleScreen {...props} products={[products[0], { ...shirt, variation_docs: [] }]} /><Toaster /></>);
  fireEvent.click(screen.getByText('T-Shirt'));
  expect(within(screen.getByTestId('warning-toast')).getByText('T-Shirt has no options to sell')).not.toBeNull();
  expect(cartTabCount()).toBe('New');
  fireEvent.click(screen.getByText('Espresso'));
  expect(within(screen.getByTestId('warning-toast')).getByText('T-Shirt has no options to sell')).not.toBeNull();
  expect(cartTabCount()).toBe('1');
});

// Since B10 the till drills into a product without option groups, so a tap no longer reaches the flat list.
test('variants: lists synced titles, prices and stock, then adds the selected variant', () => {
  const traits = props.connector.traits.product, onSelect = vi.fn();
  render(<VariantChooser entries={catalogueEntries([shirt], traits, { currency: props.currency })} currency={props.currency}
    traits={traits} onSelect={onSelect} onClose={() => {}} />);
  for (const title of ['S / Black', 'S / White', 'M / Black']) {
    const option = screen.getByRole('button', { name: new RegExp(title) });
    expect(within(option).getByText(title)).not.toBeNull();
    expect(within(option).getByText('$25.00')).not.toBeNull();
    expect(within(option).getByText('In stock · 10')).not.toBeNull();
  }
  fireEvent.click(screen.getByRole('button', { name: /M \/ Black/ }));
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect.mock.calls[0][0].variant.title).toBe('M / Black');
});

test('one purchasable variant adds immediately', () => {
  render(<SaleScreen {...props} products={[{ ...shirt, variation_docs: shirt.variation_docs.slice(2) }]} />);
  fireEvent.click(screen.getByText('T-Shirt'));
  expect(screen.queryByText('Choose an option')).toBeNull();
  expect(cartTabCount()).toBe('1');
  openCartTab();
  expect(screen.getByText('T-Shirt · M / Black')).not.toBeNull();
});

test('cancelling the variant chooser adds nothing', () => {
  tableView();
  render(<SaleScreen {...props} products={[anyShirt]} />);
  fireEvent.click(screen.getByText('T-Shirt'));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('T-Shirt')).not.toBeNull();
  expect(cartTabCount()).toBe('New');
});

test('editing Espresso ×2 changes the unit price and subtotal exactly', () => {
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  setLineQuantity('Espresso', 2);
  // Narrow: no Price column, so no price popover; the line's Price action opens the inline form.
  expect(screen.queryByLabelText('Edit price of Espresso')).toBeNull();
  fireEvent.click(priceAction('Espresso'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Price value' }), { target: { value: '2.50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: undefined, total: '$5.00' });
  expect(within(screen.getByText('Subtotal').parentElement!).getByText('$5.00')).not.toBeNull();
  expect(within(summaryRow('Total')).getByText('$5.00')).not.toBeNull();
});

test('invalid prices leave the form open and Cancel preserves the original price and total', () => {
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  setLineQuantity('Espresso', 2);
  fireEvent.click(priceAction('Espresso'));
  for (const [value, message] of [
    ['', 'Enter a price.'], ['abc', 'Enter a number.'], ['-1', 'Enter a price of 0 or more.'],
    ['1.2.3', 'Enter a number.'], ['2.501', 'Use at most 2 decimal places.'],
    ['1e2', 'Enter a number.'], ['9007199254740992', 'That number is too large. Nothing was changed.'],
  ]) {
    fireEvent.change(screen.getByRole('textbox', { name: 'Price value' }), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByRole('group', { name: 'Price for Espresso' })).not.toBeNull();
    expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: undefined, total: '$6.00' });
    expect(within(summaryRow('Total')).getByText('$6.00')).not.toBeNull();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: undefined, total: '$6.00' });
  expect(within(screen.getByText('Subtotal').parentElement!).getByText('$6.00')).not.toBeNull();
  expect(within(summaryRow('Total')).getByText('$6.00')).not.toBeNull();
}, 20_000);

test('parks with +, shows the parked customer in the list and restores them to the cart', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const gee = { id: '7', name: 'Gee Four', email: 'gee@example.invalid' };
  const customers = { search: vi.fn().mockResolvedValue([gee]), create: vi.fn().mockResolvedValue(gee) };
  render(<SaleScreen {...props} customers={customers} />);
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  fireEvent.click(screen.getByText('Espresso'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  openParkedList();
  const row = parkedRow();
  expect(within(row).getByText('Gee Four')).not.toBeNull();
  expect(rowContents(row).items).toBe('Espresso');
  expect(within(row).getByText('$3.00')).not.toBeNull();
  await act(async () => { fireEvent.click(row); });
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(await screen.findByRole('button', { name: 'Customer: Gee Four' })).not.toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
}, 20_000);

// D2: v2's default customer (use-default-customer-id.ts) is on every new cart, never on a resumed one.
test('a new sale starts with the default customer; a resumed one keeps its own, Guest included', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const gee = { id: '7', name: 'Gee Four', email: 'gee@example.invalid' };
  const anna = { id: '3', name: 'Anna Bell', email: 'anna@example.invalid' };
  const customers = { search: vi.fn().mockResolvedValue([anna]), create: vi.fn().mockResolvedValue(anna) };
  const chip = () => screen.getByTestId('cart-customer-name').getAttribute('aria-label');
  const view = render(<SaleScreen {...props} customers={customers} />);
  expect(chip()).toBe('Customer: Guest');
  // Resolved after mount: the idle first sale takes it.
  view.rerender(<SaleScreen {...props} customers={customers} defaultCustomer={gee} />);
  expect(chip()).toBe('Customer: Gee Four');
  // The cashier puts Guest on this sale, and parks it.
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  await act(async () => { fireEvent.click(screen.getByTestId('customer-option-guest')); });
  fireEvent.click(screen.getByText('Espresso'));
  expect(chip()).toBe('Customer: Guest');
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  // The next new sale has the default again; the cashier changes it to Anna.
  expect(chip()).toBe('Customer: Gee Four');
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'anna' } });
  fireEvent.click(await screen.findByLabelText('Anna Bell, anna@example.invalid'));
  fireEvent.click(screen.getByText('Cold Brew'));
  expect(chip()).toBe('Customer: Anna Bell');
  const resumeOnly = async (line: string) => {
    await resumeFromList();
    await waitFor(() => expect(screen.queryByLabelText(`Edit quantity of ${line}`)).not.toBeNull());
  };
  // Resuming the Guest sale parks Anna's and restores Guest, not the default; resuming Anna's restores Anna.
  await resumeOnly('Espresso');
  expect(chip()).toBe('Customer: Guest');
  await resumeOnly('Cold Brew');
  expect(chip()).toBe('Customer: Anna Bell');
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
}, 20_000);

test('with a Guest default every new sale is Guest, and a default resolved later reaches only an idle cart', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const gee = { id: '7', name: 'Gee Four' };
  const customers = { search: vi.fn().mockResolvedValue([]), create: vi.fn() };
  const chip = () => screen.getByTestId('cart-customer-name').getAttribute('aria-label');
  const view = render(<SaleScreen {...props} customers={customers} defaultCustomer={null} />);
  expect(chip()).toBe('Customer: Guest');
  fireEvent.click(screen.getByText('Espresso'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(chip()).toBe('Customer: Guest');
  fireEvent.click(screen.getByText('Cold Brew'));
  // A cart with a line keeps its customer when the default changes; the next new sale takes it.
  view.rerender(<SaleScreen {...props} customers={customers} defaultCustomer={gee} />);
  expect(chip()).toBe('Customer: Guest');
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(chip()).toBe('Customer: Gee Four');
}, 20_000);

// The shop is in the US (10 %); the table also holds DE at 20 %. Espresso is $10.00.
const rate = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
const taxed: Partial<SaleScreenProps> = {
  storeSettings: { ...noTaxSettings, taxBasedOn: 'billing', baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
    taxRatesPpm: { default: 100000 },
    taxRates: { standard: [{ id: 1, code: 'US-TAX-1', label: 'Tax', rate: '10.0000', priority: 1, compound: false, shipping: true }] },
    taxRateTable: [{ ...rate, id: 1, country: 'US', rate: '10.0000', name: 'Tax' }, { ...rate, id: 2, country: 'DE', rate: '20.0000', name: 'MwSt' }] },
  products: products.map(product => product.id === 80 ? { ...product, price: '10.00', regular_price: '10.00' } : product),
  customers: { search: vi.fn(async () => []), create: vi.fn() },
  capabilities: { orderCreate: 14 },
};
function typeGermany() {
  fireEvent.click(screen.getByTestId('cart-customer-address'));
  fireEvent.click(screen.getByTestId('cart-billing-country'));
  fireEvent.click(screen.getByTestId('cart-billing-country-DE'));
  fireEvent.click(screen.getByTestId('customer-address-close'));
}
const checkout = () => screen.getByTestId('cart-checkout').textContent;
const customerChip = () => screen.getByTestId('cart-customer-name').getAttribute('aria-label');
const american = { id: '7', name: 'Gee Four', email: 'gee@example.invalid', billing: { country: 'US' } };

test('81c row 4: a default customer that arrives after an address was typed waits for the next sale', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const view = render(<SaleScreen {...props} {...taxed} />);
  typeGermany();
  view.rerender(<SaleScreen {...props} {...taxed} defaultCustomer={american} />);
  expect(customerChip()).toBe('Customer: Guest');
  fireEvent.click(screen.getByText('Espresso'));
  expect(checkout()).toBe('Checkout $12.00');
  expect(customerChip()).toBe('Customer: Guest');
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(parkedTabs()).toHaveLength(1);
  expect(customerChip()).toBe('Customer: Gee Four');
}, 20_000);

test('81c row 5: + clears that address, and the sale it starts has the default customer', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const view = render(<SaleScreen {...props} {...taxed} />);
  typeGermany();
  view.rerender(<SaleScreen {...props} {...taxed} defaultCustomer={american} />);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(parkedTabs()).toEqual([]);
  expect(customerChip()).toBe('Customer: Gee Four');
  fireEvent.click(screen.getByText('Espresso'));
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

test('81c row 6: without a typed address the blank sale takes the default customer at once', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const view = render(<SaleScreen {...props} {...taxed} />);
  view.rerender(<SaleScreen {...props} {...taxed} defaultCustomer={american} />);
  expect(customerChip()).toBe('Customer: Gee Four');
  fireEvent.click(screen.getByText('Espresso'));
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

test('#913 rows 13 and 14: a default customer that arrives while a sale without products has a note waits until the note is emptied', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const view = render(<SaleScreen {...props} {...taxed} />);
  const writeNote = (value: string) => {
    fireEvent.change(screen.getByLabelText('Customer note'), { target: { value } });
    fireEvent.click(screen.getByTestId('order-details-close'));
  };
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  writeNote('Leave at the door');
  removeLine('Espresso');
  expect(queryCartItem('Espresso')).toBeNull();
  expect(screen.getByTestId('cart-note-row').textContent).toBe('Leave at the door');
  expect(customerChip()).toBe('Customer: Guest');
  view.rerender(<SaleScreen {...props} {...taxed} defaultCustomer={american} />);
  expect(screen.getByTestId('cart-note-row').textContent).toBe('Leave at the door');
  expect(customerChip()).toBe('Customer: Guest');
  fireEvent.click(screen.getByTestId('cart-note-row'));
  writeNote('');
  expect(screen.queryByTestId('cart-note-row')).toBeNull();
  expect(customerChip()).toBe('Customer: Gee Four');
}, 20_000);

// France has no rate in the table, so a sale for Anna has no tax: neither the shop's nor the typed country's.
const anna = { id: '3', name: 'Anna Bell', email: 'anna@example.invalid', billing: { country: 'FR' } };
/** DE is typed on the blank sale, Gee Four arrives as the default, and the cashier picks Anna. */
async function pickAnnaAfterLateDefault() {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const customers = { search: async () => [anna], create: vi.fn() };
  const view = render(<SaleScreen {...props} {...taxed} customers={customers} />);
  typeGermany();
  view.rerender(<SaleScreen {...props} {...taxed} customers={customers} defaultCustomer={american} />);
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'anna' } });
  fireEvent.click(await screen.findByLabelText('Anna Bell, anna@example.invalid'));
}

test('81d A1: a customer picked after the typed address stays when a default customer has arrived', async () => {
  await pickAnnaAfterLateDefault();
  expect(customerChip()).toBe('Customer: Anna Bell');
  fireEvent.click(screen.getByText('Espresso'));
  expect(checkout()).toBe('Checkout $10.00');
  expect(customerChip()).toBe('Customer: Anna Bell');
}, 20_000);

test('81d A2: a product tapped beside the receipt starts a sale for the default customer that arrived late', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  const storage = getRxStorageMemory();
  const till = (late: Partial<SaleScreenProps>) => <SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
    <OrderStoreReady /><SaleScreen {...props} {...taxed} {...late} />
  </OutboxProvider></SessionProvider>;
  const view = render(till({}));
  await screen.findByText('Order store ready');
  typeGermany();
  view.rerender(till({ defaultCustomer: american }));
  fireEvent.click(screen.getByText('Espresso'));
  expect(checkout()).toBe('Checkout $12.00');
  expect(customerChip()).toBe('Customer: Guest');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1200);
  await screen.findByTestId('receipt-order');
  fireEvent.click(within(screen.getByTestId('pos-products-panel')).getByText('Espresso'));
  expect(customerChip()).toBe('Customer: Gee Four');
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

// + does nothing on a cart with only a customer, so a product goes in first.
test('81d A3: the sale that + starts after the picked customer has the default customer', async () => {
  await pickAnnaAfterLateDefault();
  fireEvent.click(screen.getByText('Espresso'));
  expect(customerChip()).toBe('Customer: Anna Bell');
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(parkedTabs()).toHaveLength(1);
  expect(customerChip()).toBe('Customer: Gee Four');
  fireEvent.click(screen.getByText('Espresso'));
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

// #873: the default customer is Bob (`american`) or Cy, the cashier picks Anna. The new rates give each country another
// figure than `taxed`, and only a sale the library started again has them.
const cy = { id: '9', name: 'Cy Young', email: 'cy@example.invalid', billing: { country: 'DE' } };
const bob = { defaultCustomer: american };
const newRates = { storeSettings: { ...taxed.storeSettings!, taxRatesPpm: { default: 150000 },
  taxRates: { standard: [{ id: 1, code: 'US-TAX-1', label: 'Tax', rate: '15.0000', priority: 1, compound: false, shipping: true }] },
  taxRateTable: [{ ...rate, id: 1, country: 'US', rate: '15.0000', name: 'Tax' }, { ...rate, id: 2, country: 'DE', rate: '25.0000', name: 'MwSt' },
    { ...rate, id: 3, country: 'FR', rate: '5.0000', name: 'TVA' }] } };
const shopBasis = { storeSettings: { ...newRates.storeSettings, taxBasedOn: 'base' as const } };
type Till = (next: Partial<SaleScreenProps>) => void;
const picking = { search: async () => [anna, american], create: vi.fn() };
function lateTill(): Till {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  let now: SaleScreenProps = { ...props, ...taxed, customers: picking };
  const view = render(<SaleScreen {...now} />);
  return next => { now = { ...now, ...next }; view.rerender(<SaleScreen {...now} />); };
}
async function pick(customer: typeof anna | null) {
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  if (!customer) return void fireEvent.click(screen.getByTestId('customer-option-guest'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: customer.name } });
  fireEvent.click(await screen.findByLabelText(`${customer.name}, ${customer.email}`));
}
const tapEspresso = () => fireEvent.click(within(screen.getByTestId('pos-products-panel')).getByText('Espresso'));
const plus = () => act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
const chipSays = (name: string) => expect(customerChip()).toBe(`Customer: ${name}`);
function clearCountry() {
  fireEvent.click(screen.getByTestId('cart-customer-address'));
  fireEvent.click(screen.getByTestId('cart-billing-country'));
  fireEvent.click(screen.getByTestId('cart-billing-country-'));
  fireEvent.click(screen.getByTestId('customer-address-close'));
}
/** Parks the open sale with a product, resumes it and takes the product off again. */
async function resumeAndEmpty() {
  tapEspresso();
  await plus();
  await resumeFromList();
  await waitFor(() => expect(queryCartItem('Espresso')).not.toBeNull());
  removeLine('Espresso');
}

test.each([['with', 'edit_users', true], ['without', 'read', false]])('81b row 14: a cashier %s the right to edit customers (%s) has "Also save to customer": %s', async (_, right, offered) => {
  const till = lateTill();
  till({ customers: { ...picking, get: vi.fn(), update: vi.fn() }, cashier: { known: true, granted: [right] } });
  await pick(anna);
  chipSays('Anna Bell');
  fireEvent.click(screen.getByTestId('cart-customer-address'));
  expect(screen.getByTestId('customer-address-dialog')).toBeTruthy();
  expect(screen.queryByTestId('cart-address-update-customer') !== null).toBe(offered);
}, 20_000);

test('81e: a save that waits for the store is still waiting after the checkout is opened and closed', async () => {
  const till = lateTill();
  let answer!: (customer: typeof anna) => void;
  const get = vi.fn(() => new Promise<typeof anna>(resolve => { answer = resolve; }));
  const update = vi.fn(async () => anna);
  till({ customers: { ...picking, get, update }, cashier: { known: true, granted: ['edit_users'] } });
  await pick(anna);
  tapEspresso();
  const openAddress = () => fireEvent.click(screen.getByTestId('cart-customer-address'));
  const saveDisabled = () => screen.getByTestId('cart-address-update-customer').getAttribute('aria-disabled') === 'true';
  openAddress();
  fireEvent.change(screen.getByTestId('cart-billing-city'), { target: { value: 'Lyon' } });
  expect(saveDisabled()).toBe(false);
  fireEvent.click(screen.getByTestId('cart-address-update-customer'));
  fireEvent.click(screen.getByTestId('customer-address-close'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await waitFor(() => expect(screen.queryByTestId('cart-customer-address')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Back to cart' }));
  openAddress();
  expect(saveDisabled()).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => { answer(anna); });
  await waitFor(() => expect(saveDisabled()).toBe(false));
  expect(update).toHaveBeenCalledTimes(1);
}, 20_000);

test.each<[string, (till: Till) => Promise<void>, string, string, string]>([
  ['1: Anna picked, then the default arrives', async till => { await pick(anna); till(bob); }, 'Anna Bell', '$10.00', 'Gee Four'],
  ['2: Guest picked, then the default arrives', async till => { await pick(null); till(bob); }, 'Guest', '$11.00', 'Gee Four'],
  ['3: the default itself picked, then the setting changes', async till => { till(bob); await pick(american); till({ defaultCustomer: cy }); },
    'Gee Four', '$11.00', 'Cy Young'],
  ['4: an address, a waiting default, Anna picked, new rates', async till => { typeGermany(); till(bob); await pick(anna); till(newRates); },
    'Anna Bell', '$10.50', 'Gee Four'],
  ['5: Anna picked, new rates, then the default', async till => { await pick(anna); till(newRates); till(bob); }, 'Anna Bell', '$10.50', 'Gee Four'],
  ['6: Anna picked, a default, new rates, another basis, another default', async till => {
    await pick(anna);
    chipSays('Anna Bell');
    for (const next of [bob, newRates, shopBasis, { defaultCustomer: cy }]) { till(next); chipSays('Anna Bell'); }
  }, 'Anna Bell', '$11.50', 'Cy Young'],
  ['7: Anna picked, a default, a product in and out, new rates', async till => {
    await pick(anna); till(bob); tapEspresso(); removeLine('Espresso'); till(newRates);
  }, 'Anna Bell', '$10.50', 'Gee Four'],
  ['8: Anna picked beside a product that is taken off, then the default', async till => {
    tapEspresso(); await pick(anna); removeLine('Espresso'); till(bob);
  }, 'Anna Bell', '$10.00', 'Gee Four'],
  ['9: an address, a waiting default, the address cleared by hand, new rates', async till => {
    typeGermany(); till(bob); clearCountry(); till(newRates);
  }, 'Guest', '$11.50', 'Gee Four'],
  ['10: an untouched sale follows the default, new rates and the next default', async till => {
    till(bob);
    chipSays('Gee Four');
    till(newRates);
    chipSays('Gee Four');
    till({ defaultCustomer: cy });
  }, 'Cy Young', '$12.50', 'Cy Young'],
  ['11: a product in and out is no pick', async till => { tapEspresso(); removeLine('Espresso'); till(bob); }, 'Gee Four', '$11.00', 'Gee Four'],
  ["12: Anna's sale resumed and emptied, a default, new rates", async till => {
    await pick(anna); await resumeAndEmpty(); till(bob); till(newRates);
  }, 'Anna Bell', '$10.50', 'Gee Four'],
  ['13: a Guest sale resumed and emptied, then the default', async till => { await resumeAndEmpty(); till(bob); }, 'Guest', '$11.00', 'Gee Four'],
  ['14: + clears the typed address, and the waiting default is on the fresh sale', async till => {
    typeGermany(); till(bob);
    chipSays('Guest');
    fireEvent.click(screen.getByTestId('cart-customer-address'));
    expect(screen.getByTestId('cart-billing-country').textContent).toBe('Germany');
    fireEvent.click(screen.getByTestId('customer-address-close'));
    await plus();
  }, 'Gee Four', '$11.00', 'Gee Four'],
])('#873 row %s', async (_, steps, buyer, total, next) => {
  const till = lateTill();
  await steps(till);
  expect(customerChip()).toBe(`Customer: ${buyer}`);
  tapEspresso();
  expect(checkout()).toBe(`Checkout ${total}`);
  expect(customerChip()).toBe(`Customer: ${buyer}`);
  await plus();
  expect(parkedTabs()).toHaveLength(1);
  expect(customerChip()).toBe(`Customer: ${next}`);
}, 20_000);

test.each(['New sale', 'a product'])("#873 row 15: Anna's sale is paid, the default arrives, and %s starts a sale for the default", async close => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  const storage = getRxStorageMemory();
  const till = (late: Partial<SaleScreenProps>) => <SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
    <OrderStoreReady /><SaleScreen {...props} {...taxed} customers={picking} {...late} />
  </OutboxProvider></SessionProvider>;
  const view = render(till({}));
  await screen.findByText('Order store ready');
  await pick(anna);
  tapEspresso();
  expect(customerChip()).toBe('Customer: Anna Bell');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  await screen.findByTestId('receipt-order');
  view.rerender(till(bob));
  if (close === 'New sale') {
    fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
    expect(screen.queryByTestId('receipt-order')).toBeNull();
    chipSays('Gee Four');
  }
  tapEspresso();
  expect(customerChip()).toBe('Customer: Gee Four');
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

test('#873: the default picked by hand for a sale that is parked does not hold the next default back', async () => {
  const till = lateTill();
  till(bob);
  tapEspresso();
  await pick(american);
  await plus();
  expect(parkedTabs()).toHaveLength(1);
  expect(queryCartItem('Espresso')).toBeNull();
  chipSays('Gee Four');
  till({ defaultCustomer: cy });
  chipSays('Cy Young');
}, 20_000);

test('#873 row 16: the sale parked for Anna keeps Anna, and the fresh one has the default', async () => {
  const till = lateTill();
  await pick(anna);
  till(bob);
  tapEspresso();
  await plus();
  expect(customerChip()).toBe('Customer: Gee Four');
  await resumeFromList();
  await waitFor(() => expect(queryCartItem('Espresso')).not.toBeNull());
  expect(customerChip()).toBe('Customer: Anna Bell');
  expect(checkout()).toBe('Checkout $10.00');
}, 20_000);

const altN = () => act(async () => { fireEvent.keyDown(document.body, { altKey: true, key: '˜', code: 'KeyN' }); });
test.each([['22: +', plus], ['23: Alt+N', altN]])('#873 row %s, and a default that arrives while the sale is being stored is on the fresh sale', async (_, park) => {
  const db = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    // The write waits for `store()`, so the new default is drawn before the copy is there.
    let store = () => {};
    const held = new Promise<void>(resolve => { store = resolve; });
    const insert = parkedCarts.insert.bind(parkedCarts);
    const inserting = vi.spyOn(parkedCarts, 'insert').mockImplementation(async cart => { await held; return insert(cart); });
    const till = lateTill();
    till({ parkedCarts });
    tapEspresso();
    await park();
    till(bob);
    expect(inserting).toHaveBeenCalledOnce();
    expect(parkedTabs()).toEqual([]);
    expect(queryCartItem('Espresso')).not.toBeNull();
    chipSays('Guest');
    await act(async () => { store(); });
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    await waitFor(() => expect(queryCartItem('Espresso')).toBeNull());
    chipSays('Gee Four');
    if (park === altN) return;
    // Nobody touched the fresh sale, so it follows the next default too.
    till({ defaultCustomer: cy });
    chipSays('Cy Young');
    tapEspresso();
    expect(checkout()).toBe('Checkout $12.00');
    chipSays('Cy Young');
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

// B7: v2's cells/price.tsx and cells/quantity-keypad.tsx. The popovers' keypad keys are `<kind>-popover-keypad-key-<name>`.
function typeOnKeypad(kind: 'price' | 'quantity', digits: string) {
  for (const key of digits) fireEvent.click(screen.getByTestId(`${kind}-popover-keypad-key-${key === '.' ? 'decimal' : key}`));
}

// The typed quantity shows between − and +, the price in a row of its own.
const popoverValue = (kind: 'price' | 'quantity') => text(screen.getByTestId(kind === 'price' ? 'price-popover-value' : 'quantity-popover-qty-value'));

test('wide: each line offers a price popover instead of the Price action, and keeps Discount', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  expect(screen.queryAllByTestId('price-popover-trigger')).toEqual([]);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByText('Cold Brew'));
  expect(priceActions()).toEqual([]);
  for (const name of ['Espresso', 'Cold Brew']) {
    const item = within(cartItem(name));
    expect(item.getAllByLabelText(`Edit price of ${name}`)).toHaveLength(1);
    expect(item.getAllByLabelText(`Edit quantity of ${name}`)).toHaveLength(1);
    openLineQuantity(name);
    expect(screen.queryByTestId('quantity-popover-action-price')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(item.getByLabelText(`Edit price of ${name}`));
    expect(screen.getAllByTestId('price-popover-action-discount')).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'Escape' });
  }
  fireEvent.click(screen.getByLabelText('Edit price of Cold Brew'));
  expect(screen.getByTestId('price-popover').getAttribute('aria-label')).toBe('Price for Cold Brew');
  fireEvent.keyDown(document, { key: 'Escape' });
  removeLine('Cold Brew');
  expect(screen.getAllByTestId('price-popover-trigger')).toHaveLength(1);
  removeLine('Espresso');
  expect(screen.queryAllByTestId('price-popover-trigger')).toEqual([]);
});

test('wide: the price popover shows the price and the −5%, −10% and −15% keys, and −10% applies 90%', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  const popover = within(screen.getByTestId('price-popover'));
  expect(popoverValue('price')).toBe('$3.00');
  expect(popover.getAllByTestId(/^price-discount-/).map(text)).toEqual(['−5%', '−10%', '−15%']);
  fireEvent.click(popover.getByTestId('price-discount-10'));
  expect(popoverValue('price')).toBe('$2.70');
  fireEvent.click(screen.getByTestId('price-popover-done'));
  expect(screen.queryByTestId('price-popover')).toBeNull();
  expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: '$2.70', total: '$5.40' });
  expect(within(summaryRow('Total')).getByText('$5.40')).not.toBeNull();
});

test('wide: the quantity popover sets the quantity typed on its keypad and the line total follows', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByLabelText('Edit quantity of Espresso'));
  expect(screen.getByTestId('quantity-popover').getAttribute('aria-label')).toBe('Quantity for Espresso');
  typeOnKeypad('quantity', '3');
  expect(popoverValue('quantity')).toBe('3');
  fireEvent.click(screen.getByTestId('quantity-popover-done'));
  expect(screen.queryByTestId('quantity-popover')).toBeNull();
  expect(cartLine('Espresso')).toEqual({ quantity: '3', unitPrice: '$3.00', total: '$9.00' });
  expect(within(summaryRow('Total')).getByText('$9.00')).not.toBeNull();
});

test('wide: Escape closes the price popover and writes nothing', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  typeOnKeypad('price', '1');
  expect(popoverValue('price')).toBe('1');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByTestId('price-popover')).toBeNull();
  expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: '$3.00', total: '$3.00' });
  expect(within(summaryRow('Total')).getByText('$3.00')).not.toBeNull();
});

test('wide: a price the library refuses stays in the open popover and changes nothing', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  typeOnKeypad('price', '9007199254740992');
  fireEvent.click(screen.getByTestId('price-popover-done'));
  expect(within(screen.getByTestId('price-popover')).getByRole('alert').textContent).toBe('That number is too large. Nothing was changed.');
  expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: '$3.00', total: '$3.00' });
  expect(within(summaryRow('Total')).getByText('$3.00')).not.toBeNull();
});

test('narrow: each quantity popover offers one Price action and an empty cart offers none', () => {
  render(<SaleScreen {...props} />);
  expect(priceActions()).toEqual([]);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByText('Cold Brew'));
  openCartTab();
  expect(screen.queryAllByTestId('price-popover-trigger')).toEqual([]);
  const actions: HTMLElement[] = [];
  for (const name of ['Espresso', 'Cold Brew']) {
    openLineQuantity(name);
    expect(priceActions()).toHaveLength(1);
    actions.push(...priceActions());
    fireEvent.keyDown(document, { key: 'Escape' });
  }
  expect(actions).toHaveLength(2);
  // Cart Settings sorts newest at top by default (v2), so Cold Brew, added last, is the first line.
  fireEvent.click(screen.getAllByTestId('quantity-popover-trigger')[0]);
  fireEvent.click(priceActions()[0]);
  expect(screen.getByRole('group', { name: 'Price for Cold Brew' })).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  removeLine('Cold Brew');
  openLineQuantity('Espresso');
  expect(priceActions()).toEqual([screen.getByRole('button', { name: 'Price Espresso' })]);
  fireEvent.keyDown(document, { key: 'Escape' });
  removeLine('Espresso');
  expect(priceActions()).toEqual([]);
});

// B1: v2's cart columns. The heads are the row that holds Qty, so a product table's heads never count.
function cartColumnHeads(): (string | null)[] {
  const row = screen.getByText('Qty', { exact: true }).closest('[role="row"]') as HTMLElement;
  return within(row).getAllByRole('columnheader').map(head => head.textContent);
}

test('the cart shows the Qty, Item, Price and Total column heads wide, and a phone folds Price away', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const view = render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  expect(cartColumnHeads()).toEqual(['Qty', 'Item', 'Price', 'Total']);
  expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: '$3.00', total: '$3.00' });
  view.unmount();

  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  expect(cartColumnHeads()).toEqual(['Qty', 'Item', 'Total']);
  expect(screen.queryByRole('columnheader', { name: 'Price' })).toBeNull();
  expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: undefined, total: '$3.00' });
});

// JPY has no decimal key and ignores a typed ".".
// KWD keeps a fourth decimal in the field and leaves the line unchanged.
test.each([
  ['JPY', '350', '¥350', '¥700', '350', '350'],
  ['KWD', '2.501', 'KWD 2.501', 'KWD 5.002', '2.5011', '2.5011'],
])(
  'price edits respect the library decimal limit for %s', (currency, value, unit, total, invalid, typed) => {
    vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
    render(<SaleScreen {...props} currency={currency} />);
    fireEvent.click(screen.getByText('Espresso'));
    setLineQuantity('Espresso', 2);
    fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
    typeOnKeypad('price', value);
    fireEvent.click(screen.getByTestId('price-popover-done'));
    expect(screen.queryByTestId('price-popover')).toBeNull();
    expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: unit, total });
    expect(within(screen.getByText('Subtotal').parentElement!).getByText(total)).not.toBeNull();
    fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
    if (currency === 'JPY') expect(screen.queryByTestId('price-popover-keypad-key-decimal')).toBeNull();
    typeOnKeypad('price', invalid);
    fireEvent.keyDown(document, { key: '.' });
    expect(popoverValue('price')).toBe(typed);
    fireEvent.click(screen.getByTestId('price-popover-done'));
    expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: unit, total });
    expect(within(screen.getByText('Subtotal').parentElement!).getByText(total)).not.toBeNull();
  },
);

test('a real setUnitPrice refusal stays in the price popover without closing it', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const { result } = renderHook(() => useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2' }), {
    wrapper: ({ children }) => <TaxProvider ratesPpm={{}} pricesIncludeTax={false}>{children}</TaxProvider>,
  });
  act(() => result.current.add(catalogueEntries([products[0]], props.connector.traits.product, { currency: 'USD' })[0], props.connector.traits.product));
  const sale = result.current;
  act(() => result.current.newSale());
  render(<><Cart sale={sale} canEditPrice lineEditor="popover" lineCommit="close" /><PortalHost /></>);
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  typeOnKeypad('price', '2.5');
  fireEvent.click(screen.getByTestId('price-popover-done'));
  const popover = screen.getByTestId('price-popover');
  expect(within(popover).getByRole('alert').textContent).toBe(`Unknown line ${sale.order.lineItems[0].id}`);
  expect(within(popover).getByTestId('price-popover-keypad')).not.toBeNull();
  expect(result.current.order.lineItems).toEqual([]);
});

test('wide: the grid and cart render together at 900px and Cold Brew costs $4.00', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  expect(screen.getByPlaceholderText('Search products')).not.toBeNull();
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  // The phone tab bar is the narrow layout's alone.
  expect(screen.queryByTestId('pos-tab-bar')).toBeNull();
  fireEvent.click(screen.getByText('Cold Brew'));
  expect(screen.getAllByText('Cold Brew')).toHaveLength(2);
  expect(screen.getByLabelText('Edit quantity of Cold Brew')).not.toBeNull();
  expect(within(screen.getByText('Subtotal').parentElement!).getByText('$4.00')).not.toBeNull();
});

test('wide: a tile counts its quantity in the cart and loses the badge when the line goes', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  expect(screen.queryByTestId('in-cart-tile-80')).toBeNull();
  fireEvent.click(screen.getByTestId('product-tile-80'));
  fireEvent.click(screen.getByTestId('product-tile-80'));
  expect(screen.getByTestId('in-cart-tile-80').textContent).toBe('2');
  removeLine('Espresso');
  expect(screen.queryByTestId('in-cart-tile-80')).toBeNull();
});

/** #1057: the register turns out to be closed, so the sale is parked. The card to open it stands over the cart and its strip. */
async function saleLeftTheCart() {
  await screen.findByTestId('open-register-amount');
  await waitFor(() => expect(screen.queryByTestId('in-cart-tile-80')).toBeNull());
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
}
/** The parked sale is in the strip once; its tab brings it back. */
async function resumeTheEspresso() {
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await waitFor(() => expect(parkedTabs()).toHaveLength(0));
}

test('Checkout waits for the order store, then starts in the open session on the next press', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const storage = getRxStorageMemory();
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async params => { await held; return create(params); };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  render(<SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
    <RegisterProvider><Probe /><SaleScreenWithoutHost {...props} /></RegisterProvider>
  </OutboxProvider></SessionProvider>);
  expect(register.setting).toBe(true);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  const warning = () => getToasts().find(item => item.id === TILL_MESSAGE_TOAST_ID);
  expect(warning()?.title).toBe('The till is still starting. Try again in a moment.');
  expect(screen.queryByTestId('checkout-tender')).toBeNull();
  release();
  await waitFor(() => expect(register.enabled).toBe(true));
  await saleLeftTheCart();
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: 0, countedFloatMinor: 0 }); });
  await waitFor(() => expect(register.session?.status).toBe('open'));
  await resumeTheEspresso();
  const sessionId = register.session!.id;
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(await screen.findByTestId('checkout-tender')).not.toBeNull();
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  expect(warning()).toBeUndefined();
  expect(outbox.enabled && (await outbox.orders!.findOne().exec())?.sessionId).toBe(sessionId);
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await waitFor(() => expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull());
  expect(parkedTabs()).toHaveLength(0);
}, 20_000);

test('on a closed till a typed word is a search; a typed barcode and a scanned unknown code are refused', async () => {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  let register!: ReturnType<typeof useRegister>;
  function Probe() { register = useRegister(); return null; }
  render(<SessionProvider><OutboxProvider transportFor={() => transport} storage={getRxStorageMemory()}>
    <RegisterProvider><Probe /><SaleScreenWithoutHost {...props} /></RegisterProvider>
  </OutboxProvider></SessionProvider>);
  await waitFor(() => expect(register.enabled).toBe(true));
  await screen.findByTestId('products-locked-notice');
  act(() => dismissToast());
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  scanInto(input, 'cold');
  expect(getToasts()).toEqual([]);
  expect(input.value).toBe('cold');
  expect(productsPane().queryByText('Espresso')).toBeNull();
  scanInto(input, '2000000000015');
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-price-check-refused', type: 'info' })]);
  expect(input.value).toBe('2000000000015');
  expect(cartTabCount()).toBe('New');
  act(() => dismissToast());
  fireEvent.change(input, { target: { value: '' } });
  burstInto(input, '999999999');
  expect(getToasts()).toEqual([]);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toEqual([expect.objectContaining({ id: 'pos-price-check-refused', type: 'info' })]);
}, 20_000);

test('Checkout says to reload when the order store has been opening for 20 seconds, and starts once it opens (#799)', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const storage = getRxStorageMemory();
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async params => { await held; return create(params); };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  let register!: ReturnType<typeof useRegister>;
  function Probe() { register = useRegister(); return null; }
  const warning = () => getToasts().find(item => item.id === TILL_MESSAGE_TOAST_ID);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    render(<SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
      <RegisterProvider><Probe /><SaleScreenWithoutHost {...props} /></RegisterProvider>
    </OutboxProvider></SessionProvider>);
    act(() => { vi.advanceTimersByTime(19_999); });
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(warning()?.title).toBe('The till is still starting. Try again in a moment.');
    expect(screen.queryByTestId('checkout-tender')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(warning()?.title).toBe("This till can't save sales right now. Reload the page before you take payment. The items in this cart will have to be added again.");
    expect(screen.queryByTestId('checkout-tender')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
  release();
  await waitFor(() => expect(warning()).toBeUndefined());
  await waitFor(() => expect(register.enabled).toBe(true));
  await saleLeftTheCart();
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: 0, countedFloatMinor: 0 }); });
  await waitFor(() => expect(register.session?.status).toBe('open'));
  await resumeTheEspresso();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(await screen.findByTestId('checkout-tender')).not.toBeNull();
  expect(warning()).toBeUndefined();
}, 20_000);

test('Checkout says the till cannot save sales when the order store failed to open', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const storage = getRxStorageMemory();
  storage.createStorageInstance = async () => { throw new Error('storage failed'); };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { outbox = useOutbox(); return null; }
  render(<SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
    <RegisterProvider><Probe /><SaleScreenWithoutHost {...props} /></RegisterProvider>
  </OutboxProvider></SessionProvider>);
  await waitFor(() => expect(outbox.enabled && outbox.openFailed).toBe(true));
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(getToasts().find(item => item.id === TILL_MESSAGE_TOAST_ID)?.title)
    .toBe("This till can't save sales right now. Reload the page before you take payment. The items in this cart will have to be added again.");
  expect(screen.queryByTestId('checkout-tender')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
}, 20_000);

test('with no order transport, Cash shows the payment placeholder and Back to cart keeps the cart', () => {
  const data = new Map<string, string>([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  saveSession({
    site: { name: 'Store', home: 'https://shop.example', wpApiUrl: '', wcposApiUrl: '', authUrl: '' },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  render(<SessionProvider><OutboxProvider transportFor={() => null}><SaleScreen {...props} /></OutboxProvider></SessionProvider>);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(screen.getByText('Taking payment arrives in the next update')).not.toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back to cart' }));
  expect(screen.queryByText('Taking payment arrives in the next update')).toBeNull();
  expect(cartPane().getByText('Espresso')).not.toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  expect(within(screen.getByText('Subtotal').parentElement!).getByText('$3.00')).not.toBeNull();
}, 20_000);

// Several full renders of the sale screen take longer than 5 s on the CI runner.
test('wide: parks, and resumes from the list while parking the current cart', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  openParkedList();
  expect(within(screen.getByTestId('open-orders-list')).getByText('Open orders')).not.toBeNull();
  expect(rowContents(parkedRow()).items).toBe('Espresso ×2');
  expect(within(parkedRow()).getByText('$6.00')).not.toBeNull();
  fireEvent.click(screen.getByTestId('open-orders-close'));
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  fireEvent.click(screen.getByText('Cold Brew'));
  await resumeFromList();
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: '$3.00', total: '$6.00' });
  expect(within(screen.getByText('Subtotal').parentElement!).getByText('$6.00')).not.toBeNull();
  expect(screen.queryByLabelText('Edit quantity of Cold Brew')).toBeNull();
  openParkedList();
  expect(parkedTabs()).toHaveLength(1);
  expect(rowContents(parkedRow()).items).toBe('Cold Brew');
  expect(within(parkedRow()).getByText('$4.00')).not.toBeNull();
  fireEvent.click(screen.getByTestId('open-orders-close'));
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: '$3.00', total: '$6.00' });
}, 20_000);

// B12: no Parked (n) button on the products side; on the Cart tab the open-order strip reaches the parked list.
test('narrow: on the Cart tab the open-order strip opens the open-orders list and restores the cart', async () => {
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(cartTabCount()).toBe('New');
  expect(parkedTabs()).toHaveLength(1);
  openParkedList();
  expect(cartPane().getByTestId('open-orders-list')).not.toBeNull();
  expect(rowContents(parkedRow()).items).toBe('Espresso');
  expect(within(parkedRow()).getByText('$3.00')).not.toBeNull();
  expect(paneShown('products')).toBe(false);
  await act(async () => { fireEvent.click(parkedRow()); });
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(cartPane().getByText('Espresso')).not.toBeNull();
  expect(parkedTabs()).toHaveLength(0);
  expect(cartTabCount()).toBe('1');
  openProductsTab();
  expect(paneShown('cart')).toBe(false);
}, 20_000);

test('a list row resumes before the list closes, and the list closes with the restored lines present', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const List = OpenOrdersListModule.OpenOrdersList;
  let latest: Parameters<typeof List>[0];
  const resumed = vi.fn();
  const closed = vi.fn();
  const linesOf = () => latest.current.lineItems.map(({ name, quantity }) => ({ name, quantity }));
  vi.spyOn(OpenOrdersListModule, 'OpenOrdersList').mockImplementation(listProps => {
    latest = listProps;
    return <List {...listProps} onSelect={async id => {
      const result = await listProps.onSelect(id);
      resumed(result, linesOf());
      return result;
    }} onClose={() => {
      closed(linesOf(), queryCartLine('Espresso'), queryCartLine('Cold Brew'));
      listProps.onClose();
    }} />;
  });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByText('Cold Brew'));
  setLineQuantity('Cold Brew', 3);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  openParkedList();
  await act(async () => {
    fireEvent.click(parkedRow());
    await Promise.resolve();
    expect(resumed).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect(latest.leaving).toBe(false);
  });
  const lines = [{ name: 'Espresso', quantity: 2 }, { name: 'Cold Brew', quantity: 3 }];
  expect(resumed).toHaveBeenCalledExactlyOnceWith(null, lines);
  const espresso = { quantity: '2', unitPrice: '$3.00', total: '$6.00' };
  const coldBrew = { quantity: '3', unitPrice: '$4.00', total: '$12.00' };
  expect(closed).toHaveBeenCalledExactlyOnceWith(lines, espresso, coldBrew);
  expect(latest!.leaving).toBe(true);
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(cartLine('Espresso')).toEqual(espresso);
  expect(cartLine('Cold Brew')).toEqual(coldBrew);
}, 20_000);

test('on a phone, resuming reports a missing product in a toast, not in either pane', async () => {
  const view = render(<><SaleScreen {...props} /><Toaster /></>);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  view.rerender(<><SaleScreen {...props} products={products.slice(1)} /><Toaster /></>);
  await resumeFromList();
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(within(screen.getByTestId('warning-toast')).getByText('Espresso is no longer in the catalogue.')).not.toBeNull();
  expect(cartPane().queryByText(/no longer in the catalogue/)).toBeNull();
  expect(productsPane().queryByText(/no longer in the catalogue/)).toBeNull();
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
}, 20_000);

test.each(['empty cart', 'open sale', 'unmount', 'New order', 'receipt'])('missing product after resume: %s', async scenario => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  if (scenario === 'receipt') {
    const home = `https://shop.example/${crypto.randomUUID()}`;
    saveSession({
      site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
      tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
    });
  }
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  const storage = getRxStorageMemory();
  const till = (catalogue: typeof products) => {
    const sale = <SaleScreen {...props} products={catalogue} cashiers={[{ uuid: 'b', name: 'Sam' }]}
      onSwitchCashier={async () => 'Could not switch cashier.'} />;
    return scenario === 'receipt' ? <SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
      <OrderStoreReady />{sale}
    </OutboxProvider></SessionProvider> : sale;
  };
  const view = render(till(products));
  if (scenario === 'receipt') await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await act(async () => {});
  view.rerender(till(products.slice(1)));
  if (scenario === 'open sale') fireEvent.click(screen.getByText('Cold Brew'));
  openParkedList();
  fireEvent.click(parkedRow());
  await act(async () => {});
  await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
  expect(parkedTabs()).toHaveLength(scenario === 'open sale' ? 1 : 0);
  const warning = () => getToasts().find(item => item.id === TILL_MESSAGE_TOAST_ID);
  expect(warning()).toMatchObject({ title: 'Espresso is no longer in the catalogue.', duration: 4000 });
  if (scenario === 'empty cart' || scenario === 'open sale') return;
  fireEvent.click(screen.getByText('Cold Brew'));
  expect(warning()?.title).toBe('Espresso is no longer in the catalogue.');
  if (scenario === 'unmount') {
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-user-b'));
    fireEvent.click(screen.getByTestId('switch-confirm-confirm'));
    await act(async () => {});
    expect(getToasts()).toContainEqual(expect.objectContaining({ id: TILL_CASHIER_TOAST_ID, title: 'Could not switch cashier.' }));
    expect(warning()).toBeDefined();
    view.unmount();
    expect(getToasts().map(item => item.id)).not.toContain(TILL_CASHIER_TOAST_ID);
  } else if (scenario === 'New order') {
    fireEvent.click(screen.getByTestId('new-order-tab'));
    await act(async () => {});
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
    expect(parkedTabs()).toHaveLength(1);
  } else {
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(warning()).toBeDefined();
    await takeCash(400);
    await screen.findByTestId('receipt-order');
  }
  expect(warning()).toBeUndefined();
}, 20_000);

// #731: v2's add closes no other toast, so what a resumed sale lost stays until its own time is up.
test('wide: a variation added from the open chooser leaves the warning about a resumed sale', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  tableView();
  const view = render(<><SaleScreen {...props} products={[products[0], anyShirt]} /><Toaster /></>);
  fireEvent.click(screen.getByText('Espresso'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  view.rerender(<><SaleScreen {...props} products={[anyShirt]} /><Toaster /></>);
  fireEvent.click(screen.getByText('T-Shirt'));
  await resumeFromList();
  const warning = () => within(screen.getByTestId('warning-toast')).getByText('Espresso is no longer in the catalogue.');
  expect(warning()).not.toBeNull();
  const chooser = within(screen.getByTestId('variation-picker'));
  fireEvent.click(chooser.getByText('S'));
  fireEvent.click(chooser.getByText('Black'));
  fireEvent.click(chooser.getByTestId('variation-popover-add-to-cart'));
  expect(screen.queryByTestId('variation-picker')).toBeNull();
  expect(cartLine('T-Shirt · S / Black').quantity).toBe('1');
  expect(warning()).not.toBeNull();
}, 20_000);

test('a failed park from + shows the error and keeps the cart line', async () => {
  const db = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    vi.spyOn(parkedCarts, 'insert').mockRejectedValue(new Error('disk full'));
    render(<><SaleScreen {...props} parkedCarts={parkedCarts} /><Toaster /></>);
    fireEvent.click(screen.getByText('Espresso'));
    openCartTab();
    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    expect(within(await screen.findByTestId('warning-toast')).getByText('disk full')).not.toBeNull();
    expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
    expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: undefined, total: '$3.00' });
  } finally {
    cleanup();
    await db.remove();
  }
});

test('a parked cart stays parked while syncing and resumes once the catalogue is ready', async () => {
  const db = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const cart = await parkedCarts.insert({
      id: crypto.randomUUID(), parkedAt: new Date().toISOString(), itemCount: 2, totalMinor: 600,
      lines: [{ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, discounts: [] }], orderDiscounts: [],
    });
    const view = render(<><SaleScreen {...props} parkedCarts={parkedCarts} products={[]} status="syncing" /><Toaster /></>);
    openCartTab();
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    // A refused resume shows its message in a toast and closes the list, as v2's does.
    await resumeFromList();
    expect(within(await screen.findByTestId('warning-toast')).getByText('The catalogue is still syncing. Try again in a moment.')).not.toBeNull();
    await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
    expect((await parkedCarts.find().exec()).map(doc => doc.toJSON())).toEqual([cart.toJSON()]);
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();

    view.rerender(<><SaleScreen {...props} parkedCarts={parkedCarts} status="ready" /><Toaster /></>);
    await resumeFromList();
    await waitFor(() => expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: undefined, total: '$6.00' }));
    await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
    expect(await parkedCarts.find().exec()).toEqual([]);
    expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

test('persisted carts survive a new screen, restore and swap', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const db = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const view = render(<SaleScreen {...props} parkedCarts={parkedCarts} />);
    fireEvent.click(screen.getByText('Espresso'));
    setLineQuantity('Espresso', 2);
    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    const docs = await parkedCarts.find().exec();
    expect(docs).toHaveLength(1);
    expect(docs[0].toJSON()).toMatchObject({
      itemCount: 2, totalMinor: 600, lines: [{ productId: '80', name: 'Espresso', quantity: 2 }],
    });
    view.unmount();
    render(<SaleScreen {...props} parkedCarts={parkedCarts} />);
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    openParkedList();
    expect(rowContents(parkedRow()).items).toBe('Espresso ×2');
    expect(within(parkedRow()).getByText('$6.00')).not.toBeNull();
    await act(async () => { fireEvent.click(parkedRow()); });
    await waitFor(() => expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: '$3.00', total: '$6.00' }));
    await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
    expect(await parkedCarts.find().exec()).toEqual([]);
    expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();

    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull());
    fireEvent.click(screen.getByText('Cold Brew'));
    await resumeFromList();
    await waitFor(() => expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: '$3.00', total: '$6.00' }));
    await waitFor(() => expect(screen.queryByTestId('open-orders-list')).toBeNull());
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    const swapped = await parkedCarts.find().exec();
    expect(swapped).toHaveLength(1);
    expect(swapped[0].toJSON()).toMatchObject({ itemCount: 1, totalMinor: 400, lines: [{ name: 'Cold Brew' }] });
    openParkedList();
    expect(rowContents(parkedRow()).items).toBe('Cold Brew');
    expect(within(parkedRow()).getByText('$4.00')).not.toBeNull();
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

// A12/B12: the phone till's Products / Cart tab bar (v2 pos-phone-tab-bar.tsx), both panes mounted.
const phone = () => vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });

test('phone: the tab bar replaces Back to products, Parked (n) and the cart bar', () => {
  phone();
  render(<SaleScreen {...props} />);
  expect(screen.getByTestId('pos-tab-bar')).not.toBeNull();
  expect(screen.getByTestId('pos-tab-products').getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Parked \(/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /^(Cart is empty|Open cart)/ })).toBeNull();
  openCartTab();
  expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
});

test('phone: adding two of a product makes the Cart badge 2', () => {
  phone();
  render(<SaleScreen {...props} />);
  expect(cartTabCount()).toBe('New');
  fireEvent.click(screen.getByTestId('product-tile-80'));
  fireEvent.click(screen.getByTestId('product-tile-80'));
  expect(cartTabCount()).toBe('2');
  expect(screen.getByRole('tab', { name: 'Cart, 2' })).not.toBeNull();
});

test('phone: the tabs swap the panes, hiding the other with display none', () => {
  phone();
  render(<SaleScreen {...props} />);
  expect([paneShown('products'), paneShown('cart')]).toEqual([true, false]);
  openCartTab();
  expect([paneShown('products'), paneShown('cart')]).toEqual([false, true]);
  expect(screen.getByTestId('pos-tab-cart').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('pos-tab-products').getAttribute('aria-selected')).toBe('false');
  openProductsTab();
  expect([paneShown('products'), paneShown('cart')]).toEqual([true, false]);
  expect(screen.getByTestId('pos-tab-products').getAttribute('aria-selected')).toBe('true');
});

test('phone: a wedge scan on the Cart tab still adds, since the products pane stays mounted (v2 #1438)', () => {
  phone();
  vi.useFakeTimers();
  try {
    render(<SaleScreen {...props} products={[products[0], products[1], shirt]} />);
    openCartTab();
    act(() => {
      for (const key of [...'2000000000015', 'Enter']) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      }
    });
    expect(paneShown('cart')).toBe(true);
    expect(cartTabCount()).toBe('1');
    expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: undefined, total: '$3.00' });
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test('phone: on the Cart tab the open-order strip resumes a parked cart', async () => {
  phone();
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(cartTabCount()).toBe('New');
  expect(parkedTabs()).toHaveLength(1);
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  expect(parkedTabs()).toHaveLength(0);
  expect(cartTabCount()).toBe('1');
  expect(cartLine('Espresso')).toEqual({ quantity: '1', unitPrice: undefined, total: '$3.00' });
}, 20_000);

// B12: v2's phone till draws one top bar over both tabs; wide, the bar heads the cart column (v2 cart/index.tsx).
test('phone: one bar with the menu, store and bell shows on both tabs, and its menu opens the drawer from the Cart tab', () => {
  phone();
  render(<SaleScreen {...props} />);
  const bar = () => within(screen.getByTestId('register-bar-shell'));
  const shown = () => [bar().getByTestId('pos-drawer-open-button'), bar().getByTestId('register-bar-place'), bar().getByTestId('register-bar-bell')];
  expect(bar().getByTestId('register-bar-place').textContent).toBe(stores[0].name);
  expect(shown()).toHaveLength(3);
  openCartTab();
  expect(shown()).toHaveLength(3);
  expect(screen.getByTestId('register-bar-shell').closest('[data-testid="pos-pane-products"]')).toBeNull();
  expect(screen.getAllByTestId('register-bar-shell')).toHaveLength(1);
  expect(screen.getAllByTestId('pos-drawer-open-button')).toHaveLength(1);
  expect(screen.queryByTestId('drawer-panel')).toBeNull();
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  expect(screen.getByTestId('drawer-panel')).not.toBeNull();
  expect(paneShown('cart')).toBe(true);
});

test('wide: the bar renders once, inside the cart panel', () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  expect(screen.getAllByTestId('register-bar-shell')).toHaveLength(1);
  expect(within(screen.getByTestId('pos-cart-panel')).getByTestId('pos-drawer-open-button')).not.toBeNull();
  expect(within(screen.getByTestId('pos-products-panel')).queryByTestId('register-bar-shell')).toBeNull();
  expect(screen.getAllByTestId('pos-drawer-open-button')).toHaveLength(1);
});

// A1: v2 draws nothing under its open-order strip while sales are up to date. The sync line shows exactly when
// TallyUI's SyncStatus would say anything but "Sales are up to date.".
test.each<[string, OutboxState]>([
  ['nothing waiting', { pending: 0, sending: false }],
  ['nothing waiting, a refused batch from earlier', { pending: 0, sending: false, refused: { status: 422, reason: 'bad' } }],
  ['a sale waiting', { pending: 1, sending: false }],
  ['a sale sending', { pending: 1, sending: true }],
  ['a sale retrying', { pending: 1, sending: false, lastRetryReason: 'network', nextAttemptAt: Date.now() + 5000 }],
  ['a sale refused', { pending: 0, rejected: 1, sending: false }],
  ['the store missing, nothing waiting', { pending: 0, sending: false, backendMissing: { since: Date.now() } }],
])('syncLineShown with %s matches what SyncStatus says', (_name, state) => {
  const { container } = render(<TallyComponents.SyncStatus state={state} />);
  expect(syncLineShown(state)).toBe(container.textContent !== 'Sales are up to date.');
});

test('syncLineShown: hidden only while nothing waits, nothing was refused and the store answers', () => {
  expect(syncLineShown({ pending: 0, sending: false })).toBe(false);
  expect(syncLineShown({ pending: 2, sending: false })).toBe(true);
  expect(syncLineShown({ pending: 1, sending: false, lastRetryReason: 'network' })).toBe(true);
  expect(syncLineShown({ pending: 0, rejected: 1, sending: false })).toBe(true);
  expect(syncLineShown({ pending: 0, sending: false, backendMissing: { since: 0 } })).toBe(true);
});

test('the ⋮ opens Order details, the note stays on the sale and Void is in the sheet', () => {
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByText('Espresso'));
  openCartTab();
  fireEvent.click(cartPane().getByTestId('cart-foot-more'));
  expect(within(screen.getByTestId('cart-foot-menu')).queryByText('Void')).toBeNull();
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.change(screen.getByLabelText('Customer note'), { target: { value: 'Leave at the door' } });
  fireEvent.click(screen.getByTestId('order-details-close'));
  expect(screen.queryByTestId('order-details')).toBeNull();
  fireEvent.click(cartPane().getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  expect((screen.getByLabelText('Customer note') as HTMLTextAreaElement).value).toBe('Leave at the door');
  fireEvent.click(screen.getByTestId('order-details-void'));
  expect(screen.queryByTestId('order-details')).toBeNull();
  expect(screen.queryByTestId('cart-void-dialog')).toBeNull();
});

test('Void empties the cart at once; Undo on the toast brings the sale back', async () => {
  const db = await createRxDatabase({
    name: `void_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    render(<><SaleScreen {...props} parkedCarts={parkedCarts} /><Toaster /></>);
    fireEvent.click(screen.getByText('Espresso'));
    act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
    openCartTab();
    fireEvent.click(cartPane().getByTestId('cart-foot-more'));
    fireEvent.click(screen.getByText('Order details'));
    fireEvent.click(screen.getByTestId('order-details-void'));
    expect(queryCartItem('Espresso')).toBeNull();
    expect(within(screen.getByTestId('success-toast')).getByText('Order removed')).not.toBeNull();
    expect(parkedTabs()).toHaveLength(0);
    expect(await parkedCarts.find().exec()).toEqual([]);
    fireEvent.click(screen.getByTestId('toast-action'));
    await waitFor(() => expect(queryCartItem('Espresso')).not.toBeNull());
    expect(screen.queryByTestId('success-toast')).toBeNull();
    expect(await parkedCarts.find().exec()).toEqual([]);
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

test('Undo while the next sale is at checkout restores nothing and says why', async () => {
  render(<><SaleScreen {...props} /><Toaster /></>);
  fireEvent.click(screen.getByText('Espresso'));
  act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
  openCartTab();
  fireEvent.click(cartPane().getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-details-void'));
  openProductsTab();
  fireEvent.click(screen.getByText('Cold Brew'));
  act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
  openCartTab();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(screen.getByText('Taking payment arrives in the next update')).not.toBeNull();
  fireEvent.click(screen.getByTestId('toast-action'));
  expect(within(await screen.findByTestId('warning-toast')).getByText('Finish the current sale first, then undo the void.')).not.toBeNull();
  expect(screen.getAllByText('Finish the current sale first, then undo the void.')).toHaveLength(1);
  expect(screen.getByText('Taking payment arrives in the next update')).not.toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
}, 20_000);

test('a failed Undo of a void leaves the cart empty and says why', async () => {
  const db = await createRxDatabase({
    name: `void_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    render(<><SaleScreen {...props} parkedCarts={parkedCarts} /><Toaster /></>);
    fireEvent.click(screen.getByText('Espresso'));
    act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
    openCartTab();
    fireEvent.click(cartPane().getByTestId('cart-foot-more'));
    fireEvent.click(screen.getByText('Order details'));
    fireEvent.click(screen.getByTestId('order-details-void'));
    vi.spyOn(parkedCarts, 'insert').mockRejectedValueOnce(new Error('disk full'));
    await act(async () => { fireEvent.click(screen.getByTestId('toast-action')); });
    expect(within(await screen.findByTestId('warning-toast')).getByText('disk full')).not.toBeNull();
    expect(screen.getAllByText('disk full')).toHaveLength(1);
    expect(queryCartItem('Espresso')).toBeNull();
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

test('Undo after a new sale was started parks that sale and brings the voided one back', async () => {
  render(<><SaleScreen {...props} /><Toaster /></>);
  fireEvent.click(screen.getByText('Espresso'));
  act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
  openCartTab();
  fireEvent.click(cartPane().getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-details-void'));
  openProductsTab();
  fireEvent.click(screen.getByText('Cold Brew'));
  act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
  openCartTab();
  fireEvent.click(screen.getByTestId('toast-action'));
  await waitFor(() => expect(queryCartItem('Espresso')).not.toBeNull());
  expect(queryCartItem('Cold Brew')).toBeNull();
  expect(parkedTabs()).toHaveLength(1);
  openParkedList();
  expect(rowContents(parkedRow()).items).toBe('Cold Brew');
  expect(within(parkedRow()).getByText('$4.00')).not.toBeNull();
  await act(async () => { fireEvent.click(parkedRow()); });
  await waitFor(() => expect(queryCartItem('Cold Brew')).not.toBeNull());
}, 20_000);

const STILL_SYNCING = 'The catalogue is still syncing. The sale is in Parked sales: resume it in a moment.';

test('Undo after the catalogue left ready keeps the voided sale in Parked sales, whole, until it is ready', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const validated = () => wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const db = await createTallyDatabase({ connector: props.connector, name: `undo_${crypto.randomUUID()}`, storage: validated() });
  await db.coupons.insert({ uuid: 'c-1', id: 1, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10', usage_count: 0, used_by: [] });
  const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  const taxRounding = { granularity: 'woocommerce', roundAtSubtotal: false } as const;
  const settings = { ...noTaxSettings, taxRounding, taxRates: { default: [] } };
  const capabilities = { orderCreate: 6, coupons: true, taxRounding } as const;
  const couponCollections = { coupons: db.coupons, products: db.products };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  const storage = validated();
  const till = (over: Partial<SaleScreenProps> = {}) => <SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
    <OrderStoreReady /><SaleScreen {...props} storeSettings={settings} capabilities={capabilities}
      couponCollections={couponCollections} parkedCarts={parkedCarts} {...over} /><Toaster />
  </OutboxProvider></SessionProvider>;
  try {
    const view = render(till());
    await screen.findByText('Order store ready');
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByText('Cold Brew'));
    openAddMenuItem('discount');
    fireEvent.click(await screen.findByTestId('add-discount-kind-coupon'));
    fireEvent.click(await screen.findByRole('button', { name: 'save10' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByTestId('coupon-chip-save10', {}, { timeout: 5_000 });
    act(() => dismissToast());
    // The void is made while the catalogue is ready; the products go before Undo is pressed.
    fireEvent.click(screen.getByTestId('cart-foot-more'));
    fireEvent.click(screen.getByText('Order details'));
    fireEvent.click(screen.getByTestId('order-details-void'));
    fireEvent.click(screen.getByText('Espresso'));
    act(() => dismissToast(ADDED_TO_CART_TOAST_ID));
    view.rerender(till({ products: [], status: 'syncing' }));
    await act(async () => { fireEvent.click(screen.getByTestId('toast-action')); });
    expect((await screen.findAllByText(STILL_SYNCING)).length).toBeGreaterThan(0);
    const kept = (await parkedCarts.find().exec()).map(doc => doc.toJSON());
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ coupons: ['save10'], lines: [{ name: 'Espresso', quantity: 1 }, { name: 'Cold Brew', quantity: 1 }] });
    // The open cart is not touched.
    expect(queryCartItem('Espresso')).not.toBeNull();
    expect(queryCartItem('Cold Brew')).toBeNull();

    view.rerender(till());
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    await resumeFromList();
    await screen.findByTestId('coupon-chip-save10', {}, { timeout: 5_000 });
    expect(queryCartItem('Espresso')).not.toBeNull();
    expect(queryCartItem('Cold Brew')).not.toBeNull();
  } finally {
    cleanup();
    await db.remove();
  }
}, 30_000);

test.each(['stored', 'in memory'])('a cashier switch that fails while the catalogue syncs leaves the sale open (%s)', async kind => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const db = await createRxDatabase({ name: `held_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  try {
    const { parked_carts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const parkedCarts = kind === 'stored' ? parked_carts : undefined;
    const till = (over: Partial<SaleScreenProps> = {}) => <SaleScreen {...props} parkedCarts={parkedCarts}
      cashiers={[{ uuid: 'b', name: 'Sam' }]} heldCartKey="held-test" onSwitchCashier={async () => 'Could not switch cashier.'} {...over} />;
    const view = render(till());
    fireEvent.click(screen.getByText('Espresso'));
    view.rerender(till({ products: [], status: 'syncing' }));
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-user-b'));
    await act(async () => { fireEvent.click(screen.getByTestId('switch-confirm-confirm')); });
    await waitFor(() => {
      expect(getToasts()).toContainEqual(expect.objectContaining({ id: TILL_CASHIER_TOAST_ID, title: 'Could not switch cashier.' }));
    });
    expect(queryCartItem('Espresso')).not.toBeNull();
    expect(parkedTabs()).toHaveLength(0);
    if (parkedCarts) expect(await parkedCarts.find().exec()).toEqual([]);
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

test('the first product of a sale asks the store for its payment list once more, a second product does not', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const read = vi.fn(async () => new Response(null, { status: 404 }));
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => String(input).endsWith('/payment-methods') ? read() : fetch(input));
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  const transport = { send: async () => ({ kind: 'retry' as const, reason: 'network' as const }) };
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  render(<SessionProvider><OutboxProvider transportFor={() => transport} storage={storage}>
    <OrderStoreReady /><SaleScreen {...props} multiplePayments />
  </OutboxProvider></SessionProvider>);
  await screen.findByText('Order store ready');
  const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 50); }); });
  await settle();
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Espresso'));
  await settle();
  expect(queryCartItem('Espresso')).not.toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('Cold Brew'));
  await settle();
  expect(queryCartItem('Cold Brew')).not.toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
}, 20_000);
