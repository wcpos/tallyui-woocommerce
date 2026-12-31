import { noTaxSettings } from './fixtures/store-settings';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommandTransport, createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope, StoreOrder } from '@tallyui/core';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { canSyncOrder, isNeverStored, ReceiptSyncOrder } from '../components/receipt-sync-order';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { dismissToast, getToasts } from '../lib/toast/toast';
import * as toasts from '../lib/toast/toast';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash } from './tender-helpers';

// v2 receipt-actions.tsx:24-38 and hooks/use-sync-order.ts; copy core.json:34, :38 (order_synced) and :657 (failed_to_save_order).
const NOT_SAVED = 'Not saved to the store · no order number';
const AWAITING = 'Awaiting store · not yet confirmed';
const BUTTON = 'receipt-sync-order-button';

const props: ComponentProps<typeof SaleScreen> = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  signIn();
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
});

// A fresh site each time: a second sale in one test needs its own order store.
function signIn() {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
}

afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.querySelectorAll('style[data-receipt-print], style[data-receipt-page]').forEach(style => style.remove());
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

type Send = CommandTransport<OrderCreateEnvelope>['send'];

const applied = (envelope: OrderCreateEnvelope) => ({ id: envelope.id, status: 'applied' as const,
  serverRefs: { orderId: '305', displayId: '305', totalMinor: 300 } });
const rejected = (envelope: OrderCreateEnvelope, code = 'store_configuration', message = 'A store setting needs changing.',
  data?: Record<string, unknown>) => ({ id: envelope.id, status: 'rejected' as const, error: { code, message, ...(data && { data }) } });

// The store holds an applied answer until the test releases it (never, for a sale the store has not heard); it refuses at once.
function gated(answer: typeof applied | typeof rejected) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const send = vi.fn<Send>(async batch => {
    if (answer === applied) await gate;
    return { kind: 'results', results: batch.map(envelope => answer(envelope)) };
  });
  return { send, release };
}

// The store refuses the first batch and applies every later one.
function refuseThenApply() {
  let calls = 0;
  return vi.fn<Send>(async batch => {
    const first = calls++ === 0;
    return { kind: 'results', results: batch.map(envelope => (first ? rejected(envelope) : applied(envelope))) };
  });
}

async function sellEspresso(send: Send, quantity = 1, history: OrderHistorySource | null = null) {
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen {...props} />
        <OrdersScreen onBack={() => {}} history={history} storeName={props.storeName} cashierName={props.cashierName} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  const espresso = screen.getByText('Espresso');
  for (let i = 0; i < quantity; i++) fireEvent.click(espresso);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300 * quantity);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-order')).not.toBeNull());
}

async function openOrdersReceipt() {
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await vi.waitFor(() => expect(screen.getByTestId(/^order-open-/)).not.toBeNull());
  fireEvent.click(screen.getByTestId(/^order-open-/));
  await vi.waitFor(() => expect(screen.getByTestId('receipt-order')).not.toBeNull());
}

const refused = (code: string, extra: Partial<PosOrder> = {}) => ({ syncStatus: 'rejected' as const, error: { code, message: 'No.' }, ...extra });

test('canSyncOrder: only a refused, unsaved, requeueable order', () => {
  expect(canSyncOrder(refused('store_configuration'))).toBe(true);
  for (const code of ['idempotency_mismatch', 'coupon_invalid', 'total_mismatch']) expect(canSyncOrder(refused(code))).toBe(false);
  expect(canSyncOrder(refused('store_configuration', { serverRefs: { orderId: '305', totalMinor: 300 } }))).toBe(false);
  expect(canSyncOrder({ syncStatus: 'pending' })).toBe(false);
  expect(canSyncOrder({ syncStatus: 'applied', serverRefs: { orderId: '305', totalMinor: 300 } })).toBe(false);
  expect(canSyncOrder(undefined)).toBe(false);
});

test('isNeverStored: only a sale refused for good, with no order on the store', () => {
  expect(isNeverStored(refused('total_mismatch'))).toBe(true);
  expect(isNeverStored(refused('store_configuration'))).toBe(false);
  expect(isNeverStored(refused('total_mismatch', { serverRefs: { orderId: '305', totalMinor: 300 } }))).toBe(false);
  expect(isNeverStored({ syncStatus: 'pending' })).toBe(false);
  expect(isNeverStored(undefined)).toBe(false);
});

