import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorUnauthorizedError, CustomerServiceError } from '@tallyui/core';
import type { Customer, CustomerAddress, CustomerPatch, CustomerTaxId, ServerCapabilities, StoreSettings } from '@tallyui/core';
import { catalogueEntries, saleTaxContexts, TaxProvider, taxProviderProps, useSale, woocommerceDiscountCodes } from '@tallyui/pos';
import type { CustomerSummary } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CartCustomer } from '../components/cart-customer';
import { SaleScreen } from '../components/sale-screen';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { CustomerSource } from '../lib/customers/customer-source';
import { useSaveToCustomer } from '../lib/customers/use-save-to-customer';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { dismissToast, getToasts, type ToastItem } from '../lib/toast/toast';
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
afterEach(() => { act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The cart's chip over a real sale with the $10.00 line. `freshRates`: every address gives a new tax context, so every change taxes again. */
function mount({ orderCreate = 14, taxBasedOn = 'billing', customer, freshRates = false, customers = source, canEdit = true }: {
  orderCreate?: number; taxBasedOn?: StoreSettings['taxBasedOn']; customer?: CustomerSummary; freshRates?: boolean;
  customers?: CustomerSource; canEdit?: boolean;
} = {}) {
  const settings = { ...taxed, taxBasedOn };
  const till = {
    sale: undefined as unknown as Sale,
    /** Set: the next setAddresses is refused with this as the sale's error. */
    refuseWith: undefined as string | null | undefined,
    writes: vi.fn<Sale['setAddresses']>(),
    /** The store's status is read again and gives another version. */
    setOrderCreate: undefined as unknown as (version: number) => void,
    setStatus: undefined as unknown as (status: OnlineStatus) => void,
    /** Another cashier or store. */
    setWho: undefined as unknown as (who: string) => void,
    /** False takes the chip alone away, as the checkout does. */
    showChip: undefined as unknown as (shown: boolean) => void,
    total: () => till.sale.order.totalMinor,
  };
  function Online({ children }: { children: ReactNode }) {
    const [status, setStatus] = useState<OnlineStatus>('online-website-available');
    till.setStatus = setStatus;
    return <OnlineStatusContext.Provider value={{ status }}>{children}</OnlineStatusContext.Provider>;
  }
  function Till() {
    const [error, setError] = useState<string | null>(null);
    const [version, setVersion] = useState(orderCreate);
    till.setOrderCreate = setVersion;
    const [who, setWho] = useState('shop|2');
    till.setWho = setWho;
    const [chip, setChip] = useState(true);
    till.showChip = setChip;
    const taxContextFor = useMemo<ReturnType<typeof saleTaxContexts>>(() => {
      const contexts = () => saleTaxContexts(settings, { orderCreateVersion: version });
      return freshRates ? input => contexts()(input) : contexts();
    }, [version]);
    const capabilities = useMemo<ServerCapabilities>(() => ({ orderCreate: version, coupons: true, taxRounding, customerTaxIdsCopied: true }), [version]);
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities, taxContextFor, discountCodes });
    till.sale = sale;
    const save = useSaveToCustomer({ source: customers, order: sale.order, canEdit, who });
    const setAddresses: Sale['setAddresses'] = (billing, shipping) => {
      till.writes(billing, shipping);
      if (till.refuseWith === undefined) return sale.setAddresses(billing, shipping);
      setError(till.refuseWith);
      till.refuseWith = undefined;
      return false;
    };
    return chip ? <CartCustomer sale={{ ...sale, setAddresses, error: error ?? sale.error }} source={customers} onChange={sale.setCustomer}
      orderCreate={version} save={save} /> : null;
  }
  render(<TaxProvider {...taxProviderProps(settings)}><Online><Till /></Online><PortalHost /></TaxProvider>);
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

test('157t: the billing state is picked from the list of its country, and the sale gets its code', () => {
  const till = mount();
  openDialog();
  pick('cart-billing-country', 'US');
  pick('cart-billing-state', 'CA');
  expect(till.sale.order.addresses?.billing).toEqual({ country: 'US', state: 'CA' });
  expect(field('cart-billing-state').textContent).toBe('California');
});

test('157t: a different shipping address has the state list of its own country, and billing gets no state', () => {
  const till = mount();
  openDialog();
  pick('cart-billing-country', 'US');
  press('cart-shipping-different');
  pick('cart-shipping-fields-country', 'CA');
  pick('cart-shipping-fields-state', 'ON');
  expect(till.sale.order.addresses).toEqual({ billing: { country: 'US' }, shipping: { country: 'CA', state: 'ON' } });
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
  ['row 10', 7, 'An address or tax ID on a sale needs WCPOS 2.0.7 or newer on this store.'],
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
  expectLocked(till, "This sale has a payment on it, so its address and tax IDs can't change.", 1200);
});

test('81d: a locked dialog on a sale with a coupon shows the reason for the lock and no coupon notice', async () => {
  const till = mount({ taxBasedOn: 'base', customer: german });
  await addCoupon(till);
  openDialog();
  expect(screen.getByTestId('cart-address-coupon').textContent).toBe(COUPON);
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
  expectLocked(till, "This sale has a payment on it, so its address and tax IDs can't change.", 990);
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

/** A store that holds one customer (null: none), and answers and keeps what `kept` makes of a save. */
function storeWith(stored: Customer | null, kept = (patch: CustomerPatch) => patch) {
  let held = stored;
  return { ...source, get: vi.fn(async (_id: string) => held),
    update: vi.fn(async (_id: string, { seenTaxIds: _seen, ...patch }: CustomerPatch): Promise<Customer> => held = { ...held!, ...kept(patch) }) };
}
const SAVE = 'cart-address-update-customer';
const saveDisabled = () => screen.getByTestId(SAVE).getAttribute('aria-disabled') === 'true';
const toastShown = () => waitFor(() => expect(getToasts()).toHaveLength(1)).then(() => getToasts()[0]);

test('81b row 9: "Also save to customer" needs a customer, the right to edit customers, and a source that reads and updates one', () => {
  const { get, update } = storeWith(local);
  const all = { customer: local, customers: { ...source, get, update } };
  for (const [options, offered] of [
    [{ ...all, customer: undefined }, false], [{ ...all, canEdit: false }, false],
    [{ ...all, customers: { ...source, get } }, false], [{ ...all, customers: { ...source, update } }, false], [all, true],
  ] as const) {
    mount(options);
    openDialog();
    expect(screen.queryByTestId(SAVE) !== null).toBe(offered);
    cleanup();
  }
});

test('81b row 10: the button waits for something typed, and for the connection', () => {
  const till = mount({ customer: local, customers: storeWith(local) });
  openDialog();
  expect(saveDisabled()).toBe(true);
  type('cart-billing-city', 'Leeds');
  expect(saveDisabled()).toBe(false);
  act(() => till.setStatus('offline'));
  expect(saveDisabled()).toBe(true);
});

test('81b row 11: two quick presses read the customer once, and the button works again after the answer', async () => {
  const store = storeWith(local);
  let answer!: (customer: Customer) => void;
  store.get.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  mount({ customer: local, customers: store });
  openDialog();
  type('cart-billing-city', 'Leeds');
  act(() => { press(SAVE); press(SAVE); });
  expect(store.get).toHaveBeenCalledTimes(1);
  expect(saveDisabled()).toBe(true);
  answer(local);
  expect(await toastShown()).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  await waitFor(() => expect(saveDisabled()).toBe(false));
  expect(store.get).toHaveBeenCalledTimes(1);
  expect(store.update).toHaveBeenCalledTimes(1);
  expect((await saveCity('York')).title).toBe('Ann Lee saved');
  expect(store.get).toHaveBeenCalledTimes(2);
  expect(store.update).toHaveBeenCalledTimes(2);
});

/** Types a city, or another part of the billing address, and saves it to the customer, then closes the dialog. */
const saveCity = (value: string, part = 'city') => saveChange(() => type(`cart-billing-${part}`, value));
async function saveChange(change: () => void) {
  act(() => dismissToast());
  if (!screen.queryByTestId('customer-address-dialog')) openDialog();
  change();
  press(SAVE);
  const shown = await toastShown();
  await waitFor(() => expect(saveDisabled()).toBe(false));
  press('customer-address-close');
  return shown;
}

const different: Partial<ToastItem> = { type: 'warning', title: 'Ann Lee not updated',
  description: "The store holds an address for this customer that isn't the one shown here. Check it in Customers and change it there." };

test('81e row 12: after a save the profile is compared with what the till sent, so a postcode the store rewrote is not replaced unseen', async () => {
  const capitals = (address?: CustomerAddress) => ({ ...address, postcode: address?.postcode?.toUpperCase() });
  const store = storeWith(local, ({ billing, shipping }) => ({ billing: capitals(billing), shipping: capitals(shipping) }));
  mount({ customer: local, customers: store });
  expect((await saveCity('sw1a 1aa', 'postcode')).title).toBe('Ann Lee saved');
  expect(await saveCity('London')).toMatchObject(different);
  expect(store.update).toHaveBeenCalledTimes(1);
});

test('81e row 12b: a store that keeps what it is given takes the next city too, also when the dialog was closed', async () => {
  const store = storeWith(local);
  mount({ customer: local, customers: store });
  expect((await saveCity('Leeds')).title).toBe('Ann Lee saved');
  expect((await saveCity('York')).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls.map(([, patch]) => patch.billing?.city)).toEqual(['Leeds', 'York']);
});

test('81b: the next sale shows the customer without an address, so the one saved from the last sale is not replaced', async () => {
  const store = storeWith({ id: '7', name: 'Ann Lee' });
  const till = mount({ customer: { id: '7', name: 'Ann Lee' }, customers: store });
  expect((await saveCity('Leeds')).title).toBe('Ann Lee saved');
  act(() => till.sale.newSale());
  act(() => till.sale.setCustomer({ id: '7', name: 'Ann Lee' }));
  expect((await saveCity('York')).title).toBe('Ann Lee not updated');
  expect(store.update).toHaveBeenCalledTimes(1);
});

const oslo: Customer = { ...local, billing: { country: 'NO', city: 'Oslo' } };
const failing = (method: 'get' | 'update', cause: Error) => {
  const store = storeWith(local);
  store[method].mockRejectedValue(cause);
  return store;
};
test.each<[string, () => ReturnType<typeof storeWith>, 'paid' | 'closed' | '', Partial<ToastItem>]>([
  ['saved, with a payment on the sale', () => storeWith(local), 'paid', { type: 'success', title: 'Ann Lee saved' }],
  ['gone', () => storeWith(null), '',
    { type: 'warning', title: 'Ann Lee not updated', description: "This customer isn't in the store any more." }],
  ['different, with the dialog closed before the answer', () => storeWith(oslo), 'closed', different],
  ['no permission', () => failing('update', new ConnectorUnauthorizedError('Forbidden', 403)), '', { type: 'error', title: 'Failed to save customer',
    description: "You don't have permission to save customers. An administrator can grant it in WP Admin > POS > Settings > Access." }],
  ['no network', () => failing('get', new CustomerServiceError('network', 'timed out')), '', { type: 'error', title: 'Failed to save customer',
    description: "Could not reach the store's customers: timed out" }],
])('81b row 13: %s: the cashier is told, and the sale keeps its address', async (_, store, state, told) => {
  const till = mount({ customer: local, customers: store() });
  openDialog();
  type('cart-billing-city', 'Leeds');
  if (state === 'paid') {
    act(() => till.sale.startTender('cash'));
    act(() => { till.sale.addTender({ method: 'cash', amountMinor: 500 }); });
    expect(screen.getByTestId('cart-address-locked')).toBeTruthy();
  }
  const { addresses } = till.sale.order;
  expect(addresses?.billing?.city).toBe('Leeds');
  press(SAVE);
  if (state === 'closed') press('customer-address-close');
  expect(getToasts()).toEqual([]);
  const { type: kind, title, description } = await toastShown();
  expect({ type: kind, title, description }).toEqual(told);
  if (state !== 'closed') await waitFor(() => expect(saveDisabled()).toBe(false));
  expect(till.sale.order.addresses).toBe(addresses);
});

/** A store that holds Ann Lee and answers one call of `method` only when told to, with every answer let through to the till. */
function lateStore(method: 'get' | 'update', stored: Customer = local) {
  const store = storeWith(stored);
  let answer!: () => void, fail!: (cause: Error) => void;
  const told = new Promise<void>((resolve, reject) => { answer = resolve; fail = reject; });
  const call = store[method].getMockImplementation() as (id: string, patch?: CustomerPatch) => Promise<Customer>;
  store[method].mockImplementationOnce(async (id: string, patch?: CustomerPatch) => { await told; return call(id, patch); });
  const settle = (end: () => void) => act(async () => { end(); await new Promise(resolve => setTimeout(resolve)); });
  return { store, answer: () => settle(answer), fail: () => settle(() => fail(new CustomerServiceError('network', 'timed out'))) };
}
/** The till with Ann Lee, a city typed and "Also save to customer" pressed once. */
async function pressSave(customers: CustomerSource) {
  const till = mount({ customer: local, customers });
  openDialog();
  type('cart-billing-city', 'Leeds');
  await act(async () => { press(SAVE); });
  expect(getToasts()).toEqual([]);
  return till;
}
/** To the checkout and back: only the chip is mounted again. */
function checkoutAndBack(till: ReturnType<typeof mount>) {
  act(() => till.showChip(false));
  expect(screen.queryByTestId('cart-customer-address')).toBeNull();
  act(() => till.showChip(true));
}

test('81e row 16: a save still waiting after the checkout and back keeps the button disabled until its answer', async () => {
  const { store, answer } = lateStore('get');
  checkoutAndBack(await pressSave(store));
  openDialog();
  expect(saveDisabled()).toBe(true);
  press(SAVE);
  expect(store.get).toHaveBeenCalledTimes(1);
  await answer();
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Ann Lee saved' }]);
  expect(saveDisabled()).toBe(false);
  expect((await saveCity('York')).title).toBe('Ann Lee saved');
  expect(store.get).toHaveBeenCalledTimes(2);
});

test('81e row 17: the address of the last save is still known after the checkout and back', async () => {
  const store = storeWith(local);
  const till = mount({ customer: local, customers: store });
  expect((await saveCity('Leeds')).title).toBe('Ann Lee saved');
  checkoutAndBack(till);
  expect((await saveCity('York')).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls.map(([, patch]) => patch.billing?.city)).toEqual(['Leeds', 'York']);
});

test.each([
  ['row 18: the customer is read', 'get', 'answer', 0],
  ['row 19: the read fails', 'get', 'fail', 0],
  ['row 20: the customer is saved', 'update', 'answer', 1],
] as const)('81e %s after the cashier changed: nothing more is written, and the next cashier is told nothing', async (_, method, end, updates) => {
  const late = lateStore(method);
  const till = await pressSave(late.store);
  expect(late.store[method]).toHaveBeenCalledTimes(1);
  act(() => till.setWho('shop|3'));
  await late[end]();
  expect(late.store.update).toHaveBeenCalledTimes(updates);
  expect(getToasts()).toEqual([]);
  // The save has ended, and the next cashier can save.
  expect(saveDisabled()).toBe(false);
  expect((await saveCity('York')).title).toBe('Ann Lee saved');
});

test('81e row 21: a till that is gone when the customer has been read writes nothing and says nothing', async () => {
  const { store, answer } = lateStore('get');
  await pressSave(store);
  cleanup();
  await answer();
  expect(store.update).not.toHaveBeenCalled();
  expect(getToasts()).toEqual([]);
});

test.each<[string, (till: ReturnType<typeof mount>) => void]>([
  ['another customer is picked', till => till.sale.setCustomer(german)],
  ['a new sale is started', till => till.sale.newSale()],
])('81e row 22: %s while the customer is read: the save still goes to the customer and with the address of the press', async (_, change) => {
  const { store, answer } = lateStore('get');
  const till = await pressSave(store);
  act(() => change(till));
  expect(till.sale.order.customer?.id).not.toBe('7');
  await answer();
  expect(store.update.mock.calls).toEqual([['7', {
    billing: { country: 'US', city: 'Leeds', email: 'ann@example.invalid' }, shipping: { country: 'US', city: 'Leeds' } }]]);
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Ann Lee saved' }]);
});

test('81e row 23: after a failed save the button works again, and a second press saves', async () => {
  const { store, fail } = lateStore('get');
  await pressSave(store);
  await fail();
  expect(getToasts()).toMatchObject([{ type: 'error', title: 'Failed to save customer' }]);
  expect(saveDisabled()).toBe(false);
  act(() => dismissToast());
  press(SAVE);
  expect(await toastShown()).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.update).toHaveBeenCalledTimes(1);
});

const STREET = '12 Main St';
/** The whole call that writes this address to Ann Lee, on both sides, with her email kept on billing. */
const written = (address: CustomerAddress) => ['7', { billing: { ...address, email: 'ann@example.invalid' }, shipping: address }];
const withStreet = written({ country: 'US', city: 'Reno', address1: STREET });
const withBoth = written({ country: 'US', city: 'Reno', address1: STREET, postcode: '89501' });
/** The till's list still holds the customer as they were before the save. */
const pickOldCopy = (till: ReturnType<typeof mount>) => act(() => till.sale.setCustomer(local));

test.each<[string, (till: ReturnType<typeof mount>, store: ReturnType<typeof storeWith>) => void | Promise<void>, [string, string], string, unknown[]]>([
  ['row 2: a second part typed after a save', () => {}, ['89501', 'postcode'], 'Ann Lee saved', [withStreet, withBoth]],
  ['row 3: the old copy picked again after a save', pickOldCopy, ['89501', 'postcode'], 'Ann Lee not updated', [withStreet]],
  ['row 5: a fresh copy picked again after a save', async (till, store) => {
    const fresh = (await store.get('7'))!;
    expect(fresh.billing?.address1).toBe(STREET);
    act(() => till.sale.setCustomer(fresh));
  }, ['89501', 'postcode'], 'Ann Lee saved', [withStreet, withBoth]],
  ['row 6: another customer, then the old copy, picked after a save', till => {
    act(() => till.sale.setCustomer(german));
    pickOldCopy(till);
  }, ['89501', 'postcode'], 'Ann Lee not updated', [withStreet]],
  ['row 9: the saved street cleared by hand', () => {}, ['', 'address1'], 'Ann Lee saved', [withStreet, written({ country: 'US', city: 'Reno' })]],
  ['row 11: the checkout and back after a save', checkoutAndBack, ['89501', 'postcode'], 'Ann Lee saved', [withStreet, withBoth]],
])('81g %s', async (_, change, [value, part], title, writes) => {
  const store = storeWith(local);
  const till = mount({ customer: local, customers: store });
  expect((await saveCity(STREET, 'address1')).title).toBe('Ann Lee saved');
  await change(till, store);
  expect((await saveCity(value, part)).title).toBe(title);
  expect(store.update.mock.calls).toEqual(writes);
});

test('81g row 10: every part cleared by hand after a save, then a city: the city alone is saved', async () => {
  const store = storeWith(local);
  const till = mount({ customer: local, customers: store });
  expect((await saveCity(STREET, 'address1')).title).toBe('Ann Lee saved');
  openDialog();
  type('cart-billing-address1', '');
  type('cart-billing-city', '');
  pick('cart-billing-country', '');
  expect(till.sale.order.addresses).toEqual({ billing: { email: 'ann@example.invalid' } });
  expect((await saveCity('Leeds')).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls).toEqual([withStreet, written({ city: 'Leeds' })]);
});

test.each<[string, (till: ReturnType<typeof mount>) => void]>([
  ['row 4: the old copy picked again', pickOldCopy],
  ['row 8: a new sale with the old copy', till => { act(() => till.sale.newSale()); pickOldCopy(till); }],
])('81g %s while the customer is read: the first save arrives, and the next one is refused', async (_, change) => {
  const { store, answer } = lateStore('get');
  const till = mount({ customer: local, customers: store });
  openDialog();
  type('cart-billing-address1', STREET);
  await act(async () => { press(SAVE); });
  change(till);
  type('cart-billing-postcode', '89501');
  expect(store.update).not.toHaveBeenCalled();
  await answer();
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Ann Lee saved' }]);
  expect(store.update.mock.calls).toEqual([withStreet]);
  expect(saveDisabled()).toBe(false);
  act(() => dismissToast());
  press(SAVE);
  expect(await toastShown()).toMatchObject(different);
  await waitFor(() => expect(saveDisabled()).toBe(false));
  expect(till.sale.order.addresses?.billing).toEqual({ country: 'US', city: 'Reno', postcode: '89501', email: 'ann@example.invalid' });
  expect(store.update.mock.calls).toEqual([withStreet]);
});

const annElko = { ...local, shipping: { country: 'US', city: 'Elko', address1: '1 Mine Rd' } };
/** What a restore does under the open dialog of a guest's sale: the new sale first, its customer one render later. */
function restoreUnderDialog(customer: CustomerSummary) {
  const store = storeWith(customer);
  const till = mount({ customers: store });
  openDialog();
  act(() => till.sale.newSale());
  act(() => till.sale.setCustomer(customer));
  return store;
}

test('81h: a customer put on the sale under an open dialog keeps a shipping address of their own', async () => {
  const store = restoreUnderDialog(annElko);
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
  expect((await saveCity('Ely')).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls).toEqual([['7', {
    billing: { country: 'US', city: 'Ely', email: 'ann@example.invalid' }, shipping: { country: 'US', city: 'Elko', address1: '1 Mine Rd' } }]]);
});

test('81h: a customer without a shipping address stays linked', async () => {
  const store = restoreUnderDialog(local);
  expect(screen.getByTestId('cart-shipping-linked')).toBeTruthy();
  expect((await saveCity('Ely')).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls).toEqual([written({ country: 'US', city: 'Ely' })]);
});

test("81h: a guest's address form stays the same one while it is typed in", () => {
  const till = mount();
  openDialog();
  const city = field('cart-billing-city');
  for (const value of ['Ely', 'Elko']) {
    type('cart-billing-city', value);
    expect(field('cart-billing-city')).toBe(city);
  }
  expect(till.sale.order.addresses?.billing).toEqual({ city: 'Elko' });
  press('cart-shipping-different');
  type('cart-billing-city', 'Reno');
  expect(till.sale.order.addresses?.billing).toEqual({ city: 'Reno' });
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
});

test("81h: a customer change while an address is being typed shows the new customer's address and keeps nothing typed", () => {
  const till = mount();
  openDialog();
  type('cart-billing-city', 'Ely');
  expect(till.sale.order.addresses?.billing).toEqual({ city: 'Ely' });
  act(() => till.sale.setCustomer(local));
  expect(field('cart-billing-city').value).toBe('Reno');
  expect(till.sale.order.addresses).toBeUndefined();
  type('cart-billing-city', 'Elko');
  expect(till.sale.order.addresses?.billing).toEqual({ ...local.billing, city: 'Elko' });
});

test("81h: a save on one sale says nothing about the next sale's address, also when both are typed in one step", async () => {
  const store = storeWith(local);
  // `freshRates`: only a call that taxes again puts the new address in the same render as the new sale.
  const till = mount({ customer: local, customers: store, freshRates: true });
  expect((await saveCity('Leeds')).title).toBe('Ann Lee saved');
  const { id } = till.sale.order;
  act(() => {
    till.sale.newSale();
    till.sale.setCustomer(local);
    till.sale.setAddresses({ ...local.billing, city: 'York' }, undefined);
    dismissToast();
  });
  expect(till.sale.order.id).not.toBe(id);
  expect(till.sale.order.addresses?.billing?.city).toBe('York');
  openDialog();
  press(SAVE);
  expect(await toastShown()).toMatchObject(different);
  await waitFor(() => expect(saveDisabled()).toBe(false));
  expect(store.update).toHaveBeenCalledTimes(1);
});

const de: CustomerTaxId = { type: 'eu_vat', value: 'DE123456789', country: 'DE' };
const fr: CustomerTaxId = { type: 'eu_vat', value: 'FR12345678901', country: 'FR' };
const ref: CustomerTaxId = { type: 'other', value: 'REF-77', label: 'Member' };
const vera = { id: '7', name: 'Ann Lee', taxIds: [de, ref] };
const removeFirst = () => press('cart-tax-ids-0-remove');
const notOnSale: Partial<ToastItem> = { type: 'warning', title: 'Ann Lee not updated',
  description: "The store holds a tax ID for this customer that wasn't on the sale. Pick the customer again to see it, then make your changes and save, or change it in the store's admin." };
const notTaken: Partial<ToastItem> = { type: 'warning', title: 'Ann Lee saved',
  description: "The tax IDs the store holds now are not the ones on the sale. Check them in the store's admin." };
const addNew = () => { press('cart-tax-ids-add'); type('cart-tax-ids-2-value', 'NEW-1'); };

test('81u row 16: a tax ID changed on the sale is enough for the button', () => {
  mount({ customer: vera, customers: storeWith(vera) });
  openDialog();
  expect(saveDisabled()).toBe(true);
  removeFirst();
  expect(saveDisabled()).toBe(false);
});

test('81u rows 17 and 18: a removed tax ID is removed from the customer, and then the next one, without an address', async () => {
  const store = storeWith(vera);
  mount({ customer: vera, customers: store });
  expect(await saveChange(removeFirst)).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.update.mock.calls).toStrictEqual([['7', { taxIds: [ref], seenTaxIds: [de, ref] }]]);
  expect(await saveChange(removeFirst)).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.update.mock.calls.slice(1)).toStrictEqual([['7', { taxIds: [], seenTaxIds: [ref] }]]);
});

