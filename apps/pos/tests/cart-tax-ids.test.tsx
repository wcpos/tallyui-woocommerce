import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useState } from 'react';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { CustomerTaxId, ServerCapabilities, StoreSettings } from '@tallyui/core';
import { catalogueEntries, finalizeOrder, saleTaxContexts, TaxProvider, taxProviderProps, toOrderCreateEnvelope, useSale, woocommerceDiscountCodes } from '@tallyui/pos';
import type { CustomerSummary } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CartCustomer } from '../components/cart-customer';
import { CartTaxIds } from '../components/cart-tax-ids';
import { matchesTaxIdFormat, suggestedTaxIdTypes, TAX_ID_TYPES, taxIdType } from '../lib/customers/tax-id-types';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';

type Sale = ReturnType<typeof useSale>;

const traits = createWooCommerceConnector().traits.product;
// One taxable line of $10.00 net.
const [entry] = catalogueEntries([{ ...products[0], price: '10.00', regular_price: '10.00' }], traits, { currency: 'USD' });
const taxRounding = { granularity: 'woocommerce', roundAtSubtotal: false } as const;
const rate = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
// The shop is in the US (10 %); the table also holds DE at 20 %.
const settings: StoreSettings = {
  ...noTaxSettings, taxBasedOn: 'billing', taxRounding,
  baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
  taxRatesPpm: { default: 100000 },
  taxRates: { standard: [{ id: 1, code: 'US-TAX-1', label: 'Tax', rate: '10.0000', priority: 1, compound: false, shipping: true }] },
  taxRateTable: [{ ...rate, id: 1, country: 'US', rate: '10.0000', name: 'Tax' }, { ...rate, id: 2, country: 'DE', rate: '20.0000', name: 'MwSt' }],
};
const discountCodes = woocommerceDiscountCodes.createDiscountCodes({
  find: async code => code === 'save10' ? { id: 1, code, discount_type: 'percent', amount: '10' } : null,
  productCategories: async () => new Map(),
});
const local: CustomerSummary = { id: '7', name: 'Ann Lee', billing: { country: 'US', city: 'Reno' } };
const german: CustomerSummary = { id: '8', name: 'Bo Kern', billing: { country: 'DE', city: 'Bonn' } };
const nowhere: CustomerSummary = { id: '9', name: 'Cy' };
const own: CustomerTaxId = { type: 'eu_vat', value: 'DE123456789', country: 'DE', label: 'VAT' };
const french: CustomerTaxId = { type: 'eu_vat', value: 'FR12345678901', country: 'FR' };
const source = { search: vi.fn(async () => []), create: vi.fn() };
const DUPLICATE = 'This tax ID is already on this sale.';

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** The cart's chip over a real sale with the $10.00 line, on a store that copies a customer's tax ids to the order. */
function mount(customer?: CustomerSummary, storeCountry?: string, { orderCreate = 14 } = {}) {
  const capabilities: ServerCapabilities = { orderCreate, coupons: true, taxRounding, customerTaxIdsCopied: true };
  const taxContextFor = saleTaxContexts(settings, { orderCreateVersion: orderCreate });
  const till = {
    sale: undefined as unknown as Sale,
    capabilities,
    /** How often the dialog called setTaxIds. */
    writes: 0,
    /** Set: the next setTaxIds is refused with this as the sale's error. */
    refuseWith: undefined as string | undefined,
    /** What the sale holds: its tax ids and their mark. */
    holds: () => [till.sale.order.customer?.taxIds, till.sale.order.customer?.taxIdSource],
  };
  function Till() {
    const [error, setError] = useState<string | null>(null);
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities, taxContextFor, discountCodes });
    till.sale = sale;
    const setTaxIds: Sale['setTaxIds'] = taxIds => {
      till.writes++;
      if (till.refuseWith === undefined) return sale.setTaxIds(taxIds);
      setError(till.refuseWith);
      till.refuseWith = undefined;
      return false;
    };
    return <CartCustomer sale={{ ...sale, setTaxIds, error: error ?? sale.error }} source={source} onChange={sale.setCustomer}
      orderCreate={orderCreate} storeCountry={storeCountry} />;
  }
  render(<TaxProvider {...taxProviderProps(settings)}><Till /><PortalHost /></TaxProvider>);
  act(() => {
    if (customer) till.sale.setCustomer(customer);
    till.sale.add(entry, traits);
  });
  return till;
}

