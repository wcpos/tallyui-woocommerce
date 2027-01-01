import { EMPTY_CART_TEXT, removeLine } from './cart-line-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import { useState } from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen as SaleScreenWithoutHost } from '../components/sale-screen';
import type { SaleScreenProps } from '../components/sale-screen';
import { OpenOrderTabs, type OpenOrderTabsCurrent, type OpenOrderTabsParked } from '../components/open-order-tabs';
import { tabWho } from '../lib/sale/tab-who';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { openParkedList, parkedRow, parkedTabs, rowContents, stripLayout } from './open-orders-helpers';
import { Toaster } from '../components/toaster';
import { dismissToast } from '../lib/toast/toast';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { parkedCartMigrationStrategies, parkedCartSchema, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { clearedWithoutProducts, heldWithoutProducts, moreThanAddress, openWithoutProducts } from '../lib/sale/typed-address';
import { openAddMenuItem } from './cart-head-helpers';
import { classesOf } from './classes-of';

addRxPlugin(RxDBMigrationSchemaPlugin);

function SaleScreen(props: SaleScreenProps) {
  return <><SaleScreenWithoutHost {...props} /><PortalHost /></>;
}

const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

const currency = 'USD';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-11-10T10:10:00.000Z');

function cart(id: string, parkedAt: string, names: string[], totalMinor: number, customer?: { name: string }): OpenOrderTabsParked {
  return { id, parkedAt, totalMinor, lines: names.map(name => ({ name })), customer };
}

function order(names: string[], totalMinor: number): OpenOrderTabsCurrent {
  return { id: 'current', lineItems: names.map(name => ({ name })), customer: null, totalMinor, discounts: [], note: '' };
}

function handlers() {
  return { onSelect: vi.fn(async (_id: string): Promise<string | null> => null), onNew: vi.fn(async (): Promise<string | null> => null), onError: vi.fn() };
}

function tabIds() {
  return within(screen.getByTestId('open-order-strip')).getAllByRole('tab').map(tab => tab.getAttribute('data-testid'));
}

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => {
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('tabWho reads the customer first, then the contents', () => {
  expect(tabWho({ customerName: 'Gee Four', lines: [{ name: 'Espresso' }] })).toBe('Gee Four');
  expect(tabWho({ customerName: '  ', lines: [{ name: 'Espresso' }] })).toBe('Guest · Espresso');
  expect(tabWho({ lines: [{ name: 'Espresso' }], fees: [{ name: 'Service' }] })).toBe('Guest · 2 items');
  expect(tabWho({ lines: [{ name: 'Espresso' }, { name: 'Cold Brew' }], shipping: [{ name: 'Flat rate' }] })).toBe('Guest · 3 items');
  expect(tabWho({ lines: [], shipping: [{ name: 'Flat rate' }] })).toBe('Guest · Flat rate shipping');
  expect(tabWho({ lines: [], fees: [{ name: 'Service' }] })).toBe('Guest · Service');
  expect(tabWho({ lines: [] })).toBe('Guest');
  expect(tabWho({ lines: [{ name: ' ' }] })).toBe('Guest');
});

test('lists parked carts oldest first, then the current sale, then the + cell', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew', 'Espresso'], 700),
      cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300, { name: 'Gee Four' })]}
    current={order(['Espresso'], 300)} />);
  expect(tabIds()).toEqual(['open-order-tab-a', 'open-order-tab-b', 'open-order-tab-current', 'new-order-tab']);
  expect(screen.getByTestId('open-order-tab-a').getAttribute('aria-selected')).toBe('false');
  expect(screen.getByTestId('open-order-tab-b').getAttribute('aria-selected')).toBe('false');
  expect(screen.getByTestId('open-order-tab-current').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('false');
  expect(screen.getByTestId('open-order-tab-a-who').textContent).toBe('Gee Four');
  expect(screen.getByTestId('open-order-tab-b-who').textContent).toBe('Guest');
  expect(screen.getByTestId('open-order-tab-current-who').textContent).toBe('Guest');
  expect(screen.getByTestId('open-order-tab-a-amount').textContent).toBe('$3.00');
  expect(screen.getByTestId('open-order-tab-b-amount').textContent).toBe('$7.00');
  expect(screen.queryByTestId('new-order-tab-label')).toBeNull();
});

test('S1: a parked sale shows its amount in the currency it was parked in (#704)', () => {
  render(<OpenOrderTabs {...handlers()} currency="EUR" locale="en-US" now={() => NOW} current={order(['Espresso'], 500)}
    parked={[{ ...cart('usd', '2026-11-10T10:00:00.000Z', ['Espresso'], 795), currency: 'USD' },
      cart('older', '2026-11-10T10:05:00.000Z', ['Espresso'], 795)]} />);
  expect(screen.getByTestId('open-order-tab-usd-amount').textContent).toBe('$7.95');
  expect(screen.getByTestId('open-order-tab-older-amount').textContent).toBe('€7.95');
  expect(screen.getByTestId('open-order-tab-current-amount').textContent).toBe('€5.00');
});

const partlyPaid = { ...cart('part', new Date(NOW).toISOString(), ['Latte'], 1400), paidMinor: 100, balanceDueMinor: 1300 };
const paidOrder = { ...order(['Espresso'], 1000), paidMinor: 400, balanceDueMinor: 600 };

test('T-1 wide parked tabs replace only a paid sale’s amount with its chip', () => {
  render(<OpenOrderTabs {...handlers()} currency={currency} locale="en-US" now={() => NOW} current={order([], 0)}
    parked={[partlyPaid, cart('other', partlyPaid.parkedAt, ['Tea'], 500)]} />);
  expect(screen.getByTestId('open-order-chip-part').textContent).toBe('Partly paid · $13.00 due');
  expect(screen.queryByTestId('open-order-tab-part-amount')).toBeNull();
  expect(screen.getByTestId('open-order-tab-other-amount').textContent).toBe('$5.00');
  expect(screen.queryByTestId('open-order-chip-other')).toBeNull();
});

test('T-2 the wide current tab shows the balance as plain text', () => {
  render(<OpenOrderTabs {...handlers()} currency={currency} locale="en-US" current={paidOrder} parked={[]} />);
  expect(screen.getByTestId('open-order-status-current').textContent).toBe('Partly paid · $6.00 due');
  expect(screen.queryByTestId('open-order-chip-current')).toBeNull();
  expect(screen.queryByTestId('open-order-tab-current-amount')).toBeNull();
});

test('T-3 compact tabs show an accessible dot only for the parked sale', () => {
  render(<OpenOrderTabs {...handlers()} compact currency={currency} locale="en-US" current={paidOrder} parked={[partlyPaid]} />);
  const chip = screen.getByTestId('open-order-chip-part');
  expect(chip.textContent).toBe('');
  expect(chip.getAttribute('aria-label')).toBe('Partly paid · $13.00 due');
  expect(screen.queryByTestId('open-order-tab-part-amount')).toBeNull();
  expect(screen.queryByTestId('open-order-status-current')).toBeNull();
  expect(screen.queryByTestId('open-order-chip-current')).toBeNull();
  expect(screen.queryByTestId('open-order-tab-current-amount')).toBeNull();
});

test('T-4 a euro sale shows its balance in euros on a USD till', () => {
  render(<OpenOrderTabs {...handlers()} currency={currency} locale="en-US" current={order([], 0)} parked={[{ ...partlyPaid, currency: 'EUR' }]} />);
  expect(screen.getByTestId('open-order-chip-part').textContent).toBe('Partly paid · €13.00 due');
});

test('T-5 a parked chip replaces the age warning', () => {
  const old = cart('old', new Date(NOW - 2 * HOUR).toISOString(), ['Latte'], 1400);
  const props = { ...handlers(), currency, now: () => NOW, current: order([], 0) };
  const { rerender } = render(<OpenOrderTabs {...props} parked={[{ ...old, paidMinor: 100, balanceDueMinor: 1300 }]} />);
  expect(screen.getByTestId('open-order-chip-old')).toBeTruthy();
  expect(screen.queryByTestId('open-order-tab-old-age')).toBeNull();
  rerender(<OpenOrderTabs {...props} parked={[old]} />);
  expect(screen.getByTestId('open-order-tab-old-age').textContent).toBe('2 h');
});

test('on a blank cart + is the selected New tab and pressing it does nothing', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300)]} current={order([], 0)} />);
  expect(tabIds()).toEqual(['open-order-tab-a', 'new-order-tab']);
  const plus = screen.getByTestId('new-order-tab');
  expect(plus.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByLabelText('New order')).toBe(plus);
  expect(screen.getByTestId('new-order-tab-label').textContent).toBe('New');
  fireEvent.click(plus);
  expect(onNew).not.toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
});