test('81u row 19: a tax ID the sale does not show is not lost, and picking the customer again shows it', async () => {
  const all = { ...vera, taxIds: [de, ref, fr] };
  const store = storeWith(all);
  const till = mount({ customer: vera, customers: store });
  expect(await saveChange(removeFirst)).toMatchObject(notOnSale);
  expect(store.update).not.toHaveBeenCalled();
  act(() => till.sale.setCustomer(all));
  expect((await saveChange(removeFirst)).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls).toStrictEqual([['7', { taxIds: [ref, fr], seenTaxIds: [de, ref, fr] }]]);
});

test('81u row 20: the tax IDs seen on the last sale do not count on this one', async () => {
  const store = storeWith(vera);
  const till = mount({ customer: vera, customers: store });
  act(() => till.sale.newSale());
  act(() => till.sale.setCustomer({ id: '7', name: 'Ann Lee' }));
  expect(await saveChange(() => {
    press('cart-tax-ids-add');
    type('cart-tax-ids-0-value', 'NEW-1');
  })).toMatchObject(notOnSale);
  expect(till.sale.order.customer?.taxIds).toMatchObject([{ value: 'NEW-1' }]);
  expect(store.update).not.toHaveBeenCalled();
});

test('81u row 21: a typed address alone sends no tax IDs', async () => {
  const store = storeWith(vera);
  mount({ customer: vera, customers: store });
  expect((await saveCity('Leeds')).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls).toStrictEqual([['7', { billing: { city: 'Leeds' }, shipping: { city: 'Leeds' } }]]);
});