test('a refused sale\'s receipt offers Save to store; pressing it resends the sale under the same command id and toasts Order #305 synced', async () => {
  const send = refuseThenApply();
  await sellEspresso(send);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-store-line').textContent).toBe(NOT_SAVED));
  expect(screen.getByTestId(BUTTON).textContent).toBe('Save to store');
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => {
    expect(screen.queryByTestId(BUTTON)).toBeNull();
    expect(screen.queryByTestId('receipt-store-line')).toBeNull();
  });
  expect(send).toHaveBeenCalledTimes(2);
  // store_configuration is in SAME_COMMAND_CODES (@tallyui/pos 6.19.0 order-outbox.ts:25), so the resend keeps the id.
  expect(send.mock.calls[1][0][0].id).toBe(send.mock.calls[0][0][0].id);
  // The till's own success toast (Espresso added to cart) shares the stack, so count by title.
  await vi.waitFor(() => expect(getToasts().filter(t => t.type === 'success' && t.title === 'Order #305 synced')).toHaveLength(1));
}, 20_000);

test('a resend the store refuses again toasts Failed to save order and offers the button again', async () => {
  const toast = vi.spyOn(toasts, 'toast');
  const { send } = gated(rejected);
  await sellEspresso(send);
  await vi.waitFor(() => expect(screen.getByTestId(BUTTON)).not.toBeNull());
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => expect(getToasts().some(t => t.type === 'error' && t.title === 'Failed to save order')).toBe(true));
  expect(toast.mock.calls.find(([item]) => item.title === 'Failed to save order')![0]).not.toHaveProperty('description');
  expect(toast.mock.calls.find(([item]) => item.title === 'Failed to save order')![0]).not.toHaveProperty('duration');
  await vi.waitFor(() => expect(screen.getByTestId(BUTTON).getAttribute('aria-disabled')).not.toBe('true'));
  expect(screen.getByTestId('receipt-store-line').textContent).toBe(NOT_SAVED);
  expect(send).toHaveBeenCalledTimes(2);
}, 20_000);

test('a resend refused over the total explains how to correct the order in the failure toast', async () => {
  const { send } = gated((envelope: OrderCreateEnvelope) => rejected(envelope, 'invalid_payload',
    'WooCommerce order #85 totals 13.20 but the till charged 12.00; no payment was recorded on it.',
    { orderId: '85', displayId: '85', storeCode: 'total_mismatch', tillMinor: 1200, serverMinor: 1320 }));
  await sellEspresso(send, 4);
  fireEvent.click(await screen.findByTestId(BUTTON));
  await vi.waitFor(() => expect(getToasts()).toContainEqual(expect.objectContaining({
    type: 'error', title: 'Failed to save order',
    description: 'Order #85 comes to $13.20 in WooCommerce, but this till charged $12.00, so the store refused this sale. Correct the order in WooCommerce until it comes to $12.00, but do not mark it paid or change its status, then press Save to store.',
    duration: 10_000,
  })));
  expect(screen.getByTestId('receipt-store-line').textContent).toBe('Not confirmed by the store · order #85');
}, 20_000);

test('the Orders receipt of a refused sale offers Save to store, and resending it clears the line with the receipt still open', async () => {
  const send = refuseThenApply();
  await sellEspresso(send);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-store-line').textContent).toBe(NOT_SAVED));
  await openOrdersReceipt();
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => {
    expect(screen.queryByTestId(BUTTON)).toBeNull();
    expect(screen.queryByTestId('receipt-store-line')).toBeNull();
  });
  expect(screen.getByTestId('receipt-order')).not.toBeNull();
}, 20_000);

test('while the resent sale awaits the store, the button is gone and the line says Awaiting store', async () => {
  let calls = 0;
  const send = vi.fn<Send>(async batch => {
    if (calls++ > 0) return new Promise<never>(() => {});
    return { kind: 'results', results: batch.map(envelope => rejected(envelope)) };
  });
  await sellEspresso(send);
  await vi.waitFor(() => expect(screen.getByTestId(BUTTON)).not.toBeNull());
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => {
    expect(screen.getByTestId('receipt-store-line').textContent).toBe(AWAITING);
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });
  expect(send).toHaveBeenCalledTimes(2);
}, 20_000);

test('no Save to store while the sale awaits the store, once it is saved, or when the refusal cannot be requeued', async () => {
  const { send, release } = gated(applied);
  await sellEspresso(send);
  expect(screen.getByTestId('receipt-store-line')).not.toBeNull();
  expect(screen.queryByTestId(BUTTON)).toBeNull();
  release();
  await vi.waitFor(() => expect(screen.queryByTestId('receipt-store-line')).toBeNull());
  expect(screen.queryByTestId(BUTTON)).toBeNull();
  cleanup();
  signIn();

  const refuse = vi.fn<Send>(async batch => ({ kind: 'results', results: batch.map(envelope => rejected(envelope, 'idempotency_mismatch')) }));
  await sellEspresso(refuse);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-store-line').textContent).toBe(NOT_SAVED));
  expect(screen.queryByTestId(BUTTON)).toBeNull();
}, 20_000);