// PARITY 81: an address typed on the blank cart is something to clear; a picked customer's own is not.
test.each<[string, Partial<OpenOrderTabsCurrent>, number]>([
  ['a typed address', { addresses: { billing: { country: 'DE' } }, addressSource: 'entered' }, 1],
  ['a typed shipping address', { addresses: { shipping: { city: 'Bonn' } }, addressSource: 'entered' }, 1],
  ['a typed address emptied again', { customer: { name: 'Gee Four' }, addresses: {}, addressSource: 'entered' }, 0],
  ['an entered address with only an empty country', { addresses: { billing: { country: '' } }, addressSource: 'entered' }, 0],
  ['a customer', { customer: { name: 'Gee Four' } }, 0],
  ['the tax exempt mark', { taxExempt: true }, 1],
  ['tax ids typed for the sale', { customer: { name: 'Gee Four', taxIdSource: 'sale' } }, 1],
  ["a customer's own tax ids", { customer: { name: 'Gee Four', taxIdSource: 'customer' } }, 0],
  ["a customer's own address", { customer: { name: 'Gee Four' }, addresses: { billing: { country: 'DE' } }, addressSource: 'customer' }, 0],
])('on a blank cart with %s, + calls onNew as often as there is a typed address', async (_, extra, calls) => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    parked={[]} current={{ ...order([], 0), ...extra }} />);
  expect(tabIds()).toEqual(['new-order-tab']);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(onNew).toHaveBeenCalledTimes(calls);
});

test('+ with a sale in the cart parks it through onNew', async () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    parked={[]} current={order(['Espresso'], 300)} />);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(onNew).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

test('pressing the current tab does nothing', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300)]} current={order(['Espresso'], 300)} />);
  fireEvent.click(screen.getByTestId('open-order-tab-current'));
  expect(onSelect).not.toHaveBeenCalled();
  expect(onNew).not.toHaveBeenCalled();
});

test('a parked tab switches through onSelect and ignores taps until it settles', async () => {
  const { onNew, onError } = handlers();
  let resolve: (value: string | null) => void = () => {};
  const onSelect = vi.fn((_id: string) => new Promise<string | null>(done => { resolve = done; }));
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300), cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400)]}
    current={order(['Espresso'], 300)} />);
  fireEvent.click(screen.getByTestId('open-order-tab-a'));
  expect(onSelect).toHaveBeenCalledWith('a');
  fireEvent.click(screen.getByTestId('open-order-tab-b'));
  fireEvent.click(screen.getByTestId('new-order-tab'));
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onNew).not.toHaveBeenCalled();
  await act(async () => resolve(null));
  fireEvent.click(screen.getByTestId('open-order-tab-b'));
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(onSelect).toHaveBeenLastCalledWith('b');
});

test('a refusal from onSelect or onNew reaches onError', async () => {
  const onSelect = vi.fn(async (_id: string): Promise<string | null> => 'The catalogue is still syncing. Try again in a moment.');
  const onNew = vi.fn(async (): Promise<string | null> => 'disk full');
  const onError = vi.fn();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300)]} current={order(['Espresso'], 300)} />);
  await act(async () => { fireEvent.click(screen.getByTestId('open-order-tab-a')); });
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(onError.mock.calls).toEqual([['The catalogue is still syncing. Try again in a moment.'], ['disk full']]);
});

test('sale screen: + parks the sale into a tab and the tab brings it back', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-11-18T10:00:00.000Z'));
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('true');

  fireEvent.click(screen.getByText('Espresso'));
  expect(tabIds()).toHaveLength(2);
  const strip = () => within(screen.getByTestId('open-order-strip')).getAllByRole('tab');
  expect(strip()[0].textContent).toBe('Guest$3.00');
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('false');

  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(tabIds()).toHaveLength(2);
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('true');
  expect(parkedTabs()).toHaveLength(1);

  fireEvent.click(screen.getByText('Cold Brew'));
  expect(tabIds()).toHaveLength(3);
  vi.setSystemTime(Date.parse('2026-11-18T10:01:00.000Z'));
  await act(async () => { fireEvent.click(strip()[0]); });
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(screen.queryByLabelText('Edit quantity of Cold Brew')).toBeNull();
  expect(tabIds()).toHaveLength(3);
  // The resumed cart keeps its place on the left (v2 sorts by date created); the Cold Brew cart parks after it.
  expect(strip()[0].textContent).toBe('Guest$3.00');
  expect(strip()[0].getAttribute('aria-selected')).toBe('true');
  expect(strip()[1].textContent).toBe('Guest$4.00');
  expect(parkedTabs()).toHaveLength(1);
}, 20_000);

test('a resumed current cart sits in its openedAt place among the parked tabs, not last', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('c', '2026-11-10T10:07:00.000Z', ['Croissant'], 500), cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300)]}
    current={order(['Cold Brew'], 400)} currentOpenedAt="2026-11-10T10:05:00.000Z" />);
  expect(tabIds()).toEqual(['open-order-tab-a', 'open-order-tab-current', 'open-order-tab-c', 'new-order-tab']);
  expect(screen.getByTestId('open-order-tab-current').getAttribute('aria-selected')).toBe('true');
});

// v2 lists open orders by date created (open-orders-scope.ts OPEN_ORDERS_SORT) and a press only selects (cart/tabs.tsx).
const stripAmounts = () => within(screen.getByTestId('open-order-strip')).getAllByRole('tab')
  .filter(tab => tab.getAttribute('data-testid') !== 'new-order-tab').map(tab => tab.textContent);
const selectedAmount = () => within(screen.getByTestId('open-order-strip')).getAllByRole('tab')
  .find(tab => tab.getAttribute('aria-selected') === 'true')?.textContent;

const addTile = (id: number) => fireEvent.click(screen.getByTestId(`product-tile-${id}`));

/** A ($3), B ($4) parked a minute apart, then C ($6) open in the cart; only Date is faked, so effects and promises run. */
async function openThree() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-11-18T10:00:00.000Z'));
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  addTile(80);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  vi.setSystemTime(Date.parse('2026-11-18T10:01:00.000Z'));
  addTile(84);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  addTile(80);
  addTile(80);
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00']);
}

async function press(index: number, minute: number) {
  vi.setSystemTime(Date.parse(`2026-11-18T10:${String(minute).padStart(2, '0')}:00.000Z`));
  const amount = stripAmounts()[index];
  await act(async () => { fireEvent.click(within(screen.getByTestId('open-order-strip')).getAllByRole('tab')[index]); });
  await waitFor(() => expect(selectedAmount()).toBe(amount));
}

test('sale screen: resuming A then C keeps the strip reading A, B, C', async () => {
  await openThree();
  await press(0, 5);
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00']);
  await press(2, 6);
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00']);
  expect(selectedAmount()).toBe('Guest$6.00');
}, 20_000);

