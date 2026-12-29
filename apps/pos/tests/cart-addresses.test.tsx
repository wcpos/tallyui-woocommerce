import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMemo, useState } from 'react';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { CustomerAddress, ServerCapabilities, StoreSettings } from '@tallyui/core';
import { catalogueEntries, saleTaxContexts, TaxProvider, taxProviderProps, useSale, woocommerceDiscountCodes } from '@tallyui/pos';
import type { CustomerSummary } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CartCustomer } from '../components/cart-customer';
import { SaleScreen } from '../components/sale-screen';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { classesOf } from './classes-of';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';

type Sale = ReturnType<typeof useSale>;

const connector = createWooCommerceConnector();
const traits = connector.traits.product;
// One taxable line of $10.00 net.
const [entry] = catalogueEntries([{ ...products[0], price: '10.00', regular_price: '10.00' }], traits, { currency: 'USD' });
const taxRounding = { granularity: 'woocommerce', roundAtSubtotal: false } as const;
const rate = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
// The shop is in the US (10 %); the table also holds DE at 20 %.
const taxed: StoreSettings = {
  ...noTaxSettings, taxBasedOn: 'billing', taxRounding,
  baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
  taxRatesPpm: { default: 100000 },
  taxRates: { standard: [{ id: 1, code: 'US-TAX-1', label: 'Tax', rate: '10.0000', priority: 1, compound: false, shipping: true }] },
  taxRateTable: [{ ...rate, id: 1, country: 'US', rate: '10.0000', name: 'Tax' }, { ...rate, id: 2, country: 'DE', rate: '20.0000', name: 'MwSt' },
    // A city as long as the longest the library sends.
    { ...rate, id: 3, country: 'DE', cities: ['X'.repeat(255)], rate: '5.0000', name: 'Stadt' }],
};
const discountCodes = woocommerceDiscountCodes.createDiscountCodes({
  find: async code => code === 'save10' ? { id: 1, code, discount_type: 'percent', amount: '10' } : null,
  productCategories: async () => new Map(),
});
const local: CustomerSummary = { id: '7', name: 'Ann Lee', billing: { country: 'US', city: 'Reno', email: 'ann@example.invalid' } };
const german: CustomerSummary = { id: '8', name: 'Bo Kern', billing: { country: 'DE', city: 'Bonn' } };
const source = { search: vi.fn(async () => []), create: vi.fn() };

const UNREAD = "The till could not read whether this store takes an address with a sale. Check the connection, then reload the till. If this stays, update the store's WCPOS plugin.";
const COUPON = "This sale has a coupon, so the store's order won't carry the address.";
const VERSION = "This store's plugin only takes an address that sets the tax, so its order won't carry this one.";

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The cart's chip over a real sale with the $10.00 line. `freshRates`: every address gives a new tax context, so every change taxes again. */
function mount({ orderCreate = 14, taxBasedOn = 'billing', customer, freshRates = false }: {
  orderCreate?: number; taxBasedOn?: StoreSettings['taxBasedOn']; customer?: CustomerSummary; freshRates?: boolean;
} = {}) {
  const settings = { ...taxed, taxBasedOn };
  const till = {
    sale: undefined as unknown as Sale,
    /** Set: the next setAddresses is refused with this as the sale's error. */
    refuseWith: undefined as string | null | undefined,
    writes: vi.fn<Sale['setAddresses']>(),
    /** The store's status is read again and gives another version. */
    setOrderCreate: undefined as unknown as (version: number) => void,
    total: () => till.sale.order.totalMinor,
  };
  function Till() {
    const [error, setError] = useState<string | null>(null);
    const [version, setVersion] = useState(orderCreate);
    till.setOrderCreate = setVersion;
    const taxContextFor = useMemo<ReturnType<typeof saleTaxContexts>>(() => {
      const contexts = () => saleTaxContexts(settings, { orderCreateVersion: version });
      return freshRates ? input => contexts()(input) : contexts();
    }, [version]);
    const capabilities = useMemo<ServerCapabilities>(() => ({ orderCreate: version, coupons: true, taxRounding }), [version]);
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities, taxContextFor, discountCodes });
    till.sale = sale;
    const setAddresses: Sale['setAddresses'] = (billing, shipping) => {
      till.writes(billing, shipping);
      if (till.refuseWith === undefined) return sale.setAddresses(billing, shipping);
      setError(till.refuseWith);
      till.refuseWith = undefined;
      return false;
    };
    return <CartCustomer sale={{ ...sale, setAddresses, error: error ?? sale.error }} source={source} onChange={sale.setCustomer} orderCreate={version} />;
  }
  render(<TaxProvider {...taxProviderProps(settings)}><Till /><PortalHost /></TaxProvider>);
  act(() => {
    if (customer) till.sale.setCustomer(customer);
    till.sale.add(entry, traits);
  });
  return till;
}

