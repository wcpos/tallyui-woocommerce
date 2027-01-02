// The cart head's + menu and settings icon (v2 pos/cart/cart-header.tsx, add-cart-items-menu.tsx, add-discount-sheet.tsx).
import { noTaxSettings } from './fixtures/store-settings';
import type { ComponentProps } from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import { ConnectorUnauthorizedError, CustomerServiceError } from '@tallyui/core';
import type { Customer, OrderCreateEnvelope, ServerCapabilities, StoreSettings } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { CREATE_CUSTOMERS_DENIED, CREATE_CUSTOMERS_DENIED_DEMO, DEMO_STORE_HOME, type CashierCapabilities } from '../lib/auth/capabilities';
import type { CustomerSource } from '../lib/customers/customer-source';
import { dismissToast } from '../lib/toast/toast';
import { classesOf } from './classes-of';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { CatalogueContext, NO_CATALOGUE } from '../lib/catalogue/catalogue-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { applyOrderDiscount, openAddMenuItem, sessionsOff } from './cart-head-helpers';
import { takeCash } from './tender-helpers';
// Applying a coupon awaits an RxDB lookup, so the 1 s default async timeout flakes on CI.
configure({ asyncUtilTimeout: 5_000 });

const connector = createWooCommerceConnector();
// The coupon gate (sale-screen couponsOffered) needs coupons, order_create v6 and WooCommerce rounding with rates.
const COUPONS: ServerCapabilities = { orderCreate: 6, coupons: true, multiplePayments: false,
  taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false } };
const wooSettings: StoreSettings = { ...noTaxSettings, taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
  taxRates: { default: [] } };