test('sale screen: a fresh cart parked after a resumed one joins at the right end', async () => {
  await openThree();
  await press(0, 5);
  vi.setSystemTime(Date.parse('2026-11-18T10:06:00.000Z'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  addTile(84);
  addTile(84);
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00', 'Guest$8.00']);
  vi.setSystemTime(Date.parse('2026-11-18T10:07:00.000Z'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00', 'Guest$8.00']);
}, 20_000);

test('sale screen: voiding a resumed A, then Undo, brings A back in its place: the strip reads A, B, C again', async () => {
  render(<Toaster />);
  await openThree();
  await press(0, 5);
  vi.setSystemTime(Date.parse('2026-11-18T10:07:00.000Z'));
  act(() => dismissToast());
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-details-void'));
  expect(stripAmounts()).toEqual(['Guest$4.00', 'Guest$6.00']);
  vi.setSystemTime(Date.parse('2026-11-18T10:08:00.000Z'));
  await act(async () => { fireEvent.click(within(screen.getByTestId('success-toast')).getByTestId('toast-action')); });
  await waitFor(() => expect(selectedAmount()).toBe('Guest$3.00'));
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00']);
}, 20_000);

test('sale screen: holding a resumed A for a sign-in redirect parks it in its place: the strip reads A, B, C', async () => {
  await openThree();
  await press(0, 5);
  vi.setSystemTime(Date.parse('2026-11-18T10:07:00.000Z'));
  await act(async () => { expect(await runBeforeLeave()).toBeNull(); });
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('true');
  expect(stripAmounts()).toEqual(['Guest$3.00', 'Guest$4.00', 'Guest$6.00']);
}, 20_000);

test('sale screen (e): nothing above the cart parks or lists; the strip\'s count cell opens the open-orders list', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  addTile(80);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  addTile(84);
  expect(parkedTabs()).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Park cart' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Parked \(/ })).toBeNull();
  stripLayout(640, 300);
  expect(screen.queryByTestId('open-orders-count')).toBeNull();
  openParkedList();
  expect(screen.getByRole('button', { name: '2 open' })).not.toBeNull();
  expect(rowContents(parkedRow()).items).toBe('Espresso');
  expect(within(parkedRow()).getByText('$3.00')).not.toBeNull();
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
/** The billing country the address dialog shows, read and closed again. */
function countryShown() {
  fireEvent.click(screen.getByTestId('cart-customer-address'));
  const shown = screen.getByTestId('cart-billing-country').textContent;
  fireEvent.click(screen.getByTestId('customer-address-close'));
  return shown;
}
const plus = () => act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
/** The open sale's tab, whose test id has the order id; + on a blank cart. */
const openTab = () => within(screen.getByTestId('open-order-strip')).getAllByRole('tab')
  .find(tab => tab.getAttribute('aria-selected') === 'true')?.getAttribute('data-testid');
/** The cart is blank: the parked sale's product is not in it. */
function expectBlankCart() {
  expect(openTab()).toBe('new-order-tab');
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
}
const ADDRESS_ONLY = 'This sale has an address but no products yet. Add a product, or press + to clear it.';

function taxedTill(more: Partial<SaleScreenProps> = {}) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<><SaleScreen {...props} {...taxed} {...more} /><Toaster /></>);
}

test('81c row 1: + on a blank cart with a typed address starts a clean sale and parks nothing', async () => {
  taxedTill();
  typeGermany();
  expect(countryShown()).toBe('Germany');
  await plus();
  expect(parkedTabs()).toEqual([]);
  expect(countryShown()).not.toBe('Germany');
  addTile(80);
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

test('81c row 2: a typed address with a product parks with its sale, and the next sale has none', async () => {
  taxedTill();
  typeGermany();
  addTile(80);
  expect(checkout()).toBe('Checkout $12.00');
  await plus();
  expect(parkedTabs()).toHaveLength(1);
  addTile(80);
  expect(checkout()).toBe('Checkout $11.00');
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await waitFor(() => expect(checkout()).toBe('Checkout $12.00'));
  expect(countryShown()).toBe('Germany');
}, 20_000);

test('81c row 3: a parked cart does not take the place of a typed address; both stay', async () => {
  taxedTill();
  addTile(80);
  await plus();
  // A blank cart's tab has no order id, so a product goes in and out to read it.
  addTile(80);
  const open = openTab();
  removeLine('Espresso');
  typeGermany();
  act(() => dismissToast());
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  expect(within(await screen.findByTestId('warning-toast')).getByText(ADDRESS_ONLY)).toBeTruthy();
  expect(parkedTabs()).toHaveLength(1);
  expect(countryShown()).toBe('Germany');
  expectBlankCart();
  addTile(80);
  expect(checkout()).toBe('Checkout $12.00');
  expect(openTab()).toBe(open);
}, 20_000);

test('81c row 3: Undo of a void does not take the place of a typed address either; the voided cart is parked', async () => {
  taxedTill();
  addTile(80);
  act(() => dismissToast());
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-details-void'));
  typeGermany();
  await act(async () => { fireEvent.click(within(screen.getByTestId('success-toast')).getByTestId('toast-action')); });
  expect(within(await screen.findByTestId('warning-toast')).getByText(ADDRESS_ONLY)).toBeTruthy();
  expect(parkedTabs()).toHaveLength(1);
  expect(countryShown()).toBe('Germany');
  expectBlankCart();
  addTile(80);
  // One Espresso, taxed for Germany: the voided cart's own is not in this sale.
  expect(checkout()).toBe('Checkout $12.00');
  expect(parkedTabs()).toHaveLength(1);
}, 20_000);

const ADDRESS_AND_MORE = 'This sale has an address and more on it, but no products yet. Add a product to park it.';
const altN = () => act(async () => { fireEvent.keyDown(document.body, { altKey: true, key: '˜', code: 'KeyN' }); });
const warned = async (sentence: string) => expect(within(await screen.findByTestId('warning-toast')).getByText(sentence)).toBeTruthy();
function addCharge(item: 'fee' | 'shipping', label: string) {
  openAddMenuItem(item);
  const form = within(screen.getByTestId('charge-form'));
  fireEvent.change(form.getByLabelText(label), { target: { value: 'Extra' } });
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '2.00' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
}
const addFee = () => addCharge('fee', 'Fee Name');
// An empty cart has no foot, so a product goes in for the note and out again.
function addNote() {
  addTile(80);
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.change(screen.getByTestId('order-details-note'), { target: { value: 'Extra' } });
  fireEvent.click(screen.getByTestId('order-details-close'));
  removeLine('Espresso');
  expectBlankCart();
  expect(screen.getByTestId('cart-note-row').textContent).toBe('Extra');
}

test.each<[string, () => void, string, () => Promise<void>]>([
  ['17: + with a fee', addFee, 'cart-fee-0', plus],
  ['17: Alt+N with a fee', addFee, 'cart-fee-0', altN],
  ['18: + with a shipping line', () => addCharge('shipping', 'Shipping Method Title'), 'cart-shipping-0', plus],
  ['19: + with a note', addNote, 'cart-note-row', plus],
])('#873 row %s beside a typed address clears nothing and says so', async (_, add, entry, press) => {
  taxedTill();
  typeGermany();
  add();
  act(() => dismissToast());
  await press();
  await warned(ADDRESS_AND_MORE);
  expect(within(screen.getByTestId(entry)).getByText('Extra')).toBeTruthy();
  expect(countryShown()).toBe('Germany');
  expect(parkedTabs()).toEqual([]);
  // With a product it parks, as the sentence says.
  addTile(80);
  await plus();
  expect(parkedTabs()).toHaveLength(1);
  expect(screen.queryByTestId(entry)).toBeNull();
}, 20_000);

test('#873 row 20: a parked sale does not take the place of a typed address with a fee; both stay', async () => {
  taxedTill();
  addTile(80);
  await plus();
  typeGermany();
  addFee();
  act(() => dismissToast());
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await warned(ADDRESS_AND_MORE);
  expect(parkedTabs()).toHaveLength(1);
  expect(screen.getByTestId('cart-fee-0')).toBeTruthy();
  expect(countryShown()).toBe('Germany');
  expectBlankCart();
}, 20_000);

test.each([['+', plus], ['Alt+N', altN]])('#873 row 21: %s clears an address that is all there is', async (_, press) => {
  taxedTill();
  typeGermany();
  act(() => dismissToast());
  await press();
  expect(screen.queryByTestId('warning-toast')).toBeNull();
  expect(parkedTabs()).toEqual([]);
  expect(countryShown()).not.toBe('Germany');
}, 20_000);

const TAX_IDS_ONLY = 'This sale has changed tax IDs but no products yet. Add a product, or press + to clear them.';
const TAX_IDS_AND_MORE = 'This sale has changed tax IDs and more on it, but no products yet. Add a product to park it.';
/** A till whose sales start with a customer without tax ids. */
function customerTill() {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<><SaleScreen {...props} {...taxed} defaultCustomer={{ id: '7', name: 'Gee Four' }}
    capabilities={{ orderCreate: 14, customerTaxIdsCopied: true }} /><Toaster /></>);
}
function typeTaxId() {
  fireEvent.click(screen.getByTestId('cart-customer-address'));
  fireEvent.click(screen.getByTestId('cart-tax-ids-add'));
  fireEvent.change(screen.getByTestId('cart-tax-ids-0-value'), { target: { value: '12-3456789' } });
  fireEvent.click(screen.getByTestId('customer-address-close'));
}
/** The first tax id the address dialog shows, read and closed again. */
function taxIdShown() {
  fireEvent.click(screen.getByTestId('cart-customer-address'));
  const shown = (screen.queryByTestId('cart-tax-ids-0-value') as HTMLInputElement | null)?.value;
  fireEvent.click(screen.getByTestId('customer-address-close'));
  return shown;
}

test.each([['+', plus], ['Alt+N', altN]])('81t row 24: %s clears typed tax ids that are all there is', async (_, press) => {
  customerTill();
  typeTaxId();
  expect(taxIdShown()).toBe('12-3456789');
  act(() => dismissToast());
  await press();
  expect(screen.queryByTestId('warning-toast')).toBeNull();
  expect(parkedTabs()).toEqual([]);
  expect(taxIdShown()).toBeUndefined();
}, 20_000);

test('81t row 24: a parked sale does not take the place of typed tax ids; both stay', async () => {
  customerTill();
  addTile(80);
  await plus();
  typeTaxId();
  act(() => dismissToast());
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await warned(TAX_IDS_ONLY);
  expect(parkedTabs()).toHaveLength(1);
  expect(taxIdShown()).toBe('12-3456789');
  expectBlankCart();
}, 20_000);

test('81t row 24: + with a fee beside typed tax ids clears nothing and says so', async () => {
  customerTill();
  typeTaxId();
  addFee();
  act(() => dismissToast());
  await plus();
  await warned(TAX_IDS_AND_MORE);
  expect(screen.getByTestId('cart-fee-0')).toBeTruthy();
  expect(taxIdShown()).toBe('12-3456789');
  expect(parkedTabs()).toEqual([]);
}, 20_000);

const ADDRESS_AND_TAX_IDS = 'This sale has an address and changed tax IDs but no products yet. Add a product, or press + to clear them.';

test('81tb row 8: a parked sale pressed beside a typed address and typed tax ids names both; + clears both', async () => {
  customerTill();
  addTile(80);
  await plus();
  typeGermany();
  typeTaxId();
  act(() => dismissToast());
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await warned(ADDRESS_AND_TAX_IDS);
  expect(parkedTabs()).toHaveLength(1);
  expect(countryShown()).toBe('Germany');
  expect(taxIdShown()).toBe('12-3456789');
  expectBlankCart();
  act(() => dismissToast());
  await plus();
  expect(screen.queryByTestId('warning-toast')).toBeNull();
  expect(countryShown()).not.toBe('Germany');
  expect(taxIdShown()).toBeUndefined();
  expect(parkedTabs()).toHaveLength(1);
}, 20_000);

test('81tb row 9: tax ids removed from a sale stay removed when it is resumed and parked while the store is unread', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const db = await createRxDatabase({
    name: `order_tabs_${crypto.randomUUID()}`, multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const customer = { id: '7', name: 'Gee Four', taxIds: [{ type: 'us_ein', value: '12-3456789', country: 'US' }] };
    const till = (capabilities: SaleScreenProps['capabilities']) => <><SaleScreen {...props} {...taxed} parkedCarts={parkedCarts}
      defaultCustomer={customer} capabilities={capabilities} /><Toaster /></>;
    const parked = async () => (await parkedCarts.find().exec()).map(cart => cart.toJSON().customer);
    const removed = [{ id: '7', name: 'Gee Four', taxIdSource: 'sale' }];
    const { rerender } = render(till({ orderCreate: 14, customerTaxIdsCopied: true }));
    addTile(80);
    fireEvent.click(screen.getByTestId('cart-customer-address'));
    fireEvent.click(screen.getByTestId('cart-tax-ids-0-remove'));
    fireEvent.click(screen.getByTestId('customer-address-close'));
    await plus();
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    expect(await parked()).toStrictEqual(removed);
    // The status read failed: the till has no capabilities.
    rerender(till(undefined));
    await act(async () => { fireEvent.click(parkedTabs()[0]); });
    await waitFor(() => expect(screen.getByLabelText('Edit quantity of Espresso')).toBeTruthy());
    await waitFor(async () => expect(await parked()).toEqual([]));
    await plus();
    await waitFor(async () => expect(await parked()).toHaveLength(1));
    expect(await parked()).toStrictEqual(removed);
  } finally {
    cleanup();
    await db.remove();
  }
}, 20_000);

test('#873: a discount, a coupon and a note count as more than the address; a blank note does not', () => {
  const none = { discounts: [], note: ' \n' };
  expect(moreThanAddress({ ...none, fees: [], shipping: [], coupons: [] })).toBe(false);
  expect(moreThanAddress({ ...none, discounts: [{ id: 'd', type: 'fixed', value: 100, amountMinor: 100 }] })).toBe(true);
  expect(moreThanAddress({ ...none, coupons: [{ code: 'save10', couponId: '1', discountMinor: 0, discountTaxMinor: 0 }] })).toBe(true);
  expect(moreThanAddress({ ...none, note: 'Ring' })).toBe(true);
  expect(moreThanAddress({ ...none, meta: [{ key: 'gift_wrap', value: '' }] })).toBe(true);
});

const toPark = (what: string) => `This sale has ${what} but no products yet. Add a product to park it.`;
const DISCOUNT_ONLY = 'This sale has a discount but no products yet. Add a product, or press + to clear it.';
const pressParked = () => act(async () => { fireEvent.click(parkedTabs()[0]); });
/** A till with one sale parked and a blank cart. */
async function parkedTill() {
  taxedTill();
  addTile(80);
  await plus();
  expect(parkedTabs()).toHaveLength(1);
}
/** A 10 % order discount left on the sale by a product that went in for it and out again. */
function leaveDiscount() {
  addTile(80);
  openAddMenuItem('discount');
  const form = within(screen.getByRole('group', { name: 'Order discount' }));
  fireEvent.change(form.getByLabelText('Discount value'), { target: { value: '10' } });
  fireEvent.click(form.getByRole('button', { name: 'Apply' }));
  expect(checkout()).toBe('Checkout $9.90');
  removeLine('Espresso');
  expectBlankCart();
}

function removeFee() {
  fireEvent.click(screen.getByRole('button', { name: /^Extra, .*actions$/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Extra' }));
  expect(screen.queryByTestId('cart-fee-0')).toBeNull();
}

/** A custom field left on the sale by a product that went in for it and out again. */
function addCustomField() {
  addTile(80);
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-custom-field-add'));
  fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'gift_wrap' } });
  fireEvent.click(screen.getByTestId('order-custom-field-save'));
  fireEvent.click(screen.getByTestId('order-details-close'));
  removeLine('Espresso');
}

test.each<[string, () => void, string, string, () => Promise<void>, string?]>([
  ['1: a parked sale does not take the place of a fee', addFee, 'cart-fee-0', 'a fee', pressParked],
  ['2: + does not clear a fee', addFee, 'cart-fee-0', 'a fee', plus],
  ['3: Alt+N does not clear a fee', addFee, 'cart-fee-0', 'a fee', altN],
  ['2: + does not clear a shipping line', () => addCharge('shipping', 'Shipping Method Title'), 'cart-shipping-0', 'shipping', plus],
  ['2: + does not clear a note', addNote, 'cart-note-row', 'a note', plus],
  ['2: + does not clear a custom field', addCustomField, 'cart-note-row', 'a custom field', plus, 'Custom field: gift_wrap'],
  ['4: a parked sale does not take the place of a shipping line', () => addCharge('shipping', 'Shipping Method Title'), 'cart-shipping-0', 'shipping', pressParked],
  ['5: a parked sale does not take the place of a note', addNote, 'cart-note-row', 'a note', pressParked],
])('885 row %s, and says so', async (_, add, entry, what, press, shown = 'Extra') => {
  await parkedTill();
  add();
  act(() => dismissToast());
  const expectKept = () => {
    expect(within(screen.getByTestId(entry)).getByText(shown)).toBeTruthy();
    expectBlankCart();
    expect(parkedTabs()).toHaveLength(1);
  };
  expectKept();
  await press();
  await warned(toPark(what));
  expectKept();
  // With a product it parks, as the sentence says.
  addTile(80);
  await plus();
  expect(parkedTabs()).toHaveLength(2);
  expect(screen.queryByTestId(entry)).toBeNull();
}, 20_000);

test('885 row 6: a parked sale does not take the place of a discount whose product was removed', async () => {
  await parkedTill();
  leaveDiscount();
  act(() => dismissToast());
  await pressParked();
  await warned(DISCOUNT_ONLY);
  expect(parkedTabs()).toHaveLength(1);
  expectBlankCart();
  addTile(80);
  expect(checkout()).toBe('Checkout $9.90');
}, 20_000);

test.each([['7: +', plus], ['7a: Alt+N', altN]])('885 row %s clears a discount whose product was removed, and says so', async (_, press) => {
  await parkedTill();
  leaveDiscount();
  act(() => dismissToast());
  await press();
  await warned('Cleared from the empty sale: a discount.');
  expect(parkedTabs()).toHaveLength(1);
  addTile(80);
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

test('885 row 7c: + clears a tax exempt mark that is all there is, without a word', async () => {
  taxedTill({ capabilities: { orderCreate: 14, taxExempt: true } });
  addTile(80);
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-details-tax-exempt-switch'));
  fireEvent.click(screen.getByTestId('order-details-close'));
  expect(checkout()).toBe('Checkout $10.00');
  removeLine('Espresso');
  expectBlankCart();
  act(() => dismissToast());
  await plus();
  expect(screen.queryByTestId('warning-toast')).toBeNull();
  expect(parkedTabs()).toEqual([]);
  addTile(80);
  expect(checkout()).toBe('Checkout $11.00');
}, 20_000);

test('885 row 8: a discount beside a fee and a note is named with them, and neither a parked sale nor + clears it', async () => {
  await parkedTill();
  leaveDiscount();
  addFee();
  addNote();
  for (const press of [pressParked, plus]) {
    act(() => dismissToast());
    await press();
    await warned(toPark('a fee, a discount and a note'));
    expect(screen.getByTestId('cart-fee-0')).toBeTruthy();
    expect(screen.getByTestId('cart-note-row').textContent).toBe('Extra');
    expect(parkedTabs()).toHaveLength(1);
    expectBlankCart();
  }
  // $10.00 less 10 %, the $2.00 fee, and 10 % tax on the $11.00.
  addTile(80);
  expect(checkout()).toBe('Checkout $12.10');
}, 20_000);

test('885 row 9: Undo of a void does not take the place of a fee; the voided sale is parked', async () => {
  taxedTill();
  addTile(80);
  act(() => dismissToast());
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(screen.getByText('Order details'));
  fireEvent.click(screen.getByTestId('order-details-void'));
  addFee();
  expect(parkedTabs()).toEqual([]);
  await act(async () => { fireEvent.click(within(screen.getByTestId('success-toast')).getByTestId('toast-action')); });
  await warned(toPark('a fee'));
  expect(screen.getByTestId('cart-fee-0')).toBeTruthy();
  expectBlankCart();
  expect(parkedTabs()).toHaveLength(1);
  removeFee();
  await pressParked();
  await waitFor(() => expect(screen.getByLabelText('Edit quantity of Espresso')).toBeTruthy());
  expect(parkedTabs()).toEqual([]);
}, 20_000);

test('885 row 10: a parked sale opens once the fee is taken off again', async () => {
  await parkedTill();
  addFee();
  removeFee();
  act(() => dismissToast());
  await pressParked();
  await waitFor(() => expect(screen.getByLabelText('Edit quantity of Espresso')).toBeTruthy());
  expect(parkedTabs()).toEqual([]);
  expect(screen.queryByTestId('warning-toast')).toBeNull();
}, 20_000);

test('885 row 11: the sentences name what is there, in one order', () => {
  const none = { discounts: [], note: ' \n' };
  const fee = {} as NonNullable<Parameters<typeof heldWithoutProducts>[0]['fees']>[number];
  const shipping = [{}] as Parameters<typeof heldWithoutProducts>[0]['shipping'];
  const discount = { id: 'd', type: 'fixed' as const, value: 100, amountMinor: 100 };
  const coupon = { code: 'save10', couponId: '1', discountMinor: 0, discountTaxMinor: 0 };
  const toClear = (what: string) => `This sale has ${what} but no products yet. Add a product, or press + to clear them.`;
  expect(heldWithoutProducts(none, false)).toBeNull();
  expect(heldWithoutProducts({ ...none, fees: [fee, fee] }, false)).toBe(toPark('fees'));
  expect(heldWithoutProducts({ ...none, fees: [fee], shipping }, false)).toBe(toPark('a fee and shipping'));
  expect(heldWithoutProducts({ ...none, discounts: [discount], coupons: [coupon] }, false)).toBe(toClear('a discount and a coupon'));
  expect(heldWithoutProducts({ ...none, coupons: [coupon, coupon] }, false)).toBe(toClear('coupons'));
  const field = { key: 'gift_wrap', value: 'Red' };
  expect(heldWithoutProducts({ ...none, meta: [field] }, true)).toBe(toPark('a custom field'));
  expect(heldWithoutProducts({ ...none, note: 'Ring', meta: [field, field] }, false)).toBe(toPark('a note and custom fields'));
  expect(clearedWithoutProducts(none)).toBeUndefined();
  expect(clearedWithoutProducts({ discounts: [discount, discount], coupons: [coupon] })).toBe('Cleared from the empty sale: discounts and a coupon.');
});

type OpenOrder = Parameters<typeof openWithoutProducts>[0];
const DISCOUNT = { discounts: [{ id: 'd', type: 'fixed' as const, value: 100, amountMinor: 100 }] };
const TYPED = { addressSource: 'entered', addresses: { billing: { country: 'DE' } } } as Partial<OpenOrder>;
test.each<[string, Partial<OpenOrder>, string | undefined]>([
  ['a discount', DISCOUNT, DISCOUNT_ONLY],
  ['a note', { note: 'Ring' }, toPark('a note')],
  ['a discount beside a typed address', { ...DISCOUNT, ...TYPED }, toPark('a discount')],
  ['a discount beside changed tax ids', { ...DISCOUNT, customer: { taxIdSource: 'sale' } }, toPark('a discount')],
  ['only a typed address', TYPED, undefined],
  ['a discount and a product', { ...DISCOUNT, lineItems: [{}] as OpenOrder['lineItems'] }, undefined],
  ['a fee and a payment', { fees: [{}] as OpenOrder['fees'], payments: [{}] as OpenOrder['payments'] }, undefined],
  ['nothing', {}, undefined],
])('#782: an open sale without products says what it holds: %s', (_, order, sentence) => {
  expect(openWithoutProducts({ lineItems: [], payments: [], discounts: [], note: '', ...order })).toBe(sentence);
});

// v2 cart/tabs.tsx:156-161 closeList: the list closing hands focus back to the strip's active tab.
test('when the list closes, focus goes back to the current cart\'s tab, or + on the blank cart', () => {
  const { onSelect, onNew, onError } = handlers();
  const parked = [cart('a', new Date(NOW - MINUTE).toISOString(), ['Espresso'], 300)];
  const strip = (current: OpenOrderTabsCurrent, listOpen: boolean) => <OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew}
    onError={onError} now={() => NOW} parked={parked} current={current} listOpen={listOpen} />;
  const view = render(strip(order(['Cold Brew'], 400), true));
  const away = document.createElement('button');
  document.body.append(away);
  away.focus();
  expect(document.activeElement).toBe(away);
  view.rerender(strip(order(['Cold Brew'], 400), true));
  expect(document.activeElement).toBe(away);
  view.rerender(strip(order(['Cold Brew'], 400), false));
  expect(document.activeElement).toBe(screen.getByTestId('open-order-tab-current'));
  view.rerender(strip(order([], 0), true));
  away.focus();
  view.rerender(strip(order([], 0), false));
  expect(document.activeElement).toBe(screen.getByTestId('new-order-tab'));
  away.remove();
});

test('+ on the blank cart closes an open list, and parks nothing', () => {
  const { onSelect, onNew, onError } = handlers();
  const onOpenList = vi.fn();
  const parked = [cart('a', new Date(NOW - MINUTE).toISOString(), ['Espresso'], 300)];
  const strip = (listOpen: boolean) => <OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError}
    onOpenList={onOpenList} now={() => NOW} parked={parked} current={order([], 0)} listOpen={listOpen} />;
  const view = render(strip(true));
  fireEvent.click(screen.getByTestId('new-order-tab'));
  expect(onOpenList).toHaveBeenCalledTimes(1);
  expect(onNew).not.toHaveBeenCalled();
  view.rerender(strip(false));
  fireEvent.click(screen.getByTestId('new-order-tab'));
  expect(onOpenList).toHaveBeenCalledTimes(1);
  expect(onNew).not.toHaveBeenCalled();
});

test('(a) a cart parked 5 h ago reads its amount, then its age', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('a', new Date(NOW - 5 * HOUR).toISOString(), ['Espresso'], 1683)]} current={order([], 0)} />);
  expect(screen.getByTestId('open-order-tab-a-amount').textContent).toBe('$16.83 · 5 h');
  const age = screen.getByTestId('open-order-tab-a-age');
  expect(age.textContent).toBe('5 h');
  // v2 open-orders-list test :191 asserts the stale age is text-warning-text.
  expect(classesOf('open-order-tab-a-age')).toContain('text-warning-text');
  expect(classesOf('open-order-tab-a-age')).not.toContain('text-warning');
});