test('81u row 22: after a failed save the sale keeps its tax IDs, and a second press saves them', async () => {
  const store = storeWith(vera);
  store.update.mockRejectedValueOnce(new CustomerServiceError('network', 'timed out'));
  const till = mount({ customer: vera, customers: store });
  expect(await saveChange(removeFirst)).toMatchObject({ type: 'error', title: 'Failed to save customer',
    description: "Could not reach the store's customers: timed out" });
  expect(till.sale.order.customer).toMatchObject({ taxIds: [ref], taxIdSource: 'sale' });
  expect((await saveChange(() => {})).title).toBe('Ann Lee saved');
  expect(store.update.mock.calls[1]).toStrictEqual(['7', { taxIds: [ref], seenTaxIds: [de, ref] }]);
});

test('81u row 23: a tax ID the store keeps is told, and the address sent with it counts as seen', async () => {
  const store = storeWith(vera, ({ taxIds: _taxIds, ...rest }) => rest);
  mount({ customer: vera, customers: store });
  expect(await saveChange(() => { removeFirst(); type('cart-billing-city', 'Leeds'); })).toMatchObject(notTaken);
  expect(await saveCity('York')).toMatchObject(notTaken);
  expect(store.update.mock.calls).toStrictEqual(['Leeds', 'York'].map(city =>
    ['7', { billing: { city }, shipping: { city }, taxIds: [ref], seenTaxIds: [de, ref] }]));
});