// PARITY 91: the store's answer about the total, on the open receipt. Four espressos: the till charges $12.00.
const TOTALS = 'receipt-totals-notice';
const changedTotal = (envelope: OrderCreateEnvelope) => ({ ...applied(envelope),
  serverRefs: { orderId: '305', displayId: '305', totalMinor: 1210 },
  warnings: [{ code: 'total_mismatch' as const, expectedMinor: 1200, serverMinor: 1210 }] });

// Not on the customer's paper, but in the preview's scroll area: it takes the paper no room on a small screen.
function expectNoticeOffPaper() {
  const notice = screen.getByTestId(TOTALS);
  expect(screen.getByTestId('receipt-print-area').contains(notice)).toBe(false);
  expect(screen.getByTestId('receipt-preview-scroll-area').contains(notice)).toBe(true);
}

test('the store changes the total while the receipt is open: the notice comes with the answer, and again on the Orders receipt', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await sellEspresso(vi.fn<Send>(async batch => { await gate; return { kind: 'results', results: batch.map(changedTotal) }; }), 4);
  expect(screen.queryByTestId(TOTALS)).toBeNull();
  release();
  expect((await screen.findByTestId(`${TOTALS}-text`)).textContent)
    .toBe('The store recorded $12.10 for this sale, but the till charged $12.00.');
  expectNoticeOffPaper();

  await openOrdersReceipt();
  expect(screen.getByTestId(`${TOTALS}-title`).textContent).toBe("Your store changed this order's totals");
  expectNoticeOffPaper();
}, 20_000);

test('the store refuses the sale over the total: the receipt says so, until the sale is sent again', async () => {
  let calls = 0;
  await sellEspresso(vi.fn<Send>(async batch => {
    if (calls++ > 0) return new Promise<never>(() => {});
    return { kind: 'results', results: batch.map(envelope => rejected(envelope, 'invalid_payload', 'No.',
      { storeCode: 'total_mismatch', orderId: '305', displayId: '305', tillMinor: 1200, serverMinor: 1210 })) };
  }), 4);
  expect((await screen.findByTestId(`${TOTALS}-title`)).textContent).toBe("Your store and this till disagree on this order's total");
  expect(screen.getByTestId(`${TOTALS}-text`).textContent).toContain('Order #305 comes to $12.10 in WooCommerce, but this till charged $12.00,');
  expect(screen.queryByTestId(`${TOTALS}-advice`)).toBeNull();
  expectNoticeOffPaper();
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => expect(screen.queryByTestId(TOTALS)).toBeNull());
  expect(screen.getByTestId('receipt-store-line').textContent).toBe(AWAITING);
}, 20_000);

test('a sale refused over the total names Save to store, which is there, on its own receipt and on its Orders row', async () => {
  await sellEspresso(vi.fn<Send>(async batch => ({ kind: 'results', results: batch.map(envelope => rejected(envelope, 'invalid_payload', 'No.',
    { storeCode: 'total_mismatch', orderId: '305', displayId: '305', tillMinor: 1200, serverMinor: 1210 })) })), 4);
  expect((await screen.findByTestId(`${TOTALS}-text`)).textContent).toMatch(/, then press Save to store\.$/);
  expect(screen.getByTestId(BUTTON).textContent).toBe('Save to store');
  await openOrdersReceipt();
  expect((await screen.findByTestId(`${TOTALS}-text`)).textContent).toMatch(/, then press Save to store\.$/);
  expect(screen.getByTestId(BUTTON).textContent).toBe('Save to store');
}, 20_000);

test('a sale refused over the total for good is not told to press Save to store on its Orders receipt, which has no such button', async () => {
  await sellEspresso(vi.fn<Send>(async batch => ({ kind: 'results', results: batch.map(envelope => rejected(envelope, 'total_mismatch', 'No.',
    { storeCode: 'total_mismatch', orderId: '305', displayId: '305', tillMinor: 1200, serverMinor: 1210 })) })), 4);
  await screen.findByTestId(`${TOTALS}-text`);
  await openOrdersReceipt();
  expect((await screen.findByTestId(`${TOTALS}-text`)).textContent).toMatch(/, then send this sale again in Health, under Database\.$/);
  expect(screen.queryByTestId(BUTTON)).toBeNull();
}, 20_000);

