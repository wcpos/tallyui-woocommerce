// The till's selling gates on a store with WCPOS 2.1.0's permission registry (v2 action-permissions.ts, PARITY row 7).
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import type { OrderCreateEnvelope, ServerCapabilities, StoreSettings } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { DISCOUNTS_DENIED, type CashierCapabilities } from '../lib/auth/capabilities';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { CustomerSource } from '../lib/customers/customer-source';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { dismissToast, getToasts } from '../lib/toast/toast';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { openAddMenuItem, sessionsOff } from './cart-head-helpers';
import { openLineQuantity, setLineQuantity } from './cart-line-helpers';
import { memoryStorage } from './memory-storage';
import { openCartTab } from './phone-tabs-helpers';
// Applying a coupon awaits an RxDB lookup, so the 1 s default async timeout flakes on CI.
configure({ asyncUtilTimeout: 5_000 });

const connector = createWooCommerceConnector();
const COUPONS: ServerCapabilities = { orderCreate: 6, coupons: true, multiplePayments: false,
  taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false } };
const wooSettings: StoreSettings = { ...noTaxSettings, taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
  taxRates: { default: [] } };
const customers: CustomerSource = { search: vi.fn<CustomerSource['search']>().mockResolvedValue([]), create: vi.fn<CustomerSource['create']>() };

const SELLING = { discounts: 'apply_woocommerce_pos_discounts', prices: 'edit_woocommerce_pos_prices', coupons: 'apply_woocommerce_pos_coupons',
  customLines: 'add_woocommerce_pos_custom_lines', voids: 'void_woocommerce_pos_sales', taxes: 'edit_woocommerce_pos_taxes' };
/** A cashier on WCPOS 2.1.0 with every selling permission but `missing`. */
const without = (...missing: (keyof typeof SELLING)[]): CashierCapabilities => ({ known: true, registry: true,
  granted: Object.entries(SELLING).filter(([name]) => !missing.includes(name as keyof typeof SELLING)).map(([, capability]) => capability) });
const EVERYTHING = without();

let db: Awaited<ReturnType<typeof createTallyDatabase>>;

