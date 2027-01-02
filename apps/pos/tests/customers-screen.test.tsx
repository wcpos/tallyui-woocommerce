import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorUnauthorizedError, CustomerServiceError, type Customer, type CustomerPage } from '@tallyui/core';
import { PortalHost } from '@tallyui/primitives';
import { CustomersScreen } from '../components/customers-screen';
import { CatalogueView } from '../components/catalogue-view';
import { Toaster } from '../components/toaster';
import { areaColumnsKey } from '../lib/area-columns';
import { dismissToast } from '../lib/toast/toast';
import { CREATE_CUSTOMERS_DENIED, EDIT_CUSTOMERS_DENIED } from '../lib/auth/capabilities';
import type { CustomerSource } from '../lib/customers/customer-source';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { CARD_CLASSES, classesOf, propsOf, textPropsOf } from './classes-of';
import { memoryStorage } from './memory-storage';
import { COARSE, FINE, stubMatchMedia } from './match-media';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});

afterEach(() => {
  vi.useRealTimers();
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const gee: Customer = {
  id: '7', name: 'Gee Four', firstName: 'Gee', lastName: 'Four', email: 'gee@example.invalid', phone: '123', company: 'Four Co',
  billing: { firstName: 'Gee', lastName: 'Four', company: 'Four Co' },
};
const ada: Customer = {
  id: '9', name: 'Ada Lovelace', firstName: 'Ada', lastName: 'Lovelace',
  billing: { firstName: 'Ada', lastName: 'Lovelace' },
};
const bea: Customer = {
  id: '11', name: 'Bea Smith', firstName: 'Bea', lastName: 'Smith', email: 'bea@example.com', phone: '0400', company: 'Bea Co',
  billing: { firstName: 'Bea', lastName: 'Smith', company: 'Bea Co', phone: '0400', email: 'bea@example.com',
    address1: '1 High St', city: 'Sydney', state: 'NSW', postcode: '2000', country: 'AU' },
};

// @tallyui/primitives 6.19.0: a hover opens the tooltip after v2's 700 ms delayDuration.
function hover(el: HTMLElement) {
  fireEvent.pointerEnter(el);
  act(() => { vi.advanceTimersByTime(700); });
}

function renderScreen(search = vi.fn<CustomerSource['search']>().mockResolvedValue([]), onBack = vi.fn(),
  { create = vi.fn<CustomerSource['create']>(), createBlockedReason, get, update, canEditCustomers, editBlockedReason, defaultCountry }: {
    create?: Mock<CustomerSource['create']>; createBlockedReason?: string;
    get?: CustomerSource['get']; update?: CustomerSource['update']; canEditCustomers?: boolean; editBlockedReason?: string; defaultCountry?: string;
  } = {}) {
  render(<><CustomersScreen source={{ search, create, get, update }} onBack={onBack} createBlockedReason={createBlockedReason}
    canEditCustomers={canEditCustomers} editBlockedReason={editBlockedReason} defaultCountry={defaultCountry} /><PortalHost /><Toaster /></>);
  return { search, onBack, create };
}

// The default list, search(''), delivers the rows on open; no typing needed.
async function findRows(search = vi.fn<CustomerSource['search']>().mockResolvedValue([gee, ada]), options = {}) {
  const rendered = renderScreen(search, vi.fn(), options);
  await screen.findByTestId('customers-body');
  return rendered;
}

const searchBox = () => screen.getByPlaceholderText('Search Customers');
// v2's EmptyState kind and glyph (empty-state/index.tsx:23-27): `empty` → info, `no-results` → search.
const emptyKind = () => [screen.getByTestId('no-data-message').getAttribute('data-kind'), screen.getByTestId('no-data-message-glyph').getAttribute('data-glyph')];

test('Billing Address shows the full Australian address in country order', async () => {
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([bea]));
  const billing = within(screen.getByTestId('customers-row-11')).getAllByRole('cell')[4];
  expect(Array.from(billing.children, line => line.textContent))
    .toEqual(['Bea Co', 'Bea Smith', '1 High St', 'Sydney NSW 2000', 'AU']);
});

test('Billing Address stays empty when only the account has a name and company', async () => {
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([
    { id: '7', name: 'Gee Four', firstName: 'Gee', lastName: 'Four', company: 'Four Co' },
  ]));
  expect(within(screen.getByTestId('customers-row-7')).getAllByRole('cell')[4].textContent).toBe('');
});

test('equal billing name and company draw both lines without a duplicate key error', async () => {
  const errors = vi.spyOn(console, 'error');
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([
    { ...gee, company: 'Gee Four', billing: { ...gee.billing, company: 'Gee Four' } },
  ]));
  const billing = within(screen.getByTestId('customers-row-7')).getAllByRole('cell')[4];
  expect(Array.from(billing.children, line => line.textContent)).toEqual(['Gee Four', 'Gee Four']);
  expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/i);
});

test('saved Shipping Address follows Billing Address without a sort control and shows the shipping lines', async () => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([{ id: 'shipping', visible: true }]));
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([
    { ...bea, shipping: { firstName: 'Ada', lastName: 'Lovelace', address1: '2 Low St', city: 'Melbourne',
      state: 'VIC', postcode: '3000', country: 'AU' } },
  ]));
  expect(screen.getAllByRole('columnheader').map(node => node.textContent).filter(Boolean))
    .toEqual(['First Name', 'Last Name', 'Email', 'Billing Address', 'Shipping Address', 'Date Created']);
  expect(screen.queryByTestId('data-table-header-shipping')).toBeNull();
  const shipping = within(screen.getByTestId('customers-row-11')).getAllByRole('cell')[5];
  expect(Array.from(shipping.children, line => line.textContent)).toEqual(['Ada Lovelace', '2 Low St', 'Melbourne VIC 3000', 'AU']);
});

test('Date Created follows Billing Address and reads Today, a short date or empty text', async () => {
  // Midday of the real day: a customer created now still reads Today when the run crosses midnight.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([
    { ...gee, createdAt: new Date().toISOString() },
    { ...ada, createdAt: '2023-08-21T12:00:00Z' },
    { id: '11', name: 'Cy Brown', firstName: 'Cy', lastName: 'Brown' },
  ]));
  expect(screen.getAllByRole('columnheader').map(node => node.textContent).filter(Boolean))
    .toEqual(['First Name', 'Last Name', 'Email', 'Billing Address', 'Date Created']);
  expect(within(screen.getByTestId('customers-row-7')).getByText('Today')).not.toBeNull();
  expect(within(screen.getByTestId('customers-row-9')).getByText('Mon 21 Aug')).not.toBeNull();
  expect(within(screen.getByTestId('customers-row-11')).getAllByRole('cell')[5].textContent).toBe('');
  for (const row of screen.getAllByTestId(/^customers-row-/)) {
    expect(row.textContent).not.toContain('2023-08-21T12:00:00Z');
  }
});

test('saved column prefs from before Date Created still show it, on by default', async () => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([
    { id: 'avatar_url', visible: true }, { id: 'id', visible: false },
    { id: 'first_name', visible: true }, { id: 'last_name', visible: true },
    { id: 'email', visible: false }, { id: 'billing', visible: true },
  ]));
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([{ ...gee, createdAt: '2023-08-21T12:00:00Z' }]));
  expect(screen.getAllByRole('columnheader').map(node => node.textContent).filter(Boolean))
    .toEqual(['First Name', 'Last Name', 'Billing Address', 'Date Created']);
  expect(within(screen.getByTestId('customers-row-7')).getByText('Mon 21 Aug')).not.toBeNull();
});

const heads = () => screen.getAllByRole('columnheader').map(node => node.textContent).filter(Boolean);
const loginGee: Customer = { ...gee, role: 'shop_manager', username: 'geefour', modifiedAt: '2023-08-21T12:00:00Z' };

test('Role, Username and Date Modified are off by default', async () => {
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([loginGee]));
  expect(heads()).toEqual(['First Name', 'Last Name', 'Email', 'Billing Address', 'Date Created']);
  const row = screen.getByTestId('customers-row-7').textContent;
  for (const value of ['shop_manager', 'geefour', 'Mon 21 Aug']) expect(row).not.toContain(value);
});

test("switched on, Role, Username and Date Modified stand in v2's places, empty when the store sends none", async () => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify(['role', 'username', 'date_modified_gmt'].map(id => ({ id, visible: true }))));
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([loginGee, ada]));
  expect(heads()).toEqual(['First Name', 'Last Name', 'Email', 'Role', 'Username', 'Billing Address', 'Date Created', 'Date Modified']);
  const cells = (id: string) => within(screen.getByTestId(`customers-row-${id}`)).getAllByRole('cell').map(node => node.textContent);
  // The avatar is cell 0.
  expect([4, 5, 8].map(i => cells('7')[i])).toEqual(['shop_manager', 'geefour', 'Mon 21 Aug']);
  expect([4, 5, 8].map(i => cells('9')[i])).toEqual(['', '', '']);
});

test('on open it lists the store\'s default customers', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValue([gee, ada]));
  expect(screen.getByRole('heading', { name: 'Customers' })).not.toBeNull();
  expect(await screen.findByTestId('customers-row-7')).not.toBeNull();
  expect(screen.getByTestId('customers-row-9')).not.toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2');
  expect(screen.queryByTestId('no-data-message')).toBeNull();
  expect(search.mock.calls).toEqual([['']]);
});

test('Search Customers asks the store after a pause with the trimmed text', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>(async q => q ? [gee, ada] : []));
  const box = searchBox();
  fireEvent.change(box, { target: { value: ' g' } });
  fireEvent.change(box, { target: { value: ' ge' } });
  fireEvent.change(box, { target: { value: ' gee ' } });
  const row = await screen.findByTestId('customers-row-7');
  expect(search.mock.calls).toEqual([[''], ['gee']]);
  for (const heading of ['First Name', 'Last Name', 'Email', 'Billing Address']) expect(screen.getByText(heading)).not.toBeNull();
  expect(screen.queryByText('Phone')).toBeNull();
  for (const value of ['GF', 'Gee', 'Four', 'Gee Four', 'Four Co']) expect(within(row).getByText(value)).not.toBeNull();
  expect(within(row).queryByText('123')).toBeNull();
  expect(screen.getByTestId('customer-email-gee@example.invalid').textContent).toBe('gee@example.invalid');
  const row9 = screen.getByTestId('customers-row-9');
  expect(within(row9).getByText('Ada Lovelace')).not.toBeNull();
  expect(within(row9).queryByTestId(/^customer-email-/)).toBeNull();
});

test('one character keeps the default list and does not search with it', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValue([gee, ada]));
  await screen.findByTestId('customers-row-7');
  fireEvent.change(searchBox(), { target: { value: 'g' } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
  expect(search.mock.calls).toEqual([['']]);
  expect(screen.getByTestId('customers-row-7')).not.toBeNull();
  expect(screen.getByTestId('customers-row-9')).not.toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2');
});

test('two characters search and replace the rows; clearing the box goes back to the default list', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>(async q => q ? [ada] : [gee]));
  await screen.findByTestId('customers-row-7');
  fireEvent.change(searchBox(), { target: { value: 'ad' } });
  await screen.findByTestId('customers-row-9');
  expect(screen.queryByTestId('customers-row-7')).toBeNull();
  expect(search.mock.calls).toEqual([[''], ['ad']]);
  fireEvent.change(searchBox(), { target: { value: '' } });
  await screen.findByTestId('customers-row-7');
  expect(screen.queryByTestId('customers-row-9')).toBeNull();
  expect(search.mock.calls).toEqual([[''], ['ad'], ['']]);
});

test("an empty default list says No customers yet with v2's description and no Clear search", async () => {
  renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValue([]));
  await vi.waitFor(() => expect(screen.getByTestId('no-data-message-title').textContent).toBe('No customers yet'));
  expect(emptyKind()).toEqual(['empty', 'info']);
  expect(screen.queryByTestId('no-data-message-action')).toBeNull();
  expect(screen.getByTestId('no-data-message-description').textContent).toBe('Customers you add, and anyone who buys from you, will appear here.');
  expect(screen.queryByTestId('data-table-count')).toBeNull();
});

