import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMemo, useState } from 'react';
import * as ReactNative from 'react-native';
import { Cart } from '@tallyui/components';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { ServerCapabilities, StoreSettings } from '@tallyui/core';
import { catalogueEntries, createOrderBuilder, finalizeOrder, saleTaxContexts, TaxProvider, taxProviderProps, toOrderCreateEnvelope, useSale, woocommerceDiscountCodes } from '@tallyui/pos';
import type { CustomerSummary, OrderBuilder, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrderDetailsSheet } from '../components/order-details-sheet';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { parkCart } from '../lib/sale/parked-carts';
import { holdsSomething } from '../lib/sale/typed-address';
import { useCartRestore, type RestoreResult } from '../lib/sale/use-cart-restore';
import { dismissToast } from '../lib/toast/toast';
import { openAddMenuItem } from './cart-head-helpers';
import { removeLine } from './cart-line-helpers';
import { memoryStorage } from './memory-storage';
import { parkedTabs } from './open-orders-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';

type Sale = ReturnType<typeof useSale>;

const connector = createWooCommerceConnector();
const traits = connector.traits.product;
// Espresso is one taxable line of $10.00 net.
const catalogue = products.map(product => product.id === 80 ? { ...product, price: '10.00', regular_price: '10.00' } : product);
const [entry] = catalogueEntries(catalogue.filter(({ id }) => id === 80), traits, { currency: 'USD' });
const taxRounding = { granularity: 'woocommerce', roundAtSubtotal: false } as const;
const rate = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
// The shop is in the US (10 %); the table also holds DE at 20 %.
const taxed: StoreSettings = {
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
const german: CustomerSummary = { id: '8', name: 'Bo Kern', billing: { country: 'DE', city: 'Bonn' } };
const NO_COUPON = 'This store cannot take a coupon on a tax exempt sale.';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => { act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The open Order details sheet over a real sale with the $10.00 line, and the library's cart when `cart` is set. */
function mount({ settings = taxed, cart = false }: { settings?: StoreSettings; cart?: boolean } = {}) {
  const till = {
    sale: undefined as unknown as Sale,
    capabilities: {} as ServerCapabilities,
    restore: undefined as unknown as ReturnType<typeof useCartRestore>['restore'],
    /** Set: the next setTaxExempt is refused with this as the sale's error. */
    refuseWith: undefined as string | null | undefined,
    asked: vi.fn<(on: boolean) => void>(),
    set: undefined as unknown as (change: { open?: boolean; canEdit?: boolean; offered?: boolean }) => void,
    total: () => till.sale.order.totalMinor,
  };
  function Till() {
    const [shown, setShown] = useState({ open: true, canEdit: true, offered: true });
    till.set = change => act(() => setShown(now => ({ ...now, ...change })));
    const [error, setError] = useState<string | null>(null);
    const taxContextFor = useMemo(() => saleTaxContexts(settings, { orderCreateVersion: 14 }), []);
    const capabilities = useMemo<ServerCapabilities>(() => ({ orderCreate: 14, coupons: true, taxRounding,
      ...(shown.offered ? { taxExempt: true } : {}) }), [shown.offered]);
    till.capabilities = capabilities;
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities, taxContextFor, discountCodes });
    till.sale = sale;
    till.restore = useCartRestore(sale, catalogue, traits, 'USD').restore;
    const setTaxExempt: Sale['setTaxExempt'] = on => {
      till.asked(on);
      if (till.refuseWith === undefined) return sale.setTaxExempt(on);
      setError(till.refuseWith);
      till.refuseWith = undefined;
      return false;
    };
    return <>
      {cart ? <Cart sale={sale} /> : null}
      <OrderDetailsSheet open={shown.open} onOpenChange={() => {}} side="left" note={sale.order.note} onNoteChange={sale.setNote}
        taxExempt={{ sale: { ...sale, setTaxExempt, error: error ?? sale.error }, canEdit: shown.canEdit }} />
    </>;
  }
  render(<TaxProvider {...taxProviderProps(settings)}><Till /><PortalHost /></TaxProvider>);
  act(() => { till.sale.add(entry, traits); });
  return till;
}

