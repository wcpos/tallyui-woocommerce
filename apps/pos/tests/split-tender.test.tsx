import { setLineQuantity } from './cart-line-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { loadSession, saveSession } from '../lib/auth/session';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import paymentMethods from './fixtures/fork-payment-methods.json';
import * as CatalogueContext from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash, takeLeg } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { WEDGE_END_OF_SCAN_MS } from '../lib/scan/wedge';

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => {
  cleanup();
  forgetPaymentMethods();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

test('a quiet read adds Card only after the open cash payment is cancelled and reopened', async () => {
  const key = 'tallywoo.payment_methods.v1';
  const site = loadSession()!.site.wcposApiUrl;
  localStorage.setItem(key, JSON.stringify({ [site]: [APP_PAYMENT_METHODS[0]] }));
  const read = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(Response.json(paymentMethods));
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => String(input).endsWith('/payment-methods') ? read()
    : String(input).endsWith('/stores') ? Response.json(stores) : fetch(input));
  const connector = createWooCommerceConnector();
  const storage = getRxStorageMemory();
  const view = (multi: boolean) => (
    <SessionProvider>
      <OutboxProvider storage={storage}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments={multi} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(view(false));
  await screen.findByText('Order store ready');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    rerender(view(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(screen.getByTestId('tender-method-pos_cash')).not.toBeNull();
    expect(screen.queryByTestId('tender-method-pos_card')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(JSON.parse(localStorage.getItem(key)!)[site]).toHaveLength(2);
    expect(screen.queryByTestId('tender-method-pos_card')).toBeNull();
    fireEvent.click(screen.getByTestId('checkout-close'));
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(screen.getByTestId('tender-method-pos_card')).not.toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}, 20_000);

test.each([
  { scenario: 'a scan adds a line during the two-pane checkout', code: '2000000000015', leg: false, before: '$3.00', after: '$6.00', quantity: '2' },
  // @tallyui/pos 4.0.0 f1c118f: a captured till payment refuses line changes (SALE_HAS_PAYMENT).
  { scenario: 'a scan adds nothing after one leg is taken', code: '2000000000015', leg: true, before: '$2.00', after: '$2.00', quantity: '1' },
  { scenario: 'an unknown code adds nothing during the two-pane checkout', code: '999999999', leg: false, before: '$3.00', after: '$3.00', quantity: '1' },
])('$scenario', async ({ code, leg, before, after, quantity }) => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 600 } })),
  }));
  const fakeTransport = { send };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={true} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  expect(within(screen.getByTestId('pos-cart-panel')).getByTestId('checkout-ledger-pane')).not.toBeNull();
  if (leg) await takeLeg(100);
  expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe(before);
  const recordedLegs = within(screen.getByTestId('checkout-ledger')).queryAllByTestId(/^checkout-leg-/)
    .map(row => ({ id: row.getAttribute('data-testid'), text: row.textContent }));
  if (leg) {
    expect(recordedLegs).toHaveLength(1);
    expect(recordedLegs[0].text).toContain('Cash');
    expect(recordedLegs[0].text).toContain('$1.00');
  }
  vi.useFakeTimers();
  try {
    act(() => {
      for (const key of [...code, 'Enter']) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      }
    });
    expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe(after);
    expect(within(screen.getByTestId('checkout-ledger')).queryAllByTestId(/^checkout-leg-/)
      .map(row => ({ id: row.getAttribute('data-testid'), text: row.textContent }))).toEqual(recordedLegs);
    expect(screen.getByTestId('checkout-ledger-paid').textContent).toBe(leg ? '$1.00' : '$0.00');
    expect(screen.queryByTestId('variation-picker')).toBeNull();
    expect(screen.queryByText('Choose an option')).toBeNull();
    if (!leg) {
      // This tree has no Toaster; return to the cart to verify the scanned quantity.
      fireEvent.click(screen.getByTestId('checkout-close'));
      expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe(quantity);
      expect(screen.queryByTestId('variation-picker')).toBeNull();
      expect(screen.queryByText('Choose an option')).toBeNull();
    }
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}, 20_000);

