// Add new customer in the cart takes company, billing and shipping, and the sale is taxed by what the store saved (#893).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { Customer, CustomerAddress, CustomerInput, ServerCapabilities, StoreSettings } from '@tallyui/core';
import { catalogueEntries, saleTaxContexts, TaxProvider, taxProviderProps, useSale } from '@tallyui/pos';
import type { CustomerSummary } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CartAddMenu } from '../components/cart-add-menu';
import { Toaster } from '../components/toaster';
import { CatalogueContext, NO_CATALOGUE } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { dismissToast } from '../lib/toast/toast';
import { noTaxSettings } from './fixtures/store-settings';
import { openAddMenuItem } from './cart-head-helpers';
import products from './fixtures/products.json';

type Sale = ReturnType<typeof useSale>;

const traits = createWooCommerceConnector().traits.product;
// One taxable line of $10.00 net.
const [entry] = catalogueEntries([{ ...products[0], price: '10.00', regular_price: '10.00' }], traits, { currency: 'USD' });
const taxRounding = { granularity: 'woocommerce', roundAtSubtotal: false } as const;
const capabilities: ServerCapabilities = { orderCreate: 14, coupons: true, taxRounding };
const rate = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
// The shop is in the US (10 %); the table also holds DE at 20 %.
const taxed: StoreSettings = {
  ...noTaxSettings, taxBasedOn: 'billing', taxRounding,
  baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
  taxRatesPpm: { default: 100000 },
  taxRates: { standard: [{ id: 1, code: 'US-TAX-1', label: 'Tax', rate: '10.0000', priority: 1, compound: false, shipping: true }] },
  taxRateTable: [{ ...rate, id: 1, country: 'US', rate: '10.0000', name: 'Tax' }, { ...rate, id: 2, country: 'DE', rate: '20.0000', name: 'MwSt' }],
};
const EMAIL = 'cy@example.invalid';
const BONN: CustomerAddress = { country: 'DE', city: 'Bonn' };
const RENO: CustomerAddress = { country: 'US', city: 'Reno' };
const ADDRESSES = 'customer-form-addresses';

const create = vi.fn<(input: CustomerInput) => Promise<Customer>>();
const customers = { search: vi.fn(async () => []), create };

beforeEach(() => {
  create.mockReset().mockImplementation(async input => ({ id: '9', name: input.firstName ?? input.email, ...input }));
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => { act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); });

/** The cart's + menu over a real sale with the $10.00 line; `typed` is an address the cashier typed on it, `before` its total. */
function mount({ taxBasedOn = 'billing', customer, typed, storeCountry = 'US', before }: {
  taxBasedOn?: StoreSettings['taxBasedOn']; customer?: CustomerSummary; typed?: { billing?: CustomerAddress; shipping?: CustomerAddress };
  storeCountry?: string; before: number;
}) {
  const settings = { ...taxed, taxBasedOn };
  const taxContextFor = saleTaxContexts(settings, { orderCreateVersion: 14 });
  const till = { sale: undefined as unknown as Sale, total: () => till.sale.order.totalMinor };
  function Till() {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities, taxContextFor });
    till.sale = sale;
    return <CartAddMenu side="left" sale={sale} coupons={null} couponsOffered={false} customers={customers} />;
  }
  const catalogue = { store: { address: { country: storeCountry } } } as unknown as Catalogue;
  render(<CatalogueContext.Provider value={{ ...NO_CATALOGUE, catalogue }}>
    <TaxProvider {...taxProviderProps(settings)}><Till /><PortalHost /><Toaster /></TaxProvider>
  </CatalogueContext.Provider>);
  act(() => { till.sale.add(entry, traits); });
  if (customer) act(() => { till.sale.setCustomer(customer); });
  if (typed) act(() => { expect(till.sale.setAddresses(typed.billing, typed.shipping)).toBe(true); });
  expect(till.total()).toBe(before);
  openAddMenuItem('customer');
  return till;
}

const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const field = (testID: string) => screen.getByTestId(testID) as HTMLInputElement;
const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
function pick(testID: string, country: string) {
  press(testID);
  press(`${testID}-${country}`);
}
/** Types the email, saves, and gives what the store was sent. */
async function save() {
  type('email@example.com', EMAIL);
  press('customer-form-add');
  await waitFor(() => expect(screen.queryByTestId('add-customer-dialog')).toBeNull());
  expect(create).toHaveBeenCalledOnce();
  return create.mock.calls[0][0];
}