test('(b) a cart under an hour old shows no age until the minute tick crosses the hour', () => {
  vi.useFakeTimers();
  try {
    let now = NOW;
    const { onSelect, onNew, onError } = handlers();
    render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => now}
      parked={[cart('a', new Date(NOW - 59 * MINUTE).toISOString(), ['Espresso'], 300)]} current={order([], 0)} />);
    expect(screen.queryByTestId('open-order-tab-a-age')).toBeNull();
    expect(screen.getByTestId('open-order-tab-a-amount').textContent).toBe('$3.00');
    now = NOW + MINUTE;
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByTestId('open-order-tab-a-age').textContent).toBe('1 h');
    expect(screen.getByTestId('open-order-tab-a-amount').textContent).toBe('$3.00 · 1 h');
  } finally {
    vi.useRealTimers();
  }
});

test('(c) a current cart never parked shows no age', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW + 48 * HOUR}
    parked={[]} current={order(['Espresso'], 300)} />);
  expect(screen.getByTestId('open-order-tab-current-amount').textContent).toBe('$3.00');
  expect(screen.queryByTestId('open-order-tab-current-age')).toBeNull();
});

// v2 cart/tabs.tsx TabContent: every tab, the active one included, shows its age once it is an hour old.
test('(c2) a current cart first parked over an hour ago shows its age on the selected tab', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[]} current={order(['Espresso'], 300)} currentOpenedAt={new Date(NOW - 3 * HOUR).toISOString()} />);
  expect(screen.getByTestId('open-order-tab-current-age').textContent).toBe('3 h');
  expect(screen.getByTestId('open-order-tab-current-amount').textContent).toBe('$3.00 · 3 h');
  expect(screen.getByTestId('open-order-tab-current').getAttribute('aria-selected')).toBe('true');
});