test('cash quick amounts start at the remaining balance after a payment leg', async () => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 600 } })),
  }));
  const fakeTransport = { send };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={true} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  await takeLeg(200);
  expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe('$4.00');
  expect(screen.getByTestId('tender-quick-exact').textContent).toBe('Exact $4.00');
  expect(screen.getAllByTestId(/^tender-quick-\d/).map(chip => chip.textContent)).toEqual(['$5.00', '$10.00', '$50.00']);
}, 20_000);

test.each([true, false, undefined])('uses the advertised tender UI with multiplePayments=%s', async multiplePayments => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 600 } })),
  }));
  const fakeTransport = { send };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={multiplePayments} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  if (multiplePayments === true) {
    await screen.findByTestId('tender-keypad');
    expect(screen.getByTestId('checkout-ledger')).not.toBeNull();
    await takeLeg(200);
    expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe('$4.00');
    await takeLeg(400, 'pos_card');
  } else {
    expect(screen.getByTestId('checkout-keypad')).not.toBeNull();
    expect(within(screen.getByTestId('pos-products-panel')).queryByTestId('checkout-ledger')).toBeNull();
    await takeCash(600);
  }
  const receipt = within((await screen.findByTestId('receipt-order')).parentElement!);
  expect(receipt.getByLabelText('Total: $6.00')).not.toBeNull();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const envelopes = send.mock.calls.flatMap(([batch]) => batch);
  expect(envelopes).toHaveLength(1);
  const { payments, totalMinor } = envelopes[0].payload;
  expect(payments).toEqual(multiplePayments === true
    ? [expect.objectContaining({ method: 'cash', amountMinor: 200 }), expect.objectContaining({ method: 'external', amountMinor: 400 })]
    : [expect.objectContaining({ method: 'cash', amountMinor: 600 })]);
  expect(payments.reduce((sum, payment) => sum + payment.amountMinor, 0)).toBe(totalMinor);
}, 20_000);

test('the existing outbox transport sees a catalogue capability that arrives later', async () => {
  const catalogue = vi.spyOn(CatalogueContext, 'useCatalogue').mockReturnValue({ catalogue: null, products: [], status: 'starting' });
  // connector 5.6.1 reads /site (stock WCPOS 1.10.20) and /status, which must advertise order_payments_list for a split.
  const fetchStub = vi.fn<typeof fetch>(async input => String(input).endsWith('/site') ? Response.json({ wcpos_version: '1.10.20' })
    : String(input).endsWith('/payment-methods') ? new Response(null, { status: 404 })
    : String(input).endsWith('/status') ? Response.json({ capabilities: ['order_payments_list'] }) : Response.json({
    document: { id: 115, status: 'completed', total: '6.000000' }, currentRevision: 'r1',
  }, { status: 201 }));
  vi.stubGlobal('fetch', fetchStub);
  const posts = () => fetchStub.mock.calls.filter(([, init]) => init?.method === 'POST');
  const storage = getRxStorageMemory();
  const connector = createWooCommerceConnector();
  const view = (multiplePayments?: boolean) => (
    <SessionProvider>
      <OutboxProvider storage={storage}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={multiplePayments} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(view());
  await screen.findByText('Order store ready');
  catalogue.mockReturnValue({ catalogue: { capabilities: { orderCreate: 3, multiplePayments: true } } as Catalogue,
    products, status: 'ready' });
  rerender(view(true));
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  await takeLeg(200);
  await takeLeg(400, 'pos_card');
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(screen.queryByTestId('sync-status')).toBeNull());
  expect(posts()).toHaveLength(1);
  const { payload } = JSON.parse(posts()[0][1]!.body as string);
  expect(payload.payment_method).toBe('pos_card');
  expect(JSON.parse(payload.meta_data.find((entry: { key: string }) => entry.key === '_woocommerce_pos_payments').value)).toHaveLength(2);
}, 20_000);

