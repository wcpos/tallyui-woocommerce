import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import type { SaleScreenProps } from '../components/sale-screen';
import { stripCartIds } from '../components/open-order-tabs';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { noTaxSettings } from './fixtures/store-settings';
import { memoryStorage } from './memory-storage';
import { openAddMenuItem } from './cart-head-helpers';

// WCPOS v2's till chords (hotkeys/bindings.ts:9-16, hotkeys.web.tsx:12-29, commands/commands.ts:12-37,
// commands/provider.tsx:57-75, pos/cart/add-cart-items-menu.tsx:41). By desk ruling (19 Nov 2026) they fire in text
// fields as v2's do, a letter being typed there aside; on a phone the cart chords need the Cart tab shown (v2's inCart).

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

const till = (extra: Partial<SaleScreenProps> = {}) => render(<><SaleScreen {...props} {...extra} /><PortalHost /></>);

const KEYS = { n: { key: '˜', code: 'KeyN' }, d: { key: '∂', code: 'KeyD' }, p: { key: 'π', code: 'KeyP' },
  f: { key: 'ƒ', code: 'KeyF' }, left: { key: 'ArrowLeft', code: 'ArrowLeft' }, right: { key: 'ArrowRight', code: 'ArrowRight' } };
type Chord = keyof typeof KEYS;

/** Presses Alt+key on `target` (the document by default) and lets a park or resume settle; returns defaultPrevented. */
async function press(chord: Chord, target: Element | Document = document): Promise<boolean> {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, altKey: true, ...KEYS[chord] });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

const add = (name: string) => fireEvent.click(screen.getByText(name));
const line = (name: string) => screen.queryByLabelText(`Edit quantity of ${name}`);
const strip = () => within(screen.getByTestId('open-order-strip'));
/** The strip's tabs, + excluded, in order: whether each is the selected (current) cart. */
const tabs = () => strip().queryAllByRole('tab').filter(tab => tab.getAttribute('data-testid') !== 'new-order-tab')
  .map(tab => tab.getAttribute('aria-selected') === 'true');
const blank = () => screen.getByTestId('new-order-tab').getAttribute('aria-selected') === 'true';
// The open cart by its lines: Espresso, Cold Brew, or both (the fixture sells two simple products).
const openLine = () => ['Espresso', 'Cold Brew'].filter(name => line(name) !== null).join(' + ');

/** Parks Espresso, then Cold Brew, and opens both: three carts, the current one last. */
async function threeCarts() {
  till();
  add('Espresso');
  await press('n');
  add('Cold Brew');
  await press('n');
  add('Espresso');
  add('Cold Brew');
  expect(tabs()).toEqual([false, false, true]);
}

test('stripCartIds is the strip order: oldest first, the current cart at its place, left out when blank', () => {
  const parked = [{ id: 'b', parkedAt: '2026-11-19T10:02:00Z' }, { id: 'a', parkedAt: '2026-11-19T10:01:00Z' }];
  expect(stripCartIds(parked, { id: 'c', lineItems: [{}] }, undefined)).toEqual(['a', 'b', 'c']);
  expect(stripCartIds(parked, { id: 'c', lineItems: [{}] }, '2026-11-19T10:01:30Z')).toEqual(['a', 'c', 'b']);
  expect(stripCartIds(parked, { id: 'c', lineItems: [] }, undefined)).toEqual(['a', 'b']);
});

test('alt+n parks a cart with lines and starts a blank one; on a blank cart it does nothing', async () => {
  till();
  expect(await press('n')).toBe(false);
  expect(tabs()).toEqual([]);
  add('Espresso');
  expect(await press('n')).toBe(true);
  expect(tabs()).toEqual([false]);
  expect(blank()).toBe(true);
  expect(line('Espresso')).toBeNull();
  expect(await press('n')).toBe(false);
  expect(tabs()).toEqual([false]);
}, 20_000);

test('alt+n on a blank cart with a typed address clears it and parks nothing', async () => {
  till({ customers: { search: vi.fn(async () => []), create: vi.fn() }, capabilities: { orderCreate: 14 } });
  const country = () => screen.getByTestId('cart-billing-country').textContent;
  const open = () => fireEvent.click(screen.getByTestId('cart-customer-address'));
  const close = () => fireEvent.click(screen.getByTestId('customer-address-close'));
  open();
  fireEvent.click(screen.getByTestId('cart-billing-country'));
  fireEvent.click(screen.getByTestId('cart-billing-country-DE'));
  expect(country()).toBe('Germany');
  close();
  expect(await press('n')).toBe(true);
  expect(tabs()).toEqual([]);
  open();
  expect(country()).not.toBe('Germany');
  close();
  expect(await press('n')).toBe(false);
}, 20_000);