// The till's changed sale is stored; the store's list then brings order 305, and its receipt opens from that row.
async function openStoreRowReceipt(clientOrderId: (saleId: string) => string) {
  let answer!: (page: { orders: StoreOrder[]; hasMore: boolean }) => void;
  const listed = new Promise<{ orders: StoreOrder[]; hasMore: boolean }>(resolve => { answer = resolve; });
  await sellEspresso(vi.fn<Send>(async batch => ({ kind: 'results', results: batch.map(changedTotal) })), 4, { list: () => listed });
  await screen.findByTestId(TOTALS);
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  const saleId = (await screen.findByTestId(/^order-row-/)).dataset.testid!.replace('order-row-', '');
  await act(async () => answer({ hasMore: false, orders: [{
    id: '305', reference: '305', clientOrderId: clientOrderId(saleId), status: 'completed', placedAt: '2026-10-15T10:00:00Z',
    currency: 'USD', pricesIncludeTax: false, customer: null,
    lines: [{ id: '1', name: 'Espresso', quantity: 4, subtotalMinor: 1210, subtotalTaxMinor: 0, totalMinor: 1210, taxMinor: 0 }],
    fees: [], shipping: [], coupons: [], taxLines: [], refunds: [], payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 1210 }],
    discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 1210,
  }] }));
  fireEvent.click(await screen.findByTestId('history-open-305'));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 305');
}

test("the till's changed sale opened from its store row shows the notice with both totals", async () => {
  await openStoreRowReceipt(saleId => saleId);
  expect((await screen.findByTestId(`${TOTALS}-text`)).textContent)
    .toBe('The store recorded $12.10 for this sale, but the till charged $12.00.');
  expectNoticeOffPaper();
}, 20_000);

test('a store order this till did not sell shows its receipt without the notice', async () => {
  await openStoreRowReceipt(() => 'another-till');
  // Time for the look-up of the sale behind the row, and for the notice's own read.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
  expect(screen.getByTestId('receipt-order')).not.toBeNull();
  expect(screen.queryByTestId(TOTALS)).toBeNull();
}, 20_000);

const order = (extra: Partial<PosOrder> = {}) => ({ id: 'o1', commandId: 'c1', currency: 'USD', updatedAt: '2026-01-01T00:00:00.000Z', ...refused('store_configuration'), ...extra });

// requeue() skips what isRequeueableOrder refuses (@tallyui/pos 6.19.0), so the button never offers it.
test('no Save to store for an admin-rejected sale', () => {
  const adminRejected = order({ error: { code: 'platform_error', message: 'No.', data: { platformCode: 'TALLY_ADMIN_REJECTED' } } });
  render(<ReceiptSyncOrder posOrder={adminRejected} onRequeue={vi.fn()} />);
  expect(screen.queryByTestId(BUTTON)).toBeNull();
});

test('no Save to store for a sale whose store order the till is settling', () => {
  const settling = order({ storeSettlement: { kind: 'cancel', state: 'sending', attemptId: 'a1', at: '2026-01-01T00:00:00.000Z' } });
  render(<ReceiptSyncOrder posOrder={settling} onRequeue={vi.fn()} />);
  expect(screen.queryByTestId(BUTTON)).toBeNull();
});

test('a second press while one is in flight does nothing', () => {
  const onRequeue = vi.fn(() => new Promise<number>(() => {}));
  render(<ReceiptSyncOrder posOrder={order()} onRequeue={onRequeue} />);
  fireEvent.click(screen.getByTestId(BUTTON));
  fireEvent.click(screen.getByTestId(BUTTON));
  expect(onRequeue).toHaveBeenCalledTimes(1);
  expect(onRequeue).toHaveBeenCalledWith(['o1']);
  expect(screen.getByTestId(BUTTON).getAttribute('aria-disabled')).toBe('true');
});

test('S-2: a press while the local database is stopped does nothing, and the next press asks again', () => {
  const onRequeue = vi.fn(() => new Promise<number>(() => {}));
  render(<ReceiptSyncOrder posOrder={order()} onRequeue={onRequeue} storageRefuses={vi.fn(() => false).mockReturnValueOnce(true)} />);
  fireEvent.click(screen.getByTestId(BUTTON));
  expect(onRequeue).not.toHaveBeenCalled();
  expect(getToasts()).toEqual([]);
  expect(screen.getByTestId(BUTTON).getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(screen.getByTestId(BUTTON));
  expect(onRequeue).toHaveBeenCalledExactlyOnceWith(['o1']);
});

test('a requeue of 0 or a throw toasts Failed to save order', async () => {
  const onRequeue = vi.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('offline'));
  render(<ReceiptSyncOrder posOrder={order()} onRequeue={onRequeue} />);
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => expect(getToasts().map(t => [t.type, t.title])).toEqual([['error', 'Failed to save order']]));
  dismissToast();
  await vi.waitFor(() => expect(screen.getByTestId(BUTTON).getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => expect(getToasts().map(t => [t.type, t.title])).toEqual([['error', 'Failed to save order']]));
  expect(onRequeue).toHaveBeenCalledTimes(2);
});