beforeEach(async () => {
  db = await createTallyDatabase({ connector, name: `capability_gates_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  await db.coupons.insert({ uuid: 'c-1', id: 1, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10', usage_count: 0, used_by: [] });
  windowWidth(900);
  vi.stubGlobal('localStorage', memoryStorage());
  sessionsOff();
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(async () => {
  act(() => { for (const toast of getToasts()) dismissToast(toast.id); });
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.close();
});

function windowWidth(width: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
}

/** Mounts the till with one Espresso ($3.00) in the cart; `as` changes the cashier's permissions on the same till. */
async function renderTill(cashier: CashierCapabilities) {
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async () => ({ kind: 'results', results: [] }));
  const transportFor = () => ({ send });
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const couponCollections = { coupons: db.coupons, products: db.products };
  const till = (current: CashierCapabilities) => <SessionProvider>
    <OutboxProvider transportFor={transportFor} storage={storage}>
      <Probe />
      <SaleScreen storeSettings={wooSettings} connector={connector} currency={stores[0].currency} products={products}
        storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
        capabilities={COUPONS} couponCollections={couponCollections} customers={customers} cashier={current} />
      <PortalHost />
      <Toaster />
    </OutboxProvider>
  </SessionProvider>;
  const { rerender } = render(till(cashier));
  await waitFor(() => expect(outbox.enabled && outbox.orders).toBeTruthy());
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  return { as: (next: CashierCapabilities) => rerender(till(next)) };
}

const line = () => screen.queryByLabelText('Edit quantity of Espresso');
const total = () => within(within(screen.getByTestId('cart-footer')).getByText('Total').parentElement!);
const dialog = () => within(screen.getByTestId('add-discount-dialog'));

/** Presses Alt+code on the document; returns whether a chord took it. */
async function press(code: string, key: string): Promise<boolean> {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, altKey: true, code, key });
  await act(async () => { document.dispatchEvent(event); });
  return event.defaultPrevented;
}

/** Closes whatever is open, so a chord is not refused for a dialog or menu that a test left up. */
async function escape() {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => { for (const role of ['dialog', 'menu']) expect(document.querySelector(`[role="${role}"]`)).toBeNull(); });
}

/** The + menu's items, and whether it has a separator. */
async function addMenu() {
  fireEvent.click(screen.getByTestId('cart-add-menu'));
  const menu = within(screen.getByRole('menu'));
  const items = menu.getAllByRole('menuitem').map(item => item.getAttribute('data-testid')!.replace('cart-add-menu-', ''));
  const separator = menu.queryByRole('separator') !== null;
  await escape();
  return { items, separator };
}

/** Whether the shortcuts sheet offers a row. */
async function shortcutOffered(id: string) {
  expect(await press('Slash', '÷')).toBe(true);
  const offered = screen.getByTestId(`hotkeys-help-row-${id}`).getAttribute('aria-disabled') !== 'true';
  fireEvent.click(screen.getByTestId('hotkeys-help-close'));
  return offered;
}

/** Whether Order details, opened from the cart foot's menu, offers Void. */
function detailsOfferVoid() {
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
  const offered = within(screen.getByTestId('order-details')).queryByTestId('order-details-void') !== null;
  fireEvent.click(screen.getByTestId('order-details-close'));
  return offered;
}

async function applyCoupon() {
  fireEvent.click(await dialog().findByRole('button', { name: 'save10' }));
  fireEvent.click(dialog().getByRole('button', { name: 'Apply' }));
  await screen.findByTestId('coupon-chip-save10');
}

/** Fills the line's Discount form with 10% and applies it. */
function discountLine() {
  const form = within(screen.getByRole('group', { name: 'Discount on Espresso' }));
  fireEvent.change(form.getByLabelText('Discount value'), { target: { value: '10' } });
  fireEvent.click(form.getByRole('button', { name: 'Apply' }));
}

/** What the till offers with one line in the cart; ends with alt+V, which empties the cart where void is allowed. */
async function offered() {
  const menu = await addMenu();
  const price = screen.queryByLabelText('Edit price of Espresso') !== null;
  const shortcuts = [await shortcutOffered('pos.cart.discount'), await shortcutOffered('pos.cart.void')];
  const details = detailsOfferVoid();
  const discountChord = await press('KeyD', '∂');
  const kinds = screen.queryByTestId('add-discount-kind') !== null;
  if (discountChord) await escape();
  const voidChord = await press('KeyV', '√');
  return { menu, price, shortcuts, details, discountChord, kinds, voidChord, lineLeft: line() !== null };
}

const OPEN = { menu: { items: ['customer', 'misc-product', 'fee', 'discount', 'shipping'], separator: true }, price: true,
  shortcuts: [true, true], details: true, discountChord: true, kinds: true, voidChord: true, lineLeft: false };
const CLOSED = { menu: { items: ['customer'], separator: false }, price: false,
  shortcuts: [false, false], details: false, discountChord: false, kinds: false, voidChord: false, lineLeft: true };

test.each<[string, CashierCapabilities]>([
  ['an older plugin keeps every selling action', { known: true, granted: ['create_customers'], registry: false }],
  ['a registry plugin that grants everything offers every selling action', EVERYTHING],
])('%s', async (_, cashier) => {
  await renderTill(cashier);
  openAddMenuItem('discount');
  fireEvent.click(screen.getByTestId('add-discount-kind-coupon'));
  await applyCoupon();
  expect(screen.getByTestId('remove-coupon-save10')).not.toBeNull();
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  fireEvent.click(screen.getByTestId('price-popover-action-discount'));
  discountLine();
  expect(screen.getByRole('button', { name: /^Remove discount 10%/ })).not.toBeNull();
  expect(await offered()).toEqual(OPEN);
}, 20_000);

test('an unread permission list closes every gate on a registry plugin', async () => {
  await renderTill({ known: false, reason: 'Could not read your permissions from the store.', registry: true });
  openLineQuantity('Espresso');
  fireEvent.click(screen.getByTestId('quantity-popover-action-discount'));
  discountLine();
  expect(screen.getByRole('alert').textContent).toBe(DISCOUNTS_DENIED);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await offered()).toEqual(CLOSED);
  expect(total().getByText('$3.00')).not.toBeNull();
}, 20_000);

test('coupons alone open the coupon picker', async () => {
  const till = await renderTill(without('discounts'));
  expect(await shortcutOffered('pos.cart.discount')).toBe(true);
  expect(await press('KeyD', '∂')).toBe(true);
  expect(dialog().getByLabelText('Search coupons')).not.toBeNull();
  await escape();
  openAddMenuItem('discount');
  expect(dialog().queryByTestId('add-discount-kind')).toBeNull();
  expect(dialog().queryByRole('group', { name: 'Order discount' })).toBeNull();
  await applyCoupon();
  expect(total().getByText('$2.70')).not.toBeNull();
  till.as(EVERYTHING);
  openAddMenuItem('discount');
  expect(dialog().getByTestId('add-discount-kind')).not.toBeNull();
  expect(dialog().getByRole('group', { name: 'Order discount' })).not.toBeNull();
}, 20_000);

test('without the coupon permission an applied coupon stays but cannot be removed', async () => {
  const till = await renderTill(EVERYTHING);
  openAddMenuItem('discount');
  fireEvent.click(screen.getByTestId('add-discount-kind-coupon'));
  await applyCoupon();
  expect(screen.getByTestId('remove-coupon-save10')).not.toBeNull();
  till.as(without('coupons'));
  expect(screen.getByTestId('coupon-chip-save10').textContent).toContain('$0.30');
  expect(screen.queryByTestId('remove-coupon-save10')).toBeNull();
  expect(total().getByText('$2.70')).not.toBeNull();
  // It still counts, once, as the cart changes.
  setLineQuantity('Espresso', 2);
  await waitFor(() => expect(total().getByText('$5.40')).not.toBeNull());
  expect(screen.getByTestId('coupon-chip-save10').textContent).toContain('$0.60');
  // The dialog is the quick discount alone.
  openAddMenuItem('discount');
  expect(dialog().queryByTestId('add-discount-kind')).toBeNull();
  expect(dialog().queryByLabelText('Search coupons')).toBeNull();
  expect(dialog().getByRole('group', { name: 'Order discount' })).not.toBeNull();
  await escape();
  till.as(EVERYTHING);
  fireEvent.click(screen.getByTestId('remove-coupon-save10'));
  await waitFor(() => expect(total().getByText('$6.00')).not.toBeNull());
}, 20_000);

// A narrow cart has the line's Discount in the quantity popover; a wide one, with the price permission, in the price popover.
test.each<[string, number, 'quantity' | 'price']>([
  ['a line discount is refused without the discount permission', 600, 'quantity'],
  ["a line discount is refused from the wide cart's price popover too, which has no quick discount keys", 900, 'price'],
])('%s', async (_, width, popover) => {
  windowWidth(width);
  const till = await renderTill(without('discounts'));
  if (width < 900) openCartTab();
  const quickKeys = () => screen.queryAllByTestId(/^price-discount-/).length;
  fireEvent.click(screen.getByLabelText(`Edit ${popover} of Espresso`));
  expect(quickKeys()).toBe(0);
  fireEvent.click(screen.getByTestId(`${popover}-popover-action-discount`));
  discountLine();
  expect(screen.getByRole('alert').textContent).toBe(DISCOUNTS_DENIED);
  expect(screen.queryByRole('button', { name: /^Remove discount/ })).toBeNull();
  expect(total().getByText('$3.00')).not.toBeNull();
  till.as(EVERYTHING);
  // The refused form closes with the change; opened again, it applies.
  expect(screen.queryByRole('group', { name: 'Discount on Espresso' })).toBeNull();
  fireEvent.click(screen.getByLabelText(`Edit ${popover} of Espresso`));
  fireEvent.click(screen.getByTestId(`${popover}-popover-action-discount`));
  discountLine();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: /^Remove discount/ })).not.toBeNull();
  expect(total().getByText('$2.70')).not.toBeNull();
  fireEvent.click(screen.getByLabelText(`Edit ${popover} of Espresso`));
  expect(quickKeys()).toBe(popover === 'price' ? 3 : 0);
}, 20_000);

test("without the price permission a line's price is read only", async () => {
  const till = await renderTill(without('prices'));
  const priceAction = () => {
    openLineQuantity('Espresso');
    const found = screen.queryByTestId('quantity-popover-action-price') !== null;
    fireEvent.click(screen.getByTestId('quantity-popover-cancel'));
    return found;
  };
  // Wide: the price is a popover when it can be edited.
  expect(screen.queryByLabelText('Edit price of Espresso')).toBeNull();
  expect(priceAction()).toBe(false);
  till.as(EVERYTHING);
  expect(screen.getByLabelText('Edit price of Espresso')).not.toBeNull();
  // Narrow: it is an action in the quantity popover.
  windowWidth(600);
  till.as(without('prices'));
  openCartTab();
  expect(screen.queryByLabelText('Edit price of Espresso')).toBeNull();
  expect(priceAction()).toBe(false);
  till.as(EVERYTHING);
  expect(priceAction()).toBe(true);
}, 20_000);

test('without the custom line permission the menu has no custom item, fee or shipping', async () => {
  const till = await renderTill(without('customLines'));
  expect(await addMenu()).toEqual({ items: ['customer', 'discount'], separator: true });
  // Nothing follows Add new customer, so nothing separates it.
  till.as(without('customLines', 'discounts', 'coupons'));
  expect(await addMenu()).toEqual({ items: ['customer'], separator: false });
  till.as(EVERYTHING);
  expect(await addMenu()).toEqual(OPEN.menu);
}, 20_000);

test('without the void permission alt+V and Order details offer no void', async () => {
  const till = await renderTill(without('voids'));
  expect(await press('KeyV', '√')).toBe(false);
  expect(line()).not.toBeNull();
  expect(await shortcutOffered('pos.cart.void')).toBe(false);
  expect(detailsOfferVoid()).toBe(false);
  till.as(EVERYTHING);
  expect(await shortcutOffered('pos.cart.void')).toBe(true);
  expect(detailsOfferVoid()).toBe(true);
  expect(await press('KeyV', '√')).toBe(true);
  expect(line()).toBeNull();
}, 20_000);

test('without discounts and coupons alt+D opens nothing', async () => {
  const till = await renderTill(without('discounts', 'coupons'));
  expect(await press('KeyD', '∂')).toBe(false);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  expect(await shortcutOffered('pos.cart.discount')).toBe(false);
  till.as(EVERYTHING);
  expect(await press('KeyD', '∂')).toBe(true);
  expect(screen.getByTestId('add-discount-dialog')).not.toBeNull();
}, 20_000);

// #687: the permissions change during the sale. Each last press is one the cashier had in reach before they went.
const footer = () => screen.getByTestId('cart-footer').textContent;

test('row 13: a discount and a coupon stay when their permissions go, and neither can be added or removed', async () => {
  const till = await renderTill(EVERYTHING);
  openAddMenuItem('discount');
  const form = within(dialog().getByRole('group', { name: 'Order discount' }));
  fireEvent.change(form.getByLabelText('Discount value'), { target: { value: '10' } });
  fireEvent.click(form.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
  openAddMenuItem('discount');
  fireEvent.click(screen.getByTestId('add-discount-kind-coupon'));
  await applyCoupon();
  const before = footer();
  expect(total().getByText('$2.43')).not.toBeNull();
  till.as(without('discounts', 'coupons'));
  expect(line()).not.toBeNull();
  expect(footer()).toBe(before);
  expect(screen.queryByTestId('remove-coupon-save10')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Remove discount/ }));
  expect(getToasts()).toContainEqual(expect.objectContaining({ type: 'warning', title: DISCOUNTS_DENIED }));
  expect((await addMenu()).items).not.toContain('discount');
  expect(await press('KeyD', '∂')).toBe(false);
  expect(footer()).toBe(before);
  till.as(EVERYTHING);
  fireEvent.click(screen.getByRole('button', { name: /^Remove discount/ }));
  await waitFor(() => expect(total().getByText('$2.70')).not.toBeNull());
}, 20_000);

test('row 14: an open discount panel applies nothing once the permission has gone', async () => {
  const till = await renderTill(EVERYTHING);
  openAddMenuItem('discount');
  const form = within(dialog().getByRole('group', { name: 'Order discount' }));
  fireEvent.change(form.getByLabelText('Discount value'), { target: { value: '10' } });
  const apply = form.getByRole('button', { name: 'Apply' });
  till.as(without('discounts', 'coupons'));
  fireEvent.click(apply);
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
  // It does not come back with the permission.
  till.as(EVERYTHING);
  expect(screen.queryByTestId('add-discount-dialog')).toBeNull();
  // The line's form closes with the permission too, and its Apply, still in reach, writes nothing.
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  fireEvent.click(screen.getByTestId('price-popover-action-discount'));
  const lineForm = within(screen.getByRole('group', { name: 'Discount on Espresso' }));
  fireEvent.change(lineForm.getByLabelText('Discount value'), { target: { value: '10' } });
  const applyToLine = lineForm.getByRole('button', { name: 'Apply' });
  till.as(without('discounts'));
  expect(screen.queryByRole('group', { name: 'Discount on Espresso' })).toBeNull();
  fireEvent.click(applyToLine);
  expect(total().getByText('$3.00')).not.toBeNull();
  expect(screen.queryByRole('button', { name: /^Remove discount/ })).toBeNull();
}, 20_000);

test.each([
  ['misc-product', 'Name'], ['fee', 'Fee Name'], ['shipping', 'Shipping Method Title'],
] as const)('row 15: an open %s form adds nothing once the permission has gone', async (kind, nameLabel) => {
  const till = await renderTill(EVERYTHING);
  /** Opens and fills the form; returns its button, ready to press. */
  const filled = () => {
    openAddMenuItem(kind);
    const form = within(screen.getByTestId('charge-form'));
    fireEvent.change(form.getByLabelText(nameLabel), { target: { value: 'Extra' } });
    fireEvent.change(form.getByLabelText('Amount'), { target: { value: '5.00' } });
    const button = form.getByRole('button', { name: 'Add to Cart' });
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    return button;
  };
  const add = filled();
  till.as(without('customLines'));
  fireEvent.click(add);
  await waitFor(() => expect(screen.queryByTestId('charge-form')).toBeNull());
  expect(screen.queryByText('Extra')).toBeNull();
  expect(total().getByText('$3.00')).not.toBeNull();
  // The same press adds the line while the permission is there.
  till.as(EVERYTHING);
  fireEvent.click(filled());
  await waitFor(() => expect(total().getByText('$8.00')).not.toBeNull());
}, 20_000);

test('row 16: an open price editor changes no price once the permission has gone', async () => {
  const till = await renderTill(EVERYTHING);
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  fireEvent.click(screen.getByTestId('price-popover-keypad-key-9'));
  expect(screen.getByTestId('price-popover-value').textContent).toBe('9');
  const apply = screen.getByTestId('price-popover-apply');
  till.as(without('prices'));
  fireEvent.click(apply);
  await waitFor(() => expect(screen.queryByTestId('price-popover')).toBeNull());
  expect(total().getByText('$3.00')).not.toBeNull();
}, 20_000);

/** Opens Espresso's price editor and presses −10% without Apply; returns Apply. */
function pickTenPercent() {
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  fireEvent.click(screen.getByTestId('price-discount-10'));
  expect(screen.getByTestId('price-discount-10').textContent).toBe('−10%');
  expect(screen.getByTestId('price-discount-10').getAttribute('aria-pressed')).toBe('true');
  return screen.getByTestId('price-popover-apply');
}

test('Q-1: a picked quick discount goes with the discount permission', async () => {
  const till = await renderTill(EVERYTHING);
  const apply = pickTenPercent();
  till.as(without('discounts'));
  fireEvent.click(apply);
  await waitFor(() => expect(screen.queryByTestId('price-popover')).toBeNull());
  expect(total().getByText('$3.00')).not.toBeNull();
}, 20_000);

test("Q-1 on a phone: the line's open price form goes with the discount permission", async () => {
  windowWidth(390);
  const till = await renderTill(EVERYTHING);
  openCartTab();
  const openForm = () => {
    openLineQuantity('Espresso');
    fireEvent.click(screen.getByTestId('quantity-popover-action-price'));
    return within(screen.getByTestId('price-form'));
  };
  const form = openForm();
  fireEvent.click(form.getByTestId('price-discount-10'));
  expect(form.getByTestId('price-discount-10').getAttribute('aria-pressed')).toBe('true');
  const apply = form.getByRole('button', { name: 'Apply' });
  till.as(without('discounts'));
  expect(screen.queryByTestId('price-form')).toBeNull();
  fireEvent.click(apply);
  expect(total().getByText('$3.00')).not.toBeNull();
  expect(openForm().queryAllByTestId(/^price-discount-/)).toHaveLength(0);
}, 20_000);

test('Q-2: a picked quick discount stays when another permission goes', async () => {
  const till = await renderTill(EVERYTHING);
  pickTenPercent();
  till.as(without('coupons'));
  expect(screen.getByTestId('price-discount-10').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByTestId('price-popover-apply'));
  await waitFor(() => expect(total().getByText('$2.70')).not.toBeNull());
}, 20_000);

test('Q-3: after the discount permission goes the price can still be typed, with no quick keys', async () => {
  const till = await renderTill(EVERYTHING);
  pickTenPercent();
  till.as(without('discounts'));
  await waitFor(() => expect(screen.queryByTestId('price-popover')).toBeNull());
  fireEvent.click(screen.getByLabelText('Edit price of Espresso'));
  expect(screen.queryAllByTestId(/^price-discount-/)).toHaveLength(0);
  fireEvent.click(screen.getByTestId('price-popover-keypad-key-2'));
  fireEvent.click(screen.getByTestId('price-popover-apply'));
  await waitFor(() => expect(total().getByText('$2.00')).not.toBeNull());
}, 20_000);