test('(c3) a current cart first parked under an hour ago shows no age', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[]} current={order(['Espresso'], 300)} currentOpenedAt={new Date(NOW - 59 * MINUTE).toISOString()} />);
  expect(screen.queryByTestId('open-order-tab-current-age')).toBeNull();
  expect(screen.getByTestId('open-order-tab-current-amount').textContent).toBe('$3.00');
});

test('(d) the open-orders count cell shows only when the tabs overflow, and opens the list', () => {
  const { onSelect, onNew, onError } = handlers();
  const onOpenList = vi.fn();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} onOpenList={onOpenList} now={() => NOW}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300), cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400)]}
    current={order(['Espresso'], 300)} />);
  expect(screen.queryByTestId('open-orders-count')).toBeNull();
  // 500 of tabs fit 640 less the 112 reserved for +.
  stripLayout(640, 500);
  expect(screen.queryByTestId('open-orders-count')).toBeNull();
  stripLayout(640, 600);
  const count = screen.getByTestId('open-orders-count');
  expect(count.getAttribute('role')).toBe('button');
  expect(screen.getByRole('button', { name: '3 open' })).toBe(count);
  expect(count.textContent).toContain('3');
  fireEvent.click(count);
  expect(onOpenList).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onNew).not.toHaveBeenCalled();
  stripLayout(640, 500);
  expect(screen.queryByTestId('open-orders-count')).toBeNull();
});