test.each([
  { scenario: 'Split 3 ways prefills each share', kind: 'three' },
  { scenario: 'the plan starts after a leg already taken', kind: 'prior' },
  { scenario: 'Split off clears the plan and restores the balance', kind: 'change' },
  { scenario: 'the one-payment pane has no Split chip', kind: 'single' },
  { scenario: 'a voided leg is not counted by a split started after it', kind: 'voided' },
])('$scenario', async ({ kind }) => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 600 } })),
  }));
  const fakeTransport = { send };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={kind !== 'single'} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  if (kind === 'single') {
    expect(screen.getByTestId('checkout-entry').textContent).toBe('$6.00');
    expect(screen.queryByTestId('tender-split-chip')).toBeNull();
    return;
  }
  await screen.findByTestId('tender-keypad');
  const amount = () => screen.getByTestId('tender-entry-amount').textContent;
  const plan = () => screen.queryByTestId('tender-plan')?.textContent ?? null;
  const take = async () => { fireEvent.click(screen.getByTestId('tender-take')); await act(async () => {}); };
  if (kind === 'prior') await takeLeg(100);
  if (kind === 'voided') {
    await takeLeg(100);
    fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
    await waitFor(() => expect(screen.getByTestId(/^checkout-status-leg-/).textContent).toBe('Voided'));
  }
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  expect(screen.getByTestId('tender-split-heading').textContent).toBe('Split the rest');
  expect(screen.getByTestId('tender-split-chip').getAttribute('aria-pressed')).toBe('true');
  if (kind === 'prior') {
    expect(within(screen.getByTestId('tender-split-even-2')).getByText('$2.50 each')).not.toBeNull();
    fireEvent.click(screen.getByTestId('tender-split-even-2'));
    expect(amount()).toBe('$2.50');
    expect(plan()).toBe('1 of 2');
    expect(screen.getByTestId('tender-plan-done').textContent).toBe('Cash $1.00');
    return;
  }
  if (kind === 'voided') {
    expect(within(screen.getByTestId('tender-split-even-2')).getByText('$3.00 each')).not.toBeNull();
    fireEvent.click(screen.getByTestId('tender-split-even-2'));
    expect(amount()).toBe('$3.00');
    expect(plan()).toBe('1 of 2');
    await take();
    expect(plan()).toBe('2 of 2');
    return;
  }
  if (kind === 'change') {
    fireEvent.click(screen.getByTestId('tender-split-even-2'));
    expect(amount()).toBe('$3.00');
    fireEvent.click(screen.getByTestId('tender-split-chip'));
    expect(screen.queryByTestId('tender-split-heading')).toBeNull();
    expect(screen.queryAllByTestId(/^tender-split-even-/)).toHaveLength(0);
    expect(plan()).toBeNull();
    expect(amount()).toBe('$6.00');
    expect(screen.getByTestId('tender-split-chip').getAttribute('aria-pressed')).toBe('false');
    return;
  }
  const tile = within(screen.getByTestId('tender-split-even-3'));
  expect(within(screen.getByTestId('tender-split-ways')).getByTestId('tender-split-even-6')).not.toBeNull();
  expect(tile.getByText('3 ways')).not.toBeNull();
  expect(tile.getByText('$2.00 each')).not.toBeNull();
  fireEvent.click(screen.getByTestId('tender-split-even-3'));
  expect(amount()).toBe('$2.00');
  expect(plan()).toBe('1 of 3');
  expect(screen.getByTestId('tender-take').textContent).toBe('Take $2.00 in Cash');
  expect(screen.getByTestId('tender-plan-leg-0').textContent).toBe('$2.00');
  expect(screen.getByTestId('tender-plan-leg-1').textContent).toBe('Then 2 × $2.00');
  expect(screen.queryByTestId('tender-plan-leg-2')).toBeNull();
  await take();
  expect(plan()).toBe('2 of 3');
  expect(amount()).toBe('$2.00');
  expect(screen.getByTestId('tender-plan-done').textContent).toBe('Cash $2.00');
  fireEvent.click(screen.getByTestId('tender-method-pos_card'));
  expect(amount()).toBe('$2.00');
  expect(screen.getByTestId('tender-take').textContent).toBe('Take $2.00 in Card');
  await take();
  expect(plan()).toBe('3 of 3');
  expect(amount()).toBe('$2.00');
  expect(screen.getByTestId('tender-plan-done').textContent).toBe('2 paid · $4.00');
  await take();
  const receipt = within((await screen.findByTestId('receipt-order')).parentElement!);
  expect(receipt.getByLabelText('Total: $6.00')).not.toBeNull();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const envelopes = send.mock.calls.flatMap(([batch]) => batch);
  expect(envelopes).toHaveLength(1);
  expect(envelopes[0].payload.payments).toEqual([
    expect.objectContaining({ method: 'cash', amountMinor: 200 }),
    expect.objectContaining({ method: 'external', amountMinor: 200 }),
    expect.objectContaining({ method: 'external', amountMinor: 200 }),
  ]);
}, 20_000);

