import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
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
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import { SCAN_CLEARED, useScanClearsAmount } from '../lib/scan/use-scan-clears-amount';
import { WEDGE_END_OF_SCAN_MS } from '../lib/scan/wedge';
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
  vi.useRealTimers();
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
async function openCart(held?: Promise<void>, status: OnlineStatus = 'online-website-available') {
  windowOf(1024, 800);
  const connector = { ...createWooCommerceConnector(), paymentMethods: async () => { await held; return [...APP_PAYMENT_METHODS]; } };
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 1000 } })) }));
  const transport = { send };
  const storage = getRxStorageMemory();
  const tree = () => (
    <OnlineStatusContext.Provider value={{ status }}>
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

/** Cancel payment, then Keep taking payment: the question takes the pane's place in between, while `meanwhile` runs. */
function cancelThenKeep(meanwhile = () => {}) {
  press('checkout-cancel-payment');
  expect(screen.queryByTestId('cancel-payment')).not.toBeNull();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  meanwhile();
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

// A scan's digits reach the amount, and the pane they were typed on goes before the scan has ended.
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const scanEnds = () => advance(WEDGE_END_OF_SCAN_MS);
/** Presses each key on the pane that is drawn now, 5 ms apart as a scanner does. */
function scan(keys: string) {
  for (const key of keys) {
    fireEvent.keyDown(screen.getByTestId('split-tender'), { key });
    advance(5);
  }
}
/** The amount, the change offered, the scan's notice and whether Take is off. */
const shown = () => ({
  amount: text('tender-entry-amount'), change: within(screen.getByTestId('split-tender')).queryByText(/^Change/)?.textContent,
  notice: screen.queryByTestId('checkout-scan-cleared')?.textContent, off: screen.getByTestId('tender-take').getAttribute('aria-disabled') === 'true',
});
const fifteen = { amount: '$15.00', change: 'Change $7.00', notice: undefined, off: false };
const cleared = { amount: '$0.00', change: undefined, notice: SCAN_CLEARED, off: true };
/** $2.00 of the $10.00 is taken in cash, so $8.00 is due, on a clock the test moves: the detector reads the time between two keys. */
async function dueEight() {
  const cart = await openCart();
  await openCheckout();
  await takeLeg(200);
  expect(text('tender-take')).toBe('Take $8.00 in Cash');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  return cart;
}

test('S8. a scan that ends while Cancel payment is open is cleared, and Keep shows the notice', async () => {
  await dueEight();
  scan('00001500');
  expect(shown()).toEqual(fifteen);
  cancelThenKeep(scanEnds);
  expect(shown()).toEqual(cleared);
}, 20_000);

test('S9. a scan that ends after the change to the phone layout is cleared with the notice', async () => {
  const { resize } = await dueEight();
  scan('00001500');
  expect(shown()).toEqual(fifteen);
  resize(390, 800);
  scanEnds();
  expect(shown()).toEqual(cleared);
}, 20_000);

test('S10. a scan typed half before and half after the change to the phone layout is cleared with the notice', async () => {
  const { resize } = await dueEight();
  scan('0000');
  resize(390, 800);
  scan('1500');
  expect(shown()).toEqual(fifteen);
  scanEnds();
  expect(shown()).toEqual(cleared);
}, 20_000);

// The library's pane sends run-start for the first key of a burst, whatever the key, and run-end as it goes.
test('S10b. the notice of a scan stands through a key that is no amount key and through the change to the phone layout', async () => {
  const { resize } = await dueEight();
  scan('00001500');
  scanEnds();
  expect(shown()).toEqual(cleared);
  scan('x');
  expect(shown()).toEqual(cleared);
  scanEnds();
  expect(shown()).toEqual(cleared);
  resize(390, 800);
  expect(shown()).toEqual(cleared);
}, 20_000);

test('S11. the notice of a scan does not come back with the next tender', async () => {
  await dueEight();
  scan('00001500');
  scanEnds();
  expect(shown()).toEqual(cleared);
  vi.useRealTimers();
  press('checkout-cancel-payment');
  press('checkout-cancel-confirm');
  await openCheckout();
  expect(text('tender-take')).toBe('Take $10.00 in Cash');
  expect(shown()).toEqual({ amount: '$10.00', change: undefined, notice: undefined, off: false });
}, 20_000);

test('S12. the picked method is still there after Cancel payment and Keep', async () => {
  await openCart();
  await openCheckout();
  await takeLeg(200);
  press('tender-method-pos_card');
  cancelThenKeep();
  expect(screen.getByTestId('tender-method-pos_card').getAttribute('aria-selected')).toBe('true');
  expect(text('tender-take')).toBe('Take $8.00 in Card');
}, 20_000);

// The library pane's first pre-type takes the notice away as well, so only the hook alone shows that it ends with its tender.
test('S13. the notice ends as the tender does', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const dispatch = vi.fn();
  const { result, rerender } = renderHook(({ active }) => useScanClearsAmount({ active, busy: false, payment: 'sale:1', dispatch }), { initialProps: { active: true } });
  for (const key of '00001500') { fireEvent.keyDown(document.body, { key }); advance(5); }
  result.current.typed();
  scanEnds();
  expect(dispatch).toHaveBeenCalledWith({ type: 'key', key: 'clear' });
  expect(result.current.scanned).toBe(true);
  rerender({ active: false });
  expect(result.current.scanned).toBe(false);
});

/** The offline question for `asked` stays over the change to the phone layout; Cancel closes it with nothing taken. */
async function cancelsOnThePhone(resize: (width: number, height: number) => void, asked: string) {
  const question = `Take ${asked} in Cash while offline?`;
  expect(within(screen.getByTestId('checkout-offline-dialog')).queryByText(question)).not.toBeNull();
  resize(390, 800);
  await act(async () => {});
  expect(within(screen.getByTestId('checkout-offline-dialog')).queryByText(question)).not.toBeNull();
  press('checkout-offline-cancel');
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  expect(text('checkout-ledger-empty')).toBe('No payments yet');
}

test('S14. an offline question cancelled after the change to the phone layout does not keep the next scan from being cleared', async () => {
  const { resize } = await openCart(undefined, 'offline');
  await openCheckout();
  press('tender-take');
  await act(async () => {});
  await cancelsOnThePhone(resize, '$10.00');
  expect(shown()).toEqual({ amount: '$10.00', change: undefined, notice: undefined, off: false });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  scan('00001500');
  expect(shown()).toEqual({ ...fifteen, change: 'Change $5.00' });
  scanEnds();
  expect(shown()).toEqual(cleared);
}, 20_000);

test('S15. a scan that ended under the offline question is cleared once it is cancelled after the change to the phone layout', async () => {
  const { resize } = await openCart(undefined, 'offline');
  await openCheckout();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  scan('00001500');
  expect(shown()).toEqual({ ...fifteen, change: 'Change $5.00' });
  press('tender-take');
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).not.toBeNull();
  scanEnds();
  await cancelsOnThePhone(resize, '$10.00');
  expect(shown()).toEqual(cleared);
}, 20_000);

