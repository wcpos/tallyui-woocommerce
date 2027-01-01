import { setLineQuantity } from './cart-line-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CancelPaymentView } from '../components/cancel-payment-view';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeLeg } from './tender-helpers';
import { classesOf } from './classes-of';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { heldFor } from '../lib/till-hold';

let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];
let send: ReturnType<typeof vi.fn<CommandTransport<OrderCreateEnvelope>['send']>>;

beforeEach(async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  // Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
  const data = new Map<string, string>([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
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
  send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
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
          multiplePayments />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  // The split path mounts the library TenderPane once the connector has answered for its methods (ADR-094 D5).
  await screen.findByTestId('tender-keypad');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  return <span>Order store ready</span>;
}

test('N-7: cancellation names the terminal, keeps cash instructions and falls back to Card', () => {
  const [cash, card] = APP_PAYMENT_METHODS;
  const methods = [{ ...cash, title: 'Till cash' }, { ...card, title: 'Store terminal' }];
  const payment = { id: 'terminal', method: 'card', methodId: card.id, amountMinor: 1000 };
  render(<CancelPaymentView currency="USD" methods={methods} marks={new Map([['verify', 'check']])}
    onKeep={() => {}} onConfirm={() => {}} payments={[
      payment, { ...payment, id: 'verify' },
      { id: 'cash', method: 'cash', methodId: cash.id, amountMinor: 400 },
      { id: 'other', method: 'external', methodId: 'unknown', amountMinor: 300 },
    ]} />);
  expect(screen.getAllByTestId(/^checkout-cancel-leg-/).map(leg => leg.textContent)).toEqual([
    'Void $10.00 on Store terminal',
    '$10.00 Store terminal. Check the finished order before giving this back.',
    'Return $4.00 cash to the customer',
    'Void $3.00 on Card',
  ]);
});

test('The X with a cash leg asks before cancelling, and Keep taking payment returns with the leg', async () => {
  await takeLeg(200);
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.getByText('Cancel this payment?')).not.toBeNull();
  expect(screen.getByTestId('checkout-cancel-confirm').textContent).toBe('Cancel payments');
  expect(screen.getByText('Money already taken has to go back to the customer:')).not.toBeNull();
  expect(screen.queryAllByTestId(/^checkout-cancel-leg-/).map(element => element.textContent)).toEqual(['Return $2.00 cash to the customer']);
  expect(screen.queryByTestId('tender-pane')).toBeNull();
  fireEvent.click(screen.getByTestId('checkout-cancel-keep-going'));
  expect(screen.getByTestId('checkout-ledger-totals').textContent).toContain('Paid$2.00');
  expect(screen.queryAllByTestId(/^checkout-leg-/)).toHaveLength(1);
}, 20_000);

test('Cancel payments lists cash and card legs, then returns to the cart with nothing paid', async () => {
  await takeLeg(200);
  fireEvent.click(screen.getByTestId('tender-method-pos_card'));
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-1' } });
  await takeLeg(100, 'pos_card');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.queryAllByTestId(/^checkout-cancel-leg-/).map(element => element.textContent)).toEqual([
    'Return $2.00 cash to the customer', 'Void $1.00 on Card',
  ]);
  fireEvent.click(screen.getByTestId('checkout-cancel-confirm'));
  await waitFor(() => expect(screen.queryByTestId('cancel-payment')).toBeNull());
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(screen.getByTestId('checkout-ledger-totals').textContent).toContain('Paid$0.00');
  expect(screen.getAllByTestId(/^checkout-leg-/)).toHaveLength(2);
  expect(screen.getAllByTestId(/^checkout-status-leg-/).map(badge => badge.textContent)).toEqual(['Voided', 'Voided']);
  expect(send).not.toHaveBeenCalled();
}, 20_000);

/** Cancels every payment taken and waits for the cart. */
async function cancelAll() {
  fireEvent.click(screen.getByTestId('checkout-close'));
  fireEvent.click(screen.getByTestId('checkout-cancel-confirm'));
  await waitFor(() => expect(screen.queryByTestId('cancel-payment')).toBeNull());
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
}

test('Cancelled payments stay on the order as voided and do not keep the till in this tab', async () => {
  await takeLeg(200);
  await takeLeg(200);
  expect(heldFor()).toBe('payment');
  await cancelAll();
  expect(heldFor()).toBeUndefined();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(screen.getAllByTestId(/^checkout-status-leg-/).map(badge => badge.textContent)).toEqual(['Voided', 'Voided']);
}, 20_000);

test('A new payment after cancelled ones keeps the till in this tab', async () => {
  await takeLeg(200);
  await takeLeg(200);
  await cancelAll();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(300);
  expect(screen.getByTestId('checkout-ledger-totals').textContent).toContain('Paid$3.00');
  expect(heldFor()).toBe('payment');
}, 20_000);

test('The X with no leg goes straight to the cart', async () => {
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  expect(screen.queryByText('Cancel this payment?')).toBeNull();
}, 20_000);

test('The Cancel payment button sits in the title bar, before the X, and opens the same view', async () => {
  expect(screen.queryByTestId('checkout-cancel-payment')).toBeNull();
  await takeLeg(200);
  const bar = screen.getByTestId('checkout-title-bar');
  const button = within(bar).getByTestId('checkout-cancel-payment');
  expect(button.compareDocumentPosition(within(bar).getByTestId('checkout-close')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByTestId('checkout-cancel-payment').getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(screen.getByTestId('checkout-cancel-payment'));
  expect(screen.getByTestId('cancel-payment')).not.toBeNull();
  expect(screen.queryAllByTestId(/^checkout-cancel-leg-/).map(element => element.textContent)).toEqual(['Return $2.00 cash to the customer']);
}, 20_000);

test('A new tender after cancelling does not reopen the view', async () => {
  await takeLeg(200);
  fireEvent.click(screen.getByTestId('checkout-close'));
  fireEvent.click(screen.getByTestId('checkout-cancel-confirm'));
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await takeLeg(300);
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  expect(screen.getByTestId('checkout-ledger-totals').textContent).toContain('Paid$3.00');
}, 20_000);

test('Cancel payment is v2\'s outline-destructive, sm beside the title on a wide screen', async () => {
  await takeLeg(200);
  const classes = classesOf('checkout-cancel-payment');
  expect(classes).toEqual(expect.arrayContaining(['border', 'border-destructive', 'bg-card', 'h-9']));
  expect(classes).not.toContain('h-10');
}, 20_000);

test('While the order saves, Cancel payment and the X are disabled and a press opens no confirm', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const insert = orders!.insert.bind(orders!);
  vi.spyOn(orders!, 'insert').mockImplementationOnce(async doc => { await gate; return insert(doc); });
  await takeLeg(200);
  await takeLeg(400);
  await waitFor(() => expect(screen.getByTestId('checkout-cancel-payment').getAttribute('aria-disabled')).toBe('true'));
  expect(screen.getByTestId('checkout-cancel-payment').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('checkout-cancel-payment'));
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  expect(screen.getByTestId('checkout-close').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);