test('two fast alt+n presses park once', async () => {
  till();
  add('Espresso');
  const first = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, altKey: true, ...KEYS.n });
  const second = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, altKey: true, ...KEYS.n });
  await act(async () => { document.dispatchEvent(first); document.dispatchEvent(second); });
  expect(tabs()).toEqual([false]);
  // The second press was dropped, so it is no chord of its own: nothing parked a second cart once it settled.
  add('Cold Brew');
  await press('n');
  expect(tabs()).toEqual([false, false]);
}, 20_000);

test("alt+arrows walk the strip's order and wrap at both ends", async () => {
  await threeCarts();
  await press('right');
  await waitFor(() => expect(openLine()).toBe('Espresso'));
  expect(tabs()).toEqual([true, false, false]);
  await press('left');
  await waitFor(() => expect(openLine()).toBe('Espresso + Cold Brew'));
  expect(tabs()).toEqual([false, false, true]);
  await press('left');
  await waitFor(() => expect(openLine()).toBe('Cold Brew'));
  expect(tabs()).toEqual([false, true, false]);
  await press('left');
  await waitFor(() => expect(openLine()).toBe('Espresso'));
  await press('left');
  await waitFor(() => expect(openLine()).toBe('Espresso + Cold Brew'));
}, 30_000);

// jsdom measures nothing, so the test reports the sizes: tabs of 105 in a 286 row.
type Measured = Element & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
function measureStrip() {
  const report = (node: Element | null, width: number) =>
    (node as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 52 } } });
  const scroll = screen.getByTestId('open-order-scroll');
  const carts = strip().getAllByRole('tab').filter(tab => tab.getAttribute('data-testid') !== 'new-order-tab');
  act(() => {
    for (const tab of carts) report(tab, 105);
    report(scroll.firstElementChild, carts.length * 105);
    report(screen.getByTestId('open-order-strip'), 390);
    report(scroll, 286);
  });
}

test('#1060 C-1: alt+right scrolls the strip once, to the order that opened', async () => {
  await threeCarts();
  measureStrip();
  const scrollTo = vi.spyOn(screen.getByTestId('open-order-scroll') as unknown as { scrollTo: (to: { x: number; animated: boolean }) => void }, 'scrollTo');
  await press('right');
  await waitFor(() => expect(openLine()).toBe('Espresso'));
  measureStrip();
  await waitFor(() => expect(scrollTo).toHaveBeenCalled());
  expect(tabs()).toEqual([true, false, false]);
  expect(scrollTo.mock.calls).toEqual([[{ x: 0, animated: true }]]);
}, 30_000);

test('from the blank cart alt+right opens the oldest and alt+left the newest', async () => {
  till();
  add('Espresso');
  await press('n');
  add('Cold Brew');
  await press('n');
  expect(blank()).toBe(true);
  expect(await press('right')).toBe(true);
  await waitFor(() => expect(openLine()).toBe('Espresso'));
  // Parked again, Espresso keeps its first place, so the newest is still Cold Brew.
  await press('n');
  expect(blank()).toBe(true);
  expect(await press('left')).toBe(true);
  await waitFor(() => expect(openLine()).toBe('Cold Brew'));
}, 30_000);

test('with a single cart the arrows do nothing', async () => {
  till();
  add('Espresso');
  expect(await press('right')).toBe(false);
  expect(await press('left')).toBe(false);
  expect(openLine()).toBe('Espresso');
  await press('n');
  expect(await press('right')).toBe(false);
  expect(blank()).toBe(true);
}, 20_000);

test('alt+d opens Add Discount on the quick side; a second alt+d while it is open does nothing', async () => {
  till();
  add('Espresso');
  expect(await press('d')).toBe(true);
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  // No coupons offered in this fixture, so the dialog is the quick discount form alone.
  expect(dialog.queryByTestId('add-discount-kind')).toBeNull();
  expect(dialog.getByTestId('discount-form')).not.toBeNull();
  expect(await press('d')).toBe(false);
  expect(screen.getAllByTestId('add-discount-dialog')).toHaveLength(1);
}, 20_000);

test('P-4: only Alt+D focuses the discount amount', async () => {
  till();
  add('Espresso');
  await press('d');
  expect(document.activeElement).toBe(screen.getByTestId('discount-amount-input'));
  fireEvent.click(screen.getByTestId('add-discount-dialog-x'));
  openAddMenuItem('discount');
  expect(document.activeElement).not.toBe(screen.getByTestId('discount-amount-input'));
});

test('P-5: Alt+D does nothing in Add Fee', async () => {
  till({ capabilities: { orderCreate: 5 } });
  add('Espresso');
  openAddMenuItem('fee');
  expect(await press('d')).toBe(false);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  expect(screen.getByTestId('add-fee-dialog')).not.toBeNull();
});

test('alt+d on a blank cart does nothing', async () => {
  till();
  expect(await press('d')).toBe(false);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
});