const row = () => screen.queryByTestId('order-details-tax-exempt');
const toggle = () => screen.getByTestId('order-details-tax-exempt-switch');
const press = () => fireEvent.click(toggle());
const checked = () => toggle().getAttribute('aria-checked') === 'true';
const disabled = () => toggle().getAttribute('aria-disabled') === 'true';
const refusal = () => screen.queryByTestId('order-details-tax-exempt-error')?.textContent;
function exempt(till: ReturnType<typeof mount>) {
  expect(till.total()).toBe(1100);
  press();
  expect(checked()).toBe(true);
  expect(till.total()).toBe(1000);
}
/** A $5.00 fee and $3.00 shipping beside the line, both taxed. */
function addCharges(till: ReturnType<typeof mount>) {
  act(() => { till.sale.addFee({ name: 'Service', amountMinor: 500 }); });
  act(() => { till.sale.addShipping({ name: 'Courier', amountMinor: 300 }); });
  expect(till.total()).toBe(1980);
}

test('85 row 1: on takes the tax off the sale, off charges it again', () => {
  const till = mount();
  expect(within(row()!).getByText('Tax exempt')).toBeTruthy();
  expect(screen.getByTestId('order-details-tax-exempt-hint').textContent).toBe('Removes all tax from this order, including fees and shipping.');
  expect(checked()).toBe(false);
  exempt(till);
  expect(till.sale.order.taxExempt).toBe(true);
  press();
  expect(checked()).toBe(false);
  expect(till.total()).toBe(1100);
  expect('taxExempt' in till.sale.order).toBe(false);
});

test('85 row 2: a fee and shipping lose their tax too', () => {
  const till = mount();
  addCharges(till);
  press();
  expect(till.total()).toBe(1800);
});

test.each([['3: a line', true], ['4: an order', false]])('85 row %s discount stays', (_, onLine) => {
  const till = mount();
  act(() => { expect(till.sale.applyDiscount(onLine ? till.sale.order.lineItems[0].id : null, { type: 'percentage', value: 10 })).toBeNull(); });
  expect(till.total()).toBe(990);
  press();
  expect(till.total()).toBe(900);
});

test.each<[string, (sale: Sale) => void]>([
  ['5: a customer', sale => sale.setCustomer(german)],
  ['6: a typed address', sale => { expect(sale.setAddresses({ country: 'DE' }, { country: 'DE' })).toBe(true); }],
])('85 row %s in Germany leaves an exempt sale exempt, and off charges the German tax', (_, change) => {
  const till = mount();
  exempt(till);
  act(() => change(till.sale));
  expect(till.total()).toBe(1000);
  expect(checked()).toBe(true);
  press();
  expect(till.total()).toBe(1200);
});

test('85 row 7: with a coupon the press is refused with the reason', async () => {
  const till = mount();
  await act(async () => { expect(await till.sale.applyCoupon('save10')).toBeNull(); });
  expect(till.total()).toBe(990);
  press();
  expect(till.total()).toBe(990);
  expect(checked()).toBe(false);
  expect(refusal()).toBe(NO_COUPON);
  expect(screen.getByTestId('order-details-tax-exempt-error').getAttribute('role')).toBe('alert');
});

test('85 row 8: a coupon on an exempt sale is refused, and the sale stays exempt', async () => {
  const till = mount();
  exempt(till);
  await act(async () => { expect(await till.sale.applyCoupon('save10')).toBe(NO_COUPON); });
  expect(till.total()).toBe(1000);
  expect(checked()).toBe(true);
});

test('85 row 9: a refusal says why, or that nothing changed; the next accepted press clears it', () => {
  const till = mount();
  till.refuseWith = 'Not now.';
  press();
  expect(refusal()).toBe('Not now.');
  till.refuseWith = null;
  press();
  expect(refusal()).toBe('Tax exempt was not changed on this sale.');
  expect(checked()).toBe(false);
  exempt(till);
  expect(refusal()).toBeUndefined();
});