const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const openDialog = () => press('cart-customer-address');
const closeDialog = () => press('customer-address-close');
const row = (index: number, part: string) => `cart-tax-ids-${index}-${part}`;
const field = (testID: string) => screen.getByTestId(testID) as HTMLInputElement;
const type = (testID: string, value: string) => fireEvent.change(field(testID), { target: { value } });
function pick(testID: string, value: string) {
  press(testID);
  press(`${testID}-${value}`);
}
const add = () => press('cart-tax-ids-add');
const shown = (index: number) => ['type', 'country', 'value'].map(part => part === 'type'
  ? screen.getByTestId(row(index, part)).textContent : field(row(index, part)).value);
const absent = (testID: string) => expect(screen.queryByTestId(testID)).toBeNull();

test('81t row 1: Add offers the type and country of the customer, and the ID typed is on the sale at once', () => {
  const till = mount(german);
  expect(till.sale.order.totalMinor).toBe(1200);
  openDialog();
  absent(row(0, 'value'));
  add();
  expect(shown(0)).toEqual(['EU VAT', 'DE', '']);
  expect(till.holds()).toEqual([undefined, undefined]);
  expect(till.writes).toBe(0);
  type(row(0, 'value'), 'D');
  expect(till.writes).toBe(1);
  expect(till.holds()).toStrictEqual([[{ type: 'eu_vat', value: 'D', country: 'DE' }], 'sale']);
  type(row(0, 'value'), 'DE123456789');
  expect(till.writes).toBe(2);
  expect(till.holds()).toStrictEqual([[{ type: 'eu_vat', value: 'DE123456789', country: 'DE' }], 'sale']);
  expect(till.sale.order.totalMinor).toBe(1200);
  absent('cart-tax-ids-error');
});

test.each<[string, CustomerSummary, string | undefined, string[]]>([
  ['the customer\'s country', local, 'GB', ['US EIN', 'US', '']],
  ["the store's without one", nowhere, 'GB', ['UK VAT', 'GB', '']],
  ['neither', nowhere, undefined, ['Other', '', '']],
])('81t row 2: a new row starts from %s', (_, customer, storeCountry, expected) => {
  mount(customer, storeCountry);
  openDialog();
  add();
  expect(shown(0)).toEqual(expected);
});

test("81t row 3: the customer's own ids are shown, and opening and closing leaves the sale as it was", () => {
  const till = mount({ ...german, taxIds: [own] });
  const before = till.sale.order;
  openDialog();
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  closeDialog();
  expect(till.writes).toBe(0);
  expect(till.sale.order).toBe(before);
  expect(till.holds()).toStrictEqual([[own], 'customer']);
});

test('81t row 4: a changed ID keeps its label, and another type drops it and brings its own country', () => {
  const till = mount({ ...german, taxIds: [own] });
  openDialog();
  type(row(0, 'value'), 'DE999999999');
  expect(till.holds()).toStrictEqual([[{ ...own, value: 'DE999999999' }], 'sale']);
  pick(row(0, 'type'), 'gb_vat');
  expect(till.holds()).toStrictEqual([[{ type: 'gb_vat', value: 'DE999999999', country: 'GB' }], 'sale']);
  expect(shown(0)).toEqual(['UK VAT', 'GB', 'DE999999999']);
});

test('81t row 5: Remove takes the ids off this sale', () => {
  const till = mount({ ...german, taxIds: [own] });
  openDialog();
  press(row(0, 'remove'));
  expect(till.holds()).toEqual([undefined, 'sale']);
  absent(row(0, 'value'));
});