test.each(['after', 'before'])("81u row 24: a late answer does not replace what was seen of the next customer, whose tax ID is removed %s it", async when => {
  const { store, answer } = lateStore('update', vera);
  const till = mount({ customer: vera, customers: store });
  openDialog();
  removeFirst();
  await act(async () => { press(SAVE); });
  expect(store.update).toHaveBeenCalledTimes(1);
  const bo = { id: '8', name: 'Bo Kern', taxIds: [fr, ref] };
  act(() => till.sale.setCustomer(bo));
  if (when === 'before') removeFirst();
  await answer();
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Ann Lee saved' }]);
  store.get.mockResolvedValue(bo);
  expect((await saveChange(when === 'after' ? removeFirst : () => {})).type).toBe('success');
  expect(store.update.mock.calls[1]).toStrictEqual(['8', { taxIds: [ref], seenTaxIds: [fr, ref] }]);
});

test.each<[string, () => void, unknown[]]>([
  ['row 30: a city typed after that is saved alone', () => type('cart-billing-city', 'Leeds'), [['7', { billing: { city: 'Leeds' }, shipping: { city: 'Leeds' } }]]],
  ['row 31: a second press writes nothing', () => {}, []],
])('81u a saved list is not sent again when another till changed it. %s', async (_, change, writes) => {
  const store = storeWith(vera);
  mount({ customer: vera, customers: store });
  expect((await saveChange(removeFirst)).title).toBe('Ann Lee saved');
  store.get.mockResolvedValue({ ...vera, taxIds: [] });
  expect(await saveChange(change)).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.get).toHaveBeenCalledTimes(2);
  expect(store.update.mock.calls.slice(1)).toStrictEqual(writes);
});