test('alt+p opens the tender as Checkout does; on a blank cart it does nothing', async () => {
  till();
  expect(await press('p')).toBe(false);
  add('Espresso');
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  expect(await press('p')).toBe(true);
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  expect(screen.getByText('Taking payment arrives in the next update')).not.toBeNull();
}, 20_000);

// RNW's TextInput stops every keydown it sees (react-native-web TextInput handleKeyDown, "Prevent key events
// bubbling"), so a key typed in the catalogue search never reaches the document. v2's search is the same RNW TextInput
// under the same document listener (react-hotkeys-hook), so there too the search keeps its keys.
test('in the catalogue search the chords do nothing and are not prevented, as in v2', async () => {
  till();
  add('Espresso');
  await press('n');
  add('Cold Brew');
  const field = screen.getByTestId('catalogue-search');
  field.focus();
  for (const chord of ['n', 'right', 'd', 'p'] as const) expect(await press(chord, field)).toBe(false);
  expect(openLine()).toBe('Cold Brew');
  expect(tabs()).toEqual([false, true]);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
}, 20_000);

test('in a focused plain input alt+n parks the cart and is prevented', async () => {
  render(<><SaleScreen {...props} /><input data-testid="plain-input" /><PortalHost /></>);
  add('Espresso');
  const field = screen.getByTestId('plain-input');
  field.focus();
  expect(document.activeElement).toBe(field);
  expect(await press('n', field)).toBe(true);
  expect(tabs()).toEqual([false]);
  expect(blank()).toBe(true);
}, 20_000);

test.each([['a dead key', 'Dead'], ['an accented letter', 'ñ']])(
  'in a focused input %s on alt+n is typed, not a chord, and not prevented', async (_, key) => {
    render(<><SaleScreen {...props} /><input data-testid="plain-input" /><PortalHost /></>);
    add('Espresso');
    const field = screen.getByTestId('plain-input');
    field.focus();
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, altKey: true, key, code: 'KeyN' });
    await act(async () => { field.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(tabs()).toEqual([true]);
    expect(line('Espresso')).not.toBeNull();
  }, 20_000);

test('alt+f works from a field', async () => {
  render(<><SaleScreen {...props} /><input data-testid="plain-input" /><PortalHost /></>);
  const field = screen.getByTestId('plain-input');
  field.focus();
  expect(await press('f', field)).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('catalogue-search')));
}, 20_000);

test('on a phone the cart chords wait for the Cart tab; alt+f does not', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  till();
  add('Espresso');
  for (const chord of ['n', 'd', 'p'] as const) expect(await press(chord)).toBe(false);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  expect(line('Espresso')).not.toBeNull();
  expect(await press('f')).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('catalogue-search')));
  fireEvent.click(screen.getByTestId('pos-tab-cart'));
  expect(await press('n')).toBe(true);
  expect(line('Espresso')).toBeNull();
}, 20_000);

/** Presses every cart chord and checks that none fired: no park, no step, no dialog, no tender. */
async function noneFire() {
  for (const chord of ['n', 'right', 'left', 'd', 'p'] as const) expect(await press(chord)).toBe(false);
}

test('at checkout none fire', async () => {
  till();
  add('Espresso');
  await press('n');
  add('Cold Brew');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  await noneFire();
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  fireEvent.click(screen.getByText('Back to cart'));
  expect(openLine()).toBe('Cold Brew');
  expect(tabs()).toEqual([false, true]);
}, 20_000);

test('with searchChord false none fire', async () => {
  till({ searchChord: false });
  add('Espresso');
  expect(await press('n')).toBe(false);
  // Not parked: the current cart is the strip's one tab.
  expect(tabs()).toEqual([true]);
  add('Cold Brew');
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(() => expect(tabs()).toEqual([false]));
  add('Espresso');
  add('Cold Brew');
  await noneFire();
  expect(openLine()).toBe('Espresso + Cold Brew');
  expect(tabs()).toEqual([false, true]);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
}, 20_000);

test('with a dialog open none fire', async () => {
  till();
  add('Espresso');
  await press('n');
  add('Cold Brew');
  const other = document.createElement('div');
  other.setAttribute('role', 'dialog');
  document.body.appendChild(other);
  try {
    await noneFire();
  } finally {
    other.remove();
  }
  expect(openLine()).toBe('Cold Brew');
  expect(tabs()).toEqual([false, true]);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
}, 20_000);

test('a document listener added after the hooks still sees the chord', async () => {
  till();
  add('Espresso');
  const seen: string[] = [];
  const listener = (event: KeyboardEvent) => { seen.push(event.code); };
  document.addEventListener('keydown', listener);
  try {
    expect(await press('n')).toBe(true);
  } finally {
    document.removeEventListener('keydown', listener);
  }
  expect(seen).toEqual(['KeyN']);
  expect(tabs()).toEqual([false]);
}, 20_000);