const openDialog = () => fireEvent.click(screen.getByTestId('cart-customer-address'));
const field = (testID: string) => screen.getByTestId(testID) as HTMLInputElement;
const type = (testID: string, value: string) => fireEvent.change(field(testID), { target: { value } });
function pick(testID: string, country: string) {
  fireEvent.click(screen.getByTestId(testID));
  fireEvent.click(screen.getByTestId(`${testID}-${country}`));
}
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
async function addCoupon(till: ReturnType<typeof mount>) {
  await act(async () => { expect(await till.sale.applyCoupon('save10')).toBeNull(); });
  expect(till.sale.order.coupons).toHaveLength(1);
}

test('rows 1 and 2: a guest is taxed for the billing country typed, and for the shop again with No country', () => {
  const till = mount();
  expect(till.total()).toBe(1100);
  openDialog();
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1200);
  expect(till.sale.order.addresses).toEqual({ billing: { country: 'DE' }, shipping: { country: 'DE' } });
  type('cart-billing-city', 'Bonn');
  expect(till.total()).toBe(1200);
  pick('cart-billing-country', '');
  expect(till.total()).toBe(1100);
  expect(till.sale.order.addresses).toEqual({ billing: { city: 'Bonn' }, shipping: { city: 'Bonn' } });
  type('cart-billing-city', '');
  expect(till.total()).toBe(1100);
  expect(till.sale.order.addresses).toBeUndefined();
  expect(screen.queryByTestId('cart-address-error')).toBeNull();
});

test('row 3: taxed by shipping, a linked shipping address follows the billing country', () => {
  const till = mount({ taxBasedOn: 'shipping', customer: local });
  expect(till.total()).toBe(1100);
  openDialog();
  expect(screen.getByTestId('cart-shipping-linked')).toBeTruthy();
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1200);
  expect(till.sale.taxLocation?.addressUsed).toBe('shipping');
});

test('row 4: taxed by shipping, a different shipping address keeps the tax when billing moves', () => {
  const till = mount({ taxBasedOn: 'shipping', customer: local });
  openDialog();
  press('cart-shipping-different');
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1100);
  expect(till.sale.order.addresses?.billing?.country).toBe('DE');
  expect(till.sale.order.addresses?.shipping?.country).toBe('US');
});

test('row 5: a city without a country keeps the tax and gives no error', () => {
  const till = mount();
  openDialog();
  type('cart-billing-city', 'Bonn');
  expect(till.total()).toBe(1100);
  expect(till.sale.order.addresses?.billing).toEqual({ city: 'Bonn' });
  expect(screen.queryByTestId('cart-address-error')).toBeNull();
});

test('row 6: a store that taxes by its base keeps its tax', () => {
  const till = mount({ taxBasedOn: 'base' });
  openDialog();
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1100);
  expect(till.sale.order.addresses?.billing).toEqual({ country: 'DE' });
  // No coupon, so the address goes to the store.
  expect(screen.queryByTestId('cart-address-coupon')).toBeNull();
});