test('81t row 6: an emptied ID leaves the sale and its row stays', () => {
  const till = mount({ ...german, taxIds: [own, french] });
  openDialog();
  type(row(0, 'value'), '');
  expect(till.holds()).toStrictEqual([[french], 'sale']);
  expect([shown(0), shown(1)]).toEqual([['EU VAT', 'DE', ''], ['EU VAT', 'FR', 'FR12345678901']]);
});

test('81t row 7: a repeated ID is held once and says so, until it differs again', () => {
  const till = mount({ ...german, taxIds: [own, french] });
  openDialog();
  type(row(1, 'value'), 'DE123456789');
  expect(till.holds()).toStrictEqual([[own], 'sale']);
  expect(screen.getByTestId(row(1, 'duplicate')).textContent).toBe(DUPLICATE);
  absent(row(0, 'duplicate'));
  expect(field(row(1, 'value')).value).toBe('DE123456789');
  type(row(1, 'value'), 'DE1234567890');
  expect(till.holds()).toStrictEqual([[own, { ...french, value: 'DE1234567890' }], 'sale']);
  absent(row(1, 'duplicate'));
});

test('81t row 7: the same value under another type is no repeat', () => {
  const till = mount({ ...german, taxIds: [own, french] });
  openDialog();
  type(row(1, 'value'), 'DE123456789');
  expect(screen.getByTestId(row(1, 'duplicate')).textContent).toBe(DUPLICATE);
  expect(till.holds()).toStrictEqual([[own], 'sale']);
  pick(row(1, 'type'), 'gb_vat');
  absent(row(1, 'duplicate'));
  expect(till.holds()).toStrictEqual([[own, { type: 'gb_vat', value: 'DE123456789', country: 'GB' }], 'sale']);
});

test('81t row 8: half a country is on the screen only', () => {
  const till = mount({ ...german, taxIds: [french] });
  openDialog();
  type(row(0, 'country'), 'd');
  expect(field(row(0, 'country')).value).toBe('D');
  expect(till.holds()).toStrictEqual([[{ type: 'eu_vat', value: french.value }], 'sale']);
  type(row(0, 'country'), 'de');
  expect(field(row(0, 'country')).value).toBe('DE');
  expect(till.holds()).toStrictEqual([[{ ...french, country: 'DE' }], 'sale']);
});

test('81t row 9: an ID that does not look like its type is warned about and held', () => {
  const till = mount(german);
  openDialog();
  add();
  absent(row(0, 'warning'));
  type(row(0, 'value'), '12');
  expect(screen.getByTestId(row(0, 'warning')).textContent).toBe('Does not match EU VAT. Example: DE123456789');
  expect(till.holds()).toStrictEqual([[{ type: 'eu_vat', value: '12', country: 'DE' }], 'sale']);
  pick(row(0, 'type'), 'other');
  absent(row(0, 'warning'));
  expect(till.holds()[0]).toMatchObject([{ type: 'other', value: '12' }]);
});

test('81t row 10: ten rows are the most, and Remove makes room again', () => {
  const till = mount({ ...german, taxIds: Array.from({ length: 10 }, (_, index) => ({ type: 'eu_vat', value: `DE12345678${index}` })) });
  openDialog();
  expect(field(row(9, 'value')).value).toBe('DE123456789');
  absent('cart-tax-ids-add');
  press(row(0, 'remove'));
  expect(till.sale.order.customer?.taxIds).toHaveLength(9);
  add();
  expect(field(row(9, 'value')).value).toBe('');
  absent('cart-tax-ids-add');
});

test('81t row 11: a payment that arrives while the dialog is open locks the rows', () => {
  const till = mount({ ...german, taxIds: [own] });
  openDialog();
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
  expect(screen.getByTestId('cart-address-locked').textContent).toBe("This sale has a payment on it, so its address and tax IDs can't change.");
  expect(field(row(0, 'value')).readOnly).toBe(true);
  expect(field(row(0, 'country')).readOnly).toBe(true);
  press(row(0, 'type'));
  absent(row(0, 'type-gb_vat'));
  for (const button of [row(0, 'remove'), 'cart-tax-ids-add']) {
    expect(screen.getByTestId(button).getAttribute('aria-disabled')).toBe('true');
    press(button);
  }
  absent(row(1, 'value'));
  expect(till.holds()).toStrictEqual([[own], 'customer']);
});