test('a failed default load says so and Try again loads it again', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>()
    .mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce([gee]));
  expect((await screen.findByTestId('customers-error')).textContent).toBe("Could not reach the store's customers: Offline");
  fireEvent.click(screen.getByTestId('customers-retry'));
  await screen.findByTestId('customers-row-7');
  expect(screen.queryByTestId('customers-error')).toBeNull();
  expect(search.mock.calls).toEqual([[''], ['']]);
});

test('a slow default list landing after a search does not replace the search results', async () => {
  let resolveDefault!: (found: Customer[]) => void;
  const { search } = renderScreen(vi.fn<CustomerSource['search']>()
    .mockReturnValueOnce(new Promise<Customer[]>(r => { resolveDefault = r; }))
    .mockResolvedValueOnce([ada]));
  fireEvent.change(searchBox(), { target: { value: 'ada' } });
  await screen.findByTestId('customers-row-9');
  await act(async () => { resolveDefault([gee]); });
  expect(screen.queryByTestId('customers-row-7')).toBeNull();
  expect(screen.getByTestId('customers-row-9')).not.toBeNull();
  expect(search.mock.calls).toEqual([[''], ['ada']]);
});

test('a slow default list failing after a search does not replace the search results', async () => {
  let rejectDefault!: (cause: Error) => void;
  const { search } = renderScreen(vi.fn<CustomerSource['search']>()
    .mockReturnValueOnce(new Promise<Customer[]>((_, reject) => { rejectDefault = reject; }))
    .mockResolvedValueOnce([ada]));
  fireEvent.change(searchBox(), { target: { value: 'ada' } });
  await screen.findByTestId('customers-row-9');
  await act(async () => { rejectDefault(new Error('Offline')); });
  expect(screen.queryByTestId('customers-error')).toBeNull();
  expect(screen.getByTestId('customers-row-9')).not.toBeNull();
  expect(search.mock.calls).toEqual([[''], ['ada']]);
});

test('closing Add Customer loads the list again', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>()
    .mockResolvedValueOnce([ada]).mockResolvedValueOnce([ada, gee]));
  await screen.findByTestId('customers-row-9');
  expect(screen.queryByTestId('customers-row-7')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add new customer' }));
  fireEvent.click(screen.getByTestId('customer-form-close'));
  await screen.findByTestId('customers-row-7');
  expect(search.mock.calls).toEqual([[''], ['']]);
});

test('a narrow window lists name and email rows', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  const row = await screen.findByTestId('customers-row-7');
  expect(within(row).getByText('Gee Four')).not.toBeNull();
  expect(within(row).getByTestId('customer-email-gee@example.invalid')).not.toBeNull();
  expect(within(row).getByText('GF')).not.toBeNull();
  expect(within(row).queryByRole('button', { name: 'Open customer' })).toBeNull();
  // v2 customers/row.tsx:50: the row ends in the chevron.
  expect(row.lastElementChild).toBe(within(row).getByTestId('customers-row-chevron-7'));
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 1');
  expect(screen.queryByText('123')).toBeNull();
  expect(screen.queryByText('Four Co')).toBeNull();
  expect(screen.queryByText('Phone')).toBeNull();
});

// v2 customers/row.tsx:48.
test.each<[string, Customer['billing'], string | null]>([
  ['city and country', { city: 'Lisbon', country: 'PT' }, 'Lisbon, PT'],
  ['only a city', { city: 'Lisbon' }, 'Lisbon'],
  ['only a country', { country: 'PT' }, 'PT'],
  ['a city of spaces', { city: ' ', country: 'PT' }, 'PT'],
  ['no billing', undefined, null],
  ['empty parts', { city: '', country: '' }, null],
  ['spaces only', { city: ' ', country: '  ' }, null],
])('a narrow row with %s ends in its place, then the chevron', async (_, billing, place) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([{ ...gee, billing }]));
  const chevron = screen.getByTestId('customers-row-chevron-7');
  expect(screen.getByTestId('customers-row-7').lastElementChild).toBe(chevron);
  const text = screen.queryByTestId('customers-row-place-7');
  expect(text?.textContent ?? null).toBe(place);
  if (place) expect(chevron.previousElementSibling).toBe(text);
});

test('a mouse at 1280 keeps the table, with no place', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  stubMatchMedia({ ...FINE });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([bea]));
  expect(screen.getByTestId('customers-row-11')).not.toBeNull();
  expect(screen.queryByTestId(/^customers-row-place-/)).toBeNull();
});

// v2 list-row/index.tsx:31,54-65 and customers/row.tsx:54-68: min-h-14 px-3 py-2, the name on one line in regular
// weight, the email in variant="key" (text-sm text-muted-foreground).
test("a phone row is v2's list-row size: a one-line regular-weight name and a text-sm email", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 800, scale: 1, fontScale: 1 });
  renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]));
  const row = await screen.findByTestId('customers-row-7');
  for (const cls of ['min-h-14', 'px-3', 'py-2']) expect(classesOf('customers-row-7')).toContain(cls);
  expect(classesOf('customers-row-7')).not.toContain('px-4');
  const name = textPropsOf(within(row).getByText('Gee Four'));
  expect(name.classes).toContain('text-foreground');
  expect(name.classes).not.toContain('font-medium');
  expect(name.numberOfLines).toBe(1);
  expect(classesOf('customer-email-gee@example.invalid')).toEqual(expect.arrayContaining(['text-sm', 'text-muted-foreground']));
});

// v2 data-table/skeleton.tsx:31-120: the table frame stands while the store answers.
async function renderPending() {
  let resolve!: (found: Customer[]) => void;
  const { search } = renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValueOnce([])
    .mockReturnValueOnce(new Promise<Customer[]>(r => { resolve = r; })));
  fireEvent.change(searchBox(), { target: { value: 'gee' } });
  // The search itself is pending, not the default list before it.
  await vi.waitFor(() => expect(search.mock.calls).toEqual([[''], ['gee']]));
  return { resolve };
}

test('while a wide search loads the header stays over placeholder rows, one bar per visible column and the open cell', async () => {
  await renderPending();
  const row = await screen.findByTestId('customers-skeleton-row-0');
  expect(screen.getAllByRole('columnheader').map(node => node.textContent).filter(Boolean))
    .toEqual(['First Name', 'Last Name', 'Email', 'Billing Address', 'Date Created']);
  expect(screen.getByTestId('customers-skeleton').getAttribute('aria-label')).toBe('Searching…');
  // Image, First Name, Last Name, Email, Billing Address, Date Created, then the open cell.
  expect(within(row).getAllByTestId('customers-skeleton-bar')).toHaveLength(7);
  expect(screen.getAllByTestId(/^customers-skeleton-row-/)).toHaveLength(12);
  expect(screen.queryByTestId('customers-body')).toBeNull();
  expect(screen.queryByText('Searching…')).toBeNull();
});

test('a narrow search loads phone placeholder rows with no table header', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  await renderPending();
  expect(await screen.findByTestId('customers-skeleton-row-0')).not.toBeNull();
  for (const cls of ['min-h-14', 'px-3', 'py-2']) expect(classesOf('customers-skeleton-row-0')).toContain(cls);
  expect(screen.queryAllByRole('columnheader')).toEqual([]);
});

test('when the results arrive the skeleton gives way to the rows', async () => {
  const { resolve } = await renderPending();
  await screen.findByTestId('customers-skeleton-row-0');
  await act(async () => { resolve([gee]); });
  expect(screen.getByTestId('customers-row-7')).not.toBeNull();
  expect(screen.queryByTestId('customers-skeleton')).toBeNull();
  expect(screen.queryAllByTestId(/^customers-skeleton-row-/)).toEqual([]);
});

test('a slower earlier search does not replace a later one', async () => {
  let resolveFirst!: (found: Customer[]) => void;
  const { search } = renderScreen(vi.fn<CustomerSource['search']>()
    .mockResolvedValueOnce([])
    .mockReturnValueOnce(new Promise<Customer[]>(r => { resolveFirst = r; }))
    .mockResolvedValueOnce([ada]));
  const box = searchBox();
  fireEvent.change(box, { target: { value: 'gee' } });
  await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  fireEvent.change(box, { target: { value: 'ada' } });
  await screen.findByTestId('customers-row-9');
  await act(async () => { resolveFirst([gee]); });
  expect(screen.queryByTestId('customers-row-7')).toBeNull();
  expect(screen.getByTestId('customers-row-9')).not.toBeNull();
});

test('with nothing matching it says so and Clear search empties the box', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValue([]));
  const box = searchBox();
  fireEvent.change(box, { target: { value: 'zzz' } });
  await vi.waitFor(() => expect(screen.getByTestId('no-data-message-title').textContent).toBe('No customers match your search'));
  expect(emptyKind()).toEqual(['no-results', 'search']);
  expect(screen.queryByTestId('no-data-message-description')).toBeNull();
  const clear = screen.getByTestId('no-data-message-action');
  expect(clear.textContent).toBe('Clear search');
  fireEvent.click(clear);
  expect((box as HTMLInputElement).value).toBe('');
  await vi.waitFor(() => expect(screen.getByTestId('no-data-message-title').textContent).toBe('No customers yet'));
  expect(emptyKind()).toEqual(['empty', 'info']);
  expect(search.mock.calls).toEqual([[''], ['zzz'], ['']]);
});

test.each([
  [new ConnectorUnauthorizedError('Unauthorized', 401), 'Sign in again to search customers'],
  [new ConnectorUnauthorizedError('Forbidden', 403), "You don't have permission to search customers. An administrator can grant it in WP Admin > POS > Settings > Access."],
  [new CustomerServiceError('invalid', 'Bad search'), 'The store refused: Bad search'],
  [new CustomerServiceError('network', 'Offline'), "Could not reach the store's customers: Offline"],
])('a failed search says %s', async (cause, expected) => {
  renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValueOnce([]).mockRejectedValueOnce(cause));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  expect((await screen.findByTestId('customers-error')).textContent).toBe(expected);
  expect(screen.queryByTestId(/^customers-row-/)).toBeNull();
});

test('Try again searches again', async () => {
  const { search } = renderScreen(vi.fn<CustomerSource['search']>()
    .mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce([gee]));
  fireEvent.change(searchBox(), { target: { value: 'gee' } });
  await screen.findByTestId('customers-error', {}, { timeout: 5000 });
  // React keeps the Clear search Pressable as Try again, and RNW sets its new onPress in a passive effect: under CI
  // load the error can show before that runs, and the click clears the box. The empty act waits a task, after it.
  await act(async () => {});
  fireEvent.click(screen.getByTestId('customers-retry'));
  await screen.findByTestId('customers-row-7', {}, { timeout: 5000 });
  expect(screen.queryByTestId('customers-error')).toBeNull();
  expect(search.mock.calls).toEqual([[''], ['gee'], ['gee']]);
}, 20_000);

test('without a store it says so', () => {
  render(<CustomersScreen source={null} onBack={() => {}} createBlockedReason={undefined} />);
  expect(screen.getByTestId('customers-unavailable').textContent).toBe('Customers show once the store is connected.');
  expect(screen.queryByPlaceholderText('Search Customers')).toBeNull();
  expect(screen.queryByTestId('customers-add-button')).toBeNull();
});

test('the phone bar draws Menu, not Back', () => {
  renderScreen();
  expect(screen.getByTestId('customers-menu').getAttribute('aria-label')).toBe('Menu');
  expect(screen.queryByTestId('customers-back')).toBeNull();
});

test('rows sort by Last Name and a header press flips or moves the sort', async () => {
  const cy: Customer = { id: '11', name: 'Cy Brown', firstName: 'Cy', lastName: 'Brown', email: 'cy@example.invalid' };
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([ada, gee, cy]));
  const ids = () => screen.getAllByTestId(/^customers-row-/).map(r => r.getAttribute('data-testid'));
  expect(ids()).toEqual(['customers-row-11', 'customers-row-7', 'customers-row-9']);
  expect(screen.getByTestId('data-table-sort-last_name-asc')).not.toBeNull();
  fireEvent.click(screen.getByTestId('data-table-header-last_name'));
  expect(ids()).toEqual(['customers-row-9', 'customers-row-7', 'customers-row-11']);
  expect(screen.getByTestId('data-table-sort-last_name-desc')).not.toBeNull();
  fireEvent.click(screen.getByTestId('data-table-header-first_name'));
  expect(ids()).toEqual(['customers-row-9', 'customers-row-11', 'customers-row-7']);
  expect(screen.getByTestId('data-table-sort-first_name-asc')).not.toBeNull();
  expect(screen.queryByTestId('data-table-sort-last_name-desc')).toBeNull();
  expect(screen.queryByTestId('data-table-header-billing')).toBeNull();
});

