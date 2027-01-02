import { setLineQuantity } from './cart-line-helpers';
import { classesOf } from './classes-of';
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import * as storeSettings from '../lib/sale/store-settings-context';
import type { TenderVoidCollection } from '../lib/sale/tender-voids';
import forkList from './fixtures/fork-payment-methods.json';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { parkedTabs } from './open-orders-helpers';
import { takeLeg } from './tender-helpers';

// Design memo spec 2 (amended 23 Nov): at 900 and up the tender takes the products column, and the cart column shows the
// stilled order (the app's read-only lines) above the app's closing ledger.
let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];
let voids: TenderVoidCollection;

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  cleanup();
  forgetPaymentMethods();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  voids = outbox.orders.database.collections.tender_voids as TenderVoidCollection;
  return <span>Order store ready</span>;
}

/** Two Espresso ($6.00) and a Cold Brew ($4.00), then Checkout. */
async function checkout({ multi = true, width = 1024, position = 'left', offline = false, problem = false, loading = false,
  storeSettings = noTaxSettings, storeTax }: {
  multi?: boolean; width?: number; position?: string; offline?: boolean; problem?: boolean; loading?: boolean;
  storeSettings?: SaleScreenProps['storeSettings']; storeTax?: SaleScreenProps['storeTax'];
} = {}) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', position }));
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 1000 } })) }));
  render(
    <OnlineStatusContext.Provider value={{ status: offline ? 'offline' : 'online-website-available' }}>
      <SessionProvider>
        <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
          <OrderStoreReady />
          <SaleScreen storeSettings={storeSettings} storeTax={storeTax} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments={multi} />
          <PortalHost />
        </OutboxProvider>
      </SessionProvider>
    </OnlineStatusContext.Provider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByText('Cold Brew'));
  setLineQuantity('Espresso', 2);
  if (width >= 900) expect(within(screen.getByTestId('pos-cart-panel')).queryAllByTestId('quantity-popover-trigger')).toHaveLength(2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId(problem ? 'tender-methods-problem' : loading ? 'tender-methods-loading' : multi ? 'tender-keypad' : 'checkout-keypad');
}

test.each([
  ['unread', 'The payment methods could not be read from the store.'],
  ['none', "This store has no payment method the till can use. Switch one on in the store's POS settings."],
])('%s: checkout shows an alert, Retry and Cancel without payment tiles', async (problem, message) => {
  // Without rounding the list needs no store currency.
  const cash = (pos_enabled: boolean) => Response.json({ ...forkList, methods: [{ ...forkList.methods[0], pos_enabled, defaults: {} }] });
  const failing = async () => problem === 'unread' ? new Response(null, { status: 500 }) : cash(false);
  // The till reads when it opens and again at the first product of the sale.
  const read = vi.fn().mockImplementationOnce(failing).mockImplementationOnce(failing)
    .mockResolvedValueOnce(problem === 'unread' ? new Response(null, { status: 404 }) : cash(true));
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => String(input).endsWith('/payment-methods') ? read() : fetch(input));
  await checkout({ problem: true });
  expect(read).toHaveBeenCalledTimes(2);
  const alert = screen.getByTestId('tender-methods-problem');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.textContent).toBe(message);
  expect(screen.queryByTestId('tender-method-pos_cash')).toBeNull();
  expect(screen.getByTestId('checkout-close')).not.toBeNull();
  expect(screen.getByTestId('checkout-ledger-empty')).not.toBeNull();
  const retry = screen.getByTestId('tender-methods-retry');
  expect(retry.textContent).toBe('Try again');
  fireEvent.click(retry);
  expect(read).toHaveBeenCalledTimes(3);
  expect(retry.getAttribute('aria-disabled') === 'true' || retry.hasAttribute('disabled')).toBe(true);
  await screen.findByTestId('tender-method-pos_cash');
}, 20_000);

test.each([true, false])('while the list is read, only the split path shows the loading line (multi %s)', async multi => {
  const fetch = globalThis.fetch;
  const read = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => String(input).endsWith('/payment-methods') ? read() : fetch(input));
  await checkout({ multi, loading: multi });
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('tender-methods-loading')?.textContent).toBe(multi ? 'Loading payment methods…' : undefined);
  expect(screen.queryAllByTestId(/^checkout-method-pos_(cash|card)$/).map(tile => tile.dataset.testid)).toEqual(multi ? [] : ['checkout-method-pos_cash']);
}, 20_000);

const cart = () => within(screen.getByTestId('pos-cart-panel'));
// The split path's tender is the library TenderPane (ADR-094 B-2b); the single path keeps the app's.
const tenderId = (multi = true) => multi ? 'tender-pane' : 'checkout-tender';
const follows = (first: HTMLElement, second: HTMLElement) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

test.each([true, false])('1. the tender takes the products column and the catalogue goes (multi %s)', async multi => {
  await checkout({ multi });
  const products = within(screen.getByTestId('pos-products-panel'));
  expect(products.getByTestId('checkout-title-bar')).not.toBeNull();
  expect(products.getByTestId(tenderId(multi))).not.toBeNull();
  expect(cart().queryByTestId(tenderId(multi))).toBeNull();
  expect(screen.queryByTestId('pos-products-column')).toBeNull();
  expect(screen.queryByTestId('catalogue-search')).toBeNull();
}, 20_000);