test.each([
  { scenario: 'a 2-way split below the planned share moves the rest to the next payment', ways: 2, entry: 100, hint: 'Less than planned · $2.00 moves to the next payment' },
  { scenario: 'a 3-way split below the planned share names payments 2 and 3', ways: 3, entry: 100, hint: 'Less than planned · $1.00 moves to payments 2 and 3' },
  { scenario: 'a 4-way split below the planned share counts the next 3 payments', ways: 4, entry: 100, hint: 'Less than planned · $0.50 moves to the next 3 payments' },
  { scenario: 'a split entry at exactly the planned share has no hint', ways: 2, entry: 300, hint: '' },
  { scenario: 'with no plan an entry below the balance is still a part payment', ways: 0, entry: 100, hint: 'Part payment · $5.00 left after this' },
])('$scenario', async ({ ways, entry, hint }) => {
  const fakeTransport = { send: vi.fn<CommandTransport<OrderCreateEnvelope>['send']>() };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={true} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  if (ways > 0) {
    fireEvent.click(screen.getByTestId('tender-split-chip'));
    fireEvent.click(screen.getByTestId(`tender-split-even-${ways}`));
    expect(screen.getByTestId('tender-plan').textContent).toBe(`1 of ${ways}`);
  }
  fireEvent.click(screen.getByTestId('tender-keypad-key-clear'));
  for (const digit of String(entry)) fireEvent.click(screen.getByTestId(`tender-keypad-key-${digit}`));
  if (ways > 0 && hint) expect(screen.getByTestId('tender-plan-hint').textContent).toBe(hint);
  else expect(screen.queryByTestId('tender-plan-hint')).toBeNull();
  if (ways === 0) expect(screen.getByTestId('tender-entry-hint').textContent).toBe(hint);
  expect(fakeTransport.send).not.toHaveBeenCalled();
}, 20_000);

// v2 tender-pane.tsx:377: the tender column scrolls, so a tall phone checkout reaches Back and the commit button.
test.each([
  { scenario: 'the phone tender and its ledger scroll in checkout-scroll', width: 390, multiplePayments: true, checkout: true },
  { scenario: 'the one-payment tender scrolls in checkout-scroll', width: 900, multiplePayments: false, checkout: true },
  { scenario: 'the cart stage has no checkout-scroll', width: 390, multiplePayments: true, checkout: false },
])('$scenario', async ({ width, multiplePayments, checkout }) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments={multiplePayments} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  if (!checkout) {
    expect(screen.getByTestId('cart-checkout')).not.toBeNull();
    expect(screen.queryByTestId('checkout-scroll')).toBeNull();
    return;
  }
  fireEvent.click(screen.getByTestId('cart-checkout'));
  if (multiplePayments) await screen.findByTestId('tender-keypad');
  const scroll = within(screen.getByTestId('checkout-scroll'));
  expect(scroll.getByTestId(multiplePayments ? 'tender-pane' : 'checkout-tender')).not.toBeNull();
  if (multiplePayments) expect(scroll.getByTestId('checkout-ledger-pane')).not.toBeNull();
}, 20_000);

const text = (testId: string) => screen.getByTestId(testId).textContent;
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** Presses each key on the focused element, `gap` ms apart. False when the last one was prevented. */
function typeKeys(keys: Iterable<string>, gap: number): boolean {
  let allowed = true;
  for (const key of keys) {
    allowed = fireEvent.keyDown(document.activeElement!, { key });
    advance(gap);
  }
  return allowed;
}
const figures = () => ({ entry: text('tender-entry-amount'), hint: text('tender-entry-hint'), take: text('tender-take'),
  tendered: screen.queryByTestId('tender-tendered-line')?.textContent, refused: screen.queryByTestId('tender-entry-refused') !== null,
  off: screen.getByTestId('tender-take').getAttribute('aria-disabled') === 'true' });