test('row 7: with a coupon on the sale the dialog says that the order will not carry the address, and still takes it', async () => {
  const till = mount({ taxBasedOn: 'base' });
  await addCoupon(till);
  expect(till.total()).toBe(990); // 10.00 less 10 %, plus 10 %
  openDialog();
  expect(screen.getByTestId('cart-address-coupon').textContent).toBe(COUPON);
  type('cart-billing-city', 'Bonn');
  expect(till.sale.order.addresses?.billing).toEqual({ city: 'Bonn' });
  expect(till.total()).toBe(990);
  expect(screen.getByTestId('cart-address-coupon')).toBeTruthy();
});

test('row 8: the notice comes when the coupon does, and goes with it', async () => {
  const till = mount({ taxBasedOn: 'base' });
  openDialog();
  type('cart-billing-city', 'Bonn');
  expect(screen.queryByTestId('cart-address-coupon')).toBeNull();
  await addCoupon(till);
  expect(till.total()).toBe(990);
  expect(screen.getByTestId('cart-address-coupon').textContent).toBe(COUPON);
  act(() => { till.sale.removeCoupon('save10'); });
  expect(screen.queryByTestId('cart-address-coupon')).toBeNull();
});

test('row 9: a coupon sale taxed by its address carries the address, so there is no notice', async () => {
  const till = mount();
  await addCoupon(till);
  openDialog();
  expect(screen.getByTestId('cart-address-coupon')).toBeTruthy();
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1080); // 10.00 less 10 %, plus 20 %
  expect(screen.queryByTestId('cart-address-coupon')).toBeNull();
});

function expectLocked(till: ReturnType<typeof mount>, sentence: string, total: number) {
  expect(screen.getByTestId('cart-address-locked').textContent).toBe(sentence);
  expect(screen.queryByTestId('cart-address-coupon')).toBeNull();
  // The address stays readable.
  expect(field('cart-billing-city').value).toBe('Bonn');
  expect(field('cart-billing-city').readOnly).toBe(true);
  press('cart-billing-country');
  expect(screen.queryByTestId('cart-billing-country-US')).toBeNull();
  press('cart-shipping-different');
  expect(screen.getByTestId('cart-shipping-linked')).toBeTruthy();
  expect(till.writes).not.toHaveBeenCalled();
  expect(till.total()).toBe(total);
}

test.each([
  ['row 10', 7, 'An address on a sale needs WCPOS 2.0.7 or newer on this store.'],
  ['row 11', 3, UNREAD],
] as const)('%s: at order.create %i the address is locked and the sale has the shop tax', (_, orderCreate, sentence) => {
  const till = mount({ orderCreate, customer: german });
  openDialog();
  expectLocked(till, sentence, 1100);
});

test('row 12: a payment on the sale locks the address', () => {
  const till = mount({ customer: german });
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
  openDialog();
  expectLocked(till, "This sale has a payment on it, so its address can't change.", 1200);
});

test('81d: a locked dialog on a sale with a coupon shows the reason for the lock and no coupon notice', async () => {
  const till = mount({ taxBasedOn: 'base', customer: german });
  await addCoupon(till);
  openDialog();
  expect(screen.getByTestId('cart-address-coupon').textContent).toBe(COUPON);
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
  expectLocked(till, "This sale has a payment on it, so its address can't change.", 990);
});

test('the pin is there for a guest, muted until the billing address has a street, a city or a postcode', () => {
  mount();
  expect(screen.getByRole('button', { name: 'Edit Customer Address' }).getAttribute('data-testid')).toBe('cart-customer-address');
  expect(classesOf('cart-customer-address-icon')).toContain('text-muted-foreground');
  openDialog();
  pick('cart-billing-country', 'DE');
  expect(classesOf('cart-customer-address-icon')).toContain('text-muted-foreground');
  type('cart-billing-city', 'Bonn');
  expect(classesOf('cart-customer-address-icon')).not.toContain('text-muted-foreground');
  cleanup();
  mount({ customer: local });
  expect(classesOf('cart-customer-address-icon')).not.toContain('text-muted-foreground');
});