test.each([true, false])('2. the cart column lists every line read-only (multi %s)', async multi => {
  await checkout({ multi });
  const rows = within(cart().getByTestId('checkout-order-lines')).getAllByTestId(/^checkout-order-line-/);
  expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining('Espresso'), expect.stringContaining('Cold Brew')]);
  expect(rows[0].textContent).toContain('× 2');
  expect(rows[0].textContent).toContain('$6.00');
  expect(rows[1].textContent).not.toContain('×');
  expect(rows[1].textContent).toContain('$4.00');
  expect(cart().queryAllByTestId('quantity-popover-trigger')).toHaveLength(0);
  expect(cart().queryAllByTestId('price-popover-trigger')).toHaveLength(0);
  expect(cart().queryByText(/Order discount/)).toBeNull();
  expect(cart().queryByLabelText(/Edit quantity of|Edit price of/)).toBeNull();
}, 20_000);

test.each([true, false])('3. the cart column shows No payments yet and the Total (multi %s)', async multi => {
  await checkout({ multi });
  expect(cart().getByTestId('checkout-ledger-empty').textContent).toBe('No payments yet');
  expect(cart().getByTestId('checkout-order-total').textContent).toBe('$10.00');
  expect(follows(cart().getByTestId('checkout-order-lines'), cart().getByTestId('checkout-ledger-pane'))).toBe(true);
}, 20_000);

// C-2: the order column, and with it the line, is drawn for one payment too: only the window decides.
test.each([true, false])("the customer and the time stand over the order's lines until the checkout is closed (multi %s)", async multi => {
  await checkout({ multi });
  const header = cart().getByTestId('checkout-ledger-header');
  const lines = cart().getByTestId('checkout-order-lines');
  expect(follows(header, lines)).toBe(true);
  expect(lines.contains(header)).toBe(false);
  expect(within(header).getByTestId('checkout-ledger-customer').textContent).toBe('Guest');
  expect(within(header).getByTestId('checkout-ledger-time').textContent).toMatch(/^ · Today · \d\d:\d\d$/);
  fireEvent.click(screen.getByTestId('checkout-close')); // C-3
  await waitFor(() => expect(screen.queryByTestId('checkout-order-lines')).toBeNull());
  expect(screen.queryByTestId('checkout-ledger-header')).toBeNull();
}, 20_000);

const openedTime = () => screen.getByTestId('checkout-ledger-time').textContent;

test('a sale taken back from the parked ones keeps the time it was opened', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-11-10T09:00:00Z'));
    await checkout();
    const opened = openedTime();
    fireEvent.click(screen.getByTestId('checkout-close'));
    await waitFor(() => expect(screen.queryByTestId('checkout-order-lines')).toBeNull());
    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    vi.setSystemTime(new Date('2026-11-10T10:10:00Z'));
    await act(async () => { fireEvent.click(parkedTabs()[0]); });
    await waitFor(() => expect(cart().queryAllByTestId('quantity-popover-trigger')).toHaveLength(2));
    await waitFor(() => expect(parkedTabs()).toHaveLength(0));
    fireEvent.click(screen.getByTestId('cart-checkout'));
    await screen.findByTestId('tender-keypad');
    expect(openedTime()).toBe(opened);
  } finally { vi.useRealTimers(); }
}, 20_000);

test("the time over the order's lines is the store's, not the device's", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const now = new Date('2026-11-10T16:30:00Z');
    vi.setSystemTime(now);
    // Two zones, so that one is not the device's own.
    const [zone, time] = now.getTimezoneOffset() === -540 ? ['Asia/Kolkata', '22:00'] : ['Asia/Tokyo', '01:30'];
    vi.spyOn(storeSettings, 'useStoreZone').mockReturnValue(zone);
    await checkout();
    expect(openedTime()).toBe(` · Today · ${time}`);
  } finally { vi.useRealTimers(); }
}, 20_000);

test("907: the ledger scrolls in its own area under the order's lines, which keep a least height", async () => {
  await checkout();
  const scroll = cart().getByTestId('checkout-ledger-scroll');
  expect(within(scroll).getByTestId('checkout-ledger-pane')).not.toBeNull();
  expect(within(scroll).queryByTestId('checkout-order-lines')).toBeNull();
  // jsdom has no layout, so only the rules that make the heights are read here; the heights are measured in a browser.
  expect(classesOf('checkout-order-lines')).toContain('min-h-40');
  const { flexGrow, flexShrink } = getComputedStyle(scroll);
  expect([flexGrow, flexShrink]).toEqual(['0', '1']);
}, 20_000);

test('3. after one leg the cart column shows the leg, then Total, Paid and Remaining', async () => {
  await checkout();
  await takeLeg(200);
  const leg = await cart().findByTestId(/^checkout-leg-/);
  const [total, paid, remaining] = ['checkout-order-total', 'checkout-ledger-paid', 'checkout-ledger-remaining'].map(id => cart().getByTestId(id));
  expect([total, paid, remaining].map(el => el.textContent)).toEqual(['$10.00', '$2.00', '$8.00']);
  expect(follows(leg, total) && follows(total, paid) && follows(paid, remaining)).toBe(true);
}, 20_000);