test('the chosen sort is kept for the next time Customers opens', async () => {
  const cy: Customer = { id: '11', name: 'Cy Brown', firstName: 'Cy', lastName: 'Brown', email: 'cy@example.invalid' };
  const search = vi.fn<CustomerSource['search']>().mockResolvedValue([ada, gee, cy]);
  const ids = () => screen.getAllByTestId(/^customers-row-/).map(r => r.getAttribute('data-testid'));
  await findRows(search);
  fireEvent.click(screen.getByTestId('data-table-header-first_name'));
  fireEvent.click(screen.getByTestId('data-table-header-first_name'));
  cleanup();
  await findRows(search);
  expect(ids()).toEqual(['customers-row-7', 'customers-row-11', 'customers-row-9']);
  expect(screen.getByTestId('data-table-sort-first_name-desc')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem('tallywoo.customers_sort.v1')!)).toEqual({ field: 'first_name', direction: 'desc' });
});

test('a stored sort on a column that does not sort opens on Last Name', async () => {
  localStorage.setItem('tallywoo.customers_sort.v1', JSON.stringify({ field: 'billing', direction: 'desc' }));
  const cy: Customer = { id: '11', name: 'Cy Brown', firstName: 'Cy', lastName: 'Brown', email: 'cy@example.invalid' };
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([ada, gee, cy]));
  expect(screen.getAllByTestId(/^customers-row-/).map(r => r.getAttribute('data-testid')))
    .toEqual(['customers-row-11', 'customers-row-7', 'customers-row-9']);
  expect(screen.getByTestId('data-table-sort-last_name-asc')).not.toBeNull();
});

// v2 initial-settings.json customers.columns: id and date_created_gmt carry no disableSort.
test('the ID and Date Created heads sort the rows and show the sorted chevron', async () => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([
    { id: 'avatar_url', visible: true }, { id: 'id', visible: true }, { id: 'first_name', visible: true },
    { id: 'last_name', visible: true }, { id: 'email', visible: true }, { id: 'billing', visible: true },
    { id: 'date_created_gmt', visible: true },
  ]));
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([
    { ...gee, id: '10', createdAt: '2023-08-21T12:00:00Z' },
    { ...ada, id: '9', createdAt: '2026-10-06T03:10:29Z' },
    { id: '100', name: 'Cy Brown', firstName: 'Cy', lastName: 'Brown', createdAt: '2025-01-02T00:00:00Z' },
  ]));
  const ids = () => screen.getAllByTestId(/^customers-row-/).map(r => r.getAttribute('data-testid')!.slice('customers-row-'.length));
  fireEvent.click(screen.getByTestId('data-table-header-id'));
  expect(ids()).toEqual(['9', '10', '100']);
  expect(screen.getByTestId('data-table-sort-id-asc').contains(screen.getByTestId('customers-sort-chevron'))).toBe(true);
  fireEvent.click(screen.getByTestId('data-table-header-date_created_gmt'));
  expect(ids()).toEqual(['10', '100', '9']);
  expect(screen.getByTestId('data-table-sort-date_created_gmt-asc').contains(screen.getByTestId('customers-sort-chevron'))).toBe(true);
  expect(screen.queryByTestId('data-table-sort-id-asc')).toBeNull();
  fireEvent.click(screen.getByTestId('data-table-header-date_created_gmt'));
  expect(ids()).toEqual(['9', '100', '10']);
  expect(screen.getByTestId('data-table-sort-date_created_gmt-desc')).not.toBeNull();
});

// The classes of the components that drew one DOM node: up its fibers to the next host element.
function hostClasses(node: Element): string[] {
  type Fiber = { memoizedProps?: { className?: unknown }; return?: Fiber; stateNode?: unknown };
  let fiber = (node as unknown as Record<string, unknown>)[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as Fiber | undefined;
  const found: string[] = [];
  for (; fiber && (fiber.stateNode === node || !(fiber.stateNode instanceof Element)); fiber = fiber.return) {
    if (typeof fiber.memoizedProps?.className === 'string') found.push(...fiber.memoizedProps.className.split(/\s+/));
  }
  return found;
}

// v2 components/src/table/index.tsx:107-135: cells `justify-center px-3 py-1.5`; heads at ResizeHead's 44 px min-h-row.
test('the wide table draws v2\'s density: centred cells at py-1.5 and 44 px heads', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  await findRows();
  const cells = within(screen.getByTestId('customers-row-7')).getAllByRole('cell');
  expect(cells.length).toBeGreaterThan(1);
  for (const cell of cells) expect(hostClasses(cell)).toEqual(expect.arrayContaining(['justify-center', 'px-3', 'py-1.5']));
  const heads = screen.getAllByRole('columnheader');
  expect(heads.length).toBeGreaterThan(1);
  for (const head of heads) expect(hostClasses(head)).toEqual(expect.arrayContaining(['min-h-11', 'justify-center', 'px-3']));
});

// v2 data-table/header.tsx:40,73: every head label is numberOfLines={1}, which RN-web draws as one nowrap, ellipsised line.
test('each head label is one line, as v2\'s numberOfLines={1}', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  await findRows();
  for (const label of ['First Name', 'Last Name', 'Email', 'Billing Address', 'Date Created']) {
    const style = getComputedStyle(within(screen.getByRole('columnheader', { name: label })).getByText(label));
    expect([label, style.whiteSpace, style.textOverflow]).toEqual([label, 'nowrap', 'ellipsis']);
  }
});

// v2 sort-icon/index.tsx: the sorted column's chevron is text-foreground.
test('the sorted head\'s chevron is text-foreground', async () => {
  await findRows();
  expect(screen.getByTestId('data-table-sort-last_name-asc').contains(screen.getByTestId('customers-sort-chevron'))).toBe(true);
  expect(classesOf('customers-sort-chevron')).toContain('text-foreground');
  fireEvent.click(screen.getByTestId('data-table-header-last_name'));
  expect(classesOf('customers-sort-chevron')).toContain('text-foreground');
});

test('the sortable heads tell their sort after each press; the avatar and billing heads have no aria-sort', async () => {
  await findRows();
  const sorts = () => screen.getAllByRole('columnheader').map(head => head.getAttribute('aria-sort'));
  // Avatar, First Name, Last Name, Email, Billing Address, Date Created, and the head over the open button.
  expect(sorts()).toEqual([null, 'none', 'ascending', 'none', null, 'none', null]);
  fireEvent.click(screen.getByTestId('data-table-header-last_name'));
  expect(sorts()).toEqual([null, 'none', 'descending', 'none', null, 'none', null]);
  fireEvent.click(screen.getByTestId('data-table-header-first_name'));
  expect(sorts()).toEqual([null, 'ascending', 'none', 'none', null, 'none', null]);
});

// v2 header.tsx:62-78 (`showIcon = hovered || isSorted`) and sort-icon: a hovered unsorted head shows a muted up chevron.
test('hovering an unsorted sortable head shows a muted up chevron', async () => {
  await findRows();
  const head = screen.getByTestId('data-table-header-first_name');
  expect(screen.queryByTestId('data-table-sort-first_name-hover')).toBeNull();
  fireEvent.pointerEnter(head, { pointerType: 'mouse' });
  expect(head.contains(screen.getByTestId('data-table-sort-first_name-hover'))).toBe(true);
  expect(classesOf('data-table-sort-first_name-hover')).toContain('text-muted-foreground');
  fireEvent.pointerLeave(head, { pointerType: 'mouse' });
  expect(screen.queryByTestId('data-table-sort-first_name-hover')).toBeNull();
});

test('found customers show how many are shown', async () => {
  await findRows();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2');
});

test('each row has a disabled Open customer button without permission or source update', async () => {
  stubMatchMedia({ ...FINE });
  await findRows(undefined, { update: vi.fn() });
  const open = within(screen.getByTestId('customers-row-7')).getByRole('button', { name: 'Open customer' });
  expect(open.getAttribute('aria-disabled')).toBe('true');
  cleanup();
  await findRows(undefined, { canEditCustomers: true });
  expect(within(screen.getByTestId('customers-row-7')).getByTestId('customer-open-button').getAttribute('aria-disabled')).toBe('true');
});

test('an allowed wide-table edit saves only the changed phone and closes with a success toast', async () => {
  stubMatchMedia({ ...FINE });
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...gee, phone: '456' });
  await findRows(undefined, { update, canEditCustomers: true });
  const open = within(screen.getByTestId('customers-row-7')).getByTestId('customer-open-button');
  expect(open.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(open);
  const dialog = screen.getByTestId('edit-customer-dialog');
  expect(dialog.textContent).toContain(`Edit ${gee.name}`);
  expect((within(dialog).getByPlaceholderText('First name') as HTMLInputElement).value).toBe(gee.firstName);
  fireEvent.change(within(dialog).getByPlaceholderText('Phone number'), { target: { value: '456' } });
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith('7', { phone: '456' }));
  expect(within(await screen.findByTestId('success-toast')).getByText(`${gee.name} saved`)).not.toBeNull();
  await waitFor(() => expect(screen.queryByTestId('edit-customer-dialog')).toBeNull());
});

test('removing billing clears only its address lines', async () => {
  stubMatchMedia({ ...FINE });
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(bea);
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([bea]), { update, canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  fireEvent.click(screen.getByTestId('customer-editor-form-addresses-billing-remove'));
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith('11', {
    billing: { firstName: 'Bea', lastName: 'Smith', company: 'Bea Co', phone: '0400', email: 'bea@example.com' },
    shipping: { firstName: 'Bea', lastName: 'Smith', company: 'Bea Co', phone: '0400' },
  }));
});

test('removing billing and renaming keeps phone and company', async () => {
  stubMatchMedia({ ...FINE });
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(bea);
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([bea]), { update, canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  fireEvent.click(screen.getByTestId('customer-editor-form-addresses-billing-remove'));
  const dialog = await screen.findByTestId('edit-customer-dialog');
  fireEvent.change(within(dialog).getByPlaceholderText('First name'), { target: { value: 'Bee' } });
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith('11', {
    firstName: 'Bee',
    billing: { firstName: 'Bee', lastName: 'Smith', company: 'Bea Co', phone: '0400', email: 'bea@example.com' },
    shipping: { firstName: 'Bee', lastName: 'Smith', company: 'Bea Co', phone: '0400' },
  }));
});

test('removing billing does not fill blank billing fields from the account', async () => {
  stubMatchMedia({ ...FINE });
  const customer: Customer = { ...bea, id: '12', billing: { ...bea.billing, email: undefined } };
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(customer);
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([customer]), { update, canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  fireEvent.click(screen.getByTestId('customer-editor-form-addresses-billing-remove'));
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][1].billing).not.toHaveProperty('email');
});

test('changing only the billing city keeps its phone when shipping is absent', async () => {
  stubMatchMedia({ ...FINE });
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(bea);
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([bea]), { update, canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  fireEvent.click(screen.getByTestId('customer-editor-form-addresses-billing-edit'));
  fireEvent.change(screen.getByTestId('customer-editor-form-addresses-billing-city'), { target: { value: 'Melbourne' } });
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith('11', expect.objectContaining({
    billing: expect.objectContaining({ city: 'Melbourne', phone: '0400' }),
  })));
});

test('opening a customer shows the fresh record', async () => {
  stubMatchMedia({ ...FINE });
  const get = vi.fn<NonNullable<CustomerSource['get']>>().mockResolvedValue({ ...gee, firstName: 'Fresh' });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]), { get, update: vi.fn(), canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  const dialog = await screen.findByTestId('edit-customer-dialog');
  expect(get).toHaveBeenCalledExactlyOnceWith('7');
  expect((within(dialog).getByPlaceholderText('First name') as HTMLInputElement).value).toBe('Fresh');
});