test('81t row 12: a guest sale takes no tax ID, and says why', () => {
  mount();
  openDialog();
  expect(screen.getByTestId('cart-tax-ids-guest').textContent).toBe('A tax ID needs a customer on this sale.');
  absent('cart-tax-ids-add');
});

test('81t row 13: with a coupon the dialog says that the order will not carry the ids changed here', async () => {
  const till = mount({ ...german, taxIds: [own] });
  await act(async () => { expect(await till.sale.applyCoupon('save10')).toBeNull(); });
  openDialog();
  absent('cart-tax-ids-coupon');
  type(row(0, 'value'), 'DE999999999');
  expect(screen.getByTestId('cart-tax-ids-coupon').textContent)
    .toBe("This sale has a coupon, so the store's order won't carry the tax IDs changed here.");
});

test("81t row 14: a refused change shows the reason and the sale's ID again, until one is accepted", () => {
  const till = mount({ ...german, taxIds: [own] });
  openDialog();
  till.refuseWith = 'Not now';
  type(row(0, 'value'), 'DE999999999');
  expect(field(row(0, 'value')).value).toBe('DE123456789');
  expect(screen.getByTestId('cart-tax-ids-error').textContent).toBe('Not now');
  expect(till.holds()).toStrictEqual([[own], 'customer']);
  type(row(0, 'value'), 'DE999999999');
  absent('cart-tax-ids-error');
  expect(till.holds()).toStrictEqual([[{ ...own, value: 'DE999999999' }], 'sale']);
});

test('81t row 15: a typed address and typed ids leave each other alone, also when the sale is taxed again', () => {
  const till = mount(local);
  const typedId = [{ type: 'us_ein', value: '12-3456789', country: 'US' }];
  openDialog();
  type('cart-billing-city', 'Bonn');
  add();
  type(row(0, 'value'), '12-3456789');
  expect(till.sale.order.addresses?.billing).toMatchObject({ country: 'US', city: 'Bonn' });
  expect(till.sale.order.addressSource).toBe('entered');
  expect(till.holds()).toStrictEqual([typedId, 'sale']);
  expect(till.sale.order.totalMinor).toBe(1100);
  pick('cart-billing-country', 'DE');
  expect(till.sale.order.totalMinor).toBe(1200);
  expect(till.holds()).toStrictEqual([typedId, 'sale']);
  expect(shown(0)).toEqual(['US EIN', 'US', '12-3456789']);
});

test('81t row 16: an unfinished row goes with the dialog', () => {
  mount(german);
  openDialog();
  add();
  type(row(0, 'value'), 'DE123456789');
  add();
  expect(field(row(1, 'value')).value).toBe('');
  closeDialog();
  openDialog();
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  absent(row(1, 'value'));
});

test("81t row 17: another customer brings their own ids in place of the typed ones", () => {
  const till = mount(german);
  openDialog();
  add();
  type(row(0, 'value'), 'DE123456789');
  closeDialog();
  act(() => till.sale.setCustomer({ ...local, taxIds: [french] }));
  openDialog();
  expect(shown(0)).toEqual(['EU VAT', 'FR', 'FR12345678901']);
  absent(row(1, 'value'));
  expect(till.holds()).toStrictEqual([[french], 'customer']);
});

// A parked sale that comes back gets its customer first and the typed ids a render later (restoreCart).
test('ids that come onto the sale under the open dialog show in it, and stay with the next change', () => {
  const till = mount(german);
  openDialog();
  act(() => { till.sale.setTaxIds([french]); });
  expect(shown(0)).toEqual(['EU VAT', 'FR', 'FR12345678901']);
  add();
  type(row(1, 'value'), 'DE123456789');
  expect(till.holds()[0]).toStrictEqual([french, { type: 'eu_vat', value: 'DE123456789', country: 'DE' }]);
});

const TOO_OLD = 'Tax IDs on a sale need WCPOS 2.0.7 or newer on this store.';

