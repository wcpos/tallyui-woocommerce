import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import { setLineQuantity } from './cart-line-helpers';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { takeLeg } from './tender-helpers';

// PARITY 109: the till holds the split payment's state, so it outlives the pane that shows it.
let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];
const innerHeight = window.innerHeight;

function windowOf(width: number, height: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  window.innerHeight = height;
}

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  vi.stubGlobal('fetch', async () => { throw new TypeError('No network in this test.'); });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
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
  window.innerHeight = innerHeight;
});

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  return <span>Order store ready</span>;
}

const text = (testId: string) => screen.getByTestId(testId).textContent;
const press = (testId: string) => { fireEvent.click(screen.getByTestId(testId)); };
const typeThree = () => { for (const key of '300') press(`tender-keypad-key-${key}`); };
async function openCheckout() {
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
}

/** Two Espresso ($6.00) and a Cold Brew ($4.00) in the cart, 1024 × 800. `held` keeps the store's methods back. */
async function openCart(held?: Promise<void>) {
  windowOf(1024, 800);
  const connector = { ...createWooCommerceConnector(), paymentMethods: async () => { await held; return [...APP_PAYMENT_METHODS]; } };
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 1000 } })) }));
  const transport = { send };
  const storage = getRxStorageMemory();
  const tree = () => (
    <OnlineStatusContext.Provider value={{ status: 'online-website-available' }}>
      <SessionProvider>
        <OutboxProvider transportFor={() => transport} storage={storage}>
          <OrderStoreReady />
          <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments />
          <PortalHost />
        </OutboxProvider>
      </SessionProvider>
    </OnlineStatusContext.Provider>
  );
  const { rerender } = render(tree());
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByText('Cold Brew'));
  setLineQuantity('Espresso', 2);
  return { resize: (width: number, height: number) => { windowOf(width, height); rerender(tree()); } };
}

/** The store's Cash is picked for the whole $10.00, and the stored sale names it. */
async function takesTenInCash() {
  expect(screen.getByTestId('tender-method-pos_cash').getAttribute('aria-selected')).toBe('true');
  expect(text('tender-take')).toBe('Take $10.00 in Cash');
  press('tender-take');
  await screen.findByTestId('receipt-order');
  const stored = (await orders!.find().exec()).map(row => row.toJSON() as PosOrder);
  expect(stored.map(({ payments }) => payments)).toEqual([[expect.objectContaining({ method: 'cash', methodId: 'pos_cash', amountMinor: 1000 })]]);
}

/** Cancel payment, then Keep taking payment: the question takes the pane's place in between. */
function cancelThenKeep() {
  press('checkout-cancel-payment');
  expect(screen.queryByTestId('cancel-payment')).not.toBeNull();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  press('checkout-cancel-keep-going');
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
}

test('S1. checkout with the methods already there starts on Cash for the whole sale', async () => {
  await openCart();
  await waitFor(() => expect(localStorage.getItem('tallywoo.payment_methods.v1')).not.toBeNull());
  await openCheckout();
  await takesTenInCash();
}, 20_000);

test('S2. checkout before the methods arrive shows the loading line, then starts on Cash for the whole sale', async () => {
  let letIn!: () => void;
  await openCart(new Promise<void>(resolve => { letIn = resolve; }));
  press('cart-checkout');
  expect(await screen.findByTestId('tender-methods-loading')).not.toBeNull();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  await act(async () => { letIn(); });
  await screen.findByTestId('tender-keypad');
  expect(screen.queryByTestId('tender-methods-loading')).toBeNull();
  await takesTenInCash();
}, 20_000);

test('S3. the typed amount is still there after Cancel payment and Keep', async () => {
  await openCart();
  await openCheckout();
  await takeLeg(200);
  typeThree();
  cancelThenKeep();
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  expect(text('checkout-ledger-remaining')).toBe('$8.00');
}, 20_000);

test('S4. the split plan is still there after Cancel payment and Keep', async () => {
  await openCart();
  await openCheckout();
  await takeLeg(200);
  press('tender-split-chip');
  press('tender-split-even-2');
  cancelThenKeep();
  expect(screen.queryByTestId('tender-plan')?.textContent).toBe('1 of 2');
  expect(text('tender-take')).toBe('Take $4.00 in Cash');
}, 20_000);

test('S5. the typed amount follows the tender to the phone layout and back', async () => {
  const { resize } = await openCart();
  await openCheckout();
  await takeLeg(200);
  typeThree();
  expect(within(screen.getByTestId('pos-products-panel')).getByTestId('tender-take').textContent).toBe('Take $3.00 in Cash');
  resize(390, 800);
  expect(screen.queryByTestId('pos-products-panel')).toBeNull();
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  resize(1024, 800);
  expect(within(screen.getByTestId('pos-products-panel')).getByTestId('tender-take').textContent).toBe('Take $3.00 in Cash');
}, 20_000);

test('S6. a typed amount goes when the tender is closed', async () => {
  await openCart();
  await openCheckout();
  typeThree();
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  press('checkout-close');
  await openCheckout();
  expect(text('tender-take')).toBe('Take $10.00 in Cash');
}, 20_000);

test('S7. a typed amount and the payment go when the payments are cancelled', async () => {
  await openCart();
  await openCheckout();
  await takeLeg(200);
  typeThree();
  press('checkout-cancel-payment');
  press('checkout-cancel-confirm');
  await openCheckout();
  expect(text('tender-take')).toBe('Take $10.00 in Cash');
  expect(text('checkout-ledger-paid')).toBe('$0.00');
  expect(screen.queryAllByTestId(/^checkout-status-leg-/).map(status => status.textContent)).not.toContain('Paid');
}, 20_000);