test('row 31: a changed tax ID reads the customer once more before the save', async () => {
  stubMatchMedia({ ...FINE });
  const holder: Customer = { ...gee, taxIds: [{ type: 'other', value: '77' }] };
  const get = vi.fn<NonNullable<CustomerSource['get']>>().mockResolvedValue(holder);
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...holder, taxIds: [{ type: 'other', value: '78' }] });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([holder]), { get, update, canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  fireEvent.change(await screen.findByTestId('customer-tax-ids-0-value'), { target: { value: '78' } });
  expect(get).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(get.mock.calls).toEqual([['7'], ['7']]);
  expect(get.mock.invocationCallOrder[1]).toBeLessThan(update.mock.invocationCallOrder[0]);
  await waitFor(() => expect(screen.queryByTestId('edit-customer-dialog')).toBeNull());
});

test('a missing customer shows an error toast without opening the editor', async () => {
  stubMatchMedia({ ...FINE });
  const get = vi.fn<NonNullable<CustomerSource['get']>>().mockResolvedValue(null);
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]), { get, update: vi.fn(), canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customer-open-button'));
  expect(within(await screen.findByTestId('error-toast')).getByText('Customer not found')).not.toBeNull();
  expect(screen.queryByTestId('edit-customer-dialog')).toBeNull();
});

test('an allowed touch row opens the customer editor', async () => {
  stubMatchMedia({ ...COARSE });
  await findRows(undefined, { update: vi.fn(), canEditCustomers: true });
  fireEvent.click(screen.getByTestId('customers-row-7'));
  expect(screen.getByTestId('edit-customer-dialog')).not.toBeNull();
  expect(spinning()).toEqual([]); // No `get`: nothing is read.
});

const grace: Customer = { id: '10', name: 'Grace Hopper', firstName: 'Grace', lastName: 'Hopper' };
/** Ada's and Grace's rows over a store whose reads of one customer wait; `reads` holds them in the order they were asked. */
async function heldReads(pointer = FINE) {
  stubMatchMedia({ ...pointer });
  const reads: Array<PromiseWithResolvers<Customer | null>> = [];
  const get = vi.fn<NonNullable<CustomerSource['get']>>(() => {
    const read = Promise.withResolvers<Customer | null>();
    reads.push(read);
    return read.promise;
  });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([ada, grace]), { get, update: vi.fn(), canEditCustomers: true });
  return { get, answer: (n: number, customer: Customer | null) => act(async () => { reads[n].resolve(customer); }),
    fail: (n: number) => act(async () => { reads[n].reject(new Error('Offline')); }) };
}
const pressRow = ({ id }: Customer) => fireEvent.click(within(screen.getByTestId(`customers-row-${id}`)).getByTestId('customer-open-button'));
/** The ids of the customers whose rows show a read. */
const spinning = () => screen.queryAllByTestId(/^customers-row-reading-/).map(mark => mark.getAttribute('data-testid')!.replace('customers-row-reading-', ''));
const editor = () => screen.queryByTestId('edit-customer-dialog');
const typed = (placeholder: string) => (screen.getByPlaceholderText(placeholder) as HTMLInputElement).value;

test('851 a late answer for an earlier customer leaves the open form and what was typed', async () => {
  const { get, answer } = await heldReads();
  pressRow(ada);
  pressRow(grace);
  expect(get.mock.calls).toEqual([['9'], ['10']]);
  await answer(1, grace);
  fireEvent.change(screen.getByPlaceholderText('Phone number'), { target: { value: '456' } });
  await answer(0, ada);
  expect(editor()?.textContent).toContain('Edit Grace Hopper');
  expect(typed('Phone number')).toBe('456');
});

test('851 only the customer pressed last opens when the earlier one answers first', async () => {
  const { answer } = await heldReads();
  pressRow(ada);
  pressRow(grace);
  expect(spinning()).toEqual(['10']);
  await answer(0, ada);
  expect(editor()).toBeNull();
  expect(spinning()).toEqual(['10']);
  await answer(1, grace);
  expect(editor()?.textContent).toContain('Edit Grace Hopper');
  expect(spinning()).toEqual([]);
});

test.each(['fails', 'finds no customer'])('851 an earlier read that %s shows no toast and the last customer opens', async outcome => {
  const { answer, fail } = await heldReads();
  pressRow(ada);
  pressRow(grace);
  await (outcome === 'fails' ? fail(0) : answer(0, null));
  expect(screen.queryByTestId('error-toast')).toBeNull();
  expect(editor()).toBeNull();
  expect(spinning()).toEqual(['10']);
  await answer(1, grace);
  expect(editor()?.textContent).toContain('Edit Grace Hopper');
});

test('851 a late answer opens no editor over a started Add Customer form', async () => {
  const { answer } = await heldReads();
  pressRow(ada);
  expect(spinning()).toEqual(['9']);
  fireEvent.click(screen.getByTestId('customers-add-button'));
  expect(spinning()).toEqual([]);
  fireEvent.change(screen.getByPlaceholderText('First name'), { target: { value: 'Joan' } });
  await answer(0, ada);
  expect(editor()).toBeNull();
  expect(screen.getByTestId('add-customer-dialog')).not.toBeNull();
  expect(typed('First name')).toBe('Joan');
});

test('851 a customer pressed again after Add Customer was closed opens', async () => {
  const { get, answer } = await heldReads();
  pressRow(ada);
  fireEvent.click(screen.getByTestId('customers-add-button'));
  fireEvent.click(screen.getByTestId('customer-form-close'));
  await screen.findByTestId('customers-row-9');
  pressRow(ada);
  expect(get).toHaveBeenCalledTimes(2);
  expect(editor()).toBeNull();
  await answer(1, ada);
  expect(editor()?.textContent).toContain('Edit Ada Lovelace');
});

test('a pressed customer spins in place of its arrow until the form opens', async () => {
  const { answer } = await heldReads();
  const button = ({ id }: Customer) => within(screen.getByTestId(`customers-row-${id}`)).getByTestId('customer-open-button');
  expect(spinning()).toEqual([]);
  pressRow(ada);
  expect(spinning()).toEqual(['9']);
  expect(button(ada).children).toHaveLength(1); // The spinner alone, at the arrow's 16 px.
  expect(classesOf('customers-row-reading-9')).toEqual(expect.arrayContaining(['h-4', 'w-4']));
  expect([ada, grace].map(c => button(c).getAttribute('aria-busy'))).toEqual(['true', 'false']);
  await answer(0, ada);
  expect(editor()?.textContent).toContain('Edit Ada Lovelace');
  expect(spinning()).toEqual([]);
  expect(button(ada).getAttribute('aria-busy')).toBe('false');
});

test.each([['fails', 'Could not open customer'], ['finds no customer', 'Customer not found']])('a read that %s stops the spinner and says so', async (outcome, title) => {
  const { answer, fail } = await heldReads();
  pressRow(ada);
  expect(spinning()).toEqual(['9']);
  await (outcome === 'fails' ? fail(0) : answer(0, null));
  expect(spinning()).toEqual([]);
  expect(within(screen.getByTestId('error-toast')).getByText(title)).not.toBeNull();
});

test('a customer pressed twice is read twice and the second answer opens the form', async () => {
  const { get, answer } = await heldReads();
  pressRow(ada);
  pressRow(ada);
  expect(get.mock.calls).toEqual([['9'], ['9']]);
  await answer(1, ada);
  expect(editor()?.textContent).toContain('Edit Ada Lovelace');
});

test('a pressed touch row spins in place of its chevron, which is back after a failed read', async () => {
  const { fail } = await heldReads(COARSE);
  const row = screen.getByTestId('customers-row-9');
  fireEvent.click(row);
  expect(screen.queryByTestId('customers-row-chevron-9')).toBeNull();
  expect(row.lastElementChild).toBe(screen.getByTestId('customers-row-reading-9'));
  expect(classesOf('customers-row-reading-9')).toEqual(expect.arrayContaining(['h-4', 'w-4', 'text-muted-foreground']));
  expect(row.getAttribute('aria-busy')).toBe('true');
  expect(screen.getByTestId('customers-row-chevron-10')).not.toBeNull();
  await fail(0);
  expect(spinning()).toEqual([]);
  expect(row.lastElementChild).toBe(screen.getByTestId('customers-row-chevron-9'));
});

test('a failed customer edit keeps the dialog open and shows the editor error', async () => {
  stubMatchMedia({ ...FINE });
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockRejectedValue(new Error('nope'));
  await findRows(undefined, { update, canEditCustomers: true });
  fireEvent.click(within(screen.getByTestId('customers-row-7')).getByTestId('customer-open-button'));
  fireEvent.change(screen.getByPlaceholderText('Phone number'), { target: { value: '456' } });
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  expect(await screen.findByTestId('customer-editor-error')).not.toBeNull();
  expect(screen.getByTestId('edit-customer-dialog')).not.toBeNull();
});

test('Add new customer opens Add Customer, requires an email and saves', async () => {
  const create = vi.fn<CustomerSource['create']>().mockResolvedValue(gee);
  renderScreen(undefined, undefined, { create });
  fireEvent.click(screen.getByRole('button', { name: 'Add new customer' }));
  expect(screen.getByRole('heading', { name: 'Add Customer' })).not.toBeNull();
  expect(screen.queryByRole('heading', { name: 'Add new customer' })).toBeNull();
  // v2 customers/add.tsx:88: a right side sheet, size xl (560px).
  expect(classesOf('add-customer-dialog')).toEqual(expect.arrayContaining(['right-0', 'top-0', 'h-full', 'max-w-[560px]', 'border-l']));
  expect(classesOf('add-customer-dialog')).not.toContain('-translate-x-1/2');
  expect(classesOf('add-customer-dialog')).not.toContain('max-w-lg');
  expect(screen.queryByPlaceholderText('Street address')).toBeNull();
  const submit = () => fireEvent.click(screen.getByTestId('customer-form-add'));
  fireEvent.change(screen.getByPlaceholderText('email@example.com'), { target: { value: '   ' } });
  submit();
  // v2 customer-form.tsx:39: zod's email() rejects "" with its one copy, printed under the raw path.
  expect(screen.getByTestId('customer-form-error-email').textContent).toBe('\u2022 email: Invalid email address');
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(screen.getByPlaceholderText('email@example.com'), { target: { value: ' gee@example.invalid ' } });
  fireEvent.change(screen.getByPlaceholderText('First name'), { target: { value: ' Gee ' } });
  fireEvent.change(screen.getByPlaceholderText('Last name'), { target: { value: '  ' } });
  submit();
  await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith({ email: 'gee@example.invalid', firstName: 'Gee',
    billing: { firstName: 'Gee', email: 'gee@example.invalid' }, shipping: { firstName: 'Gee' } }));
  expect(within(await screen.findByTestId('success-toast')).getByText('Gee Four saved')).not.toBeNull();
  await waitFor(() => expect(screen.queryByTestId('customer-form')).toBeNull());
});

test('row 14: an address added in Add Customer starts in the country of the store', async () => {
  const create = vi.fn<CustomerSource['create']>().mockResolvedValue(gee);
  renderScreen(undefined, undefined, { create, defaultCountry: 'DE' });
  fireEvent.click(screen.getByRole('button', { name: 'Add new customer' }));
  fireEvent.click(screen.getByTestId('customer-form-addresses-billing-add'));
  expect(screen.getByTestId('customer-form-addresses-billing-country').textContent).toBe('Germany');
  fireEvent.change(screen.getByPlaceholderText('email@example.com'), { target: { value: 'gee@example.invalid' } });
  fireEvent.click(screen.getByTestId('customer-form-add'));
  await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith({ email: 'gee@example.invalid',
    billing: { country: 'DE', email: 'gee@example.invalid' }, shipping: { country: 'DE' } }));
  await waitFor(() => expect(screen.queryByTestId('customer-form')).toBeNull());
});