test.each([8, 11])('81tb row 1: at order.create %i the tax IDs are locked on their own, and the address is not', orderCreate => {
  const till = mount({ ...german, taxIds: [own] }, undefined, { orderCreate });
  openDialog();
  expect(screen.getByTestId('cart-tax-ids-locked').textContent).toBe(TOO_OLD);
  absent('cart-address-locked');
  absent('cart-tax-ids-note');
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  expect(field(row(0, 'value')).readOnly).toBe(true);
  expect(field(row(0, 'country')).readOnly).toBe(true);
  press(row(0, 'type'));
  absent(row(0, 'type-gb_vat'));
  for (const button of [row(0, 'remove'), 'cart-tax-ids-add']) {
    expect(screen.getByTestId(button).getAttribute('aria-disabled')).toBe('true');
    press(button);
  }
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  absent(row(1, 'value'));
  type('cart-billing-city', 'Berlin');
  expect(till.sale.order.addresses?.billing).toMatchObject({ country: 'DE', city: 'Berlin' });
  expect(till.writes).toBe(0);
  expect(till.holds()).toStrictEqual([[own], 'customer']);
});

test('81tb row 1: at order.create 12 the tax IDs are open', () => {
  const till = mount(german, undefined, { orderCreate: 12 });
  openDialog();
  absent('cart-tax-ids-locked');
  expect(screen.getByTestId('cart-tax-ids-note').textContent).toBe('Tax IDs change on this sale only, not on the customer.');
  add();
  type(row(0, 'value'), 'DE123456789');
  expect(till.holds()).toStrictEqual([[{ type: 'eu_vat', value: 'DE123456789', country: 'DE' }], 'sale']);
});

test("81tb row 2: where the whole form is locked only the form says so, and a guest sale has the guest's sentence alone", () => {
  mount(german, undefined, { orderCreate: 7 });
  openDialog();
  expect(screen.getByTestId('cart-address-locked').textContent).toBe('An address or tax ID on a sale needs WCPOS 2.0.7 or newer on this store.');
  absent('cart-tax-ids-locked');
  cleanup();
  mount(undefined, undefined, { orderCreate: 8 });
  openDialog();
  expect(screen.getByTestId('cart-tax-ids-guest').textContent).toBe('A tax ID needs a customer on this sale.');
  absent('cart-tax-ids-locked');
});

test('81tb row 3: a type list that was open when the payment came changes nothing', () => {
  const till = mount({ ...german, taxIds: [own] });
  openDialog();
  press(row(0, 'type'));
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
  press(row(0, 'type-gb_vat'));
  // The sale refuses the change too: the count shows that the dialog did not ask.
  expect(till.writes).toBe(0);
  absent('cart-tax-ids-error');
  expect(till.holds()).toStrictEqual([[own], 'customer']);
});

/** The tax IDs alone, over a sale that takes every list and shows the one it is given: the test decides when a write arrives. */
function rowsOver(first: CustomerTaxId[]) {
  const setTaxIds = vi.fn<Sale['setTaxIds']>(() => true);
  const over = (taxIds: CustomerTaxId[]) => <><CartTaxIds
    sale={{ order: { customer: { ...german, taxIds } }, setTaxIds } as unknown as Sale} country="DE" locked={false} /><PortalHost /></>;
  const { rerender } = render(over(first));
  return { show: (taxIds: CustomerTaxId[]) => rerender(over(taxIds)), written: () => setTaxIds.mock.lastCall![0] };
}

test('81tb row 5: half a country stays when the sale of before the change is drawn once more, and when the change arrives', () => {
  const { show, written } = rowsOver([own]);
  type(row(0, 'country'), 'D');
  expect(field(row(0, 'country')).value).toBe('D');
  show([own]);
  expect(field(row(0, 'country')).value).toBe('D');
  show(written());
  expect(field(row(0, 'country')).value).toBe('D');
});

test('81tb row 5: an added row without an ID stays through both as well', () => {
  const { show, written } = rowsOver([own]);
  add();
  type(row(0, 'country'), 'D');
  for (const taxIds of [[own], written()]) {
    show(taxIds);
    expect([shown(0), shown(1)]).toEqual([['EU VAT', 'D', 'DE123456789'], ['EU VAT', 'DE', '']]);
  }
});