test('85 row 10: an old refusal is gone when the sheet opens again', () => {
  const till = mount();
  till.refuseWith = 'Not now.';
  press();
  expect(refusal()).toBe('Not now.');
  till.set({ open: false });
  expect(row()).toBeNull();
  till.set({ open: true });
  expect(row()).not.toBeNull();
  expect(refusal()).toBeUndefined();
});

test('85 row 11: a store whose prices include tax has no row', () => {
  mount();
  expect(row()).not.toBeNull();
  cleanup();
  mount({ settings: { ...taxed, pricesIncludeTax: true } });
  expect(screen.getByTestId('order-details-note-row')).toBeTruthy();
  expect(row()).toBeNull();
});

test('85 row 12: a store that does not take it has no row', () => {
  const till = mount();
  expect(row()).not.toBeNull();
  till.set({ offered: false });
  expect(screen.getByTestId('order-details-note-row')).toBeTruthy();
  expect(row()).toBeNull();
});

test('85 row 13: a store that stops taking it leaves the row until the cashier switches it off', () => {
  const till = mount();
  exempt(till);
  till.set({ offered: false });
  expect(checked()).toBe(true);
  press();
  expect(till.total()).toBe(1100);
  expect(row()).toBeNull();
});

test('85 row 14: without the permission the switch is disabled', () => {
  const till = mount();
  expect(disabled()).toBe(false);
  exempt(till);
  press();
  expect(till.asked.mock.calls).toEqual([[true], [false]]);
  till.set({ canEdit: false });
  expect(disabled()).toBe(true);
  expect(screen.getByTestId('order-details-tax-exempt-hint')).toBeTruthy();
  press();
  expect(till.asked).toHaveBeenCalledTimes(2);
  expect(till.total()).toBe(1100);
});

test('85 row 15: a note typed in the same sheet leaves the sale exempt', () => {
  const till = mount();
  exempt(till);
  fireEvent.change(screen.getByTestId('order-details-note'), { target: { value: 'Ring the bell' } });
  expect(till.sale.order.note).toBe('Ring the bell');
  expect(checked()).toBe(true);
  expect(till.total()).toBe(1000);
});

test.each([[true, 1000], [false, 1100]])('85 row 16: exempt %s, the finished sale and its order for the store say so', async (on, total) => {
  const till = mount();
  if (on) exempt(till);
  act(() => till.sale.startTender('cash'));
  act(() => { till.sale.addTender({ method: 'cash', amountMinor: total }); });
  // As the outbox sends it: up to the version the store takes.
  const envelope = (order: PosOrder) => toOrderCreateEnvelope(order, 'test-device', 1, { maxVersion: till.capabilities.orderCreate }).payload;
  expect('taxExempt' in envelope(finalizeOrder(till.sale.order, { capabilities: till.capabilities }))).toBe(on);
  await act(() => till.sale.complete());
  const { stage } = till.sale;
  if (stage.kind !== 'receipt') throw new Error(`the sale is at ${stage.kind}: ${till.sale.error}`);
  expect(stage.order.totalMinor).toBe(total);
  expect(stage.order.taxExempt).toBe(on ? true : undefined);
  expect(envelope(stage.posOrder).taxExempt).toBe(on ? true : undefined);
  expect('taxExempt' in envelope(stage.posOrder)).toBe(on);
});

test('85 row 17: the cart has one Tax exempt row in place of its tax rows', () => {
  const till = mount({ cart: true });
  addCharges(till);
  const taxRows = () => within(screen.getByTestId('cart-footer')).getAllByTestId(/^cart-total-tax-/).map(node => node.textContent);
  expect(taxRows()).toEqual([expect.stringMatching(/^Tax.*\$1\.80$/)]);
  expect(taxRows()[0]).not.toContain('exempt');
  press();
  expect(taxRows()).toEqual(['Tax exempt$0.00']);
});