test('a failed save toasts Failed to save customer and keeps the form', async () => {
  const create = vi.fn<CustomerSource['create']>()
    .mockRejectedValueOnce(new CustomerServiceError('invalid', 'An account is already registered with your email address.'));
  renderScreen(undefined, undefined, { create });
  fireEvent.click(screen.getByRole('button', { name: 'Add new customer' }));
  fireEvent.change(screen.getByPlaceholderText('email@example.com'), { target: { value: 'gee@example.invalid' } });
  fireEvent.click(screen.getByTestId('customer-form-add'));
  const t = await screen.findByTestId('error-toast');
  expect(within(t).getByText('Failed to save customer')).not.toBeNull();
  expect(within(t).getByText('The store refused: An account is already registered with your email address.')).not.toBeNull();
  expect(screen.getByTestId('customer-form')).not.toBeNull();
  expect((screen.getByPlaceholderText('email@example.com') as HTMLInputElement).value).toBe('gee@example.invalid');
});

test('Cancel closes Add Customer without saving', () => {
  const { create } = renderScreen();
  fireEvent.click(screen.getByRole('button', { name: 'Add new customer' }));
  fireEvent.click(screen.getByTestId('customer-form-close'));
  expect(screen.queryByTestId('customer-form')).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

// v2 customers/index.tsx:162-181: the reason sits in the greyed button's tooltip, on a wrapper that takes the hover.
test('without the create capability the greyed Add new customer button says why in its tooltip', () => {
  renderScreen(undefined, undefined, { createBlockedReason: CREATE_CUSTOMERS_DENIED });
  const add = screen.getByRole('button', { name: 'Add new customer' });
  expect(add.getAttribute('aria-disabled')).toBe('true');
  expect(screen.queryByRole('tooltip')).toBeNull();
  const trigger = screen.getByTestId('customers-add-trigger');
  expect(trigger.contains(add)).toBe(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  hover(trigger);
  expect(screen.getByRole('tooltip').textContent).toBe(CREATE_CUSTOMERS_DENIED);
  fireEvent.click(add);
  expect(screen.queryByTestId('customer-form')).toBeNull();
});

test('the greyed Add new customer wrapper is no tab stop', () => {
  renderScreen(undefined, undefined, { createBlockedReason: CREATE_CUSTOMERS_DENIED });
  expect(screen.getByTestId('customers-add-trigger').getAttribute('tabindex')).toBe('-1');
});

test('without the create capability there is no reason line under the toolbar', () => {
  renderScreen(undefined, undefined, { createBlockedReason: CREATE_CUSTOMERS_DENIED });
  expect(screen.queryByTestId('customers-add-blocked')).toBeNull();
  expect(screen.queryByText(CREATE_CUSTOMERS_DENIED)).toBeNull();
});

// v2 customers/cells/actions.tsx:25: the greyed arrow says why on hover.
test('without edit_users the greyed Open customer arrow says why in its tooltip and opens nothing', async () => {
  const get = vi.fn<NonNullable<CustomerSource['get']>>();
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]), { get, update: vi.fn(), editBlockedReason: EDIT_CUSTOMERS_DENIED });
  const open = screen.getByRole('button', { name: 'Open customer' });
  expect(open.getAttribute('aria-disabled')).toBe('true');
  const trigger = screen.getByTestId('customer-open-trigger');
  expect(trigger.contains(open)).toBe(true);
  expect(screen.queryByRole('tooltip')).toBeNull();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  hover(trigger);
  expect(screen.getByRole('tooltip').textContent).toBe(EDIT_CUSTOMERS_DENIED);
  fireEvent.click(open);
  fireEvent.click(trigger); // The greyed button takes no pointer, so a real click lands on the wrapper.
  expect(get).not.toHaveBeenCalled();
  expect(screen.queryByTestId('edit-customer-dialog')).toBeNull();
});

test('without edit_users no greyed Open customer wrapper is a tab stop', async () => {
  await findRows(undefined, { update: vi.fn(), editBlockedReason: EDIT_CUSTOMERS_DENIED });
  expect(screen.getAllByTestId('customer-open-trigger').map(trigger => trigger.getAttribute('tabindex'))).toEqual(['-1', '-1']);
});

test('the greyed Open customer arrow carries the reason as its accessibility hint', async () => {
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]), { update: vi.fn(), editBlockedReason: EDIT_CUSTOMERS_DENIED });
  expect(propsOf('customer-open-button').map(props => props.accessibilityHint)).toContain(EDIT_CUSTOMERS_DENIED);
});

test.each([undefined, EDIT_CUSTOMERS_DENIED])('an allowed Open customer arrow has no tooltip wrapper (reason given: %s)', async editBlockedReason => {
  await findRows(undefined, { update: vi.fn(), canEditCustomers: true, editBlockedReason });
  expect(screen.getAllByTestId('customer-open-button').map(open => open.getAttribute('aria-disabled'))).not.toContain('true');
  expect(screen.queryByTestId('customer-open-trigger')).toBeNull();
});

test.each([true, false])('a source without update greys the arrow and gives no reason (edit_users: %s)', async canEditCustomers => {
  await findRows(undefined, { canEditCustomers, editBlockedReason: EDIT_CUSTOMERS_DENIED });
  expect(screen.getAllByTestId('customer-open-button').map(open => open.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
  expect(screen.queryByTestId('customer-open-trigger')).toBeNull();
});

// v2 customers/index.tsx:162-181: the allowed add button's tooltip reads common.add_new_customer (web only).
test('with the create capability Add new customer shows its tooltip on hover and opens the add dialog', () => {
  renderScreen();
  expect(screen.queryByTestId('customers-add-trigger')).toBeNull();
  const add = screen.getByRole('button', { name: 'Add new customer' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  hover(add);
  expect(screen.getByRole('tooltip').textContent).toBe('Add new customer');
  fireEvent.click(add);
  expect(screen.getByTestId('customer-form')).not.toBeNull();
});

// v2 cells/avatar.tsx:19-23: the table avatar is v2's lg, size-10 (components/src/avatar/index.tsx:45), 40 px: TallyUI's md.
test('a wide-table row draws its avatar at v2\'s 40 px, TallyUI md', async () => {
  await findRows();
  const initials = within(screen.getByTestId('customers-row-7')).getByText('GF') as unknown as Record<string, unknown>;
  type Fiber = { memoizedProps?: { className?: unknown; size?: unknown; fallback?: unknown }; return?: Fiber };
  // Up from the initials to the Avatar that drew them, gathering the classes of the views in between.
  let fiber = initials[Object.keys(initials).find(name => name.startsWith('__reactFiber$'))!] as Fiber | undefined;
  const classes: string[] = [];
  for (; fiber && fiber.memoizedProps?.fallback !== 'GF'; fiber = fiber.return) {
    if (typeof fiber.memoizedProps?.className === 'string') classes.push(...fiber.memoizedProps.className.split(/\s+/));
  }
  expect(fiber?.memoizedProps?.size).toBe('md');
  expect(classes).toEqual(expect.arrayContaining(['h-10', 'w-10']));
  expect(classes).not.toContain('h-12');
});

test('the drawer lists Customers after Orders only when an onOpenCustomers handler is supplied', () => {
  const props = { connector: createWooCommerceConnector(), currency: stores[0].currency, products,
    storeName: stores[0].name, cashierName: 'Paul', status: 'ready' as const, onSignOut: () => {} };
  const onOpenCustomers = vi.fn();
  const { rerender } = render(<><CatalogueView {...props} onOpenOrders={() => {}} onOpenReports={() => {}} onOpenCustomers={onOpenCustomers} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  const items = screen.getAllByTestId(/^drawer-item-/).map(i => i.textContent);
  const ordersIndex = items.indexOf('Orders');
  expect(ordersIndex).toBeGreaterThanOrEqual(0);
  expect(items[ordersIndex + 1]).toBe('Customers');
  expect(items[ordersIndex + 2]).toBe('Reports');
  fireEvent.click(screen.getByTestId('drawer-item-customers'));
  expect(onOpenCustomers).toHaveBeenCalledOnce();
  rerender(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  expect(screen.queryByTestId('drawer-item-customers')).toBeNull();
});

test("at 1280 the table sits on v2's card, with the count under it", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  await findRows();
  const surface = screen.getByTestId('customers-table-surface');
  expect(classesOf('customers-table-surface')).toEqual(expect.arrayContaining(CARD_CLASSES));
  expect(surface.contains(screen.getByTestId('customers-body'))).toBe(true);
  expect(surface.contains(screen.getByTestId('data-table-count'))).toBe(false);
});

test("with the store's total the count reads v2's Showing 2 of 57", async () => {
  const search = vi.fn<CustomerSource['search']>().mockResolvedValue([gee, ada]);
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>().mockResolvedValue({ customers: [gee, ada], total: 57 });
  render(<CustomersScreen source={{ search, searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  expect(await screen.findByTestId('customers-row-7')).not.toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2 of 57');
  expect(searchPage.mock.calls).toEqual([['']]);
  expect(search).not.toHaveBeenCalled();
});

test('a page without a total keeps Showing N', async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>().mockResolvedValue({ customers: [gee, ada] });
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  expect(await screen.findByTestId('customers-row-7')).not.toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2');
});

// v2's list pages near its end (data-table/index.tsx:388, onEndReachedThreshold 0.1). RNW attaches onLayout to the
// node and jsdom has no ResizeObserver, so the test reports the list's viewport and its content's height.
type Measured = Element & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
const report = (node: Element | null, height: number) =>
  (node as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height } } });
function measure(viewport: number, content: number) {
  const scroll = screen.getByTestId('customers-body');
  act(() => { report(scroll.firstElementChild, content); report(scroll, viewport); });
}
function scrollTo(offset: number, content: number, viewport = 600) {
  const scroll = screen.getByTestId('customers-body');
  Object.defineProperties(scroll, { scrollTop: { value: offset, configurable: true, writable: true },
    scrollHeight: { value: content, configurable: true }, offsetHeight: { value: viewport, configurable: true } });
  fireEvent.scroll(scroll);
}

test('near the end Customers asks once, replaces repeated ids and shows the latest total', async () => {
  let resolveNext!: (page: CustomerPage) => void;
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: [gee, ada], total: 57 })
    .mockReturnValueOnce(new Promise<CustomerPage>(resolve => { resolveNext = resolve; }));
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-7');
  measure(600, 2000);
  expect(searchPage.mock.calls).toEqual([['']]);
  scrollTo(1350, 2000);
  expect(await screen.findByTestId('customers-page-spinner')).not.toBeNull();
  expect(screen.getByTestId('data-table-sync-active')).not.toBeNull();
  scrollTo(1400, 2000);
  measure(600, 300);
  await act(async () => { resolveNext({ customers: [{ ...gee, firstName: 'Updated' }, bea], total: 58 }); });
  expect(screen.getAllByTestId('customers-row-7')).toHaveLength(1);
  expect(within(screen.getByTestId('customers-row-7')).getByText('Updated')).not.toBeNull();
  expect(screen.getByTestId('customers-row-9')).not.toBeNull();
  expect(screen.getByTestId('customers-row-11')).not.toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 3 of 58');
  expect(screen.queryByTestId('customers-page-spinner')).toBeNull();
  expect(searchPage.mock.calls).toEqual([[''], ['', 2]]);
});

test('rows shorter than the list load by themselves and stop at the store total', async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: [gee], total: 40 })
    .mockResolvedValueOnce({ customers: [ada], total: 40 });
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-7');
  measure(600, 300);
  await screen.findByTestId('customers-row-9');
  measure(600, 360);
  expect(searchPage.mock.calls).toEqual([[''], ['', 2]]);
});

test('an empty page ends the list even when the store count suggests more', async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: [gee], total: 57 })
    .mockResolvedValueOnce({ customers: [], total: 57 });
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-7');
  await act(async () => { measure(600, 300); });
  measure(600, 360);
  expect(searchPage.mock.calls).toEqual([[''], ['', 2]]);
});

const fullPage = Array.from({ length: 20 }, (_, i) => ({ ...gee, id: String(100 + i) }));

test('without a total a full page asks for more and a short page stops', async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: fullPage })
    .mockResolvedValueOnce({ customers: [ada] });
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-body');
  scrollTo(1400, 2000);
  await screen.findByTestId('customers-row-9');
  measure(600, 360);
  expect(searchPage.mock.calls).toEqual([[''], ['', 2]]);
});