// B12: v2 TabContent's `phone`: one line, the name then the amount. jsdom applies no layout classes, so read the direction.
const tabContent = (id: string) => screen.getByTestId(`open-order-tab-${id}-content`);
const direction = (node: HTMLElement) => node.style.flexDirection;

test('compact: a tab is one row, the name then the amount, and a stale cart keeps its age', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs compact currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('a', new Date(NOW - 5 * HOUR).toISOString(), ['Espresso'], 1683)]} current={order([], 0)} />);
  const content = tabContent('a');
  expect(direction(content)).toBe('row');
  expect(Array.from(content.children).map(child => child.getAttribute('data-testid'))).toEqual(['open-order-tab-a-who', 'open-order-tab-a-amount']);
  expect(screen.getByTestId('open-order-tab-a-amount').textContent).toBe('$16.83 · 5 h');
  expect(screen.getByTestId('open-order-tab-a-age').textContent).toBe('5 h');
});

test('wide: a tab stacks the name over the amount', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('a', new Date(NOW - 5 * HOUR).toISOString(), ['Espresso'], 1683)]} current={order([], 0)} />);
  expect(direction(tabContent('a'))).toBe('column');
});

test.each([[390, 'row'], [1280, 'column']])('sale screen at %spx: the current sale\'s tab lays out as a %s', (width, expected) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  render(<SaleScreen {...props} />);
  fireEvent.click(screen.getByTestId('product-tile-80'));
  expect(direction(screen.getByTestId(/^open-order-tab-.+-content$/))).toBe(expected);
});

// B12: v2 seeds a walk-in cart with the guest's name (use-guest-customer.ts), so every tab reads "Guest $16.83", phone or wide.
test.each([true, false])('compact %s: a guest cart of three lines reads Guest and the amount, never its items; a customer keeps the name', compact => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs compact={compact} currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300, { name: 'Gee Four' })]}
    current={order(['Cold Brew', 'Espresso', 'Croissant'], 1050)} />);
  expect(screen.getByTestId('open-order-tab-current-who').textContent).toBe('Guest');
  expect(screen.getByTestId('open-order-tab-current-amount').textContent).toBe('$10.50');
  expect(screen.getByTestId('open-order-tab-current').textContent).not.toContain('items');
  expect(screen.getByTestId('open-order-tab-a-who').textContent).toBe('Gee Four');
});

test('compact: the count cell shows on overflow, as v2\'s does on a phone, and opens the list', () => {
  const { onSelect, onNew, onError } = handlers();
  const onOpenList = vi.fn();
  render(<OpenOrderTabs compact currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} onOpenList={onOpenList} now={() => NOW}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300), cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400)]}
    current={order(['Espresso'], 300)} />);
  // A 390 phone: three tabs of ~105 overflow 390 less the 112 reserved for +.
  stripLayout(390, 315);
  const count = screen.getByRole('button', { name: '3 open' });
  expect(count.textContent).toContain('3');
  fireEvent.click(count);
  expect(onOpenList).toHaveBeenCalledTimes(1);
});

// v2 cart/tabs.tsx gives every tab minWidth TAB_MIN (96, cart/tab-window.ts), so short labels still overflow.
test('every tab is at least 96 wide, and three short tabs overflow a 390 strip as v2\'s do', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs compact currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300), cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400)]}
    current={order(['Espresso'], 300)} />);
  expect(screen.getByTestId('open-order-tab-a').style.minWidth).toBe('96px');
  // Three 80 labels (240) fit 390 less the 112 for +; three 96 tabs (288) do not.
  stripLayout(390, 240);
  expect(screen.getByRole('button', { name: '3 open' }).textContent).toContain('3');
});

test('the count cell\'s chevron points up while the list is closed and down while it is open; the label stays', () => {
  const { onSelect, onNew, onError } = handlers();
  const parked = [cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300), cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400)];
  const strip = (listOpen: boolean) => <OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    listOpen={listOpen} parked={parked} current={order(['Espresso'], 300)} />;
  const { rerender } = render(strip(false));
  stripLayout(640, 600);
  const count = screen.getByRole('button', { name: '3 open' });
  expect(within(count).queryByTestId('open-orders-chevron-up')).not.toBeNull();
  expect(within(count).queryByTestId('open-orders-chevron-down')).toBeNull();
  expect(count.textContent).not.toContain('▴');
  rerender(strip(true));
  expect(within(count).queryByTestId('open-orders-chevron-down')).not.toBeNull();
  expect(within(count).queryByTestId('open-orders-chevron-up')).toBeNull();
  expect(screen.getByRole('button', { name: '3 open' })).toBe(count);
});

// A1/B12: v2 cart/tabs.tsx scrolls its strip so the open tab sits in view: centred (tab-window.ts centredOffset), or on a
// phone led by a tab's start, clamped to the row's ends; landing on first layout, sliding after. jsdom measures nothing, so the test reports each size.
type Measured = Element & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
const measure = (node: Element | null, width: number) =>
  (node as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 52 } } });

/** The sizes the browser gives the ScrollView's node, which a scroll event reads; React is told of them later. */
function browserSizes(scrollWidth: number, offsetWidth: number) {
  Object.defineProperties(screen.getByTestId('open-order-scroll'), {
    scrollWidth: { configurable: true, value: scrollWidth }, offsetWidth: { configurable: true, value: offsetWidth },
  });
}

/** Report every tab's width, the tabs' content width, the strip's width and, last, the ScrollView's own width. */
function rowLayout(strip: number, viewport: number, tabWidths: Record<string, number>) {
  const content = Object.values(tabWidths).reduce((sum, width) => sum + width, 0);
  browserSizes(Math.max(content, viewport), viewport);
  act(() => {
    for (const [id, width] of Object.entries(tabWidths)) measure(screen.getByTestId(`open-order-tab-${id}`), width);
    const scroll = screen.getByTestId('open-order-scroll');
    measure(scroll.firstElementChild, content);
    measure(screen.getByTestId('open-order-strip'), strip);
    measure(scroll, viewport);
  });
}

// RNW puts the ScrollView's scrollTo on its host node, the node the component's ref holds.
const spyScrollTo = () => vi.spyOn(screen.getByTestId('open-order-scroll') as unknown as { scrollTo: (options: { x: number; animated: boolean }) => void }, 'scrollTo');

const twoParked = [cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300), cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400)];

test('phone, three open orders: the strip scrolls to the open last tab on first layout, without a slide', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs compact currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={twoParked} current={order(['Espresso'], 300)} />);
  const scrollTo = spyScrollTo();
  // 390 less the count cell (56) and + (48): a 286 row; three 105 tabs make 315.
  rowLayout(390, 286, { a: 105, b: 105, current: 105 });
  // The leading offset: the tab before the open one starts at 105, clamped to the row's end, 315 - 286 = 29.
  expect(scrollTo).toHaveBeenCalledTimes(1);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 29, animated: false });
});