test('85 row 21: a parked exempt sale with a coupon comes back exempt, and the coupon is the one named', async () => {
  const till = mount();
  exempt(till);
  // Written by hand: no till parks the two together.
  const { id } = till.sale.order;
  const parked = { ...parkCart(till.sale.order), coupons: ['save10'] };
  let back: RestoreResult | undefined;
  // Not awaited inside act, which would hold back the renders the restore steps wait for.
  act(() => { void till.restore(parked, async () => {}).then(result => { back = result; }); });
  await waitFor(() => expect(back).toEqual({ restored: true, problems: [expect.stringContaining(`Coupon save10 was removed: ${NO_COUPON}`)] }));
  expect(till.sale.order.id).not.toBe(id);
  expect(till.sale.order.taxExempt).toBe(true);
  expect(till.sale.order.coupons ?? []).toEqual([]);
  expect(till.total()).toBe(1000);
});

const props: SaleScreenProps = {
  storeSettings: taxed, connector, currency: stores[0].currency, products: catalogue,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2', status: 'ready', onSignOut: () => {},
  customers: { search: vi.fn(async () => []), create: vi.fn() }, capabilities: { orderCreate: 14, taxExempt: true },
};
function showTill(more: Partial<SaleScreenProps> = {}) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<><SaleScreen {...props} {...more} /><PortalHost /><Toaster /></>);
}
const click = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const addEspresso = () => click('product-tile-80');
const checkout = () => screen.getByTestId('cart-checkout').textContent;
const plus = () => act(async () => { click('new-order-tab'); });
const altN = () => act(async () => { fireEvent.keyDown(document.body, { altKey: true, key: '˜', code: 'KeyN' }); });
function openDetails() {
  click('cart-foot-more');
  fireEvent.click(screen.getByText('Order details'));
}
/** A product in the cart, and the sale made exempt in Order details. */
function exemptSale() {
  addEspresso();
  expect(checkout()).toBe('Checkout $11.00');
  openDetails();
  press();
  click('order-details-close');
  expect(checkout()).toBe('Checkout $10.00');
  act(() => dismissToast());
}
// The open sale's tab is named by its order id; without a product + is the tab.
const openTab = () => within(screen.getByTestId('open-order-strip')).getByRole('tab', { selected: true }).getAttribute('data-testid');
/** Returns the tab the sale had before it was emptied. */
function emptiedExemptSale() {
  exemptSale();
  const open = openTab();
  expect(open).not.toBe('new-order-tab');
  removeLine('Espresso');
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  return open;
}

test.each<[string, () => void]>([
  ['a void', () => { openDetails(); click('order-details-void'); }],
  ['the last product taken off', () => removeLine('Espresso')],
])('85 row 23: Undo of %s brings an exempt sale back exempt', async (_, empty) => {
  showTill();
  exemptSale();
  empty();
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  await act(async () => { fireEvent.click(within(screen.getByTestId('success-toast')).getByTestId('toast-action')); });
  await screen.findByLabelText('Edit quantity of Espresso');
  await waitFor(() => expect(checkout()).toBe('Checkout $10.00'));
  openDetails();
  expect(checked()).toBe(true);
}, 20_000);

test('85 row 24: an emptied exempt sale is still exempt with its next product', () => {
  showTill();
  emptiedExemptSale();
  addEspresso();
  expect(checkout()).toBe('Checkout $10.00');
}, 20_000);

test.each([['25: +', plus], ['26: Alt+N', altN]])('85 row %s on an emptied exempt sale starts a taxed one and parks nothing', async (_, startNew) => {
  showTill();
  const before = emptiedExemptSale();
  await startNew();
  expect(parkedTabs()).toEqual([]);
  addEspresso();
  expect(checkout()).toBe('Checkout $11.00');
  expect(openTab()).not.toBe('new-order-tab');
  expect(openTab()).not.toBe(before);
}, 20_000);