test("a page without a total keeps the store's, so a full last page ends the list", async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: fullPage, total: 40 })
    .mockResolvedValueOnce({ customers: fullPage.map(c => ({ ...c, id: `p2-${c.id}` })) })
    .mockReturnValue(new Promise<CustomerPage>(() => {}));
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-100');
  measure(600, 300);
  await screen.findByTestId('customers-row-p2-100');
  measure(600, 360);
  expect(searchPage.mock.calls).toEqual([[''], ['', 2]]);
});

test('a failed page keeps the customers and only Try again asks for that page again', async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: [gee], total: 57 })
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ customers: [ada] });
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-7');
  measure(600, 300);
  expect(await screen.findByText("More customers couldn't be loaded.")).not.toBeNull();
  expect(screen.getByTestId('customers-row-7')).not.toBeNull();
  scrollTo(0, 380);
  expect(searchPage.mock.calls).toEqual([[''], ['', 2]]);
  fireEvent.click(screen.getByTestId('customers-more-retry'));
  await screen.findByTestId('customers-row-9');
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 2 of 57');
  expect(searchPage.mock.calls).toEqual([[''], ['', 2], ['', 2]]);
});

test.each(['success', 'failure'])('a new search drops a late page %s and pages with its own text', async outcome => {
  let finish!: () => void;
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: [gee], total: 57 })
    .mockReturnValueOnce(new Promise<CustomerPage>((resolve, reject) => {
      finish = () => outcome === 'success' ? resolve({ customers: [ada] }) : reject(new Error('Offline'));
    }))
    .mockResolvedValueOnce({ customers: [bea], total: 21 })
    .mockResolvedValueOnce({ customers: [{ ...bea, id: '12' }], total: 21 });
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-7');
  measure(600, 300);
  await screen.findByTestId('customers-page-spinner');
  fireEvent.change(searchBox(), { target: { value: 'smith' } });
  await screen.findByTestId('customers-row-11');
  expect(screen.queryByTestId('customers-page-spinner')).toBeNull();
  await act(async () => { finish(); });
  expect(screen.queryByTestId('customers-row-9')).toBeNull();
  expect(screen.queryByTestId('customers-more-retry')).toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 1 of 21');
  scrollTo(1400, 2000);
  await screen.findByTestId('customers-row-12');
  expect(searchPage.mock.calls).toEqual([[''], ['', 2], ['smith'], ['smith', 2]]);
});

test('a new search whose rows are exactly as tall still asks for its own page 2', async () => {
  const pending = new Promise<CustomerPage>(() => {});
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>((query, page) => page ? pending
    : Promise.resolve({ customers: query ? fullPage.map(c => ({ ...c, id: `s${c.id}` })) : fullPage, total: 57 }));
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-100');
  measure(600, 1200);
  scrollTo(600, 1200);
  await screen.findByTestId('customers-page-spinner');
  fireEvent.change(searchBox(), { target: { value: 'smith' } });
  await screen.findByTestId('customers-row-s100');
  measure(600, 1200);
  scrollTo(600, 1200);
  expect(searchPage.mock.calls).toEqual([[''], ['', 2], ['smith'], ['smith', 2]]);
});

// RNW's ScrollView drops a scroll within 16 ms of the last and sends it 100 ms later (ScrollViewBase.js
// handleScrollEnd), to the props the list last had even once it has unmounted.
test('a trailing scroll that fires after the search changed asks for no page of the old search', async () => {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>()
    .mockResolvedValueOnce({ customers: fullPage, total: 57 })
    .mockReturnValue(new Promise<CustomerPage>(() => {}));
  render(<CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn() }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-100');
  measure(600, 1200);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fireEvent.change(searchBox(), { target: { value: 'smith' } });
  act(() => { vi.advanceTimersByTime(200); });
  scrollTo(0, 1200);
  scrollTo(600, 1200);
  act(() => { vi.advanceTimersByTime(50); });
  expect(searchPage.mock.calls).toEqual([[''], ['smith']]);
  act(() => { vi.advanceTimersByTime(100); });
  expect(searchPage.mock.calls).toEqual([[''], ['smith']]);
});

test('without searchPage a scroll asks for nothing', async () => {
  const { search } = await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue(fullPage));
  scrollTo(1400, 2000);
  expect(search.mock.calls).toEqual([['']]);
});

// v2 list-frame/index.tsx:158: the row follows the pointer, not the width.
test("a touch tablet at 1024 gets the touch rows; a mouse at 1024 keeps the table", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1024, height: 768, scale: 1, fontScale: 1 });
  stubMatchMedia({ ...COARSE });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]));
  expect(screen.getByTestId('customers-row-chevron-7')).not.toBeNull();
  expect(screen.queryByTestId('customer-open-button')).toBeNull();
  cleanup();
  stubMatchMedia({ ...FINE });
  await findRows(vi.fn<CustomerSource['search']>().mockResolvedValue([gee]));
  expect(screen.getByTestId('customer-open-button')).not.toBeNull();
  expect(screen.queryByTestId('customers-row-chevron-7')).toBeNull();
});

test('a customer row that throws while it is built shows the bar; a search that finds a healthy customer clears it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const broken = { ...ada, billing: { city: 42 } } as unknown as Customer;
  renderScreen(vi.fn<CustomerSource['search']>(async q => q ? [gee] : [broken]));
  expect(await screen.findByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.queryByTestId('customers-row-9')).toBeNull();
  expect(screen.getByTestId('search-customers')).not.toBeNull();
  fireEvent.change(searchBox(), { target: { value: 'gee' } });
  expect(await screen.findByTestId('customers-row-7')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
});

test('a customer row that throws shows the bar; Sync, which returns a healthy customer for the same empty search, clears it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const broken = { ...ada, billing: { city: 42 } } as unknown as Customer;
  const { search } = renderScreen(vi.fn<CustomerSource['search']>().mockResolvedValueOnce([broken]).mockResolvedValueOnce([gee]));
  expect(await screen.findByTestId('error-boundary-fallback')).not.toBeNull();
  fireEvent.click(screen.getByTestId('data-table-sync'));
  expect(await screen.findByTestId('customers-row-7')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  expect(search.mock.calls).toEqual([[''], ['']]);
});

// The store's own order (PARITY 169). In last-name order gee, ada, bea; by email ada (none), bea, gee.
const byLast = { field: 'last_name', dir: 'asc' } as const;
const byEmail = { field: 'email', dir: 'asc' } as const;
const rowIds = () => screen.getAllByTestId(/^customers-row-\d+$/).map(r => r.getAttribute('data-testid')!.slice('customers-row-'.length));
const press = (id: string) => fireEvent.click(screen.getByTestId(`data-table-header-${id}`));
function deferred() {
  let resolve!: (page: CustomerPage) => void;
  let reject!: (cause: Error) => void;
  return { promise: new Promise<CustomerPage>((r, j) => { resolve = r; reject = j; }), settle: (page: CustomerPage) => resolve(page),
    resolve: (page: CustomerPage) => act(async () => { resolve(page); }), reject: (cause: Error) => act(async () => { reject(cause); }) };
}
// Answers the given pages in turn, then never.
type Page = CustomerPage | Promise<CustomerPage> | Error;
const renderSorted = (...pages: Page[]) => renderEditable(undefined, ...pages);
// With an `update`, the cashier may edit.
function renderEditable(update: CustomerSource['update'], ...pages: Page[]) {
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>(() => new Promise(() => {}));
  for (const page of pages) searchPage.mockImplementationOnce(async () => { if (page instanceof Error) throw page; return page; });
  render(<><CustomersScreen source={{ search: vi.fn(), searchPage, create: vi.fn(), update, sorts: ['first_name', 'last_name', 'email', 'date_created'] }}
    onBack={vi.fn()} createBlockedReason={undefined} canEditCustomers={update !== undefined} /><PortalHost /></>);
  return searchPage;
}
// Opens the customer, changes one field and presses Save.
function saveEdit(id: string, field: string, value: string) {
  fireEvent.click(within(screen.getByTestId(`customers-row-${id}`)).getByTestId('customer-open-button'));
  fireEvent.change(within(screen.getByTestId('edit-customer-dialog')).getByPlaceholderText(field), { target: { value } });
  fireEvent.click(screen.getByTestId('customer-editor-save'));
}
// A store that answers the edit when the test says so.
function heldUpdate() {
  let store!: (customer: Customer) => void;
  let refuse!: (cause: Error) => void;
  const update = vi.fn<NonNullable<CustomerSource['update']>>(() => new Promise((resolve, reject) => { store = resolve; refuse = reject; }));
  return { update, store: (customer: Customer) => store(customer), refuse: (cause: Error) => refuse(cause) };
}
const byMail = (from: number, count = 20) => Array.from({ length: count }, (_, i): Customer => ({ ...gee, id: String(from + i), email: `c${from + i}@example.com` }));
const sortByEmail = () => localStorage.setItem('tallywoo.customers_sort.v1', JSON.stringify({ field: 'email', direction: 'asc' }));
const emailPages = [['', undefined, byEmail], ['', 2, byEmail], ['', 3, byEmail]];
const ids = (...pages: Customer[][]) => pages.flat().map(c => c.id);
const editorClosed = () => waitFor(() => expect(screen.queryByTestId('edit-customer-dialog')).toBeNull());

test.each([
  [null, byLast],
  [{ field: 'date_created_gmt', direction: 'desc' }, { field: 'date_created', dir: 'desc' }],
])('with the stored sort %j the first page is asked in that order', async (stored, sort) => {
  if (stored) localStorage.setItem('tallywoo.customers_sort.v1', JSON.stringify(stored));
  const searchPage = renderSorted({ customers: [gee, ada], total: 57 });
  await screen.findByTestId('customers-row-7');
  expect(searchPage.mock.calls).toEqual([['', undefined, sort]]);
});

test('a press with more in the store sorts the rows, loads page 1 again in that order, and page 2 follows it', async () => {
  const again = deferred();
  const searchPage = renderSorted({ customers: [gee, ada], total: 57 }, again.promise);
  await screen.findByTestId('customers-row-7');
  measure(600, 1200);
  press('email');
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', undefined, byEmail]]);
  expect(rowIds()).toEqual(['9', '7']);
  expect(screen.queryByTestId('customers-skeleton')).toBeNull();
  expect(screen.getByTestId('data-table-sync-active')).not.toBeNull();
  scrollTo(600, 1200);
  expect(searchPage).toHaveBeenCalledTimes(2);
  await again.resolve({ customers: [bea], total: 57 });
  expect(rowIds()).toEqual(['11']);
  expect(screen.queryByTestId('data-table-sync-active')).toBeNull();
  // The new rows are as tall as the old ones, whose end was already reached.
  measure(600, 1200);
  scrollTo(600, 1200);
  // The list is the same element, so RNW may send this scroll 100 ms late (ScrollViewBase.js handleScrollEnd).
  await waitFor(() => expect(searchPage.mock.calls.slice(2)).toEqual([['', 2, byEmail]]));
});

test("a press on ID asks nothing, and page 2 keeps the first page's order", async () => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([{ id: 'id', visible: true }]));
  const searchPage = renderSorted({ customers: [{ ...gee, id: '20' }, ada], total: 57 });
  await screen.findByTestId('customers-row-20');
  expect(rowIds()).toEqual(['20', '9']);
  press('id');
  expect(rowIds()).toEqual(['9', '20']);
  expect(searchPage).toHaveBeenCalledTimes(1);
  measure(600, 1200);
  scrollTo(600, 1200);
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', 2, byLast]]);
});

test('a press on Username, then another, sorts the loaded rows up and down and asks nothing', async () => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([{ id: 'username', visible: true }]));
  const searchPage = renderSorted({ customers: [{ ...gee, username: 'mia' }, { ...ada, username: 'zed' }, { ...bea, username: 'Ada' }], total: 57 });
  await screen.findByTestId('customers-row-7');
  expect(rowIds()).toEqual(['7', '9', '11']);
  press('username');
  expect(rowIds()).toEqual(['11', '7', '9']);
  press('username');
  expect(rowIds()).toEqual(['9', '7', '11']);
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast]]);
});