test('81u row 32: a late answer does not count as seen on the old copy of the same customer picked meanwhile', async () => {
  const { store, answer } = lateStore('update', vera);
  const till = mount({ customer: vera, customers: store });
  openDialog();
  addNew();
  await act(async () => { press(SAVE); });
  act(() => till.sale.setCustomer(vera));
  removeFirst();
  await answer();
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Ann Lee saved' }]);
  expect((await store.get('7'))?.taxIds).toMatchObject([de, ref, { value: 'NEW-1' }]);
  expect(await saveChange(() => {})).toMatchObject(notOnSale);
  expect(store.update).toHaveBeenCalledTimes(1);
});

test('81u row 33: a refusal names the customer of the press, not the one picked since', async () => {
  const { store, answer } = lateStore('get', { ...vera, taxIds: [de, ref, fr] });
  const till = mount({ customer: vera, customers: store });
  openDialog();
  removeFirst();
  await act(async () => { press(SAVE); });
  act(() => till.sale.setCustomer(german));
  await answer();
  expect(getToasts()).toMatchObject([notOnSale]);
  expect(store.update).not.toHaveBeenCalled();
});

test('81u row 34: an ID the store answered with that was never on the sale is not removed by the next save', async () => {
  const store = storeWith(vera, patch => ({ ...patch, taxIds: [...patch.taxIds ?? [], fr] }));
  mount({ customer: vera, customers: store });
  expect(await saveChange(removeFirst)).toMatchObject(notTaken);
  expect(await saveChange(removeFirst)).toMatchObject(notOnSale);
  // This store adds `fr` again on every update, so only the number of updates shows that none removed it.
  expect(store.update).toHaveBeenCalledTimes(1);
  expect((await store.get('7'))?.taxIds).toStrictEqual([ref, fr]);
});