const couponBase = { usage_count: 0, used_by: [] };
const couponDocs = [
  { uuid: 'c-1', id: 1, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10', ...couponBase },
  { uuid: 'c-3', id: 3, code: 'old', status: 'publish', discount_type: 'percent', amount: '20',
    date_expires: '2020-01-01T00:00:00', date_expires_gmt: '2020-01-01T00:00:00', ...couponBase },
];

let db: Awaited<ReturnType<typeof createTallyDatabase>>;

beforeEach(async () => {
  db = await createTallyDatabase({ connector, name: `cart_add_menu_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  await db.coupons.bulkInsert(couponDocs);
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  sessionsOff();
  // Browse All products: the flat grid these tests tap.
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.close();
});

async function renderTill(capabilities: ServerCapabilities = COUPONS,
  customer: Pick<ComponentProps<typeof SaleScreen>, 'customers' | 'cashier' | 'siteHome'> = {}) {
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '305', totalMinor: 300 } })) }));
  // Only the outbox reads this catalogue: its order.create maximum and custom-line facts. The till below has none.
  const outboxCatalogue = { ...NO_CATALOGUE, catalogue: { capabilities } as unknown as Catalogue };
  render(
    <SessionProvider>
      {/* createTallyDatabase turns on RxDB dev-mode, which refuses a storage without a validator. */}
      <OutboxProvider transportFor={() => ({ send })} storage={wrappedValidateAjvStorage({ storage: getRxStorageMemory() })}>
        <CatalogueContext.Provider value={NO_CATALOGUE}>
          <RegisterProvider>
            <Probe />
            <SaleScreen storeSettings={wooSettings} connector={connector} currency={stores[0].currency} products={products}
              storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
              capabilities={capabilities} couponCollections={{ coupons: db.coupons, products: db.products }} {...customer} />
            <PortalHost />
            <Toaster />
          </RegisterProvider>
        </CatalogueContext.Provider>
      </OutboxProvider>
    </SessionProvider>,
    { wrapper: ({ children }) => <CatalogueContext.Provider value={outboxCatalogue}>{children}</CatalogueContext.Provider> },
  );
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId).toBeTruthy());
  return { send, get register() { return register; } };
}

async function addEspresso() {
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
}

function total() {
  const footer = within(screen.getByTestId('cart-footer'));
  return within(footer.getByText('Total').parentElement!);
}

function addCharge(item: 'misc-product' | 'fee' | 'shipping', name: string, amount: string) {
  openAddMenuItem(item);
  const form = within(within(screen.getByTestId(`add-${item}-dialog`)).getByTestId('charge-form'));
  fireEvent.change(form.getByLabelText(item === 'fee' ? 'Fee Name' : item === 'shipping' ? 'Shipping Method Title' : 'Name'), { target: { value: name } });
  fireEvent.change(form.getByLabelText(item === 'misc-product' ? 'Price' : 'Amount'), { target: { value: amount } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
}

test('the cart head has the + menu and the settings icon; the menu lists v2\'s add items in order', async () => {
  await renderTill();
  const head = within(screen.getByTestId('cart-head'));
  expect(head.getByRole('button', { name: 'Add to cart' }).getAttribute('data-testid')).toBe('cart-add-menu');
  expect(head.getByRole('button', { name: 'Cart settings' }).getAttribute('data-testid')).toBe('cart-settings-button');
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  const menu = within(screen.getByRole('menu'));
  expect(menu.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Add custom item', 'Add Fee', 'Add Discount', 'Add Shipping']);
}, 20_000);

test.each([4, 3])('the charge items are hidden when orderCreate is %s', async orderCreate => {
  await renderTill({ ...COUPONS, orderCreate });
  await addEspresso();
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  expect(screen.getByTestId('cart-add-menu-discount')).not.toBeNull();
  for (const item of ['misc-product', 'fee', 'shipping']) expect(screen.queryByTestId(`cart-add-menu-${item}`)).toBeNull();
}, 20_000);

test.each([
  ['misc-product', 'Add custom item'], ['fee', 'Add Fee'], ['discount', 'Add Discount'], ['shipping', 'Add Shipping'],
] as const)('P-1: %s opens over the products and X and Cancel discard the entry', async (item, title) => {
  await renderTill();
  await addEspresso();
  const id = `add-${item}-dialog`;
  for (const side of ['left', 'right']) {
    if (side === 'right') {
      fireEvent.click(screen.getByTestId('cart-settings-button'));
      fireEvent.click(screen.getByTestId('cart-setting-panel-position-left'));
      fireEvent.click(screen.getByTestId('cart-settings-x'));
    }
    for (const close of ['Close', 'Cancel']) {
      openAddMenuItem(item);
      const panel = screen.getByTestId(id);
      expect(within(panel).getByTestId(`${id}-title`).textContent).toBe(title);
      expect(panel.getAttribute('data-side')).toBe(side);
      expect(classesOf(id)).toEqual(expect.arrayContaining(['h-full', 'w-[512px]']));
      const input = item === 'discount' ? within(panel).getByTestId('discount-amount-input')
        : within(panel).getByLabelText(item === 'misc-product' ? 'Price' : 'Amount');
      fireEvent.change(input, { target: { value: '2' } });
      const button = within(panel).getByRole('button', { name: close });
      if (close === 'Close') expect(button.getAttribute('data-testid')).toBe(`${id}-x`);
      fireEvent.click(button);
      expect(screen.queryByTestId(id)).toBeNull();
      expect(total().getByText('$3.00')).not.toBeNull();
    }
  }
}, 20_000);

test('the sheet lies against the right edge when the products are on the right', async () => {
  await renderTill();
  fireEvent.click(screen.getByTestId('cart-settings-button'));
  fireEvent.click(screen.getByTestId('cart-setting-panel-position-left'));
  fireEvent.click(screen.getByTestId('cart-settings-x'));
  openAddMenuItem('fee');
  const classes = classesOf('add-fee-dialog');
  expect(classes).toEqual(expect.arrayContaining(['right-0', 'border-l']));
  expect(classes).not.toContain('left-0');
  expect(classes).not.toContain('border-r');
}, 20_000);

test('P-2: Add Discount starts at Amount and Percent takes a percentage instead', async () => {
  await renderTill();
  await addEspresso();
  openAddMenuItem('discount');
  fireEvent.change(screen.getByTestId('discount-amount-input'), { target: { value: '2' } });
  fireEvent.click(screen.getByTestId('add-discount-submit'));
  const footer = within(screen.getByTestId('cart-footer'));
  expect(within(footer.getByText('Discount').parentElement!).getByText('−$2.00')).not.toBeNull();
  expect(total().getByText('$1.00')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Remove discount Order discount/ }));
  openAddMenuItem('discount');
  applyOrderDiscount('10');
  expect(total().getByText('$2.70')).not.toBeNull();
}, 20_000);

test('P-3: an amount above the cart value leaves the panel open with a refusal', async () => {
  await renderTill();
  await addEspresso();
  openAddMenuItem('discount');
  applyOrderDiscount('4', 'Amount');
  expect(within(screen.getByTestId('add-discount-dialog')).getByRole('alert').textContent).toBe('The discount is more than the order');
  expect(total().getByText('$3.00')).not.toBeNull();
}, 20_000);

test('each charge form shows its v2 controls', async () => {
  await renderTill(COUPONS);
  openAddMenuItem('fee');
  const fee = within(screen.getByTestId('add-fee-dialog'));
  const unit = within(fee.getByRole('group', { name: 'Amount unit' }));
  expect(unit.getByRole('button', { name: '$' })).not.toBeNull();
  expect(unit.getByRole('button', { name: '%' })).not.toBeNull();
  expect(fee.getByRole('switch', { name: 'Amount Includes Tax' }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(fee.getByRole('button', { name: 'Cancel' }));
  openAddMenuItem('shipping');
  const shipping = within(screen.getByTestId('add-shipping-dialog'));
  expect(shipping.queryByTestId('charge-form-method')).toBeNull();
  expect(shipping.getByRole('switch', { name: 'Amount Includes Tax' })).not.toBeNull();
  expect(shipping.getByRole('switch', { name: 'No tax' })).not.toBeNull();
  fireEvent.click(shipping.getByRole('button', { name: 'Cancel' }));
  openAddMenuItem('misc-product');
  const custom = within(screen.getByTestId('add-misc-product-dialog'));
  expect(custom.queryByRole('group', { name: 'Amount unit' })).toBeNull();
  expect(custom.queryByRole('switch', { name: 'Amount Includes Tax' })).toBeNull();
  fireEvent.click(custom.getByRole('button', { name: '+ SKU' }));
  expect(custom.getByRole('textbox', { name: 'SKU' })).not.toBeNull();
}, 20_000);

test('a negative fee is refused in % and $ mode', async () => {
  await renderTill(COUPONS);
  await addEspresso();
  openAddMenuItem('fee');
  const form = within(screen.getByTestId('add-fee-dialog'));
  const unit = within(form.getByRole('group', { name: 'Amount unit' }));
  fireEvent.click(unit.getByRole('button', { name: '%' }));
  fireEvent.change(form.getByLabelText('Fee Name'), { target: { value: 'Bag' } });
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '-10' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  expect(form.getByText('A fee cannot be negative. Use Add Discount instead.')).not.toBeNull();
  expect(screen.queryByTestId('add-fee-dialog')).not.toBeNull();
  expect(screen.queryByTestId('cart-fee-0')).toBeNull();
  fireEvent.click(unit.getByRole('button', { name: '$' }));
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '-1.00' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  expect(form.getByText('A fee cannot be negative. Use Add Discount instead.')).not.toBeNull();
  expect(screen.queryByTestId('cart-fee-0')).toBeNull();
}, 20_000);

test('Add Shipping has no No tax below orderCreate 6', async () => {
  await renderTill({ ...COUPONS, orderCreate: 5 });
  openAddMenuItem('shipping');
  expect(within(screen.getByTestId('add-shipping-dialog')).getByRole('switch', { name: 'Amount Includes Tax' })).not.toBeNull();
  expect(within(screen.getByTestId('add-shipping-dialog')).queryByRole('switch', { name: 'No tax' })).toBeNull();
}, 20_000);

test('Add Fee, Add Shipping and Add custom item each open a form fixed to their kind and reach the order', async () => {
  await renderTill();
  await addEspresso();
  openAddMenuItem('misc-product');
  const dialog = within(screen.getByTestId('add-misc-product-dialog'));
  expect(dialog.getByTestId('charge-form').getAttribute('role')).toBeNull();
  const form = within(dialog.getByTestId('charge-form'));
  expect(form.queryByRole('button', { name: 'Fee' })).toBeNull();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('add-misc-product-dialog')).toBeNull());
  addCharge('fee', 'Bag', '0.20');
  await waitFor(() => expect(screen.queryByTestId('add-fee-dialog')).toBeNull());
  addCharge('shipping', 'Delivery', '5.00');
  addCharge('misc-product', 'Gift wrap', '3.00');
  const feeRow = within(screen.getByTestId('cart-fee-0'));
  expect(feeRow.getByText('Bag')).not.toBeNull();
  expect(feeRow.getByTestId('cart-charge-total').textContent).toBe('$0.20'); // 4.0.0 4319b3c: Price and Total cells
  expect(screen.queryByTestId('cart-fee-1')).toBeNull();
  const shippingRow = within(screen.getByTestId('cart-shipping-0'));
  expect(shippingRow.getByText('Delivery')).not.toBeNull();
  expect(shippingRow.getByTestId('cart-charge-total').textContent).toBe('$5.00');
  expect(screen.getByLabelText('Edit quantity of Gift wrap')).not.toBeNull();
  expect(total().getByText('$11.20')).not.toBeNull();
}, 20_000);

test.each([true, false])('SaleScreen offers store methods on add and edit, with the same total (method chosen: %s)', async pick => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => String(input).endsWith('/shipping_methods')
    ? Response.json([{ id: 'flat_rate', title: 'Flat rate' }, { id: 'local_pickup', title: 'Local pickup' }])
    : new Response(null, { status: 404 })));
  const { send } = await renderTill();
  await addEspresso();
  openAddMenuItem('shipping');
  const form = within(screen.getByTestId('charge-form'));
  const method = await form.findByTestId('charge-form-method');
  if (pick) {
    fireEvent.click(method);
    expect((await screen.findByTestId('charge-form-method-local_pickup')).textContent).toContain('Local pickup');
    fireEvent.click(screen.getByTestId('charge-form-method-flat_rate'));
  } else expect(method.textContent).not.toContain('Local pickup');
  fireEvent.change(form.getByLabelText('Shipping Method Title'), { target: { value: 'Delivery' } });
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '5.00' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  expect(total().getByText('$8.00')).not.toBeNull();
  const row = within(screen.getByTestId('cart-shipping-0'));
  fireEvent.click(row.getByTestId('cart-line-total'));
  fireEvent.click(row.getByTestId('cart-line-edit'));
  const edit = row.getByTestId('charge-form-method');
  expect(edit.textContent).toContain(pick ? 'Flat rate' : 'Local pickup');
  if (pick) {
    fireEvent.click(edit);
    expect((await screen.findByTestId('charge-form-method-local_pickup')).textContent).toContain('Local pickup');
    fireEvent.click(screen.getByTestId('charge-form-method-flat_rate'));
  }
  fireEvent.click(row.getByTestId('charge-form-cancel'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(800);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const { payload } = send.mock.calls[0][0][0];
  expect(payload.totalMinor).toBe(800);
  expect(payload.shipping).toHaveLength(1);
  expect(payload.shipping![0].methodId).toBe(pick ? 'flat_rate' : 'local_pickup');
}, 20_000);

// PARITY 73: v2's Virtual and Downloadable rows, each only when the store records the fact (ADR-099: order.create 14 and `customLineFacts`).
const FACTS: ServerCapabilities = { ...COUPONS, orderCreate: 14, customLineFacts: { virtual: true, downloadable: true } };

/** Opens Add custom item for a $5.00 Gift card and returns its form. */
function openGiftCard() {
  openAddMenuItem('misc-product');
  const form = within(screen.getByTestId('charge-form'));
  fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Gift card' } });
  fireEvent.change(form.getByLabelText('Price'), { target: { value: '5.00' } });
  return form;
}
const factRows = () => ['virtual', 'downloadable'].filter(fact => screen.queryByTestId(`charge-form-add-${fact}`));

/** Adds the open form's item, pays it in cash and returns the one order the store was sent. */
async function sentOrder(form: ReturnType<typeof openGiftCard>, send: Awaited<ReturnType<typeof renderTill>>['send']) {
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await takeCash(500);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  return send.mock.calls[0][0][0];
}

test('a custom item turned Virtual goes to the store as virtual at order.create 14', async () => {
  const { send } = await renderTill(FACTS);
  const form = openGiftCard();
  expect(factRows()).toEqual(['virtual', 'downloadable']);
  fireEvent.click(form.getByTestId('charge-form-add-virtual'));
  expect(form.getByRole('switch', { name: 'Virtual' }).getAttribute('aria-checked')).toBe('true');
  const { version, payload } = await sentOrder(form, send);
  expect(version).toBe(14);
  expect(payload.lines).toHaveLength(1);
  expect(payload.lines[0].custom).toMatchObject({ virtual: true });
  expect(payload.lines[0].custom).not.toHaveProperty('downloadable');
}, 20_000);

test('a custom item with both facts on goes to the store with both', async () => {
  const { send } = await renderTill(FACTS);
  const form = openGiftCard();
  for (const fact of ['virtual', 'downloadable']) fireEvent.click(form.getByTestId(`charge-form-add-${fact}`));
  const { version, payload } = await sentOrder(form, send);
  expect(version).toBe(14);
  expect(payload.lines[0].custom).toMatchObject({ virtual: true, downloadable: true });
}, 20_000);

test('with both rows left off the order carries neither fact and keeps its version', async () => {
  const { send } = await renderTill(FACTS);
  const form = openGiftCard();
  expect(factRows()).toEqual(['virtual', 'downloadable']);
  // Virtual on and off again hands the till `virtual: false`; Downloadable is not touched.
  fireEvent.click(form.getByTestId('charge-form-add-virtual'));
  fireEvent.click(form.getByRole('switch', { name: 'Virtual' }));
  const { version, payload } = await sentOrder(form, send);
  expect(version).toBe(5);
  expect(payload.lines[0].custom).not.toHaveProperty('virtual');
  expect(payload.lines[0].custom).not.toHaveProperty('downloadable');
}, 20_000);

test('a store that records only virtual gets the Virtual row only', async () => {
  await renderTill({ ...FACTS, customLineFacts: { virtual: true } });
  openGiftCard();
  expect(factRows()).toEqual(['virtual']);
}, 20_000);

test('a store at order.create 14 that lists no facts gets neither row', async () => {
  await renderTill({ ...FACTS, customLineFacts: undefined });
  openGiftCard();
  expect(factRows()).toEqual([]);
}, 20_000);

test('a store below order.create 14 gets neither row, even with the facts listed', async () => {
  await renderTill({ ...FACTS, orderCreate: 13 });
  openGiftCard();
  expect(factRows()).toEqual([]);
}, 20_000);

test.each([true, false])('a $5.00 custom item totals $5.00 (Virtual and Downloadable on: %s)', async on => {
  await renderTill(FACTS);
  const form = openGiftCard();
  if (on) for (const fact of ['virtual', 'downloadable']) fireEvent.click(form.getByTestId(`charge-form-add-${fact}`));
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  await screen.findByLabelText('Edit quantity of Gift card');
  expect(total().getByText('$5.00')).not.toBeNull();
}, 20_000);

test('Quick discount applies an order discount and closes the dialog', async () => {
  await renderTill();
  await addEspresso();
  openAddMenuItem('discount');
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  // v2's pos_cart.add_discount, the same words as the menu item.
  expect(dialog.getByRole('heading', { name: 'Add Discount' })).not.toBeNull();
  expect(dialog.getByTestId('add-discount-kind-quick').getAttribute('aria-checked')).toBe('true');
  expect(dialog.getByTestId('add-discount-kind-coupon').getAttribute('aria-checked')).toBe('false');
  applyOrderDiscount('10');
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
  expect(screen.getByRole('button', { name: /^Remove discount Order discount 10%/ })).not.toBeNull();
  expect(total().getByText('$2.70')).not.toBeNull();
}, 20_000);

test('the Add Discount kind switch is v2\'s segmented control', async () => {
  await renderTill();
  await addEspresso();
  openAddMenuItem('discount');
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  // v2 pos/cart/add-discount-sheet.tsx:22-34: a SegmentedControl `add-discount-kind`, its segments radios.
  expect(dialog.getByRole('radiogroup').getAttribute('data-testid')).toBe('add-discount-kind');
  fireEvent.click(dialog.getByTestId('add-discount-kind-coupon'));
  const coupon = dialog.getByTestId('add-discount-kind-coupon');
  expect(coupon.getAttribute('aria-checked')).toBe('true');
  expect(classesOf('add-discount-kind-coupon')).toContain('bg-selected');
  expect(dialog.getByTestId('add-discount-kind-quick').getAttribute('aria-checked')).toBe('false');
}, 20_000);

test('Coupon applies a coupon, and a refusal shows inline', async () => {
  await renderTill();
  await addEspresso();
  openAddMenuItem('discount');
  fireEvent.click(screen.getByTestId('add-discount-kind-coupon'));
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  expect(dialog.queryByTestId('discount-form')).toBeNull();
  fireEvent.click(await dialog.findByRole('button', { name: 'old' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
  const alert = await dialog.findByText('Coupon old has expired');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(total().getByText('$3.00')).not.toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: 'save10' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
  expect(await screen.findByTestId('coupon-chip-save10')).not.toBeNull();
  expect(total().getByText('$2.70')).not.toBeNull();
}, 20_000);

test.each([
  { name: 'coupons: false', capabilities: { ...COUPONS, coupons: false } },
  { name: 'orderCreate: 5', capabilities: { ...COUPONS, orderCreate: 5 } },
])('the Coupon switch is absent when coupons are not offered ($name)', async ({ capabilities }) => {
  await renderTill(capabilities);
  await addEspresso();
  openAddMenuItem('discount');
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  expect(dialog.getByTestId('discount-form')).not.toBeNull();
  expect(screen.queryByTestId('add-discount-kind-quick')).toBeNull();
  expect(screen.queryByTestId('add-discount-kind-coupon')).toBeNull();
}, 20_000);

test('Add Discount opens on an empty cart, and a percent discount applies to the first line', async () => {
  await renderTill();
  openAddMenuItem('discount');
  expect(screen.getByTestId('add-discount-dialog')).not.toBeNull();
  applyOrderDiscount('10');
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
  await addEspresso();
  await waitFor(() => expect(total().getByText('$2.70')).not.toBeNull());
}, 20_000);

test('a fixed discount on an empty cart is refused inline', async () => {
  await renderTill();
  openAddMenuItem('discount');
  applyOrderDiscount('5', 'Amount');
  expect(screen.getByRole('alert').textContent).toBe('The discount is more than the order');
  expect(screen.getByTestId('add-discount-dialog')).not.toBeNull();
}, 20_000);

test('the cart column has no Order discount, Add charge or Add coupon buttons; an applied order discount still shows', async () => {
  await renderTill();
  await addEspresso();
  for (const name of ['Order discount', 'Add charge', 'Add coupon']) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(screen.queryByText('Order discount', { exact: true })).toBeNull();
  openAddMenuItem('discount');
  applyOrderDiscount('10');
  const chip = await screen.findByRole('button', { name: /^Remove discount Order discount 10%/ });
  expect(screen.getByTestId('cart-footer').compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  for (const name of ['Order discount', 'Add charge', 'Add coupon']) expect(screen.queryByRole('button', { name })).toBeNull();
  fireEvent.click(chip);
  await waitFor(() => expect(total().getByText('$3.00')).not.toBeNull());
}, 20_000);

test('the register sessions switch is in Cart Settings, not under the cart', async () => {
  const app = await renderTill();
  expect(screen.queryByRole('switch', { name: 'Use register sessions' })).toBeNull();
  fireEvent.click(screen.getByTestId('cart-settings-button'));
  const settings = within(screen.getByTestId('cart-settings'));
  expect(settings.getByText('Register sessions')).not.toBeNull();
  const toggle = settings.getByRole('switch', { name: 'Use register sessions' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(app.register.setting).toBe(true);
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(screen.queryByRole('switch', { name: 'Use register sessions' })).toBeNull();
}, 20_000);

// v2 add-cart-items-menu.tsx menu-add-customer and pos/cart/add-customer.tsx: create from the + menu, attach on save.
const gee: Customer = { id: '7', name: 'Gee Four', email: 'gee@example.invalid', phone: '123' };
const CAN_CREATE = { known: true, granted: ['create_customers'] } as const;
function customerSource() {
  return { search: vi.fn<CustomerSource['search']>().mockResolvedValue([]), create: vi.fn<CustomerSource['create']>().mockResolvedValue(gee) };
}
const chip = () => screen.getByTestId('cart-customer-name').getAttribute('aria-label');
const form = () => within(screen.getByTestId('customer-form'));
const submit = () => fireEvent.click(screen.getByTestId('customer-form-add'));

test('with customers, Add new customer is first, then a separator, then the add items', async () => {
  await renderTill(COUPONS, { customers: customerSource(), cashier: CAN_CREATE });
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  const menu = within(screen.getByRole('menu'));
  expect(menu.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Add new customer', 'Add custom item', 'Add Fee', 'Add Discount', 'Add Shipping']);
  const item = menu.getByTestId('cart-add-menu-customer');
  expect(item.getAttribute('aria-disabled')).toBeNull();
  const separator = menu.getByRole('separator');
  expect(item.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(separator.compareDocumentPosition(menu.getByTestId('cart-add-menu-misc-product')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}, 20_000);

// v2 add-cart-items-menu.tsx:54-95 puts an Icon before each label; the first path of each tabler glyph v2 draws
// (components/src/icon/components/tabler/<name>.tsx; product is the app's BoxIcon, v2's svg/tabler/product.svg).
const GLYPHS = {
  customer: 'M8 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0m8 12h6m-3-3v6M6 21v-2a4 4 0 0 1 4-4h4',
  'misc-product': 'm12 3l8 4.5v9L12 21l-8-4.5v-9zm0 9l8-4.5M12 12v9m0-9L4 7.5',
  fee: 'M14 3v4a1 1 0 0 0 1 1h4',
  discount: 'M6.5 7.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
  shipping: 'M5 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0m10 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
} as const;

test('each + menu item leads with v2\'s icon: addCustomer, product, invoice, tag, shipping', async () => {
  await renderTill(COUPONS, { customers: customerSource(), cashier: CAN_CREATE });
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  const menu = within(screen.getByRole('menu'));
  expect(menu.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Add new customer', 'Add custom item', 'Add Fee', 'Add Discount', 'Add Shipping']);
  for (const [item, d] of Object.entries(GLYPHS)) {
    const row = menu.getByTestId(`cart-add-menu-${item}`);
    const icon = within(row).getByTestId(`cart-add-menu-${item}-icon`);
    expect(row.querySelector('svg')).toBe(icon); // the icon comes before the label
    expect(Array.from(icon.querySelectorAll('path')).map(path => path.getAttribute('d'))[0]).toBe(d);
  }
}, 20_000);

test('without customers there is no Add new customer item', async () => {
  await renderTill();
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  expect(screen.queryByTestId('cart-add-menu-customer')).toBeNull();
  expect(screen.queryByText('Add new customer')).toBeNull();
}, 20_000);

test.each<{ name: string; cashier?: CashierCapabilities; siteHome?: string; reason: string }>([
  { name: 'permissions not read', cashier: undefined, reason: 'Your permissions have not been read from the store.' },
  { name: 'create_customers denied', cashier: { known: true, granted: [] }, reason: CREATE_CUSTOMERS_DENIED },
  { name: 'create_customers denied on the demo store', cashier: { known: true, granted: [] }, siteHome: DEMO_STORE_HOME, reason: CREATE_CUSTOMERS_DENIED_DEMO },
])('Add new customer is disabled and says why ($name)', async ({ cashier, siteHome, reason }) => {
  const customers = customerSource();
  await renderTill(COUPONS, { customers, cashier, siteHome });
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  const item = screen.getByTestId('cart-add-menu-customer');
  expect(item.getAttribute('aria-disabled')).toBe('true');
  expect(within(item).getByText(reason)).not.toBeNull();
  // The icon leads the row; the reason stays under the label.
  expect(item.querySelector('svg')).toBe(within(item).getByTestId('cart-add-menu-customer-icon'));
  expect(within(item).getByText('Add new customer').compareDocumentPosition(within(item).getByText(reason))
    & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(item);
  expect(screen.queryByTestId('customer-form')).toBeNull();
}, 20_000);

test('Add new customer requires an email, omits empty fields, toasts and attaches the created customer', async () => {
  const customers = customerSource();
  await renderTill(COUPONS, { customers, cashier: CAN_CREATE });
  expect(chip()).toBe('Customer: Guest');
  openAddMenuItem('customer');
  // v2 pos/cart/add-customer.tsx:190-197: a right side sheet, size lg, titled common.add_new_customer.
  expect(screen.getByRole('heading', { name: 'Add new customer' })).not.toBeNull();
  expect(screen.getByTestId('customer-form-add').textContent).toBe('Add Customer');
  expect(screen.queryByRole('heading', { name: 'Add Customer' })).toBeNull();
  expect(classesOf('add-customer-dialog')).toEqual(expect.arrayContaining(['right-0', 'top-0', 'h-full', 'max-w-lg', 'border-l']));
  expect(classesOf('add-customer-dialog')).not.toContain('-translate-x-1/2');
  expect(form().queryByPlaceholderText('Street address')).toBeNull();
  fireEvent.change(form().getByPlaceholderText('email@example.com'), { target: { value: '   ' } });
  submit();
  // v2 customer-form.tsx:39: zod's email() rejects "" with its one copy, printed under the raw path.
  expect(screen.getByTestId('customer-form-error-email').textContent).toBe('\u2022 email: Invalid email address');
  expect(customers.create).not.toHaveBeenCalled();
  fireEvent.change(form().getByPlaceholderText('email@example.com'), { target: { value: ' gee@example.invalid ' } });
  fireEvent.change(form().getByPlaceholderText('First name'), { target: { value: ' Gee ' } });
  fireEvent.change(form().getByPlaceholderText('Last name'), { target: { value: '  ' } });
  submit();
  await waitFor(() => expect(screen.queryByTestId('customer-form')).toBeNull());
  expect(customers.create).toHaveBeenCalledExactlyOnceWith({ email: 'gee@example.invalid', firstName: 'Gee',
    billing: { firstName: 'Gee', email: 'gee@example.invalid' }, shipping: { firstName: 'Gee' } });
  expect(within(screen.getByTestId('success-toast')).getByText('Gee Four saved')).not.toBeNull();
  expect(chip()).toBe('Customer: Gee Four');
}, 20_000);

test.each([
  { name: 'unreachable', cause: new CustomerServiceError('network', 'Offline'), message: "Could not reach the store's customers: Offline" },
  { name: 'refused', cause: new CustomerServiceError('invalid', 'An account is already registered with your email address.'),
    message: 'The store refused: An account is already registered with your email address.' },
  { name: 'signed out', cause: new ConnectorUnauthorizedError('Unauthorized', 401), message: 'Sign in again to save customers' },
  { name: 'no permission', cause: new ConnectorUnauthorizedError('Forbidden', 403),
    message: "You don't have permission to save customers. An administrator can grant it in WP Admin > POS > Settings > Access." },
])('a failed create ($name) toasts the message, keeps the form and leaves the customer', async ({ cause, message }) => {
  const customers = customerSource();
  customers.create.mockRejectedValueOnce(cause);
  await renderTill(COUPONS, { customers, cashier: CAN_CREATE });
  openAddMenuItem('customer');
  fireEvent.change(form().getByPlaceholderText('email@example.com'), { target: { value: 'gee@example.invalid' } });
  submit();
  const toast = await screen.findByTestId('error-toast');
  expect(within(toast).getByText('Failed to save customer')).not.toBeNull();
  expect(within(toast).getByText(message)).not.toBeNull();
  expect(screen.queryByTestId('success-toast')).toBeNull();
  expect(screen.getByTestId('customer-form')).not.toBeNull();
  fireEvent.click(screen.getByTestId('customer-form-close'));
  expect(chip()).toBe('Customer: Guest');
}, 20_000);