test('the pin opens the dialog and not the search, the name the search and not the dialog', async () => {
  mount();
  openDialog();
  expect(within(screen.getByTestId('customer-address-dialog')).getByText('Edit Customer Address')).toBeTruthy();
  expect(screen.getByTestId('cart-address-autosaves').textContent).toBe('Changes save to this order');
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  press('customer-address-close');
  expect(screen.queryByTestId('customer-address-dialog')).toBeNull();
  await act(async () => { press('cart-customer-name'); });
  expect(screen.getByTestId('customer-select-panel')).toBeTruthy();
  expect(screen.queryByTestId('customer-address-dialog')).toBeNull();
});

test('opening and closing without typing leaves the sale as it was', () => {
  const till = mount({ customer: local });
  const before = till.sale.order;
  openDialog();
  expect(field('cart-billing-city').value).toBe('Reno');
  press('customer-address-close');
  expect(till.sale.order).toBe(before);
  expect(till.sale.order.addressSource).toBeUndefined();
  expect(till.writes).not.toHaveBeenCalled();
});

test('shipping follows billing while linked, without the email; Different stops it and Same as billing starts it again', () => {
  const till = mount({ customer: local });
  const saved = () => till.sale.order.addresses as { billing?: CustomerAddress; shipping?: CustomerAddress };
  openDialog();
  type('cart-billing-city', 'Elko');
  expect(saved()).toEqual({ billing: { country: 'US', city: 'Elko', email: 'ann@example.invalid' }, shipping: { country: 'US', city: 'Elko' } });
  press('cart-shipping-different');
  type('cart-billing-city', 'Ely');
  expect(saved().billing?.city).toBe('Ely');
  expect(saved().shipping).toEqual({ country: 'US', city: 'Elko' });
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
  press('cart-shipping-same');
  expect(saved().shipping).toEqual({ country: 'US', city: 'Ely' });
  type('cart-billing-city', 'Eureka');
  expect(saved().shipping).toEqual({ country: 'US', city: 'Eureka' });
});

test('81d: a shipping address other than billing opens on Different, and typing in billing leaves it', () => {
  const till = mount({ customer: { ...local, shipping: { country: 'US', city: 'Elko' } } });
  openDialog();
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
  type('cart-billing-city', 'Ely');
  expect(till.sale.order.addresses?.billing).toMatchObject({ country: 'US', city: 'Ely' });
  expect(till.sale.order.addresses?.shipping).toEqual({ country: 'US', city: 'Elko' });
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
});

test.each([
  [null, 'The address was not saved to this sale.'],
  ['Not now.', 'Not now.'],
])('a refused change is shown (sale error: %s), and the fields go back to what the sale holds', (error, sentence) => {
  const till = mount({ customer: local });
  openDialog();
  press('cart-shipping-different');
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  till.refuseWith = error;
  type('cart-shipping-fields-city', 'Elko');
  const alert = screen.getByTestId('cart-address-error');
  expect(alert.textContent).toBe(sentence);
  expect(alert.getAttribute('role')).toBe('alert');
  // The sale still holds billing's copy, so the block is linked again.
  expect(screen.getByTestId('cart-shipping-linked')).toBeTruthy();
  type('cart-billing-city', 'Ely');
  expect(screen.queryByTestId('cart-address-error')).toBeNull();
  expect(till.sale.order.addresses?.shipping).toEqual({ country: 'US', city: 'Ely' });
});

test('the typed value stays in the field while each key stroke taxes the sale again', () => {
  const till = mount({ customer: german, freshRates: true });
  openDialog();
  const city = field('cart-billing-city');
  city.focus();
  for (const value of ['B', 'Be', 'Ber', 'Berlin']) {
    type('cart-billing-city', value);
    expect(field('cart-billing-city')).toBe(city);
    expect(document.activeElement).toBe(city);
    expect(city.value).toBe(value);
    expect(till.sale.order.addresses?.billing).toEqual({ country: 'DE', city: value });
    expect(till.total()).toBe(1200);
  }
});