test('4. a card leg reads Card in the cart column ledger', async () => {
  await checkout();
  await takeLeg(300, 'pos_card');
  expect((await cart().findByTestId(/^checkout-leg-/)).textContent).toContain('Card');
}, 20_000);

test('5. Remove in the cart column journals one void before the leg leaves the sale', async () => {
  await checkout();
  await takeLeg(200);
  const legStillShown: boolean[] = [];
  const insert = voids.bulkInsert.bind(voids);
  vi.spyOn(voids, 'bulkInsert').mockImplementation(async rows => {
    legStillShown.push(cart().getByTestId(/^checkout-status-leg-/).textContent !== 'Voided');
    return insert(rows);
  });
  fireEvent.click(await cart().findByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(cart().getByTestId(/^checkout-status-leg-/).textContent).toBe('Voided'));
  expect(legStillShown).toEqual([true]);
  expect((await voids.find().exec()).map(row => row.reason)).toEqual(['removed']);
}, 20_000);

test('6. no Remove while the sale saves', async () => {
  await checkout();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const insert = orders!.insert.bind(orders!);
  vi.spyOn(orders!, 'insert').mockImplementationOnce(async doc => { await gate; return insert(doc); });
  await takeLeg(200);
  expect(await cart().findByTestId(/^checkout-remove-leg-/)).not.toBeNull();
  await takeLeg(800);
  await waitFor(() => expect(cart().queryAllByTestId(/^checkout-remove-leg-/)).toHaveLength(0));
  expect(cart().queryAllByTestId(/^checkout-leg-/)).toHaveLength(2);
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);

test('6. no Remove while the cancel question is open', async () => {
  await checkout();
  await takeLeg(200);
  expect(await cart().findByTestId(/^checkout-remove-leg-/)).not.toBeNull();
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(within(screen.getByTestId('pos-products-panel')).getByTestId('cancel-payment')).not.toBeNull();
  expect(cart().queryAllByTestId(/^checkout-leg-/)).toHaveLength(1);
  expect(cart().queryAllByTestId(/^checkout-remove-leg-/)).toHaveLength(0);
}, 20_000);

test.each([true, false])('7. with Products on the right the tender is on the right (multi %s)', async multi => {
  await checkout({ multi, position: 'right' });
  expect(follows(screen.getByTestId('pos-cart-panel'), screen.getByTestId('pos-products-panel'))).toBe(true);
  expect(within(screen.getByTestId('pos-products-panel')).getByTestId(tenderId(multi))).not.toBeNull();
}, 20_000);

test('8. there is no checkout-ledger-column', async () => {
  await checkout();
  await takeLeg(200);
  await cart().findByTestId(/^checkout-leg-/);
  expect(screen.queryByTestId('checkout-ledger-column')).toBeNull();
}, 20_000);

test('9. a leg taken offline shows the offline line under the tender', async () => {
  await checkout({ offline: true });
  await takeLeg(200);
  fireEvent.click(await screen.findByTestId('checkout-offline-confirm'));
  const line = await within(screen.getByTestId('pos-products-panel')).findByTestId('checkout-offline-legs');
  expect(line.textContent).toBe('1 payment recorded offline');
  expect(follows(screen.getByTestId('tender-pane'), line)).toBe(true);
}, 20_000);

test.each([
  { storeTax: undefined, label: 'CA Tax' },
  { storeTax: { taxTotalDisplay: 'single' as const }, label: 'Total Tax' },
])('D-1 checkout shows $label on top of the subtotal', async ({ storeTax, label }) => {
  await checkout({ storeTax, storeSettings: {
    ...noTaxSettings, taxRatesPpm: { default: 100000 },
    taxRates: { standard: [{ id: 1, code: 'US-CA-CA TAX-1', label: 'CA Tax', rate: '10.0000',
      priority: 1, compound: false, shipping: true }] },
  } });
  const block = within(cart().getByTestId('checkout-order-totals'));
  expect(block.getAllByTestId(/^cart-total-tax-/).map(row => row.textContent)).toEqual([`${label}Excluding tax$1.00`]);
  expect(cart().getByTestId('checkout-order-total').textContent).toBe('$11.00');
}, 20_000);

test('10. at 390 the tender has the app ledger under it, as before', async () => {
  await checkout({ width: 390 });
  const scroll = within(screen.getByTestId('checkout-scroll'));
  expect(follows(scroll.getByTestId('tender-pane'), scroll.getByTestId('checkout-ledger-pane'))).toBe(true);
  expect(screen.queryByTestId('checkout-order-lines')).toBeNull();
  expect(screen.queryByTestId('checkout-order-totals')).toBeNull(); // D-2
  expect(screen.queryByTestId('checkout-ledger-header')).toBeNull(); // C-2
  expect(screen.queryByTestId('checkout-offline-legs')).toBeNull();
}, 20_000);