test('an order still carrying the pressed copy\'s updatedAt is not read as the outcome', async () => {
  const onRequeue = vi.fn().mockResolvedValue(1);
  const view = render(<ReceiptSyncOrder posOrder={order()} onRequeue={onRequeue} />);
  fireEvent.click(screen.getByTestId(BUTTON));
  await act(async () => { await Promise.resolve(); });
  view.rerender(<ReceiptSyncOrder posOrder={order()} onRequeue={onRequeue} />);
  expect(getToasts()).toEqual([]);
  view.rerender(<ReceiptSyncOrder posOrder={order({ updatedAt: '2026-01-01T00:00:01.000Z' })} onRequeue={onRequeue} />);
  await vi.waitFor(() => expect(getToasts().map(t => [t.type, t.title])).toEqual([['error', 'Failed to save order']]));
});

// Money verify suspect 10 (#580): a resend mints a new commandId, so a store that committed the first create must not
// record the sale twice. The model is WCPOS 1.10.20 push/orders, as the dev store serves it (fork overlay identical):
// a known mutationId replays its order (Write_Controller.php:152-157), and a known recordId, the till's order id that
// the order's _woocommerce_pos_uuid meta carries from WooCommerce's first save, returns that order (:389-404).
// The first answer is chosen by the test (0: no answer); the order is committed before it either way.
function wooStore(firstStatus: number) {
  const orders: string[] = [], byMutation = new Map<string, number>(), mutations: string[] = [];
  const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { mutationId, recordId } = JSON.parse(String(init?.body)) as { mutationId: string; recordId: string };
    mutations.push(mutationId);
    const known = byMutation.get(mutationId) ?? (orders.includes(recordId) ? orders.indexOf(recordId) : undefined);
    const index = known ?? orders.push(recordId) - 1;
    byMutation.set(mutationId, index);
    const status = mutations.length === 1 ? firstStatus : 201;
    if (status === 0) throw new TypeError('Failed to fetch'); // the answer is lost, as for a timeout's abort
    const body = status === 201 ? { document: { id: 305 + index, number: String(305 + index), total: '3.00' } }
      : { code: 'woocommerce_rest_cannot_create', message: 'The order was saved, then the request failed.' };
    return { status, json: async () => body, headers: { get: () => null } } as unknown as Response;
  });
  const { send } = createWooCommandTransport({ baseUrl: 'https://shop.example/wp-json/wcpos/v2', getHeaders: () => ({}),
    fetch, ledgerPayments: false });
  return { send, orders, mutations };
}

test('a 400 after the store committed the sale is requeueable, and Save to store finds the committed order: one order', async () => {
  const store = wooStore(400);
  await sellEspresso(store.send);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-store-line').textContent).toBe(NOT_SAVED));
  fireEvent.click(screen.getByTestId(BUTTON));
  await vi.waitFor(() => expect(getToasts().some(t => t.type === 'success' && t.title === 'Order #305 synced')).toBe(true));
  expect(store.mutations).toHaveLength(2);
  expect(store.mutations[1]).not.toBe(store.mutations[0]);
  expect(store.orders).toHaveLength(1);
}, 20_000);

test('a timeout or 5xx after the store committed the sale keeps it pending under the same commandId: no button, one order', async () => {
  for (const firstStatus of [0, 500, 502, 504]) {
    const store = wooStore(firstStatus);
    await sellEspresso(store.send);
    await vi.waitFor(() => expect(store.mutations.length).toBeGreaterThan(0));
    expect(screen.getByTestId('receipt-store-line').textContent).toBe(AWAITING);
    expect(screen.queryByTestId(BUTTON)).toBeNull();
    await vi.waitFor(() => expect(screen.queryByTestId('receipt-store-line')).toBeNull(), { timeout: 5_000 });
    expect(store.mutations).toEqual([store.mutations[0], store.mutations[0]]);
    expect(store.orders).toHaveLength(1);
    cleanup();
    signIn();
  }
}, 30_000);