test.each<[string, string, string, string, CustomerTaxId, Partial<ToastItem>, unknown[]]>([
  ['a number the sale has no more is refused', 'value', 'REF-78', 'REF-77', { ...ref, value: 'REF-78' }, notOnSale, []],
  ['a country the sale has no more is replaced', 'country', 'FR', '', { ...ref, country: 'FR' }, { type: 'success', title: 'Ann Lee saved' },
    [['7', { taxIds: [ref], seenTaxIds: [{ ...ref, country: 'FR' }] }]]],
])('81u row 35: the list saved first, back on the sale after a later one was kept without an answer: %s', async (_, part, to, back, later, told, writes) => {
  const store = storeWith(vera), keep = store.update.getMockImplementation()!;
  mount({ customer: vera, customers: store });
  expect((await saveChange(removeFirst)).title).toBe('Ann Lee saved');
  store.update.mockImplementationOnce(async (id, patch) => { await keep(id, patch); throw new CustomerServiceError('network', 'timed out'); });
  expect((await saveChange(() => type(`cart-tax-ids-0-${part}`, to))).type).toBe('error');
  expect((await store.get('7'))?.taxIds).toStrictEqual([later]);
  expect(await saveChange(() => type(`cart-tax-ids-0-${part}`, back))).toMatchObject(told);
  expect(store.update.mock.calls.slice(2)).toStrictEqual(writes);
  expect((await store.get('7'))?.taxIds).toStrictEqual([writes.length ? ref : later]);
});