test('row 1: a name and an email only keep the shop tax, and the sale has the new customer', async () => {
  const till = mount({ before: 1100 });
  type('First name', 'Cy');
  const sent = await save();
  expect(till.total()).toBe(1100);
  expect(till.sale.order.customer?.id).toBe('9');
  expect(sent).toStrictEqual({ email: EMAIL, firstName: 'Cy', billing: { firstName: 'Cy', email: EMAIL }, shipping: { firstName: 'Cy' } });
});

test('row 2: a billing address in Germany taxes the sale by the customer, not by an address of the sale', async () => {
  const till = mount({ before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  await save();
  expect(till.total()).toBe(1200);
  expect(till.sale.order.customer?.billing?.country).toBe('DE');
  expect(till.sale.order.addresses).toBeUndefined();
});

test('row 3: taxed by shipping, "Same as billing" sends the billing country as shipping', async () => {
  const till = mount({ taxBasedOn: 'shipping', before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  expect(screen.getByTestId(`${ADDRESSES}-shipping-linked`)).toBeTruthy();
  const sent = await save();
  expect(till.total()).toBe(1200);
  expect(sent.shipping).toStrictEqual({ country: 'DE' });
});

test.each([
  ['row 4', 'DE', 'US', 1100],
  ['row 5', 'US', 'DE', 1200],
])('%s: taxed by shipping, billing %s with a shipping address of its own in %s gives %i', async (_, billing, shipping, total) => {
  const till = mount({ taxBasedOn: 'shipping', before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, billing);
  press(`${ADDRESSES}-shipping-different`);
  pick(`${ADDRESSES}-shipping-fields-country`, shipping);
  const sent = await save();
  expect(till.total()).toBe(total);
  expect(sent).toStrictEqual({ email: EMAIL, billing: { country: billing, email: EMAIL }, shipping: { country: shipping } });
});

test('row 6: a store that taxes by its own address keeps its tax', async () => {
  const till = mount({ taxBasedOn: 'base', before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  await save();
  expect(till.total()).toBe(1100);
  expect(till.sale.order.customer?.billing?.country).toBe('DE');
});

test('row 7: the sale takes the address the store answered, not the one typed', async () => {
  create.mockResolvedValue({ id: '9', name: 'Cy', email: EMAIL, billing: RENO });
  const till = mount({ before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  const sent = await save();
  expect(sent.billing?.country).toBe('DE');
  expect(till.total()).toBe(1100);
  expect(till.sale.order.customer?.billing).toEqual(RENO);
});

test("row 8: an address typed on a guest's sale is not in the form, and creating the customer replaces it", async () => {
  const till = mount({ typed: { billing: BONN, shipping: BONN }, before: 1200 });
  expect(screen.getByTestId(`${ADDRESSES}-billing-add`)).toBeTruthy();
  expect(screen.getByTestId(`${ADDRESSES}-shipping-add`)).toBeTruthy();
  expect(screen.queryByTestId(`${ADDRESSES}-billing-summary`)).toBeNull();
  expect(screen.queryByTestId(`${ADDRESSES}-shipping-linked`)).toBeNull();
  expect(till.sale.order.addresses).toEqual({ billing: BONN, shipping: BONN });
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, billing: { email: EMAIL } });
  expect(till.sale.order.customer?.id).toBe('9');
  expect(till.sale.order.addresses).toBeUndefined();
  expect(till.total()).toBe(1100);
});

test("row 12: a picked customer's own address is not offered to the new one", async () => {
  const till = mount({ customer: { id: '8', name: 'Bo Kern', billing: BONN }, before: 1200 });
  expect(screen.getByTestId(`${ADDRESSES}-billing-add`)).toBeTruthy();
  expect(screen.getByTestId(`${ADDRESSES}-shipping-add`)).toBeTruthy();
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, billing: { email: EMAIL } });
  expect(till.total()).toBe(1100);
  expect(till.sale.order.customer?.id).toBe('9');
});

test('row 13: company and phone are sent trimmed, and an empty field is not sent', async () => {
  mount({ before: 1100 });
  type('Phone number', ' 12 ');
  type('Last name', '  ');
  // The library's Company field has a label beside it, and no testID, placeholder or accessible name.
  const company = within(screen.getByTestId('customer-form')).getByText('Company').parentElement!.querySelector('input')!;
  fireEvent.change(company, { target: { value: ' Acme ' } });
  expect(await save()).toStrictEqual({ email: EMAIL, phone: '12', company: 'Acme', billing: { email: EMAIL } });
});

test('row 14: an added address starts in the country of the store, and the buttons stay outside the part that scrolls', () => {
  mount({ storeCountry: 'DE', before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  expect(screen.getByTestId(`${ADDRESSES}-billing-country`).textContent).toBe('Germany');
  const body = screen.getByTestId('customer-form-body');
  expect(body.contains(screen.getByTestId('customer-form'))).toBe(true);
  expect(body.contains(screen.getByTestId('customer-form-add'))).toBe(false);
  expect(body.contains(screen.getByTestId('customer-form-close'))).toBe(false);
});

test('row 16: a failed create leaves the typed address on the sale and the form as it was', async () => {
  create.mockRejectedValue(new Error('Offline'));
  const till = mount({ typed: { billing: BONN, shipping: BONN }, before: 1200 });
  press(`${ADDRESSES}-billing-add`);
  fireEvent.change(field(`${ADDRESSES}-billing-city`), { target: { value: 'Ulm' } });
  type('email@example.com', EMAIL);
  press('customer-form-add');
  expect(within(await screen.findByTestId('error-toast')).getByText('Failed to save customer')).toBeTruthy();
  expect(till.total()).toBe(1200);
  expect(till.sale.order.customer).toBeNull();
  expect(till.sale.order.addresses).toEqual({ billing: BONN, shipping: BONN });
  expect((screen.getByPlaceholderText('email@example.com') as HTMLInputElement).value).toBe(EMAIL);
  expect(field(`${ADDRESSES}-billing-city`).value).toBe('Ulm');
});

// As the address dialog leaves it: started from Bo's own address, name and email included, then the city changed.
const BO_BILLING: CustomerAddress = { firstName: 'Bo', email: 'bo@example.invalid', ...BONN };
const BO = { customer: { id: '8', name: 'Bo Kern', billing: BO_BILLING },
  typed: { billing: { ...BO_BILLING, city: 'Ulm' }, shipping: { firstName: 'Bo', country: 'DE', city: 'Ulm' } }, before: 1200 };

test('row 17: an address typed on the sale of a picked customer is not offered to the new one', async () => {
  const till = mount(BO);
  expect(screen.getByTestId(`${ADDRESSES}-billing-add`)).toBeTruthy();
  expect(screen.getByTestId(`${ADDRESSES}-shipping-add`)).toBeTruthy();
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, billing: { email: EMAIL } });
  expect(till.total()).toBe(1100);
  expect(till.sale.order.customer?.id).toBe('9');
  expect(till.sale.order.addresses).toBeUndefined();
});

test('row 18: a failed create keeps the picked customer and the address typed for them on the sale', async () => {
  create.mockRejectedValue(new Error('Offline'));
  const till = mount(BO);
  type('email@example.com', EMAIL);
  press('customer-form-add');
  expect(within(await screen.findByTestId('error-toast')).getByText('Failed to save customer')).toBeTruthy();
  expect(till.sale.order.customer?.id).toBe('8');
  expect(till.sale.order.addresses).toEqual(BO.typed);
  expect(till.total()).toBe(1200);
});

const top = (placeholder: string) => (screen.getByPlaceholderText(placeholder) as HTMLInputElement).value;

test('row 19: a shipping address added before billing follows billing when the form says "Same as billing"', async () => {
  const till = mount({ taxBasedOn: 'shipping', before: 1100 });
  press(`${ADDRESSES}-shipping-add`);
  press(`${ADDRESSES}-billing-add`);
  expect(screen.getByTestId(`${ADDRESSES}-shipping-linked`)).toBeTruthy();
  pick(`${ADDRESSES}-billing-country`, 'DE');
  expect(screen.getByTestId(`${ADDRESSES}-shipping-linked`)).toBeTruthy();
  const sent = await save();
  expect(till.total()).toBe(1200);
  expect(sent).toStrictEqual({ email: EMAIL, billing: { country: 'DE', email: EMAIL }, shipping: { country: 'DE' } });
});

test('row 20: a shipping address of its own, added before billing, stays one', async () => {
  const till = mount({ taxBasedOn: 'shipping', before: 1100 });
  press(`${ADDRESSES}-shipping-add`);
  fireEvent.change(field(`${ADDRESSES}-shipping-city`), { target: { value: 'Reno' } });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  expect(field(`${ADDRESSES}-shipping-fields-city`).value).toBe('Reno');
  const sent = await save();
  expect(till.total()).toBe(1100);
  expect(sent).toStrictEqual({ email: EMAIL, billing: { country: 'DE', email: EMAIL }, shipping: RENO });
});

test('row 21: a company typed at the top goes to billing and to the linked shipping address', async () => {
  const till = mount({ before: 1100 });
  const company = within(screen.getByTestId('customer-form')).getByText('Company').parentElement!.querySelector('input')!;
  fireEvent.change(company, { target: { value: 'Acme' } });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, company: 'Acme',
    billing: { country: 'DE', company: 'Acme', email: EMAIL }, shipping: { country: 'DE', company: 'Acme' } });
  expect(till.total()).toBe(1200);
});

test('row 22: a phone changed in the billing address is the phone of the customer', async () => {
  const till = mount({ before: 1100 });
  type('Phone number', '1');
  press(`${ADDRESSES}-billing-add`);
  expect(field(`${ADDRESSES}-billing-phone`).value).toBe('1');
  fireEvent.change(field(`${ADDRESSES}-billing-phone`), { target: { value: '2' } });
  expect(top('Phone number')).toBe('2');
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, phone: '2', billing: { country: 'US', phone: '2', email: EMAIL }, shipping: { country: 'US', phone: '2' } });
  expect(till.total()).toBe(1100);
});

test('row 22: a phone changed at the top changes in the open billing address', () => {
  mount({ before: 1100 });
  type('Phone number', '1');
  press(`${ADDRESSES}-billing-add`);
  type('Phone number', '3');
  expect(field(`${ADDRESSES}-billing-phone`).value).toBe('3');
});

test('row 22: the phone at the top outlives the billing address, and is in the next one', () => {
  mount({ before: 1100 });
  type('Phone number', '1');
  press(`${ADDRESSES}-billing-add`);
  press(`${ADDRESSES}-billing-remove`);
  expect(top('Phone number')).toBe('1');
  press(`${ADDRESSES}-billing-add`);
  expect(field(`${ADDRESSES}-billing-phone`).value).toBe('1');
});

test('row 24: a shipping address that matches billing only through the phone at the top is Same as billing', async () => {
  const till = mount({ before: 1100 });
  type('Phone number', '1');
  press(`${ADDRESSES}-shipping-add`);
  fireEvent.change(field(`${ADDRESSES}-shipping-phone`), { target: { value: '1' } });
  press(`${ADDRESSES}-billing-add`);
  expect(screen.getByTestId(`${ADDRESSES}-shipping-linked`)).toBeTruthy();
  pick(`${ADDRESSES}-billing-country`, 'DE');
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, phone: '1', billing: { country: 'DE', phone: '1', email: EMAIL }, shipping: { country: 'DE', phone: '1' } });
  expect(till.total()).toBe(1200);
});