test.each([
  ['an open tab wider than the row is centred, not left-aligned and not clamped to the row\'s end', false, 222],
  ['an open tab wider than a phone\'s row starts at its own start', true, 210],
])('%s', (_, compact, x) => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs compact={compact} currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={twoParked} current={{ ...order(['Espresso'], 300), customer: { name: 'Bartholomew Featherstonehaugh-Smythe' } }} />);
  const scrollTo = spyScrollTo();
  // A 320 phone less the count cell (56) and + (48): a 216 row; the open sale's long name makes its tab 240, past the row.
  rowLayout(320, 216, { a: 105, b: 105, current: 240 });
  // centredOffset: 210 + 120 - 108 = 222, under the row's end 450 - 216 = 234. The phone's row starts at the tab, 210.
  expect(scrollTo).toHaveBeenCalledTimes(1);
  expect(scrollTo).toHaveBeenLastCalledWith({ x, animated: false });
});

test('selecting the first tab scrolls the strip to it once it is the open sale, sliding', async () => {
  const { onSelect, onNew, onError } = handlers();
  const strip = (parked: OpenOrderTabsParked[], current: OpenOrderTabsCurrent) => <OpenOrderTabs compact currency={currency}
    onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW} parked={parked} current={current} />;
  const { rerender } = render(strip(twoParked, order(['Espresso'], 300)));
  const scrollTo = spyScrollTo();
  rowLayout(390, 286, { a: 105, b: 105, current: 105 });
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 29, animated: false });
  await act(async () => { fireEvent.click(screen.getByTestId('open-order-tab-a')); });
  expect(onSelect).toHaveBeenCalledWith('a');
  // Tally's resume parks the open sale as the newest cart, so the cart picked becomes the open sale, at the right.
  rerender(strip([twoParked[1], cart('was-open', '2026-11-10T10:10:00.000Z', ['Espresso'], 300)],
    { id: 'a', lineItems: [{ name: 'Espresso' }], customer: null, totalMinor: 300, discounts: [], note: '' }));
  expect(screen.getByTestId('open-order-tab-a').getAttribute('aria-selected')).toBe('true');
  rowLayout(390, 286, { b: 105, 'was-open': 105, a: 140 });
  // The leading offset: the tab before the open one starts at 105, clamped to 350 - 286 = 64.
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 64, animated: true });
});

test('on the blank cart the strip scrolls to its end, where + is the open tab', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs compact currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={[...twoParked, cart('c', '2026-11-10T10:07:00.000Z', ['Croissant'], 500)]} current={order([], 0)} />);
  const scrollTo = spyScrollTo();
  // 390 less the count cell (56) and the unfolded + (112): a 222 row; 315 of tabs.
  rowLayout(390, 222, { a: 105, b: 105, c: 105 });
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 93, animated: false });
});

test('tabs that fit the strip are never scrolled', () => {
  const { onSelect, onNew, onError } = handlers();
  render(<OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={onError} now={() => NOW}
    parked={twoParked} current={order(['Espresso'], 300)} />);
  const scrollTo = spyScrollTo();
  rowLayout(1280, 1232, { a: 100, b: 100, current: 100 });
  expect(screen.queryByTestId('open-orders-count')).toBeNull();
  expect(scrollTo).not.toHaveBeenCalled();
});

// 0101g: the strip stays where the cashier scrolled it (v2 cart/tabs.tsx `dragged` and `programmatic`). On the web a
// scroll event is the strip's own until 150 ms after its last scroll or layout; any other is the cashier's.
const scrollStrip = () => fireEvent.scroll(screen.getByTestId('open-order-scroll'));
// Date too: react-native-web throttles scroll events by it.
const fakeClock = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); };
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const wasOpen = cart('was-open', '2026-11-10T10:10:00.000Z', ['Espresso'], 300);

/** A wide strip, its first layout done: a, b and the open sale, 315 of tabs in a 286 row, so at its end, 29. */
function laidOutStrip() {
  const calls = handlers();
  const strip = (parked: OpenOrderTabsParked[], current: OpenOrderTabsCurrent, currentOpenedAt?: string, switching?: boolean) =>
    <OpenOrderTabs currency={currency} {...calls} now={() => NOW} parked={parked} current={current} currentOpenedAt={currentOpenedAt} switching={switching} />;
  const { rerender, unmount } = render(strip(twoParked, order(['Espresso'], 300)));
  const scrollTo = spyScrollTo();
  rowLayout(390, 286, { a: 105, b: 105, current: 105 });
  expect(scrollTo.mock.calls).toEqual([[{ x: 29, animated: false }]]);
  return {
    scrollTo, unmount,
    /** The open sale's amount grows: 350 of tabs, so the row's end is at 64. */
    grow: () => rowLayout(390, 286, { a: 105, b: 105, current: 140 }),
    /** The first tab, already measured, becomes the open sale in its own place. */
    openFirst: () => {
      rerender(strip([twoParked[1], wasOpen], { ...order(['Espresso'], 300), id: 'a' }, twoParked[0].parkedAt));
      rowLayout(390, 286, { a: 105, b: 105, 'was-open': 105 });
    },
    /** A cart not measured yet becomes the open sale, last. */
    openUnmeasured: () => rerender(strip([...twoParked, wasOpen], { ...order(['Espresso'], 300), id: 'next' })),
    /** The same sale stays open while the till starts, or ends, a switch. */
    stay: (switching: boolean) => rerender(strip(twoParked, order(['Espresso'], 300), undefined, switching)),
    /** The open sale is parked and an empty one takes its place, where + unfolds to 112. */
    empty: (switching?: boolean) => {
      rerender(strip([...twoParked, wasOpen], order([], 0), undefined, switching));
      rowLayout(390, 222, { a: 105, b: 105, 'was-open': 105 });
    },
    /** The first tab's order is open in its own place, while the till still switches or after it. */
    first: (switching: boolean) => {
      rerender(strip([twoParked[1], wasOpen], { ...order(['Espresso'], 300), id: 'a' }, twoParked[0].parkedAt, switching));
      rowLayout(390, 286, { a: 105, b: 105, 'was-open': 105 });
    },
  };
}

test('0101g T-1: once the cashier scrolled the strip, a tab that grows does not scroll it', () => {
  fakeClock();
  const { scrollTo, grow } = laidOutStrip();
  pass(200);
  scrollStrip();
  grow();
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

test('0101g T-2: another open sale scrolls a strip the cashier had scrolled, sliding', () => {
  fakeClock();
  const { scrollTo, grow, openFirst } = laidOutStrip();
  pass(200);
  scrollStrip();
  grow();
  openFirst();
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
});

test('0101g T-3: the strip\'s own scrolling is not taken for the cashier\'s, however long it slides', () => {
  fakeClock();
  const { scrollTo, grow } = laidOutStrip();
  pass(100);
  scrollStrip();
  // One event every 50 ms, to 350 ms after the layout: each must reach the strip, or its 150 ms run out.
  for (let at = 150; at <= 350; at += 50) { pass(50); scrollStrip(); }
  pass(200);
  grow();
  expect(scrollTo).toHaveBeenCalledTimes(2);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 64, animated: true });
});

test('0101g T-4: a scroll event before the newly open tab is measured does not keep the strip from it', () => {
  fakeClock();
  const { scrollTo, openUnmeasured } = laidOutStrip();
  pass(200);
  openUnmeasured();
  pass(20);
  scrollStrip();
  expect(scrollTo).toHaveBeenCalledTimes(1);
  rowLayout(390, 286, { a: 105, b: 105, 'was-open': 105, next: 105 });
  // The row's end, 420 - 286.
  expect(scrollTo).toHaveBeenCalledTimes(2);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 134, animated: true });
});

test.each<[string, boolean, number[], number, number]>([
  ['T-5: a phone\'s row starts at the tab before the open one when both fit', true, [105, 105, 105, 105], 1, 0],
  ['T-6: a phone\'s row starts at the second tab when the third is open', true, [105, 105, 105, 105, 105], 2, 105],
  ['T-7: a phone\'s row starts at the open tab when the one before it does not fit', true, [105, 200, 105, 105, 105], 1, 105],
  ['T-8: a wide row still centres the open tab', false, [105, 105, 105, 105, 105], 2, 137.5],
])('0101g %s', (_, compact, tabWidths, open, x) => {
  const openedAt = (index: number) => `2026-11-10T10:0${index}:00.000Z`;
  const ids = tabWidths.map((_width, index) => index === open ? 'current' : `t${index}`);
  render(<OpenOrderTabs compact={compact} currency={currency} {...handlers()} now={() => NOW} currentOpenedAt={openedAt(open)}
    parked={ids.map((id, index) => cart(id, openedAt(index), ['Espresso'], 300)).filter(({ id }) => id !== 'current')} current={order(['Espresso'], 300)} />);
  expect(tabIds().slice(0, -1)).toEqual(ids.map(id => `open-order-tab-${id}`));
  const scrollTo = spyScrollTo();
  rowLayout(354, 250, Object.fromEntries(ids.map((id, index) => [id, tabWidths[index]])));
  expect(scrollTo.mock.calls).toEqual([[{ x, animated: false }]]);
});