test('S16. a typed amount stays when its offline question is cancelled after the change to the phone layout', async () => {
  const { resize } = await openCart(undefined, 'offline');
  await openCheckout();
  typeThree();
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
  press('tender-take');
  await act(async () => {});
  await cancelsOnThePhone(resize, '$3.00');
  expect(shown()).toEqual({ amount: '$3.00', change: undefined, notice: undefined, off: false });
  expect(text('tender-take')).toBe('Take $3.00 in Cash');
}, 20_000);

// #876: a scan that starts before the pane listens. The first three digits of 00001500 land elsewhere, the rest on the pane.
const FIFTEEN_OF_TEN = { ...fifteen, change: 'Change $5.00' };
/** Checkout with the store's methods still on their way: they arrive after the scan's third digit. */
async function scanAcrossTheMethods(startsInSearch = false) {
  let letIn!: () => void;
  await openCart(new Promise<void>(resolve => { letIn = resolve; }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const head = () => { for (const key of '000') { fireEvent.keyDown(document.activeElement!, { key }); advance(5); } };
  if (startsInSearch) {
    screen.getByTestId('catalogue-search').focus();
    head();
  }
  press('cart-checkout');
  await act(async () => {});
  expect(screen.queryByTestId('tender-methods-loading')).not.toBeNull();
  if (!startsInSearch) head();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  await act(async () => { letIn(); await new Promise<void>(resolve => { setImmediate(() => resolve()); }); });
  scan('01500');
  expect(shown()).toEqual(FIFTEEN_OF_TEN);
}

test.each([
  { row: '1 on the page', startsInSearch: false },
  { row: '2 in the catalogue search', startsInSearch: true },
])('#876 row $row: a scan that starts there while the methods load is cleared', async ({ startsInSearch }) => {
  await scanAcrossTheMethods(startsInSearch);
  scanEnds();
  expect(shown()).toEqual(cleared);
}, 20_000);

test('#876 row 3 the Enter of a scan that started while the methods loaded clears the amount and presses nothing', async () => {
  await scanAcrossTheMethods();
  const take = screen.getByTestId('tender-take');
  take.focus();
  expect(fireEvent.keyDown(take, { key: 'Enter' })).toBe(false);
  fireEvent.keyUp(take, { key: 'Enter' });
  await act(async () => {});
  expect(shown()).toEqual(cleared);
  expect(text('checkout-ledger-remaining')).toBe('$10.00');
}, 20_000);

test('#876 row 8b a yes to a sale that changed behind the question takes nothing and gives back no amount of a scan', async () => {
  await openCart(undefined, 'offline');
  await openCheckout();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  scan('00001500');
  press('tender-take');
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).not.toBeNull();
  scanEnds();
  expect(shown()).toEqual({ ...FIFTEEN_OF_TEN, off: true });
  // The till's own scanner rings up another Cold Brew ($4.00).
  for (const key of [...'2000000000039', 'Enter']) {
    fireEvent.keyDown(screen.getByTestId('checkout-offline-confirm'), { key });
    advance(5);
  }
  expect(text('checkout-ledger-remaining')).toBe('$14.00');
  press('checkout-offline-confirm');
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  expect(screen.queryByTestId('tender-sale-changed')).not.toBeNull();
  expect(shown()).toEqual(cleared);
  expect(text('checkout-ledger-empty')).toBe('No payments yet');
  expect(text('checkout-ledger-remaining')).toBe('$14.00');
}, 20_000);

test('#876 row 16 the plan and the typed amount of a completed sale do not reach the next one', async () => {
  await openCart();
  await openCheckout();
  press('tender-split-chip');
  press('tender-split-even-2');
  press('tender-take');
  await act(async () => {});
  expect(text('tender-plan')).toBe('2 of 2');
  for (const key of '1500') press(`tender-keypad-key-${key}`);
  expect(text('tender-entry-amount')).toBe('$15.00');
  press('tender-take');
  await screen.findByTestId('receipt-order');
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  fireEvent.click(await screen.findByText('Cold Brew'));
  await openCheckout();
  expect(screen.queryByTestId('tender-plan')).toBeNull();
  expect(text('tender-take')).toBe('Take $4.00 in Cash');
  expect(shown()).toEqual({ amount: '$4.00', change: undefined, notice: undefined, off: false });
}, 20_000);

test('#876 row 23 a scan that ends after its offline question was cancelled on the phone layout is cleared', async () => {
  const { resize } = await openCart(undefined, 'offline');
  await openCheckout();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  scan('00001500');
  expect(shown()).toEqual(FIFTEEN_OF_TEN);
  press('tender-take');
  await act(async () => {});
  await cancelsOnThePhone(resize, '$10.00');
  expect(shown()).toEqual(FIFTEEN_OF_TEN);
  scanEnds();
  expect(shown()).toEqual(cleared);
}, 20_000);