test.each([['29: +', plus], ['30: Alt+N', altN]])('85 row %s on an emptied exempt sale with a fee and a note leaves it open', async (_, startNew) => {
  showTill();
  exemptSale();
  openAddMenuItem('fee');
  const form = within(screen.getByTestId('charge-form'));
  fireEvent.change(form.getByLabelText('Fee Name'), { target: { value: 'Service' } });
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '5.00' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  openDetails();
  fireEvent.change(screen.getByTestId('order-details-note'), { target: { value: 'Ring the bell' } });
  click('order-details-close');
  const open = openTab();
  expect(open).not.toBe('new-order-tab');
  removeLine('Espresso');
  const expectKept = () => {
    expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
    expect(openTab()).toBe('new-order-tab');
    expect(within(screen.getByTestId('cart-fee-0')).getByText('Service')).toBeTruthy();
    expect(screen.getByTestId('cart-note-row').textContent).toBe('Ring the bell');
    expect(screen.getByTestId('cart-total-tax-0').textContent).toBe('Tax exempt$0.00');
  };
  expectKept();
  await startNew();
  expect(within(await screen.findByTestId('warning-toast'))
    .getByText('This sale has a fee and a note but no products yet. Add a product to park it.')).toBeTruthy();
  expectKept();
  expect(parkedTabs()).toEqual([]);
  addEspresso();
  expect(openTab()).toBe(open);
  expect(checkout()).toBe('Checkout $15.00');
}, 20_000);

test.each([[false, 'Checkout $22.00'], [true, 'Checkout $20.00']])('85 row 27: an emptied exempt sale gives way to a parked one (exempt: %s)', async (on, total) => {
  showTill();
  if (on) exemptSale(); else addEspresso();
  addEspresso();
  expect(checkout()).toBe(total);
  await plus();
  expect(parkedTabs()).toHaveLength(1);
  emptiedExemptSale();
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await screen.findByLabelText('Edit quantity of Espresso');
  await waitFor(() => expect(checkout()).toBe(total));
  expect(parkedTabs()).toEqual([]);
  expect(screen.queryByTestId('warning-toast')).toBeNull();
  openDetails();
  expect(checked()).toBe(on);
}, 20_000);

// The registry is synthetic here: the real connector offers the exemption only on 1.10.x and 2.0.x stores.
test('85 row 28: the switch follows the permission of a cashier on a 2.1 store', () => {
  for (const granted of [[], ['edit_woocommerce_pos_taxes']]) {
    showTill({ cashier: { known: true, registry: true, granted } });
    addEspresso();
    openDetails();
    expect(disabled()).toBe(!granted.length);
    press();
    expect(checkout()).toBe(granted.length ? 'Checkout $10.00' : 'Checkout $11.00');
    cleanup();
  }
}, 20_000);

test.each<[string, boolean, (builder: OrderBuilder) => void]>([
  ['nothing else', false, () => {}],
  ['a fee', true, builder => builder.addFee({ name: 'Service', amountMinor: 500 })],
  ['a shipping line', true, builder => builder.addShipping({ name: 'Courier', amountMinor: 300 })],
  ['a discount', true, builder => builder.applyOrderDiscount({ type: 'percentage', value: 10 })],
  ['a coupon', true, () => {}],
  ['a note', true, builder => builder.setNote('Ring the bell')],
])('85 row 38: + has something to do on a sale without products that holds %s: always when exempt, %s when taxed', (holds, whenTaxed, change) => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 100000, pricesIncludeTax: false } });
  change(builder);
  // By hand: the builder prices a coupon only on lines.
  const coupons = holds === 'a coupon' ? { coupons: [{ code: 'save10', couponId: '1', discountMinor: 0, discountTaxMinor: 0 }] } : {};
  expect(holdsSomething({ ...builder.getSnapshot(), ...coupons })).toBe(whenTaxed);
  builder.setTaxExempt(true);
  expect(holdsSomething({ ...builder.getSnapshot(), ...coupons })).toBe(true);
});