test('0101g T-9: with reduced motion the strip lands on another open sale, without a slide', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
  const { scrollTo, openFirst } = laidOutStrip();
  openFirst();
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: false });
});

test('0101g T-10: the strip leaves no timer behind, also not after the scroll event that follows its unmount', () => {
  fakeClock();
  const before = vi.getTimerCount();
  const { unmount } = laidOutStrip();
  pass(50);
  scrollStrip();
  unmount();
  // react-native-web's last callback comes 100 ms after the event; a timer it started would still run.
  pass(150);
  expect(vi.getTimerCount()).toBe(before);
});

test('0101g T-11: tabs that get narrower move the row without the cashier, and the strip still follows', () => {
  fakeClock();
  const { scrollTo } = laidOutStrip();
  pass(200);
  browserSizes(300, 286);
  scrollStrip();
  rowLayout(390, 286, { a: 105, b: 105, current: 90 });
  // The row's end, 300 - 286.
  expect(scrollTo).toHaveBeenCalledTimes(2);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 14, animated: true });
});

test('0101g T-12: a strip that gets wider moves the row without the cashier, and still follows', () => {
  fakeClock();
  const { scrollTo } = laidOutStrip();
  pass(200);
  browserSizes(315, 300);
  scrollStrip();
  rowLayout(404, 300, { a: 105, b: 105, current: 105 });
  // The row's end, 315 - 300.
  expect(scrollTo).toHaveBeenCalledTimes(2);
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 15, animated: true });
});

test('#1060 S-1: while an order is switched the strip waits, then scrolls once to the picked order', () => {
  const { scrollTo, stay, empty, first } = laidOutStrip();
  stay(true);
  empty(true);
  first(true);
  expect(scrollTo).toHaveBeenCalledTimes(1);
  first(false);
  expect(scrollTo.mock.calls.slice(1)).toEqual([[{ x: 0, animated: true }]]);
});

test('guard: #1060 S-2: a switch that was refused leaves a strip the cashier had scrolled', () => {
  fakeClock();
  const { scrollTo, stay } = laidOutStrip();
  pass(200);
  scrollStrip();
  stay(true);
  stay(false);
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

test('#1060 S-3: a strip the cashier had scrolled goes once to the order picked next', () => {
  fakeClock();
  const { scrollTo, stay, empty, first } = laidOutStrip();
  pass(200);
  scrollStrip();
  stay(true);
  empty(true);
  first(true);
  first(false);
  expect(scrollTo.mock.calls.slice(1)).toEqual([[{ x: 0, animated: true }]]);
});

test('guard: #1060 S-4: with no switch the empty sale after + scrolls the strip to its end', () => {
  const { scrollTo, empty } = laidOutStrip();
  empty();
  // 315 of tabs less the 222 row.
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 93, animated: true });
});

// kb-nav-tabs: v2 cart/tabs.tsx steps the open cart with ←/→ struck on a tab (web only), + last.
const A = cart('a', '2026-11-10T10:00:00.000Z', ['Espresso'], 300);
const B = cart('b', '2026-11-10T10:05:00.000Z', ['Cold Brew'], 400);

function keyStrip(current = order(['Espresso'], 300), currentOpenedAt?: string) {
  const calls = handlers();
  render(<OpenOrderTabs currency={currency} {...calls} now={() => NOW} parked={[B, A]} current={current} currentOpenedAt={currentOpenedAt} />);
  return calls;
}

// Strike a key on a cell; false when the strip took it (prevented its default).
async function key(testID: string, name: string) {
  let unprevented = true;
  await act(async () => { unprevented = fireEvent.keyDown(screen.getByTestId(testID), { key: name }); });
  return unprevented;
}

test('keyboard: ArrowLeft on the current tab selects the cart to its left', async () => {
  const { onSelect, onNew, onError } = keyStrip();
  expect(await key('open-order-tab-current', 'ArrowLeft')).toBe(false);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('b');
  expect(onNew).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

test('keyboard: ArrowRight on the last cart, the current one, parks it through onNew', async () => {
  const { onSelect, onNew, onError } = keyStrip();
  expect(await key('open-order-tab-current', 'ArrowRight')).toBe(false);
  expect(onNew).toHaveBeenCalledTimes(1);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

test('keyboard: ArrowLeft on + on the blank cart selects the last parked cart', async () => {
  const { onSelect, onNew } = keyStrip(order([], 0));
  expect(await key('new-order-tab', 'ArrowLeft')).toBe(false);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('b');
  expect(onNew).not.toHaveBeenCalled();
});

test('keyboard: no step past the first tab, nor past + on the blank cart', async () => {
  // Opened before A, the current cart is the first tab.
  const first = keyStrip(order(['Espresso'], 300), '2026-11-10T09:00:00.000Z');
  expect(tabIds()[0]).toBe('open-order-tab-current');
  await key('open-order-tab-current', 'ArrowLeft');
  cleanup();
  const fresh = keyStrip(order([], 0));
  await key('new-order-tab', 'ArrowRight');
  for (const { onSelect, onNew, onError } of [first, fresh]) {
    expect(onSelect).not.toHaveBeenCalled();
    expect(onNew).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  }
});

test('keyboard: other keys, a key on the count cell and a default-prevented arrow do nothing', async () => {
  const { onSelect, onNew, onError } = keyStrip();
  expect(await key('open-order-tab-current', 'ArrowUp')).toBe(true);
  expect(await key('open-order-tab-current', 'Enter')).toBe(true);
  stripLayout(300, 900);
  expect(await key('open-orders-count', 'ArrowLeft')).toBe(true);
  const tab = screen.getByTestId('open-order-tab-current');
  const prevented = createEvent.keyDown(tab, { key: 'ArrowLeft' });
  prevented.preventDefault();
  await act(async () => { fireEvent(tab, prevented); });
  expect(onSelect).not.toHaveBeenCalled();
  expect(onNew).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

// The sale screen swaps the carts before its resume or park resolves; this strip does the same.
function SteppingStrip() {
  const [carts, setCarts] = useState<{ parked: OpenOrderTabsParked[]; current: OpenOrderTabsCurrent; openedAt?: string }>(
    { parked: [A, B], current: order(['Espresso'], 300) });
  const parkCurrent = (was: typeof carts) => cart(`parked-${was.current.id}`, '2026-11-10T10:08:00.000Z', ['Espresso'], was.current.totalMinor);
  const onSelect = async (id: string) => {
    setCarts(was => {
      const picked = was.parked.find(entry => entry.id === id)!;
      return { parked: [...was.parked.filter(entry => entry.id !== id), parkCurrent(was)], openedAt: picked.parkedAt,
        current: { id: picked.id, lineItems: picked.lines, customer: null, totalMinor: picked.totalMinor, discounts: [], note: '' } };
    });
    return null;
  };
  const onNew = async () => { setCarts(was => ({ parked: [...was.parked, parkCurrent(was)], current: { ...order([], 0), id: 'blank' } })); return null; };
  return <OpenOrderTabs currency={currency} onSelect={onSelect} onNew={onNew} onError={vi.fn()} now={() => NOW}
    parked={carts.parked} current={carts.current} currentOpenedAt={carts.openedAt} />;
}

test('keyboard: after a step the newly open tab has the focus, + included', async () => {
  render(<SteppingStrip />);
  act(() => { screen.getByTestId('open-order-tab-current').focus(); });
  expect(document.activeElement).toBe(screen.getByTestId('open-order-tab-current'));
  await key('open-order-tab-current', 'ArrowLeft');
  expect(tabIds()).toEqual(['open-order-tab-a', 'open-order-tab-b', 'open-order-tab-parked-current', 'new-order-tab']);
  expect(screen.getByTestId('open-order-tab-b').getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(screen.getByTestId('open-order-tab-b'));
  // Back right lands on the cart parked a step ago; once more, + parks it and is the blank cart's open tab.
  await key('open-order-tab-b', 'ArrowRight');
  expect(document.activeElement).toBe(screen.getByTestId('open-order-tab-parked-current'));
  await key('open-order-tab-parked-current', 'ArrowRight');
  expect(screen.getByTestId('new-order-tab').getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(screen.getByTestId('new-order-tab'));
});