test("81u row 45: a changed tax ID alone is saved when the store holds another address than the customer's on the sale", async () => {
  const store = storeWith({ ...oslo, ...vera });
  mount({ customer: { ...local, ...vera }, customers: store });
  expect(await saveChange(removeFirst)).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.update.mock.calls).toStrictEqual([['7', { taxIds: [ref], seenTaxIds: [de, ref] }]]);
});

test('81u row 46: a tax ID the sale does not show does not hold back a typed address', async () => {
  const store = storeWith({ ...vera, taxIds: [de, ref, fr] });
  mount({ customer: vera, customers: store });
  expect(await saveCity('Leeds')).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.update.mock.calls).toStrictEqual([['7', { billing: { city: 'Leeds' }, shipping: { city: 'Leeds' } }]]);
});

test('81u row 47: a refusal names a customer without a name by the email', async () => {
  const nameless = { ...vera, name: '', email: 'ann@example.invalid' };
  const store = storeWith({ ...nameless, taxIds: [de, ref, fr] });
  mount({ customer: nameless, customers: store });
  expect(await saveChange(removeFirst)).toMatchObject({ type: 'warning', title: 'ann@example.invalid not updated' });
  expect(store.update).not.toHaveBeenCalled();
});

test('81u row 48: a tax ID added and saved on this sale can be removed by the next save', async () => {
  const store = storeWith(vera);
  mount({ customer: vera, customers: store });
  expect(await saveChange(addNew)).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(await saveChange(() => press('cart-tax-ids-2-remove'))).toMatchObject({ type: 'success', title: 'Ann Lee saved' });
  expect(store.update).toHaveBeenCalledTimes(2);
  expect(store.update.mock.calls[1]).toStrictEqual(['7', { taxIds: [de, ref], seenTaxIds: [de, ref, expect.objectContaining({ value: 'NEW-1' })] }]);
  expect((await store.get('7'))?.taxIds).toStrictEqual([de, ref]);
});