test('row 25: a shipping address of its own stays one, also when billing passes through the same text', async () => {
  mount({ before: 1100 });
  press(`${ADDRESSES}-shipping-add`);
  fireEvent.change(field(`${ADDRESSES}-shipping-city`), { target: { value: 'Reno' } });
  press(`${ADDRESSES}-billing-add`);
  fireEvent.change(field(`${ADDRESSES}-billing-city`), { target: { value: 'Reno' } });
  fireEvent.change(field(`${ADDRESSES}-billing-city`), { target: { value: 'Reno Park' } });
  expect(field(`${ADDRESSES}-shipping-fields-city`).value).toBe('Reno');
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, billing: { country: 'US', city: 'Reno Park', email: EMAIL }, shipping: RENO });
});

test('row 26: spaces around the phone and the company reach neither the customer nor its addresses', async () => {
  mount({ before: 1100 });
  type('Phone number', ' 1 ');
  const company = within(screen.getByTestId('customer-form')).getByText('Company').parentElement!.querySelector('input')!;
  fireEvent.change(company, { target: { value: ' Acme ' } });
  press(`${ADDRESSES}-billing-add`);
  const sent = await save();
  expect(sent).toStrictEqual({ email: EMAIL, phone: '1', company: 'Acme',
    billing: { country: 'US', phone: '1', company: 'Acme', email: EMAIL }, shipping: { country: 'US', phone: '1', company: 'Acme' } });
});

test('row 23: a create that answers after Cancel changes no sale and closes nothing', async () => {
  let answer!: (customer: Customer) => void;
  create.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  const till = mount({ before: 1100 });
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'DE');
  type('email@example.com', EMAIL);
  press('customer-form-add');
  expect(create).toHaveBeenCalledOnce();
  press('customer-form-close');
  openAddMenuItem('fee');
  await act(async () => { answer({ id: '9', name: 'Cy', email: EMAIL, billing: BONN }); });
  expect(within(screen.getByTestId('success-toast')).getByText('Cy saved')).toBeTruthy();
  expect(till.sale.order.customer).toBeNull();
  expect(till.total()).toBe(1100);
  expect(screen.getByTestId('add-fee-dialog')).toBeTruthy();
});

test('the errors stay outside the part that scrolls', () => {
  mount({ before: 1100 });
  press('customer-form-add');
  expect(screen.getByTestId('customer-form-body').contains(screen.getByTestId('customer-form-error'))).toBe(false);
});
