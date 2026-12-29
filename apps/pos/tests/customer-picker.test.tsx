import { noTaxSettings } from './fixtures/store-settings';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorUnauthorizedError, CustomerServiceError } from '@tallyui/core';
import type { Customer, OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { CustomerPicker } from '../components/customer-picker';
import { AddressIcon } from '../components/icons';
import { SaleScreen as SaleScreenWithoutHost } from '../components/sale-screen';
import { PortalHost } from '@tallyui/primitives';
import type { CustomerSource } from '../lib/customers/customer-source';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { classesOf } from './classes-of';

function SaleScreen(props: ComponentProps<typeof SaleScreenWithoutHost>) {
  return <><SaleScreenWithoutHost {...props} /><PortalHost /></>;
}

const gee: Customer = { id: '7', name: 'Gee Four', email: 'gee@example.invalid', phone: '123' };
const summary = { id: '7', name: 'Gee Four', email: 'gee@example.invalid' };
// The default list (search '') the picker loads on open; typed searches answer gee.
const anna: Customer = { id: '3', name: 'Anna Bell', email: 'anna@example.invalid' };
const annaLabel = 'Anna Bell, anna@example.invalid';
const geeLabel = 'Gee Four, gee@example.invalid';
const search = vi.fn<CustomerSource['search']>();
const create = vi.fn<CustomerSource['create']>();
const source = { search, create };
const onChange = vi.fn();
const saleProps = {
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2', status: 'ready' as const, onSignOut: () => {},
};

beforeEach(() => {
  search.mockReset().mockImplementation(async query => (query ? [gee] : [anna]));
  create.mockReset().mockResolvedValue(gee);
  onChange.mockReset();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => {
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function renderPicker(customer: Customer | null = null) {
  render(<><CustomerPicker source={source} customer={customer} onChange={onChange} /><PortalHost /></>);
}

// The chip, then the dropdown panel (v2 cart-header.tsx's Combobox of CustomerSearch withGuest).
function openPicker(customer: Customer | null = null) {
  renderPicker(customer);
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  return within(screen.getByTestId('customer-select-panel'));
}

test('without an action the chip is one pill with one press', () => {
  renderPicker();
  expect([...new Set(classesOf('cart-customer-name'))].sort())
    .toEqual('rounded-full border border-border bg-card px-3 h-11 flex-row items-center gap-2'.split(' ').sort());
  expect(screen.queryByTestId('cart-customer-address')).toBeNull();
  expect(screen.queryByTestId('cart-customer-address-pill')).toBeNull();
});

test('with an action the pill has two presses, and the second closes an open search', async () => {
  const onPress = vi.fn();
  render(<><CustomerPicker source={source} customer={null} onChange={onChange}
    action={{ label: 'Edit Customer Address', testID: 'cart-customer-address', muted: true, icon: AddressIcon, onPress }} /><PortalHost /></>);
  const pill = within(screen.getByTestId('cart-customer-address-pill'));
  const pin = pill.getByTestId('cart-customer-address');
  expect(pin.getAttribute('aria-label')).toBe('Edit Customer Address');
  expect(classesOf('cart-customer-name')).not.toContain('border');
  await act(async () => { fireEvent.click(pill.getByTestId('cart-customer-name')); });
  expect(screen.getByTestId('customer-select-panel')).toBeTruthy();
  expect(onPress).not.toHaveBeenCalled();
  fireEvent.click(pin);
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
});

function typeQuery(value: string) {
  fireEvent.change(within(screen.getByTestId('customer-select-panel')).getByPlaceholderText('Search Customers'), { target: { value } });
}

const dismissals = {
  Escape: () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }),
  'an outside press': () => fireEvent.pointerDown(document.body),
  'the chip again': () => fireEvent.click(screen.getByTestId('cart-customer-name')),
};

// P11-S2: the chip is v2's default Chip, `h-ctl`, 44 px (packages/components/src/chip/index.tsx:158).
test('the customer chip is 44 px high', () => {
  renderPicker();
  expect(classesOf('cart-customer-name')).toContain('h-11');
  expect(classesOf('cart-customer-name')).not.toContain('min-h-9');
});

test('the cart chip keeps its muted Customer label, initials and pill when no face is given', () => {
  renderPicker();
  expect(classesOf('cart-customer-name')).toContain('rounded-full');
  // v2 GuestAvatar: the Guest is a muted person glyph, never 'GU' initials.
  expect(screen.getByTestId('cart-customer-initials').textContent).toBe('');
  expect(within(screen.getByTestId('cart-customer-initials')).getByTestId('customer-guest-icon')).not.toBeNull();
  expect(screen.getByText('Customer')).not.toBeNull();
  expect(screen.queryByTestId('customer-select-trigger-chevron')).toBeNull();
});

test('the panel has no create path: no New customer, no customer form and no Cancel', () => {
  const panel = openPicker();
  expect(panel.queryByRole('button', { name: 'New customer' })).toBeNull();
  expect(panel.queryByPlaceholderText('email@example.com')).toBeNull();
  expect(panel.queryByRole('button', { name: 'Cancel' })).toBeNull();
});

test.each(['Escape', 'an outside press'] as const)('the panel drops over the cart, and %s closes it without changing the customer', async how => {
  render(<SaleScreen storeSettings={noTaxSettings} {...saleProps} customers={source} />);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  const panel = within(screen.getByTestId('customer-select-panel'));
  await panel.findByLabelText(annaLabel);
  // A popover: the cart lines are still there under it, not pushed out by an inline list.
  expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
  expect(screen.getByTestId('cart-footer')).not.toBeNull();
  if (how === 'Escape') dismissals.Escape();
  else fireEvent.pointerDown(screen.getByTestId('cart-footer'));
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(screen.getByRole('button', { name: 'Customer: Guest' })).not.toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
});

test('a press inside the panel keeps it open', async () => {
  const panel = openPicker();
  await panel.findByLabelText(annaLabel);
  fireEvent.pointerDown(panel.getByPlaceholderText('Search Customers'));
  expect(screen.getByTestId('customer-select-panel')).not.toBeNull();
});

test('a touch that scrolls outside the panel keeps it open, and a tap outside closes it', async () => {
  const panel = openPicker();
  await panel.findByLabelText(annaLabel);
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  fireEvent.pointerCancel(document.body, { pointerType: 'touch' });
  expect(screen.queryByTestId('customer-select-panel')).not.toBeNull();
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  fireEvent.click(document.body, { detail: 1 });
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test('the customer chip is in the cart head row, before the + menu', () => {
  render(<SaleScreen storeSettings={noTaxSettings} {...saleProps} customers={source} />);
  const head = screen.getByTestId('cart-head');
  const chip = within(head).getByTestId('cart-customer-name');
  expect(within(head).getByText('Customer')).not.toBeNull();
  expect(chip.compareDocumentPosition(within(head).getByTestId('cart-add-menu')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // Nothing customer-shaped is left above the cart head.
  expect(screen.getAllByTestId('cart-customer-name')).toHaveLength(1);
});

test('searches from two trimmed characters and attaches the selected summary', async () => {
  openPicker();
  expect(screen.getAllByPlaceholderText('Search Customers')).toHaveLength(1);
  expect(search).toHaveBeenCalledExactlyOnceWith('');
  typeQuery('g');
  expect(search).toHaveBeenCalledExactlyOnceWith('');
  typeQuery(' g ');
  expect(search).toHaveBeenCalledExactlyOnceWith('');
  typeQuery('gee');
  expect(search).toHaveBeenCalledWith('gee');
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(summary);
  expect(screen.queryByPlaceholderText('Search Customers')).toBeNull();
});

// A popover with a text field stays anchored on a phone: the keyboard would cover a bottom sheet.
test('on a phone the panel stays anchored, and a typed search still attaches the picked customer', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  openPicker();
  expect(classesOf('customer-select-panel')).toContain('w-80');
  expect(classesOf('customer-select-panel')).not.toContain('bottom-0');
  typeQuery('ge');
  fireEvent.click(await screen.findByLabelText(geeLabel));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(summary);
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
});

test('onPick gets the whole store customer and only Guest goes to onChange', async () => {
  const onPick = vi.fn();
  const customer = { ...gee, firstName: 'Gee', lastName: 'Four',
    taxIds: Array.from({ length: 11 }, (_, i) => ({ type: 'eu_vat', value: `DE${i}` })) };
  search.mockResolvedValue([customer]);
  render(<><CustomerPicker source={source} customer={null} onPick={onPick} onChange={onChange} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.click(await screen.findByLabelText(geeLabel));
  expect(onPick.mock.calls[0][0]).toBe(customer);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.click(screen.getByTestId('customer-option-guest'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  expect(onPick).toHaveBeenCalledTimes(1);
});

test.each(['chip', 'select'] as const)('disabling the %s closes the panel and prevents opening it', async face => {
  const tree = (disabled: boolean) => <>
    <CustomerPicker source={source} customer={null} face={face} onChange={onChange} disabled={disabled} /><PortalHost />
  </>;
  const { rerender } = render(tree(true));
  const id = face === 'chip' ? 'cart-customer-name' : 'customer-select-trigger';
  expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
  if (face === 'select') expect(classesOf(id)).toEqual(expect.arrayContaining(['opacity-45', 'web:cursor-not-allowed']));
  fireEvent.click(screen.getByTestId(id));
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  rerender(tree(false));
  fireEvent.click(screen.getByTestId(id));
  await screen.findByLabelText(annaLabel);
  rerender(tree(true));
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  rerender(tree(false));
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test('picking a customer preserves billing and shipping addresses', async () => {
  const billing = { country: 'GB', city: 'London', postcode: 'N1 1AA' };
  const shipping = { country: 'US', state: 'CA', city: 'Los Angeles', postcode: '90001' };
  const customer: Customer = { ...gee, billing, shipping };
  search.mockResolvedValue([customer]);
  openPicker();
  fireEvent.click(await screen.findByLabelText(geeLabel));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...summary, billing, shipping });
});

test('#626: picking a customer passes on their tax ids, and eleven are left out with the customer still picked', async () => {
  const taxIds = Array.from({ length: 11 }, (_, index) => ({ type: 'eu_vat', value: `DE${index}`, country: 'DE' }));
  search.mockResolvedValue([{ ...gee, taxIds: taxIds.slice(1) }]);
  openPicker();
  fireEvent.click(await screen.findByLabelText(geeLabel));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...summary, taxIds: taxIds.slice(1) });
  cleanup();
  onChange.mockReset();
  search.mockResolvedValue([{ ...gee, taxIds }]);
  openPicker();
  fireEvent.click(await screen.findByLabelText(geeLabel));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(summary);
});

test('opening lists the default customers under Guest, and picking one attaches it', async () => {
  openPicker();
  expect(search).toHaveBeenCalledExactlyOnceWith('');
  const option = await screen.findByLabelText(annaLabel);
  expect(within(option).getByText('Anna Bell')).not.toBeNull();
  expect(within(option).getByText('anna@example.invalid')).not.toBeNull();
  const guest = screen.getByTestId('customer-option-guest');
  expect(guest.compareDocumentPosition(option) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(option);
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: '3', name: 'Anna Bell', email: 'anna@example.invalid' });
  expect(screen.queryByPlaceholderText('Search Customers')).toBeNull();
});

test('clearing the field after a typed search shows the default list again', async () => {
  openPicker();
  await screen.findByLabelText(annaLabel);
  typeQuery('gee');
  expect(await screen.findByLabelText(geeLabel)).not.toBeNull();
  expect(screen.queryByLabelText(annaLabel)).toBeNull();
  typeQuery('');
  expect(await screen.findByLabelText(annaLabel)).not.toBeNull();
  expect(screen.queryByLabelText(geeLabel)).toBeNull();
  // The open's default list is reused, not fetched again.
  expect(search.mock.calls).toEqual([[''], ['gee']]);
});

test('a default list that arrives after a typed search never replaces the typed results', async () => {
  let resolveDefault!: (customers: Customer[]) => void;
  search.mockImplementationOnce(() => new Promise(resolve => { resolveDefault = resolve; }));
  openPicker();
  typeQuery('gee');
  expect(await screen.findByLabelText(geeLabel)).not.toBeNull();
  await act(async () => { resolveDefault([anna]); });
  expect(screen.queryByLabelText(annaLabel)).toBeNull();
  expect(screen.getByLabelText(geeLabel)).not.toBeNull();
  expect(screen.queryByText('No customers found')).toBeNull();
});

test('an empty default list says No customers found until the next request', async () => {
  let resolveTyped!: (customers: Customer[]) => void;
  search.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise(resolve => { resolveTyped = resolve; }));
  openPicker();
  expect(await screen.findByText('No customers found')).not.toBeNull();
  typeQuery('gee');
  expect(screen.queryByText('No customers found')).toBeNull();
  await act(async () => { resolveTyped([gee]); });
  expect(screen.getByLabelText(geeLabel)).not.toBeNull();
  expect(screen.queryByText('No customers found')).toBeNull();
});

test.each(Object.keys(dismissals) as (keyof typeof dismissals)[])('closing with %s before the default list arrives leaves nothing behind, and reopening loads afresh', async how => {
  let resolveDefault!: (customers: Customer[]) => void;
  search.mockImplementationOnce(() => new Promise(resolve => { resolveDefault = resolve; }));
  openPicker();
  dismissals[how]();
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  await act(async () => { resolveDefault([gee]); });
  expect(screen.getByRole('button', { name: 'Customer: Guest' })).not.toBeNull();
  expect(screen.queryByPlaceholderText('Search Customers')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  expect(await screen.findByLabelText(annaLabel)).not.toBeNull();
  expect(screen.queryByLabelText(geeLabel)).toBeNull();
  expect(screen.queryByText('No customers found')).toBeNull();
  expect(search.mock.calls).toEqual([[''], ['']]);
});

test('only shows results for the latest query when answers arrive out of order', async () => {
  let resolveFirst!: (customers: Customer[]) => void;
  search.mockResolvedValueOnce([])
    .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce([{ id: '8', name: 'New Customer' }]);
  openPicker();
  typeQuery('gee');
  typeQuery('new');
  expect(await screen.findByLabelText('New Customer')).not.toBeNull();
  await act(async () => { resolveFirst([gee]); });
  expect(screen.queryByLabelText('Gee Four, gee@example.invalid')).toBeNull();
  expect(screen.getByLabelText('New Customer')).not.toBeNull();
  fireEvent.click(screen.getByLabelText('New Customer'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: '8', name: 'New Customer' });
});

test('a short query shows the default list and invalidates a pending search', async () => {
  let resolvePending!: (customers: Customer[]) => void;
  openPicker();
  typeQuery('gee');
  await screen.findByLabelText('Gee Four, gee@example.invalid');
  typeQuery('g');
  expect(await screen.findByLabelText(annaLabel)).not.toBeNull();
  expect(screen.queryByLabelText('Gee Four, gee@example.invalid')).toBeNull();
  search.mockImplementationOnce(() => new Promise(resolve => { resolvePending = resolve; }));
  typeQuery('four');
  typeQuery('');
  await act(async () => { resolvePending([gee]); });
  expect(screen.queryByLabelText('Gee Four, gee@example.invalid')).toBeNull();
  expect(screen.getByLabelText(annaLabel)).not.toBeNull();
  expect(search).toHaveBeenCalledTimes(3);
});

// The create tests (Add new customer) are in cart-add-menu.test.tsx: v2 creates from the cart's + menu.
test('a failed search keeps the attached customer and shows the message in the panel', async () => {
  search.mockResolvedValueOnce([anna]);
  search.mockRejectedValueOnce(new CustomerServiceError('network', 'Offline'));
  const panel = openPicker(gee);
  typeQuery('gee');
  expect(await panel.findByText("Could not reach the store's customers: Offline")).not.toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  dismissals.Escape();
  expect(screen.getByRole('button', { name: 'Customer: Gee Four' })).not.toBeNull();
});

test.each([
  [401, 'Sign in again to search customers'],
  [403, "You don't have permission to search customers. An administrator can grant it in WP Admin > POS > Settings > Access."],
] as const)('a search refused with %i says why without showing the underlying error', async (status, message) => {
  search.mockResolvedValueOnce([anna]).mockRejectedValueOnce(new ConnectorUnauthorizedError('Private error detail', status));
  openPicker(gee);
  typeQuery('gee');
  expect(await screen.findByText(message)).not.toBeNull();
  expect(screen.queryByText(/Private error detail/)).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test('Guest clears the attached customer', () => {
  renderPicker(gee);
  expect(screen.getByRole('button', { name: 'Customer: Gee Four' })).not.toBeNull();
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.click(within(screen.getByTestId('customer-select-panel')).getByTestId('customer-option-guest'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
});

test('a guest order shows the Customer label and a Guest chip', () => {
  renderPicker();
  expect(screen.getByText('Customer')).not.toBeNull();
  const chip = screen.getByTestId('cart-customer-name');
  expect(chip.getAttribute('aria-label')).toBe('Customer: Guest');
  expect(within(chip).queryByText('GU')).toBeNull();
  expect(within(within(chip).getByTestId('cart-customer-initials')).getByTestId('customer-guest-icon')).not.toBeNull();
  expect(within(chip).getByText('Guest')).not.toBeNull();
  expect(screen.queryByRole('button', { name: 'Change customer' })).toBeNull();
});

test('a customer chip shows initials and the name under the customer accessible name', () => {
  renderPicker(gee);
  const chip = screen.getByRole('button', { name: 'Customer: Gee Four' });
  expect(chip.getAttribute('data-testid')).toBe('cart-customer-name');
  expect(within(chip).getByTestId('cart-customer-initials').textContent).toBe('GF');
  expect(within(chip).queryByTestId('customer-guest-icon')).toBeNull();
  expect(within(chip).getByText('Gee Four')).not.toBeNull();
});

// v2 a1c1d3340 / core.json:797: while the search is open the chip reads Select customer with the customer icon.
test.each(Object.keys(dismissals) as (keyof typeof dismissals)[])('while the panel is open the chip reads Select customer with the person glyph, and closing with %s shows the name again', how => {
  openPicker(gee);
  const chip = screen.getByTestId('cart-customer-name');
  expect(screen.getByTestId('cart-customer-select-label').textContent).toBe('Select customer');
  expect(chip.getAttribute('aria-label')).toBe('Select customer');
  expect(within(chip).getByTestId('customer-guest-icon')).not.toBeNull();
  expect(within(chip).queryByText('Gee Four')).toBeNull();
  dismissals[how]();
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(screen.getByTestId('cart-customer-select-label').textContent).toBe('Gee Four');
  expect(chip.getAttribute('aria-label')).toBe('Customer: Gee Four');
  expect(within(chip).getByTestId('cart-customer-initials').textContent).toBe('GF');
  expect(within(chip).queryByTestId('customer-guest-icon')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test('the Guest option clears the customer and closes the panel', () => {
  const panel = openPicker(gee);
  expect(panel.getByPlaceholderText('Search Customers')).not.toBeNull();
  fireEvent.click(panel.getByTestId('customer-option-guest'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
});

test('a guest order still lists Guest first above Search Customers', () => {
  const panel = openPicker();
  const guest = panel.getByTestId('customer-option-guest');
  expect(guest.getAttribute('role')).toBe('button');
  expect(within(guest).queryByText('GU')).toBeNull();
  expect(within(guest).getByTestId('customer-guest-icon')).not.toBeNull();
  expect(within(guest).getByText('Guest')).not.toBeNull();
  const searchField = panel.getByPlaceholderText('Search Customers');
  expect(guest.compareDocumentPosition(searchField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test.each([undefined, null])('no customer controls without a source (%s)', customers => {
  render(<SaleScreen storeSettings={noTaxSettings} {...saleProps} customers={customers} />);
  expect(screen.queryByTestId('cart-customer-name')).toBeNull();
  expect(screen.queryByText('Guest')).toBeNull();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

test('sends the picked customer with a cash sale, then sends a guest after New sale', async () => {
  const data = new Map<string, string>([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const fakeTransport = { send };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} {...saleProps} customers={source} />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  expect(screen.getByText('Guest')).not.toBeNull();
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  typeQuery('gee');
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  expect(screen.getByRole('button', { name: 'Customer: Gee Four' })).not.toBeNull();
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const first = send.mock.calls.flatMap(([batch]) => batch);
  expect(first).toHaveLength(1);
  expect(first[0].type).toBe('order.create');
  expect(first[0].version).toBe(3);
  expect(first[0].payload.customer).toEqual({ customerId: '7', email: 'gee@example.invalid' });
  await waitFor(() => expect(screen.queryByTestId('sync-status')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  expect(screen.getByText('Guest')).not.toBeNull();
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const envelopes = send.mock.calls.flatMap(([batch]) => batch);
  expect(envelopes).toHaveLength(2);
  expect(envelopes[1].type).toBe('order.create');
  expect(envelopes[1].version).toBe(3);
  expect(envelopes[1].payload.customer).toBeNull();
  await waitFor(() => expect(screen.queryByTestId('sync-status')).toBeNull());
}, 20_000);