test('with every match loaded a press only sorts the rows', async () => {
  const searchPage = renderSorted({ customers: [gee, ada], total: 2 });
  await screen.findByTestId('customers-row-7');
  press('email');
  expect(rowIds()).toEqual(['9', '7']);
  expect(searchPage).toHaveBeenCalledTimes(1);
});

test('a second press before the answer drops the first one\'s late answer', async () => {
  const [up, down] = [deferred(), deferred()];
  const searchPage = renderSorted({ customers: [gee, ada], total: 57 }, up.promise, down.promise);
  await screen.findByTestId('customers-row-7');
  press('email');
  press('email');
  expect(searchPage.mock.calls.slice(1)).toEqual([['', undefined, byEmail], ['', undefined, { field: 'email', dir: 'desc' }]]);
  await down.resolve({ customers: [bea], total: 57 });
  await up.resolve({ customers: [ada], total: 57 });
  expect(rowIds()).toEqual(['11']);
});

test('a press while the first page loads asks again and keeps the placeholder rows', () => {
  const searchPage = renderSorted();
  press('email');
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', undefined, byEmail]]);
  expect(screen.getByTestId('customers-skeleton')).not.toBeNull();
});

test('a typed search asks in the current order over placeholder rows', async () => {
  localStorage.setItem('tallywoo.customers_sort.v1', JSON.stringify({ field: 'email', direction: 'desc' }));
  const searchPage = renderSorted({ customers: [gee, ada], total: 57 });
  await screen.findByTestId('customers-row-7');
  fireEvent.change(searchBox(), { target: { value: 'gee' } });
  expect(await screen.findByTestId('customers-skeleton')).not.toBeNull();
  expect(searchPage.mock.calls.slice(1)).toEqual([['gee', undefined, { field: 'email', dir: 'desc' }]]);
});

test('a failed load after a press says so, and Try again asks in the pressed order', async () => {
  const searchPage = renderSorted({ customers: [gee, ada], total: 57 }, new Error('Offline'), { customers: [bea], total: 57 });
  await screen.findByTestId('customers-row-7');
  press('email');
  expect((await screen.findByTestId('customers-error')).textContent).toBe("Could not reach the store's customers: Offline");
  await act(async () => {});
  fireEvent.click(screen.getByTestId('customers-retry'));
  await screen.findByTestId('customers-row-11');
  expect(searchPage.mock.calls.slice(1)).toEqual([['', undefined, byEmail], ['', undefined, byEmail]]);
});

test('without searchPage the plain search is asked in the order too', async () => {
  const search = vi.fn<CustomerSource['search']>().mockResolvedValue([gee, ada]);
  render(<CustomersScreen source={{ search, create: vi.fn(), sorts: ['last_name'] }} onBack={vi.fn()} createBlockedReason={undefined} />);
  await screen.findByTestId('customers-row-7');
  expect(search.mock.calls).toEqual([['', byLast]]);
});

test.each(['answer', 'failure'])("a press on ID during a reload loads page 1 without a sort, and the earlier press's late %s changes nothing", async outcome => {
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([{ id: 'id', visible: true }]));
  const [email, id] = [deferred(), deferred()];
  const searchPage = renderSorted({ customers: [ada, gee], total: 57 }, email.promise, id.promise);
  await screen.findByTestId('customers-row-7');
  press('email');
  expect(rowIds()).toEqual(['9', '7']);
  press('id');
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', undefined, byEmail], ['']]);
  await (outcome === 'answer' ? email.resolve({ customers: [bea], total: 57 }) : email.reject(new Error('Offline')));
  expect(screen.queryByTestId('customers-error')).toBeNull();
  expect(rowIds()).toEqual(['7', '9']);
  await id.resolve({ customers: [bea, gee], total: 57 });
  expect(rowIds()).toEqual(['7', '11']);
});

test('an edit that moves a customer past the loaded page loads page 1 again over the old rows', async () => {
  stubMatchMedia({ ...FINE });
  localStorage.setItem('tallywoo.customers_sort.v1', JSON.stringify({ field: 'email', direction: 'asc' }));
  const all = Array.from({ length: 21 }, (_, i): Customer => ({ ...gee, id: String(100 + i), email: `c${100 + i}@example.com` }));
  const moved = { ...all[0], email: 'z@example.com' };
  const again = deferred();
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(moved);
  const searchPage = renderEditable(update, { customers: all.slice(0, 20), total: 21 }, again.promise);
  await screen.findByTestId('customers-row-100');
  saveEdit('100', 'email@example.com', 'z@example.com');
  await editorClosed();
  expect(searchPage.mock.calls).toEqual([['', undefined, byEmail], ['', undefined, byEmail]]);
  expect(rowIds()).toEqual([...all.slice(1, 20), moved].map(c => c.id));
  await again.resolve({ customers: all.slice(1), total: 21 });
  expect(rowIds()).toEqual(all.slice(1).map(c => c.id));
});

test('an edit of the phone alone reads the three pages again in order, and keeps the rows and the place until then', async () => {
  stubMatchMedia({ ...FINE });
  sortByEmail();
  const [one, two, three, newTwo] = [byMail(100), byMail(200), byMail(300), byMail(400)];
  const edited = { ...one[0], phone: '456' };
  const again = [deferred(), deferred(), deferred()];
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(edited);
  const searchPage = renderEditable(update, ...[one, two, three].map(customers => ({ customers, total: 80 })), ...again.map(page => page.promise));
  await screen.findByTestId('customers-row-100');
  measure(600, 500);
  await screen.findByTestId('customers-row-200');
  measure(600, 600);
  await screen.findByTestId('customers-row-300');
  scrollTo(900, 2400);
  const jump = vi.fn();
  const list = screen.getByTestId('customers-body');
  list.scroll = jump;
  saveEdit('100', 'Phone number', '456');
  await editorClosed();
  for (const [i, customers] of [[edited, ...one.slice(1)], newTwo, three].entries()) {
    expect(searchPage.mock.calls.slice(3)).toEqual(emailPages.slice(0, i + 1));
    expect(rowIds()).toEqual(ids(one, two, three));
    await again[i].resolve({ customers, total: 80 });
  }
  expect(rowIds()).toEqual(ids(one, three, newTwo));
  expect(searchPage).toHaveBeenCalledTimes(6);
  expect(jump).not.toHaveBeenCalled();
  expect(screen.getByTestId('customers-body')).toBe(list);
  expect(list.scrollTop).toBe(900);
  fireEvent.click(within(screen.getByTestId('customers-row-100')).getByTestId('customer-open-button'));
  expect((within(screen.getByTestId('edit-customer-dialog')).getByPlaceholderText('Phone number') as HTMLInputElement).value).toBe('456');
});

test('with every match loaded a new last name moves the row at once, and the page is read again', async () => {
  stubMatchMedia({ ...FINE });
  const renamed = { ...gee, name: 'Gee Zed', lastName: 'Zed' };
  const again = deferred();
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(renamed);
  const searchPage = renderEditable(update, { customers: [gee, ada], total: 2 }, again.promise);
  await screen.findByTestId('customers-row-7');
  expect(rowIds()).toEqual(['7', '9']);
  saveEdit('7', 'Last name', 'Zed');
  await editorClosed();
  expect(rowIds()).toEqual(['9', '7']);
  expect(within(screen.getByTestId('customers-row-7')).getByText('Zed')).not.toBeNull();
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', undefined, byLast]]);
  await again.resolve({ customers: [ada, renamed], total: 2 });
  expect(rowIds()).toEqual(['9', '7']);
  expect(searchPage).toHaveBeenCalledTimes(2);
});

test('page 2 holds the edited customer before the save answers: both pages are read again and nobody is missing', async () => {
  stubMatchMedia({ ...FINE });
  sortByEmail();
  const all = byMail(100, 21);
  const edited = { ...all[0], email: 'z@example.com' };
  const [first, second] = [deferred(), deferred()];
  const { update, store } = heldUpdate();
  const searchPage = renderEditable(update, { customers: all.slice(0, 20), total: 21 }, { customers: [edited], total: 21 }, first.promise, second.promise);
  await screen.findByTestId('customers-row-100');
  saveEdit('100', 'email@example.com', 'z@example.com');
  await act(async () => { measure(600, 500); });
  expect(searchPage.mock.calls).toEqual(emailPages.slice(0, 2));
  await act(async () => { store(edited); });
  await editorClosed();
  expect(searchPage.mock.calls.slice(2)).toEqual(emailPages.slice(0, 1));
  await first.resolve({ customers: all.slice(1), total: 21 });
  expect(searchPage.mock.calls.slice(2)).toEqual(emailPages.slice(0, 2));
  expect(rowIds()).toEqual(ids(all.slice(1, 20), [edited]));
  await second.resolve({ customers: [edited], total: 21 });
  expect(rowIds()).toEqual(ids(all.slice(1), [edited]));
  expect(searchPage).toHaveBeenCalledTimes(4);
});

test.each([1, 2])('an older page %i that lands right after the save changes nothing', async page => {
  stubMatchMedia({ ...FINE });
  if (page === 2) sortByEmail();
  const [one, two] = [byMail(100), byMail(200)];
  const edited = { ...one[0], email: 'a@example.com' };
  const [older, first, second] = [deferred(), deferred(), deferred()];
  const { update, store } = heldUpdate();
  const searchPage = renderEditable(update, { customers: one, total: 57 }, older.promise, first.promise, second.promise);
  await screen.findByTestId('customers-row-100');
  if (page === 1) press('email'); else measure(600, 500);
  expect(searchPage.mock.calls.slice(1)).toEqual([emailPages[page - 1]]);
  saveEdit('100', 'email@example.com', 'a@example.com');
  await act(async () => {
    store(edited);
    await new Promise(resolve => setTimeout(resolve)); // The editor has told the screen; React has not rendered yet.
    older.settle({ customers: [one[0], bea], total: 57 });
  });
  await editorClosed();
  expect(screen.getByTestId('customer-email-a@example.com')).not.toBeNull();
  expect(rowIds()).toEqual(ids(one));
  expect(searchPage.mock.calls.slice(2)).toEqual(emailPages.slice(0, 1));
  await first.resolve({ customers: [edited, ...two.slice(1)], total: 57 });
  expect(searchPage.mock.calls.slice(2)).toEqual(emailPages.slice(0, page));
  if (page === 2) await second.resolve({ customers: [two[0]], total: 57 });
  expect(rowIds()).toEqual(ids([edited], page === 2 ? two : two.slice(1)));
});

test("a search that takes effect with a press's answer asks its page 2 only after its page 1", async () => {
  const [pressed, typed] = [deferred(), deferred()];
  const searchPage = renderSorted({ customers: fullPage, total: 57 }, new Promise<CustomerPage>(() => {}), pressed.promise, typed.promise);
  await screen.findByTestId('customers-row-100');
  measure(600, 500);
  press('email');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fireEvent.change(searchBox(), { target: { value: 'smith' } });
  await act(async () => { vi.advanceTimersByTime(250); pressed.settle({ customers: fullPage, total: 57 }); });
  expect(searchPage.mock.calls.slice(2)).toEqual([['', undefined, byEmail], ['smith', undefined, byEmail]]);
  await typed.resolve({ customers: fullPage, total: 57 });
  measure(600, 500);
  expect(searchPage.mock.calls.slice(4)).toEqual([['smith', 2, byEmail]]);
});

test.each([new CustomerServiceError('invalid', 'Bad phone'), new CustomerServiceError('network', 'Offline')])('a save that fails with %s keeps the list and its page 2', async cause => {
  stubMatchMedia({ ...FINE });
  const page2 = deferred();
  const { update, refuse } = heldUpdate();
  const searchPage = renderEditable(update, { customers: fullPage, total: 57 }, page2.promise);
  await screen.findByTestId('customers-row-100');
  measure(600, 500);
  saveEdit('100', 'Phone number', '456');
  await act(async () => { refuse(cause); });
  expect(await screen.findByTestId('customer-editor-error')).not.toBeNull();
  expect(rowIds()).toEqual(ids(fullPage));
  await page2.resolve({ customers: [{ ...gee, id: '200' }], total: 57 });
  expect(rowIds()).toEqual([...ids(fullPage), '200']);
  expect(searchPage).toHaveBeenCalledTimes(2);
});