test("81h: a new sale's own shipping address is kept when it arrives together with the new sale", () => {
  // `freshRates`: as above, the addresses come in the same render as the new sale.
  const till = mount({ freshRates: true });
  const { id } = till.sale.order;
  openDialog();
  act(() => {
    till.sale.newSale();
    till.sale.setAddresses({ country: 'US', city: 'Reno' }, { country: 'US', city: 'Elko' });
  });
  expect(till.sale.order.id).not.toBe(id);
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  type('cart-billing-city', 'York');
  expect(till.sale.order.addresses?.billing?.city).toBe('York');
  expect(till.sale.order.addresses?.shipping?.city).toBe('Elko');
});

const elko = { country: 'US', city: 'Elko', address1: '1 Mine Rd' };
/** As restoreUnderDialog, then the addresses typed on the parked sale, one more render later. */
function restoreTyped(customer: CustomerSummary, billing: CustomerAddress, shipping: CustomerAddress) {
  const till = mount({ customers: storeWith(customer) });
  openDialog();
  act(() => till.sale.newSale());
  act(() => till.sale.setCustomer(customer));
  act(() => { expect(till.sale.setAddresses(billing, shipping)).toBe(true); });
  return till;
}

test('897: a typed shipping address that arrives after the customer stays when billing is edited', () => {
  const till = restoreTyped(local, { country: 'US', city: 'Reno' }, elko);
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  expect(field('cart-shipping-fields-city').value).toBe('Elko');
  type('cart-billing-city', 'Ely');
  expect(till.sale.order.addresses?.billing?.city).toBe('Ely');
  expect(till.sale.order.addresses?.shipping).toEqual(elko);
});

test('897: a sale typed as "Same as billing" is linked although its customer has a shipping address', () => {
  const till = restoreTyped(annElko, { country: 'US', city: 'Reno' }, { country: 'US', city: 'Reno' });
  expect(screen.getByTestId('cart-shipping-linked')).toBeTruthy();
  type('cart-billing-city', 'Ely');
  expect(till.sale.order.addresses?.billing?.city).toBe('Ely');
  expect(till.sale.order.addresses?.shipping?.city).toBe('Ely');
});

test('897: a write that changed nothing does not hide the next change from outside', () => {
  const till = mount();
  openDialog();
  type('cart-billing-city', 'Ely');
  press('cart-shipping-different');
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  act(() => { expect(till.sale.setAddresses({ city: 'Reno' }, { city: 'Reno' })).toBe(true); });
  expect(screen.getByTestId('cart-shipping-linked')).toBeTruthy();
});

test('897: a shipping address typed until it equals billing stays its own', () => {
  const till = mount();
  openDialog();
  type('cart-billing-city', 'Elko');
  press('cart-shipping-different');
  const city = field('cart-shipping-fields-city');
  for (const value of ['Elk', 'Elko']) {
    type('cart-shipping-fields-city', value);
    expect(field('cart-shipping-fields-city')).toBe(city);
    expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
    expect(till.sale.order.addresses?.shipping?.city).toBe(value);
  }
  type('cart-billing-city', 'Reno');
  expect(till.sale.order.addresses?.billing?.city).toBe('Reno');
  expect(till.sale.order.addresses?.shipping?.city).toBe('Elko');
});

test('897: two quick shipping changes, the first equal to billing, do not link shipping to billing again', () => {
  const till = mount();
  openDialog();
  type('cart-billing-city', 'Elko');
  press('cart-shipping-different');
  // The field starts as billing's copy, so it is changed first: the same text again would be no write.
  type('cart-shipping-fields-city', 'Elk');
  act(() => { type('cart-shipping-fields-city', 'Elko'); type('cart-shipping-fields-city', 'Reno'); });
  expect(till.writes.mock.calls.slice(-2).map(([, shipping]) => shipping?.city)).toEqual(['Elko', 'Reno']);
  expect(till.sale.order.addresses?.shipping?.city).toBe('Reno');
  expect(screen.queryByTestId('cart-shipping-linked')).toBeNull();
  type('cart-billing-city', 'Ely');
  expect(till.sale.order.addresses?.billing?.city).toBe('Ely');
  expect(till.sale.order.addresses?.shipping?.city).toBe('Reno');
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