test('81tb row 5: a list from elsewhere is drawn, and so is the written one when it comes back after that', () => {
  const { show, written } = rowsOver([own]);
  type(row(0, 'value'), 'DE999999999');
  const changed = written();
  show(changed);
  show([french]);
  expect(shown(0)).toEqual(['EU VAT', 'FR', 'FR12345678901']);
  show(changed);
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE999999999']);
});

// The library picks the version by what it sends: 11 for a customer's address, 12 for tax IDs. A customer's own IDs are not sent, so
// an untouched sale stays at 11 on a store that takes 14: its order must hold the IDs, marked as the customer's.
test.each<[string, () => void, object, number, object | undefined]>([
  ['untouched IDs are not sent', () => {}, { taxIds: [own], taxIdSource: 'customer' }, 11, undefined],
  ['changed IDs are sent', () => type(row(0, 'value'), 'DE999999999'),
    { taxIds: [{ ...own, value: 'DE999999999' }], taxIdSource: 'sale' }, 12, [{ type: 'eu_vat', value: 'DE999999999', country: 'DE' }]],
  ['removed IDs are sent as an empty list', () => press(row(0, 'remove')), { taxIds: undefined, taxIdSource: 'sale' }, 12, []],
])('81tb row 6: in the order for the store %s', (_, change, stored, sentAt, sent) => {
  const till = mount({ ...german, taxIds: [own] });
  openDialog();
  change();
  closeDialog();
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: 1200 }); });
  const order = finalizeOrder(till.sale.order, { capabilities: till.capabilities });
  expect({ taxIds: order.customer?.taxIds, taxIdSource: order.customer?.taxIdSource }).toStrictEqual(stored);
  // As the outbox sends it: up to the version the store takes.
  const { version, payload } = toOrderCreateEnvelope(order, 'test-device', 1, { maxVersion: till.capabilities.orderCreate });
  expect(version).toBe(sentAt);
  expect(payload.customer?.customerId).toBe('8');
  expect(payload.customer?.taxIds).toStrictEqual(sent);
});

test('the types: label, country of a new row, and an example that matches its own pattern', () => {
  expect(TAX_ID_TYPES.map(({ type, label, country }) => [type, label, country])).toEqual([
    ['eu_vat', 'EU VAT', undefined], ['gb_vat', 'UK VAT', 'GB'], ['au_abn', 'Australia ABN', 'AU'], ['br_cpf', 'Brazil CPF', 'BR'],
    ['br_cnpj', 'Brazil CNPJ', 'BR'], ['in_gst', 'India GSTIN', 'IN'], ['it_cf', 'Italy Codice Fiscale', 'IT'], ['it_piva', 'Italy P. IVA', 'IT'],
    ['es_nif', 'Spain NIF/CIF', 'ES'], ['ar_cuit', 'Argentina CUIT', 'AR'], ['sa_vat', 'Saudi Arabia VAT', 'SA'],
    ['ca_gst_hst', 'Canada GST/HST', 'CA'], ['us_ein', 'US EIN', 'US'], ['other', 'Other', undefined],
  ]);
  for (const { type, example } of TAX_ID_TYPES.filter(({ type }) => type !== 'other')) {
    expect(taxIdType(type)?.pattern?.test(example), type).toBe(true);
    expect(matchesTaxIdFormat(type, ` ${example.toLowerCase()} `), type).toBe(true);
    expect(matchesTaxIdFormat(type, '1'), type).toBe(false);
  }
  expect(matchesTaxIdFormat('other', '1')).toBe(true);
  expect(matchesTaxIdFormat('no_mva', '1')).toBe(true);
});

test.each([['ES', ['es_nif', 'eu_vat']], ['IT', ['it_piva', 'it_cf', 'eu_vat']], ['FR', ['eu_vat']], ['US', ['us_ein']], ['NZ', []], ['', []]])(
  'the types suggested for "%s"', (country, expected) => {
    expect(suggestedTaxIdTypes(country)).toEqual(expected);
  });