test.each([1, 2])('a save whose page %i cannot be read again keeps the rows, and Try again reads both pages', async failing => {
  stubMatchMedia({ ...FINE });
  sortByEmail();
  const [one, two] = [byMail(100), byMail(200)];
  const edited = { ...one[0], email: 'a@example.com' };
  const [first, second] = [{ customers: [edited, ...one.slice(1)], total: 57 }, { customers: two, total: 57 }];
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(edited);
  const searchPage = renderEditable(update, { customers: one, total: 57 }, second, ...(failing === 2 ? [first] : []), new Error('Offline'), first, second);
  await screen.findByTestId('customers-row-100');
  measure(600, 500);
  await screen.findByTestId('customers-row-200');
  saveEdit('100', 'email@example.com', 'a@example.com');
  await editorClosed();
  expect(await screen.findByText("More customers couldn't be loaded.")).not.toBeNull();
  expect(screen.queryByTestId('customers-error')).toBeNull();
  expect(screen.getByTestId('customer-email-a@example.com')).not.toBeNull();
  expect(rowIds()).toEqual(ids(one, two));
  expect(searchPage.mock.calls.slice(2)).toEqual(emailPages.slice(0, failing));
  fireEvent.click(screen.getByTestId('customers-more-retry'));
  await waitFor(() => expect(searchPage.mock.calls.slice(2 + failing)).toEqual(emailPages.slice(0, 2)));
  await waitFor(() => expect(screen.queryByTestId('data-table-sync-active')).toBeNull());
  expect(screen.queryByText("More customers couldn't be loaded.")).toBeNull();
  expect(rowIds()).toEqual(ids(one, two));
});

test('after a save whose pages could not be read again a press asks the store, although every match was loaded', async () => {
  stubMatchMedia({ ...FINE });
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...gee, phone: '456' });
  const searchPage = renderEditable(update, { customers: [gee, ada], total: 2 }, new Error('Offline'));
  await screen.findByTestId('customers-row-7');
  saveEdit('7', 'Phone number', '456');
  await editorClosed();
  await screen.findByText("More customers couldn't be loaded.");
  press('email');
  expect(searchPage.mock.calls.slice(2)).toEqual(emailPages.slice(0, 1));
});

test('an edit after a press on ID reads the pages in the store order they had', async () => {
  stubMatchMedia({ ...FINE });
  sortByEmail();
  localStorage.setItem(areaColumnsKey('customers'), JSON.stringify([{ id: 'id', visible: true }]));
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...gee, phone: '456' });
  const searchPage = renderEditable(update, { customers: [gee, ada], total: 57 });
  await screen.findByTestId('customers-row-7');
  press('id');
  saveEdit('7', 'Phone number', '456');
  await editorClosed();
  expect(searchPage.mock.calls).toEqual([emailPages[0], emailPages[0]]);
});

test("the end of the list reached while a save's page is read asks the next page after it", async () => {
  stubMatchMedia({ ...FINE });
  sortByEmail();
  const [one, two] = [byMail(100), byMail(200)];
  const edited = { ...one[0], phone: '456' };
  const [first, second] = [deferred(), deferred()];
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue(edited);
  const searchPage = renderEditable(update, { customers: one, total: 57 }, first.promise, second.promise);
  await screen.findByTestId('customers-row-100');
  saveEdit('100', 'Phone number', '456');
  await editorClosed();
  measure(600, 500);
  expect(searchPage.mock.calls.slice(1)).toEqual(emailPages.slice(0, 1));
  await first.resolve({ customers: [edited, ...one.slice(1)], total: 57 });
  expect(searchPage.mock.calls.slice(1)).toEqual(emailPages.slice(0, 2));
  await second.resolve({ customers: two, total: 57 });
  expect(rowIds()).toEqual(ids(one, two));
});

test('an edit saved while a first page is on its way loads it again and drops the older answer', async () => {
  stubMatchMedia({ ...FINE });
  const held = deferred();
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...gee, phone: '456' });
  const searchPage = renderEditable(update, { customers: [gee, ada], total: 57 }, held.promise);
  await screen.findByTestId('customers-row-7');
  press('email');
  saveEdit('7', 'Phone number', '456');
  await editorClosed();
  expect(searchPage.mock.calls.slice(1)).toEqual([['', undefined, byEmail], ['', undefined, byEmail]]);
  await held.resolve({ customers: [gee, bea], total: 57 });
  expect(rowIds()).toEqual(['9', '7']);
});

test.each(['answer', 'failure'])("an edit saved while a press loads: the %s of its own first page counts as the press's would", async outcome => {
  stubMatchMedia({ ...FINE });
  const again = deferred();
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...gee, phone: '456' });
  renderEditable(update, { customers: [gee, ada], total: 57 }, new Promise<CustomerPage>(() => {}), again.promise);
  await screen.findByTestId('customers-row-7');
  scrollTo(300, 1200);
  press('email');
  saveEdit('7', 'Phone number', '456');
  await editorClosed();
  expect(screen.getByTestId('customers-body').scrollTop).toBe(300);
  await (outcome === 'answer' ? again.resolve({ customers: [bea], total: 57 }) : again.reject(new Error('Offline')));
  if (outcome === 'failure') return expect(screen.getByTestId('customers-error')).not.toBeNull();
  expect(rowIds()).toEqual(['11']);
  expect(screen.getByTestId('customers-body').scrollTop).toBe(0);
});

test.each(['before', 'during'])('an edit with page 2 asked for %s the save reads page 1 and then page 2 again, and drops the older page', async when => {
  stubMatchMedia({ ...FINE });
  const [page2, again] = [deferred(), deferred()];
  const { update, store } = heldUpdate();
  const searchPage = renderEditable(update, { customers: fullPage, total: 57 }, page2.promise, again.promise);
  await screen.findByTestId('customers-row-100');
  if (when === 'before') measure(600, 500);
  saveEdit('100', 'Phone number', '456');
  if (when === 'during') measure(600, 500);
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', 2, byLast]]);
  await act(async () => { store({ ...fullPage[0], phone: '456' }); });
  await editorClosed();
  expect(searchPage.mock.calls.slice(2)).toEqual([['', undefined, byLast]]);
  await page2.resolve({ customers: [fullPage[0], ada], total: 57 });
  expect(rowIds()).toEqual(fullPage.map(c => c.id));
  expect(searchPage).toHaveBeenCalledTimes(3);
  await again.resolve({ customers: fullPage, total: 57 });
  expect(searchPage.mock.calls.slice(3)).toEqual([['', 2, byLast]]);
});

test('a new first page as tall as the old one asks for its page 2 without a layout, size or scroll event', async () => {
  const again = deferred();
  const searchPage = renderSorted({ customers: fullPage, total: 57 }, new Promise<CustomerPage>(() => {}), again.promise);
  await screen.findByTestId('customers-row-100');
  measure(600, 500);
  press('email');
  expect(searchPage.mock.calls).toEqual([['', undefined, byLast], ['', 2, byLast], ['', undefined, byEmail]]);
  await again.resolve({ customers: fullPage, total: 57 });
  expect(searchPage.mock.calls.slice(3)).toEqual([['', 2, byEmail]]);
});

test('a pressed head keeps the focus when the new first page arrives, and the list starts at its top', async () => {
  const again = deferred();
  renderSorted({ customers: [gee, ada], total: 57 }, again.promise);
  await screen.findByTestId('customers-row-7');
  scrollTo(300, 1200);
  const head = screen.getByTestId('data-table-header-email');
  act(() => head.focus());
  fireEvent.click(head);
  expect(screen.getByTestId('customers-body').scrollTop).toBe(300);
  await again.resolve({ customers: [bea], total: 57 });
  expect(rowIds()).toEqual(['11']);
  expect(screen.getByTestId('data-table-header-email')).toBe(head);
  expect(document.activeElement).toBe(head);
  expect(screen.getByTestId('customers-body').scrollTop).toBe(0);
});

test('a create that answers after Cancel and a cleared search loads the empty search, not the old one', async () => {
  let created!: (customer: Customer) => void;
  const create = vi.fn<CustomerSource['create']>(() => new Promise(resolve => { created = resolve; }));
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>(async query =>
    query ? { customers: [gee, ada], total: 2 } : { customers: [bea], total: 1 });
  render(<><CustomersScreen source={{ search: vi.fn(), searchPage, create }} onBack={vi.fn()} createBlockedReason={undefined} /><PortalHost /></>);
  await screen.findByTestId('customers-row-11');
  fireEvent.change(searchBox(), { target: { value: 'gee' } });
  await screen.findByTestId('customers-row-7');
  fireEvent.click(screen.getByTestId('customers-add-button'));
  fireEvent.change(screen.getByPlaceholderText('email@example.com'), { target: { value: 'new@example.com' } });
  fireEvent.click(screen.getByTestId('customer-form-add'));
  expect(create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId('customer-form-close'));
  await screen.findByTestId('customers-row-7');
  fireEvent.change(searchBox(), { target: { value: '' } });
  await screen.findByTestId('customers-row-11');
  expect(searchPage.mock.calls).toEqual([[''], ['gee'], ['gee'], ['']]);
  await act(async () => { created({ ...gee, id: '12' }); });
  await screen.findByTestId(/^customers-row-\d+$/);
  expect(searchPage.mock.calls.slice(4)).toEqual([['']]);
  expect(rowIds()).toEqual(['11']);
});

test('897: a create that answers late leaves the form opened since open, and loads the list', async () => {
  let created!: (customer: Customer) => void;
  const create = vi.fn<CustomerSource['create']>(() => new Promise(resolve => { created = resolve; }));
  const { search } = await findRows(undefined, { create });
  const email = () => screen.getByPlaceholderText('email@example.com') as HTMLInputElement;
  fireEvent.click(screen.getByTestId('customers-add-button'));
  fireEvent.change(email(), { target: { value: 'gee@example.invalid' } });
  fireEvent.click(screen.getByTestId('customer-form-add'));
  expect(create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId('customer-form-close'));
  expect(screen.queryByTestId('customer-form')).toBeNull();
  fireEvent.click(screen.getByTestId('customers-add-button'));
  fireEvent.change(email(), { target: { value: 'second@example.invalid' } });
  const before = search.mock.calls.length;
  await act(async () => { created(gee); });
  expect(screen.getByText('Gee Four saved')).toBeTruthy();
  expect(screen.getByTestId('customer-form')).toBeTruthy();
  expect(email().value).toBe('second@example.invalid');
  expect(search).toHaveBeenCalledTimes(before + 1);
});

test('a save whose reload fails over an empty list says so, and Try again reads page 1', async () => {
  stubMatchMedia({ ...FINE });
  const again = deferred();
  const update = vi.fn<NonNullable<CustomerSource['update']>>().mockResolvedValue({ ...gee, phone: '456' });
  const found = { customers: [gee], total: 1 };
  const searchPage = renderEditable(update, { customers: [bea], total: 1 }, found, again.promise, new Error('Offline'), found);
  await screen.findByTestId('customers-row-11');
  fireEvent.change(searchBox(), { target: { value: 'gee' } });
  await screen.findByTestId('customers-row-7');
  saveEdit('7', 'Phone number', '456');
  await editorClosed();
  // The row is opened again before the first reload answers without it.
  fireEvent.click(within(screen.getByTestId('customers-row-7')).getByTestId('customer-open-button'));
  await again.resolve({ customers: [], total: 0 });
  expect(screen.getByTestId('no-data-message-title').textContent).toBe('No customers match your search');
  fireEvent.change(within(screen.getByTestId('edit-customer-dialog')).getByPlaceholderText('Phone number'), { target: { value: '789' } });
  fireEvent.click(screen.getByTestId('customer-editor-save'));
  await editorClosed();
  expect((await screen.findByTestId('customers-error')).textContent).toBe("Could not reach the store's customers: Offline");
  await act(async () => {});
  fireEvent.click(screen.getByTestId('customers-retry'));
  await screen.findByTestId('customers-row-7');
  expect(screen.queryByTestId('customers-error')).toBeNull();
  expect(searchPage.mock.calls.slice(1)).toEqual(Array(4).fill(['gee', undefined, byLast]));
});