test('81c row 7: a part longer than 255 is cut as it is typed, so the sale is taxed by the city that is sent', () => {
  const till = mount();
  openDialog();
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1200);
  type('cart-billing-city', 'x'.repeat(300));
  const city = 'x'.repeat(255);
  expect(till.total()).toBe(1050);
  expect(till.sale.order.addresses).toEqual({ billing: { country: 'DE', city }, shipping: { country: 'DE', city } });
  expect(field('cart-billing-city').value).toBe(city);
  expect(till.writes).toHaveBeenLastCalledWith({ country: 'DE', city }, { country: 'DE', city });
});

test.each([
  ['a NUL is left out', 'Bo\0nn', 'Bonn'],
  ['the cut never leaves half a character', `${'x'.repeat(254)}\u{1F600}`, 'x'.repeat(254)],
])('81c: %s', (_, typed, held) => {
  const till = mount();
  openDialog();
  type('cart-billing-city', typed);
  expect(till.sale.order.addresses?.billing).toEqual({ city: held });
  expect(field('cart-billing-city').value).toBe(held);
});

test.each<[string, (till: ReturnType<typeof mount>) => void]>([
  ["row 8: the store's version drops to 7", till => act(() => till.setOrderCreate(7))],
  ['row 9: a payment lands', till => {
    act(() => till.sale.startTender('cash'));
    act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
  }],
])('81c %s while the country list is open: a country picked from it writes nothing', (_, lock) => {
  const till = mount();
  openDialog();
  press('cart-billing-country');
  lock(till);
  expect(screen.getByTestId('cart-address-locked')).toBeTruthy();
  press('cart-billing-country-DE');
  expect(till.writes).not.toHaveBeenCalled();
  expect(till.total()).toBe(1100);
  expect(till.sale.order.addresses).toBeUndefined();
});

const notices = () => ['cart-address-version', 'cart-address-coupon'].map(id => screen.queryByTestId(id)?.textContent ?? null);

test("81c row 10: below version 11 an address that does not set the tax is not sent, and the dialog says so for a customer's own", () => {
  const till = mount({ orderCreate: 8, taxBasedOn: 'base', customer: german });
  openDialog();
  expect(notices()).toEqual([VERSION, null]);
  expect(till.total()).toBe(1100);
});

test('81c rows 10 to 12: no notice without an address, the version notice with one, the coupon notice alone with a coupon', async () => {
  const till = mount({ orderCreate: 8, taxBasedOn: 'base' });
  openDialog();
  expect(notices()).toEqual([null, null]);
  type('cart-billing-city', 'Bonn');
  expect(notices()).toEqual([VERSION, null]);
  await addCoupon(till);
  expect(notices()).toEqual([null, COUPON]);
  act(() => { till.sale.removeCoupon('save10'); });
  type('cart-billing-city', '');
  expect(notices()).toEqual([null, null]);
});

test('81c row 13: there is no notice when an address sets the tax at version 8', () => {
  const till = mount({ orderCreate: 8 });
  openDialog();
  pick('cart-billing-country', 'DE');
  expect(till.total()).toBe(1200);
  expect(notices()).toEqual([null, null]);
});

test('81c row 14: there is no notice when the store takes version 14', () => {
  mount({ taxBasedOn: 'base' });
  openDialog();
  type('cart-billing-city', 'Bonn');
  expect(notices()).toEqual([null, null]);
});

test('the till has the pin in its cart head, and not at the checkout', async () => {
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
  render(<><SaleScreen connector={connector} currency={stores[0].currency} products={products} storeName={stores[0].name}
    cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} storeSettings={taxed} customers={source}
    capabilities={{ orderCreate: 14 }} /><PortalHost /></>);
  expect(within(screen.getByTestId('cart-head')).getByTestId('cart-customer-address')).toBeTruthy();
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await waitFor(() => expect(screen.queryByTestId('cart-customer-address')).toBeNull());
});