/** `typeKeys`, with a look at the figures after every single key: they stay `still`. */
function typeUnseen(keys: string, gap: number, still: ReturnType<typeof figures>) {
  for (const key of keys) {
    typeKeys([key], gap);
    expect(figures(), `after ${key} of ${keys}`).toEqual(still);
  }
}
const due = (entry: string) => ({ entry, hint: '', take: `Take ${entry} in Cash`, tendered: undefined, refused: false, off: false });
const TYPED = { ...due('$3.00'), entry: '$10.00', hint: 'Change $7.00', tendered: 'Tendered $10.00' };
const FIVE_CENTS = { ...due('$0.05'), hint: 'Part payment · $2.95 left after this' };

/** The split pane with one Espresso ($3.00). */
async function openSplit() {
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments={true} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
}

// #802. `next` is the amount after a 7 typed once the scan has ended.
test.each([
  { row: '1 untouched', before: due('$3.00'), next: '$0.07' },
  { row: '3 untouched, 13 digits', code: '4711471147114', before: due('$3.00'), next: '$0.07' },
  { row: '4 $10.00 typed by hand', hand: '1000', before: TYPED, next: '$100.07' },
  { row: '7 no Enter', end: [], before: due('$3.00'), next: '$0.07' },
  { row: '10 a 5 by hand 100 ms before the scan', hand: '5', handGap: 100, before: FIVE_CENTS, next: '$0.57' },
  { row: '12 focus on the keypad\'s 5', focus: 'tender-keypad-key-5', before: due('$3.00'), next: '$0.07' },
  { row: '12 focus on the Card tile', focus: 'tender-method-pos_card', before: due('$3.00'), next: '$0.07' },
  { row: '17 one code with a pause of 60 ms', pause: 60, more: '00005678', before: due('$3.00'), next: '$0.07' },
  { row: '18 two codes without Enter, 100 ms apart', pause: 100, more: '00005678', end: [], before: due('$3.00'), next: '$0.07' },
  { row: '15 the scan adds an Espresso', code: '2000000000015', before: due('$3.00'), after: due('$6.00'), next: '$0.07' },
])('#802 split, row $row', async ({ hand = '', handGap = 200, code = '00001234', pause = 5, more = '', end = ['Enter'], focus, before, after = before, next }) => {
  await openSplit();
  if (focus) (await screen.findByTestId(focus)).focus();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    typeKeys(hand, handGap);
    expect(figures()).toEqual(before);
    typeUnseen(code, 5, before);
    advance(pause - 5);
    typeUnseen(more, 5, before);
    const allowed = end.length > 0 && typeKeys(end, 5);
    // A browser turns an unprevented Enter on a button into its click; jsdom does not.
    if (allowed && focus) fireEvent.click(screen.getByTestId(focus));
    expect(allowed).toBe(false);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(figures()).toEqual(after);
    typeKeys('7', 200);
    expect(text('tender-entry-amount')).toBe(next);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}, 20_000);

const CARD = { ...due('$3.00'), take: 'Take $3.00 in Card' };
test.each([
  { row: '22 the Card tile', hand: '', button: 'tender-method-pos_card' },
  { row: '23 the balance chip', hand: '1000', button: 'tender-quick-balance' },
])('#802 split, row $row pressed before the burst ends stands', async ({ hand, button }) => {
  await openSplit();
  const card = await screen.findByTestId('tender-method-pos_card');
  // Only a method without change has the balance chip.
  if (hand) fireEvent.click(card);
  screen.getByTestId('tender-pane').focus();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    typeKeys(hand, 200);
    const before = figures();
    expect(before.entry).toBe(hand ? '$10.00' : '$3.00');
    typeUnseen('00001234', 5, before);
    fireEvent.click(screen.getByTestId(button));
    expect(figures()).toEqual(CARD);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(figures()).toEqual(CARD);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}, 20_000);

test('#802 split, row 24: a scan leaves the opened Split strip open', async () => {
  await openSplit();
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    const before = figures();
    typeUnseen('00001234', 5, before);
    expect(typeKeys(['Enter'], 5)).toBe(false);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(figures()).toEqual(before);
    expect(screen.getByTestId('tender-split-heading')).not.toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}, 20_000);
