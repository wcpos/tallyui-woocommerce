import { noTaxSettings } from './fixtures/store-settings';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope, StoreOrder, StoreOrderPage } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { ORDERS_COLUMNS } from '../components/orders-table';
import { SaleScreen } from '../components/sale-screen';
import { areaColumnsKey } from '../lib/area-columns';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { dayKey } from '../lib/orders/order-days';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { classesOf } from './classes-of';
import { takeCash } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';
import { dismissToast, getToasts } from '../lib/toast/toast';

// The one part of the filter row a test can break; everything else in the package is the real thing.
const broken = vi.hoisted(() => ({ chips: false }));
vi.mock('@tallyui/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@tallyui/components')>();
  return { ...actual, OrderFilterBar: (bar: ComponentProps<typeof actual.OrderFilterBar>) => {
    if (broken.chips) throw new Error('broken chips');
    return <actual.OrderFilterBar {...bar} />;
  } };
});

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
  broken.chips = false;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

async function setup(send: CommandTransport<OrderCreateEnvelope>['send'], history: OrderHistorySource | null = null, withSale = true, shown?: boolean, storageRefuses?: () => boolean) {
  const storage = getRxStorageMemory(), transportFor = () => ({ send });
  const ui = (shown?: boolean) => (
    <SessionProvider>
      <OutboxProvider transportFor={transportFor} storage={storage}>
        <OrderStoreReady />
        {withSale && <SaleScreen {...props} />}
        <OrdersScreen onBack={() => {}} history={history} storeName={props.storeName} cashierName={props.cashierName} shown={shown} storageRefuses={storageRefuses} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(ui(shown));
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull(), { timeout: 5_000 });
  return (now: boolean) => rerender(ui(now));
}

async function payCash() {
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-order')).not.toBeNull());
  return /^Order ([a-f0-9]{8})/.exec(screen.getByTestId('receipt-order').textContent!)![1];
}

const table = () => within(screen.getByTestId('orders-table'));

const applied = (envelope: OrderCreateEnvelope) => ({ id: envelope.id, status: 'applied' as const,
  serverRefs: { orderId: '305', displayId: '305', totalMinor: 300 } });

test('a sent sale is listed under Today', async () => {
  // Midday of the real day, and running on: the sale is still today's when the list is read, at midnight too.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results', results: batch.map(applied) }));
  await setup(send);
  const reference = await payCash();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(table().getByText(`${reference} · #305`)).not.toBeNull());
  expect(table().getByText('Synced')).not.toBeNull();
  expect(table().getByText('$3.00')).not.toBeNull();
  expect(screen.getByTestId(`orders-day-heading-${dayKey(new Date())}`).textContent).toBe('Today');
}, 20_000);

test('a refused sale shows Not accepted, and Orders offers no Retry', async () => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results', results: batch.map(applied) }));
  send.mockImplementationOnce(async batch => ({ kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'rejected',
    error: { code: 'store_configuration', message: 'A store setting needs changing.' } })) }));
  await setup(send);
  const reference = await payCash();
  await vi.waitFor(() => expect(table().getByText('Not accepted')).not.toBeNull());
  expect(table().getByText(reference)).not.toBeNull();
  expect(table().queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Needs attention' })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
}, 20_000);

test('S-5: Save to store on an Orders receipt sends nothing while the local database is stopped', async () => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results', results: batch.map(envelope => ({ id: envelope.id,
    status: 'rejected', error: { code: 'store_configuration', message: 'A store setting needs changing.' } })) }));
  const storageRefuses = vi.fn(() => true);
  await setup(send, null, true, undefined, storageRefuses);
  await payCash();
  await vi.waitFor(() => expect(table().getByText('Not accepted')).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  fireEvent.click(await screen.findByTestId(/^order-open-/));
  fireEvent.click(await screen.findByTestId('receipt-sync-order-button'));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(storageRefuses).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
}, 20_000);

test('without a store it says so', () => {
  render(<SessionProvider><OutboxProvider transportFor={() => null}>
    <OrdersScreen onBack={() => {}} history={null} storeName={props.storeName} cashierName={props.cashierName} />
  </OutboxProvider></SessionProvider>);
  expect(screen.getByText('Orders show once the store is connected.')).not.toBeNull();
  expect(screen.queryByTestId('orders-table')).toBeNull();
});

const storeOrder: StoreOrder = {
  id: '901', reference: '901', status: 'completed', placedAt: '2026-10-15T10:00:00Z',
  currency: 'USD', pricesIncludeTax: false, customer: null,
  lines: [{ id: '1', name: 'Espresso', quantity: 2, subtotalMinor: 600, subtotalTaxMinor: 0, totalMinor: 600, taxMinor: 0 }],
  fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 600 }],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600,
};

test('store history opens its detail, and Receipt there opens a clean receipt', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [storeOrder], hasMore: false }));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  expect(within(screen.getByTestId('history-row-901')).getByText('Completed')).not.toBeNull();
  fireEvent.click(screen.getByTestId(`history-open-${storeOrder.id}`));
  expect(screen.getByTestId('order-modal-title').textContent).toBe('Order #901');
  expect(screen.getByTestId('order-modal-status').textContent).toBe('Completed');
  expect(screen.queryByPlaceholderText('Search Orders')).toBeNull();
  expect(screen.queryByTestId('receipt-reprint')).toBeNull();
  act(() => {
    for (const key of [...'12345678', 'Enter']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  });
  expect(list).toHaveBeenCalledTimes(1);
  const back = () => screen.getAllByRole('button', { name: 'Back' }).find(button => button.getAttribute('data-testid') !== 'orders-back')!;
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  // v2 counts prints, not opens (use-receipt-data.ts:108-109): an unprinted receipt is no copy.
  noCopyLine();
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 901');
  fireEvent.click(back());
  expect(screen.getByTestId('order-modal-title')).not.toBeNull();
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  noCopyLine();
  fireEvent.click(back());
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect(screen.getByTestId('history-row-901')).not.toBeNull();
  expect((screen.getByPlaceholderText('Search Orders') as HTMLInputElement).value).toBe('');
  expect(list).toHaveBeenCalledTimes(1);
});

test('a till sale opens clean from Orders', async () => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results', results: batch.map(applied) }));
  await setup(send);
  const reference = await payCash();
  await vi.waitFor(() => expect(table().getByText(`${reference} · #305`)).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  fireEvent.click(screen.getByTestId(/^order-open-/));
  noCopyLine();
  expect(screen.getByTestId('receipt-order').textContent).toBe(`Order ${reference} · #305`);
  // The till's own sales are paid at tender: their receipt never says Not paid.
  expect(screen.queryByTestId('receipt-not-paid')).toBeNull();
}, 20_000);

const printed = () => act(() => { window.dispatchEvent(new Event('afterprint')); });
// v2 draws the copy line after the totals (default-thermal-template.ts:132-134): in the receipt's footer, never TallyUI's top Reprint line.
function copyLine() {
  expect(screen.queryByTestId('receipt-reprint')).toBeNull();
  const copy = screen.getByTestId('receipt-copy');
  expect(screen.getByTestId('receipt-footer').contains(copy)).toBe(true);
  return copy.textContent;
}
function noCopyLine() {
  expect(screen.queryByTestId('receipt-reprint')).toBeNull();
  expect(screen.queryByTestId('receipt-copy')).toBeNull();
  expect(screen.queryByTestId('receipt-footer')).toBeNull();
}
const sheetBack = () => screen.getAllByRole('button', { name: 'Back' }).find(button => button.getAttribute('data-testid') !== 'orders-back')!;

async function openReceiptOf(id: string) {
  fireEvent.click(await screen.findByTestId(`history-open-${id}`));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
}

test('a print marks the open store receipt as a copy, one more each print', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [storeOrder], hasMore: false }));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list }, false);
  await openReceiptOf('901');
  noCopyLine();
  printed();
  expect(copyLine()).toMatch(/^COPY 1 · /);
  printed();
  expect(copyLine()).toMatch(/^COPY 2 · /);
  // The count is in memory for this screen: the same order opened again keeps it.
  fireEvent.click(sheetBack());
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(copyLine()).toMatch(/^COPY 2 · /);
});

test('a print counts for its own order only', async () => {
  const other: StoreOrder = { ...storeOrder, id: '902', reference: '902' };
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [storeOrder, other], hasMore: false }));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list }, false);
  await openReceiptOf('901');
  printed();
  expect(copyLine()).toMatch(/^COPY 1 · /);
  fireEvent.click(sheetBack());
  fireEvent.click(screen.getByTestId('order-modal-close'));
  await openReceiptOf('902');
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 902');
  noCopyLine();
});

// v2's receipt mark (receipt/receipt.tsx:75-94): a live store order the store does not count as paid says what is due.
async function openStoreReceipt(status: string) {
  const order: StoreOrder = { ...storeOrder, status, payments: [] };
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [order], hasMore: false }));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list }, false);
  fireEvent.click(await screen.findByTestId(`history-open-${order.id}`));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 901');
}

test.each(['pending', 'pos-open'])('a %s store order with nothing paid shows Not paid · $6.00 due above the receipt', async status => {
  await openStoreReceipt(status);
  const mark = screen.getByTestId('receipt-not-paid');
  expect(mark.textContent).toBe('Not paid · $6.00 due');
  // v2 does not print it: it sits outside the print area.
  expect(screen.getByTestId('receipt-print-area').contains(mark)).toBe(false);
});

test.each(['completed', 'processing', 'on-hold'])("a %s store order's receipt carries no Not paid mark", async status => {
  await openStoreReceipt(status);
  expect(screen.queryByTestId('receipt-not-paid')).toBeNull();
});

test.each(['cancelled', 'failed', 'refunded', 'trash'])("a dead %s store order's receipt carries no Not paid mark", async status => {
  await openStoreReceipt(status);
  expect(screen.queryByTestId('receipt-not-paid')).toBeNull();
});

test("the store's total reaches the footer: Showing 1 of 40", async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [storeOrder], hasMore: true, total: 40 }));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list }, false);
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 1 of 40');
});

// v2's list pages near its end (data-table/index.tsx:388, onEndReachedThreshold 0.1). RNW attaches onLayout to the
// node and jsdom has no ResizeObserver, so the test reports the list's viewport and its content's height.
type Measured = Element & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
const report = (node: Element | null, height: number) =>
  (node as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height } } });
function measure(viewport: number, content: number) {
  const scroll = screen.getByTestId('orders-scroll');
  act(() => { report(scroll.firstElementChild, content); report(scroll, viewport); });
}
function scrollTo(offset: number, content: number, viewport = 600) {
  const scroll = screen.getByTestId('orders-scroll');
  Object.defineProperties(scroll, { scrollTop: { value: offset, configurable: true, writable: true },
    scrollHeight: { value: content, configurable: true }, offsetHeight: { value: viewport, configurable: true } });
  fireEvent.scroll(scroll);
}

test('the list asks for the next page once as it nears its end', async () => {
  const next = { ...storeOrder, id: '902', reference: '902' };
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true })
    .mockResolvedValueOnce({ orders: [storeOrder, next], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  measure(600, 2000);
  scrollTo(1000, 2000);
  expect(list).toHaveBeenCalledTimes(1);
  scrollTo(1350, 2000);
  scrollTo(1400, 2000);
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(screen.getAllByTestId('history-row-901')).toHaveLength(1);
  expect(list.mock.calls).toEqual([[1], [2]]);
});

test('rows shorter than the list ask for the next page by themselves', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true })
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '902', reference: '902' }], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  measure(600, 300);
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(list.mock.calls).toEqual([[1], [2]]);
});

test('while the next page is in flight a new end asks for nothing and the spinner shows', async () => {
  let resolveNext!: (page: StoreOrderPage) => void;
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true })
    .mockReturnValueOnce(new Promise<StoreOrderPage>(resolve => { resolveNext = resolve; }));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  expect(screen.queryByTestId('orders-page-spinner')).toBeNull();
  measure(600, 2000);
  scrollTo(1400, 2000);
  expect(await screen.findByTestId('orders-page-spinner')).not.toBeNull();
  // The spinner makes the content taller: a new end, which the screen's guard answers with nothing.
  scrollTo(1440, 2040);
  measure(600, 300);
  expect(list.mock.calls).toEqual([[1], [2]]);
  await act(async () => { resolveNext({ orders: [{ ...storeOrder, id: '902', reference: '902' }], hasMore: false }); });
  expect(screen.getByTestId('history-row-902')).not.toBeNull();
  expect(screen.queryByTestId('orders-page-spinner')).toBeNull();
});

test('an exhausted list asks for nothing at its end', async () => {
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [storeOrder], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  measure(600, 300);
  scrollTo(0, 320);
  expect(list.mock.calls).toEqual([[1]]);
});

test('after a failed page the list asks for nothing at its end until Try again', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true })
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '902', reference: '902' }], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  measure(600, 300);
  expect(await screen.findByText("Store orders couldn't be loaded.")).not.toBeNull();
  measure(600, 360);
  scrollTo(0, 380);
  expect(list.mock.calls).toEqual([[1], [2]]);
  fireEvent.click(screen.getByTestId('orders-history-retry'));
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(list.mock.calls).toEqual([[1], [2], [2]]);
});

test('a failed history load says so and Try again reloads', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByText("Store orders couldn't be loaded.")).not.toBeNull();
  fireEvent.click(screen.getByTestId('orders-history-retry'));
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  expect(list.mock.calls).toEqual([[1], [1]]);
});

test('Search Orders asks the store after a pause and starts again at page 1', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true })
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '903', reference: '903' }], hasMore: false })
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '902', reference: '902' }], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  measure(600, 300);
  expect(await screen.findByTestId('history-row-903')).not.toBeNull();
  const input = screen.getByPlaceholderText('Search Orders');
  fireEvent.change(input, { target: { value: '9' } });
  fireEvent.change(input, { target: { value: '90' } });
  fireEvent.change(input, { target: { value: '902' } });
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(screen.queryByTestId('history-row-901')).toBeNull();
  expect(screen.queryByTestId('history-row-903')).toBeNull();
  expect(list.mock.calls).toEqual([[1], [2], [1, '902']]);
});

// RNW's ScrollView sends a throttled scroll 100 ms later, to the props the list last had; a new search remounts it.
test('a trailing scroll that fires after the search changed asks for no page of the old search', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true })
    .mockReturnValue(new Promise<StoreOrderPage>(() => {}));
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list }, false);
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  measure(600, 1200);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  fireEvent.change(screen.getByPlaceholderText('Search Orders'), { target: { value: '902' } });
  act(() => { vi.advanceTimersByTime(200); });
  scrollTo(0, 1200);
  scrollTo(600, 1200);
  act(() => { vi.advanceTimersByTime(50); });
  expect(list.mock.calls).toEqual([[1], [1, '902']]);
  act(() => { vi.advanceTimersByTime(100); });
  expect(list.mock.calls).toEqual([[1], [1, '902']]);
});

test('a slower earlier search does not replace a later one', async () => {
  let resolveFirst!: (page: StoreOrderPage) => void;
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false })
    .mockReturnValueOnce(new Promise<StoreOrderPage>(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '902', reference: '902' }], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  const input = screen.getByPlaceholderText('Search Orders');
  fireEvent.change(input, { target: { value: '903' } });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  fireEvent.change(input, { target: { value: '902' } });
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  await act(async () => {
    resolveFirst({ orders: [{ ...storeOrder, id: '903', reference: '903' }], hasMore: false });
  });
  expect(screen.queryByTestId('history-row-903')).toBeNull();
  expect(screen.getByTestId('history-row-902')).not.toBeNull();
});

test("Search Orders filters this till's own sales", async () => {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results', results: batch.map(applied) }));
  await setup(send);
  const reference = await payCash();
  const row = `${reference} · #305`;
  await vi.waitFor(() => expect(table().getByText(row)).not.toBeNull());
  const input = screen.getByPlaceholderText('Search Orders');
  fireEvent.change(input, { target: { value: 'latte' } });
  expect((await screen.findByTestId('no-data-message-title')).textContent).toBe('No orders match these filters');
  expect(screen.queryByTestId('orders-table')).toBeNull();
  fireEvent.change(input, { target: { value: reference } });
  await vi.waitFor(() => expect(table().getByText(row)).not.toBeNull());
}, 20_000);

test('with nothing matching it says so and Clear filters lists every order again', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false })
    .mockResolvedValueOnce({ orders: [], hasMore: false })
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  const input = screen.getByPlaceholderText('Search Orders') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'nope' } });
  expect(await screen.findByText('No orders match these filters')).not.toBeNull();
  // v2 list-frame/index.tsx:142-147: a filter miss is kind no-results, drawn with the search glyph.
  expect(screen.getByTestId('no-data-message').getAttribute('data-kind')).toBe('no-results');
  expect(screen.getByTestId('no-data-message-glyph').getAttribute('data-glyph')).toBe('search');
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  expect(input.value).toBe('');
  expect(list.mock.calls).toEqual([[1], [1, 'nope'], [1]]);
});

test("with no orders it shows v2's empty copy", async () => {
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list });
  expect((await screen.findByTestId('no-data-message-title')).textContent).toBe('No orders yet');
  expect(screen.getByTestId('no-data-message-description').textContent).toBe('Sales you take will appear here.');
  // v2 list-frame/index.tsx:149: an empty list is kind empty, drawn with the info glyph.
  expect(screen.getByTestId('no-data-message').getAttribute('data-kind')).toBe('empty');
  expect(screen.getByTestId('no-data-message-glyph').getAttribute('data-glyph')).toBe('info');
  expect(screen.queryByTestId('no-data-message-action')).toBeNull();
});

test('a wedge scan searches Orders at once', async () => {
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false })
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '902', reference: '902' }], hasMore: false });
  await setup(async batch => ({ kind: 'results', results: batch.map(applied) }), { list }, false);
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  act(() => {
    for (const key of [...'12345678', 'Enter']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  });
  expect((screen.getByPlaceholderText('Search Orders') as HTMLInputElement).value).toBe('12345678');
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(list.mock.calls).toEqual([[1], [1, '12345678']]);
});

// Stands in for the till's catalogue scanner, which stays mounted under the Orders route.
function TillScanner({ onScan }: { onScan: (code: string) => void }) {
  useWedgeScanner(onScan, true);
  return null;
}

async function setupOverTill(till: (code: string) => void, list: OrderHistorySource['list']) {
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: async batch => ({ kind: 'results', results: batch.map(applied) }) })} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <TillScanner onScan={till} />
        <OrdersScreen onBack={() => {}} history={{ list }} storeName={props.storeName} cashierName={props.cashierName} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull(), { timeout: 5_000 });
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
}

function wedge(code: string) {
  act(() => {
    for (const key of [...code, 'Enter']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  });
}

const backFromReceipt = () => screen.getAllByRole('button', { name: 'Back' }).find(button => button.getAttribute('data-testid') !== 'orders-back')!;

test('a wedge scan under Orders searches Orders, not the till underneath', async () => {
  const till = vi.fn();
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [storeOrder], hasMore: false });
  await setupOverTill(till, list);
  wedge('12345678');
  expect((screen.getByPlaceholderText('Search Orders') as HTMLInputElement).value).toBe('12345678');
  await vi.waitFor(() => expect(list.mock.calls).toEqual([[1], [1, '12345678']]));
  expect(till).not.toHaveBeenCalled();
});

test('with a receipt open a wedge scan reaches neither the search nor the till underneath', async () => {
  const till = vi.fn();
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [storeOrder], hasMore: false });
  await setupOverTill(till, list);
  fireEvent.click(screen.getByTestId(`history-open-${storeOrder.id}`));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 901');
  wedge('12345678');
  expect(till).not.toHaveBeenCalled();
  fireEvent.click(backFromReceipt());
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect((screen.getByPlaceholderText('Search Orders') as HTMLInputElement).value).toBe('');
  expect(list).toHaveBeenCalledTimes(1);
});

// A till row opens its receipt straight away (no detail sheet), so only the receipt guards the search.
test("with a till order's receipt open a wedge scan reaches neither the search nor the till underneath", async () => {
  const till = vi.fn();
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [storeOrder], hasMore: false });
  const storage = getRxStorageMemory();
  const tree = (overTill: boolean) => (
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: async batch => ({ kind: 'results', results: batch.map(applied) }) })} storage={storage}>
        <OrderStoreReady />
        {!overTill && <SaleScreen {...props} />}
        {overTill && <TillScanner onScan={till} />}
        {overTill && <OrdersScreen onBack={() => {}} history={{ list }} storeName={props.storeName} cashierName={props.cashierName} />}
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(tree(false));
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull(), { timeout: 5_000 });
  const reference = await payCash();
  rerender(tree(true));
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  await vi.waitFor(() => expect(table().getByText(`${reference} · #305`)).not.toBeNull());
  fireEvent.click(screen.getByTestId(/^order-open-/));
  expect(screen.getByTestId('receipt-order').textContent).toBe(`Order ${reference} · #305`);
  expect(screen.queryByTestId('order-modal-title')).toBeNull();
  wedge('12345678');
  expect(till).not.toHaveBeenCalled();
  fireEvent.click(backFromReceipt());
  expect((screen.getByPlaceholderText('Search Orders') as HTMLInputElement).value).toBe('');
  expect(list.mock.calls).toEqual([[1]]);
}, 20_000);

test("with an order's detail open a wedge scan reaches neither the search nor the till underneath", async () => {
  const till = vi.fn();
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [storeOrder], hasMore: false });
  await setupOverTill(till, list);
  fireEvent.click(screen.getByTestId(`history-open-${storeOrder.id}`));
  expect(screen.getByTestId('order-modal-title').textContent).toBe('Order #901');
  wedge('12345678');
  expect(till).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect((screen.getByPlaceholderText('Search Orders') as HTMLInputElement).value).toBe('');
  expect(list).toHaveBeenCalledTimes(1);
});

// `refunds` is read only while the row is drawn (order-days.ts orderRowCells), never by the code above the markup.
const brokenOrder = { ...storeOrder, refunds: {} } as unknown as StoreOrder;
const healthyOrder: StoreOrder = { ...storeOrder, id: '902', reference: '902' };

test('a broken row shows the bar under a working search, and another search with a healthy answer shows its row', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const list = vi.fn<OrderHistorySource['list']>(async (_, query) => ({ orders: [query ? healthyOrder : brokenOrder], hasMore: false }));
  await setup(async () => ({ kind: 'results', results: [] }), { list }, false);
  expect((await screen.findByTestId('error-boundary-fallback-message')).textContent).toContain('reduce');
  expect(screen.queryByTestId('orders-table')).toBeNull();
  fireEvent.change(screen.getByTestId('search-orders'), { target: { value: '902' } });
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
});

test('a healthy second answer for the same search clears the bar', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const list = vi.fn<OrderHistorySource['list']>(async (_, __, filters) => ({ orders: [filters?.status ? healthyOrder : brokenOrder], hasMore: false }));
  await setup(async () => ({ kind: 'results', results: [] }), { fields: ['status'], list }, false);
  expect(await screen.findByTestId('error-boundary-fallback')).not.toBeNull();
  fireEvent.click(screen.getByTestId('order-filter-status'));
  fireEvent.click(await screen.findByTestId('order-filter-status-completed'));
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
});

test('a broken filter row shows the bar in its place, with the search and the list still there', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken.chips = true;
  await setup(async () => ({ kind: 'results', results: [] }), { fields: ['status'], list: async () => ({ orders: [storeOrder], hasMore: false }) }, false);
  expect(await screen.findByTestId('history-row-901')).not.toBeNull();
  expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('broken chips');
  expect(screen.queryByTestId('orders-chip-row')).toBeNull();
  expect(screen.getByTestId('search-orders')).not.toBeNull();
});

test('an order whose record does not draw shows the bar in its sheet, and Dismiss closes it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // The row draws no line names; the record does.
  const order = { ...storeOrder, lines: [{ ...storeOrder.lines[0], name: { en: 'Espresso' } }] } as unknown as StoreOrder;
  await setup(async () => ({ kind: 'results', results: [] }), { list: async () => ({ orders: [order], hasMore: false }) }, false);
  fireEvent.click(await screen.findByTestId('history-open-901'));
  const sheet = within(await screen.findByTestId('order-modal'));
  expect(sheet.getByTestId('error-boundary-fallback-message').textContent).toContain('not valid as a React child');
  expect(screen.getAllByTestId('error-boundary-fallback')).toHaveLength(1);
  fireEvent.click(sheet.getByTestId('error-boundary-fallback-dismiss'));
  await vi.waitFor(() => expect(screen.queryByTestId('order-modal')).toBeNull());
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  expect(screen.getByTestId('history-row-901')).not.toBeNull();
  expect(screen.getByTestId('search-orders')).not.toBeNull();
});

test('the next order opened from the keyboard draws in the same sheet, without the bar of the one before', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const damaged = { ...storeOrder, lines: [{ ...storeOrder.lines[0], name: { en: 'Espresso' } }] } as unknown as StoreOrder;
  const next = { ...healthyOrder, placedAt: '2026-10-15T09:00:00Z', lines: [{ ...storeOrder.lines[0], name: 'Flat white' }] };
  await setup(async () => ({ kind: 'results', results: [] }), { list: async () => ({ orders: [damaged, next], hasMore: false }) }, false);
  await screen.findByTestId('history-row-902');
  fireEvent.keyDown(screen.getByTestId('orders-keyboard'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByTestId('history-keyrow-901'), { key: 'Enter' });
  const sheet = await screen.findByTestId('order-modal');
  expect(within(sheet).getByTestId('error-boundary-fallback')).not.toBeNull();
  fireEvent.keyDown(screen.getByTestId('history-keyrow-901'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByTestId('history-keyrow-902'), { key: 'Enter' });
  await vi.waitFor(() => expect(within(sheet).getByTestId('order-modal-title').textContent).toBe('Order #902'));
  expect(within(sheet).getByText('Flat white')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  expect(screen.getByTestId('order-modal')).toBe(sheet);
});

// Sorting by column (PARITY 144). The store sorts; the screen asks page 1 again and keeps the choice.
const sorts = createWooCommerceConnector().orderSorts!;
const SORT_KEY = 'tallywoo.orders_sort.v1';
const sendApplied: CommandTransport<OrderCreateEnvelope>['send'] = async batch => ({ kind: 'results', results: batch.map(applied) });
const press = (id: string) => fireEvent.click(screen.getByTestId(`data-table-header-${id}`));
const byTotal = (direction: 'asc' | 'desc', page = 1) => [page, undefined, undefined, { key: 'total', direction }];
const rowIds = () => screen.getAllByTestId(/^(history|order)-row-/).map(row => row.dataset.testid!);

test('a press on Total asks page 1 ascending, a second press descending, and the choice is kept', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [storeOrder], hasMore: false }));
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  press('total');
  await screen.findByTestId('history-row-901');
  expect(screen.getByTestId('data-table-sort-total-asc')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(SORT_KEY)!)).toEqual({ field: 'total', direction: 'asc' });
  press('total');
  await screen.findByTestId('history-row-901');
  expect(list.mock.calls).toEqual([[1], byTotal('asc'), byTotal('desc')]);
  expect(JSON.parse(localStorage.getItem(SORT_KEY)!)).toEqual({ field: 'total', direction: 'desc' });
  cleanup();
  list.mockClear();
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  expect(list.mock.calls).toEqual([byTotal('desc')]);
  expect(screen.getByTestId('data-table-sort-total-desc')).not.toBeNull();
});

test('the end of the list asks page 2 with the same sort', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async page => ({ orders: [{ ...storeOrder, id: `90${page}` }], hasMore: page === 1 }));
  await setup(sendApplied, { list, sorts, fields: ['createdVia'] }, false);
  await screen.findByTestId('history-row-901');
  press('customer_id');
  await screen.findByTestId('history-row-901');
  measure(600, 300);
  await screen.findByTestId('history-row-902');
  const pos = { createdVia: 'woocommerce-pos' }, sort = { key: 'customer', direction: 'asc' };
  expect(list.mock.calls).toEqual([[1, undefined, pos], [1, undefined, pos, sort], [2, undefined, pos, sort]]);
});

test('a sale the store already holds is not drawn at the top; it is drawn when the store cannot be read', async () => {
  let offline = false;
  const list = vi.fn<OrderHistorySource['list']>(async () => {
    if (offline) throw new Error('Offline');
    return { orders: [storeOrder], hasMore: true, total: 40 };
  });
  await setup(sendApplied, { list, sorts });
  await payCash();
  await vi.waitFor(() => expect(table().getByText('Synced')).not.toBeNull());
  expect(screen.getAllByTestId(/^order-row-/)).toHaveLength(1);
  press('total');
  await screen.findByTestId('history-row-901');
  expect(rowIds()).toEqual(['history-row-901']);
  expect(screen.getByText('Showing 1 of 40')).not.toBeNull();
  offline = true;
  press('total');
  await screen.findByText("Store orders couldn't be loaded.");
  expect(rowIds()).toEqual([expect.stringMatching(/^order-row-/)]);
}, 20_000);

test('a sale waiting to sync stands at the top in every sort', async () => {
  // Dated after the sale, so newest first puts it above.
  const later = { ...storeOrder, placedAt: '2099-01-01T10:00:00Z' };
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [later], hasMore: true, total: 40 }));
  await setup(() => new Promise(() => {}), { list, sorts });
  await payCash();
  await vi.waitFor(() => expect(table().getByText('Waiting to sync')).not.toBeNull());
  const sale = expect.stringMatching(/^order-row-/);
  expect(rowIds()).toEqual(['history-row-901', sale]);
  for (const id of ['status', 'number', 'customer_id', 'payment_method', 'total']) {
    press(id);
    await screen.findByTestId('history-row-901');
    expect(rowIds(), id).toEqual([sale, 'history-row-901']);
    expect(screen.getByText('Showing 2 of 41')).not.toBeNull();
  }
}, 20_000);

const NOTE = 'Some orders may be missing from this sort.';
const note = () => screen.queryByTestId('orders-sort-left-out')?.textContent;
const storeOrders = (...ids: string[]) => ids.map(id => ({ ...storeOrder, id }));
const tillRow = () => screen.queryByTestId(/^order-row-/);

test('a list with fewer orders than its total says some may be missing, and one press goes back to newest first', async () => {
  const three = storeOrders('901', '902', '903');
  let answer: StoreOrderPage = { orders: three, hasMore: false, total: 5 };
  const list = vi.fn<OrderHistorySource['list']>(async () => answer);
  const sorted = async (next: Partial<StoreOrderPage>) => {
    answer = { orders: three, hasMore: false, total: 5, ...next };
    press('total');
    await screen.findByTestId('history-row-901');
    return note();
  };
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  expect(note()).toBeUndefined();
  expect(await sorted({ unreadable: 2 })).toBe(NOTE);
  expect(await sorted({ hasMore: true })).toBeUndefined();
  expect(await sorted({ total: undefined })).toBeUndefined();
  expect(await sorted({ total: 3 })).toBeUndefined();
  expect(await sorted({})).toBe(NOTE);
  fireEvent.click(screen.getByTestId('orders-sort-by-date'));
  await screen.findByTestId('history-row-901');
  expect(list.mock.lastCall).toEqual([1]);
  expect(note()).toBeUndefined();
  expect(screen.getByTestId('data-table-sort-date_created_gmt-desc')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(SORT_KEY)!)).toEqual({ field: 'date_created_gmt', direction: 'desc' });
});

test('an answer to the old sort does not fill the list of the new one', async () => {
  let answerOld!: (page: StoreOrderPage) => void;
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false })
    .mockReturnValueOnce(new Promise<StoreOrderPage>(resolve => { answerOld = resolve; }))
    .mockResolvedValueOnce({ orders: [{ ...storeOrder, id: '902' }], hasMore: false });
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  press('total');
  press('total');
  await screen.findByTestId('history-row-902');
  await act(async () => { answerOld({ orders: [{ ...storeOrder, id: '903' }], hasMore: false }); });
  expect(rowIds()).toEqual(['history-row-902']);
  expect(list.mock.calls).toEqual([[1], byTotal('asc'), byTotal('desc')]);
});

test('without sorts in the source nothing can be pressed and a saved sort is ignored', async () => {
  localStorage.setItem(SORT_KEY, JSON.stringify({ field: 'total', direction: 'asc' }));
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [storeOrder], hasMore: false }));
  await setup(sendApplied, { list }, false);
  await screen.findByTestId('history-row-901');
  expect(screen.queryAllByTestId(/^data-table-header-/)).toEqual([]);
  expect(screen.getByTestId('data-table-sort-date_created_gmt-desc')).not.toBeNull();
  expect(screen.getByTestId('orders-day-heading-2026-10-15')).not.toBeNull();
  expect(list.mock.calls).toEqual([[1]]);
});

test("a synced sale the store's list cannot show is drawn, with the note, also under a search", async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [], hasMore: false, total: 1, unreadable: 1 }));
  await setup(sendApplied, { list, sorts });
  await payCash();
  await vi.waitFor(() => expect(table().getByText('Synced')).not.toBeNull());
  press('total');
  fireEvent.change(screen.getByPlaceholderText('Search Orders'), { target: { value: 'espresso' } });
  await vi.waitFor(() => {
    expect(list.mock.lastCall).toEqual([1, 'espresso', undefined, { key: 'total', direction: 'asc' }]);
    expect(tillRow()).not.toBeNull();
  });
  expect(note()).toBe(NOTE);
  expect(screen.getByTestId('orders-sort-by-date')).not.toBeNull();
  expect(screen.queryByText('No orders match these filters')).toBeNull();
}, 20_000);

test('a synced sale the store does not count is drawn and counted, without the note', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [], hasMore: false, total: 0 }));
  await setup(sendApplied, { list, sorts });
  await payCash();
  await vi.waitFor(() => expect(table().getByText('Synced')).not.toBeNull());
  press('total');
  expect(tillRow()).toBeNull();
  await vi.waitFor(() => expect(tillRow()).not.toBeNull());
  expect(screen.getByText('Showing 1 of 1')).not.toBeNull();
  expect(note()).toBeUndefined();
}, 20_000);

test.each([false, true])("at the end of the store's list a synced sale stands last, or as the store's own row (%s)", async brought => {
  let saleId = '';
  const list = vi.fn<OrderHistorySource['list']>(async page => page === 1 ? { orders: [storeOrder], hasMore: true, total: 2 }
    : { orders: [{ ...storeOrder, id: '902', ...(brought && { clientOrderId: saleId }) }], hasMore: false, total: 2 });
  await setup(sendApplied, { list, sorts });
  await payCash();
  await vi.waitFor(() => expect(table().getByText('Synced')).not.toBeNull());
  const sale = tillRow()!.dataset.testid!;
  saleId = sale.replace('order-row-', '');
  press('total');
  await screen.findByTestId('history-row-901');
  expect(rowIds()).toEqual(['history-row-901']);
  measure(600, 300);
  await screen.findByTestId('history-row-902');
  expect(rowIds()).toEqual(['history-row-901', 'history-row-902', ...(brought ? [] : [sale])]);
  expect(note()).toBeUndefined();
}, 20_000);

test('a sale that reaches the store after the list was asked for keeps its place at the top', async () => {
  let release!: () => void;
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(batch => new Promise(resolve => {
    release = () => resolve({ kind: 'results', results: batch.map(applied) });
  }));
  const list = vi.fn<OrderHistorySource['list']>(async page => ({ orders: storeOrders(`90${page}`), hasMore: page === 1, total: 40 }));
  await setup(send, { list, sorts });
  await payCash();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  press('total');
  await screen.findByTestId('history-row-901');
  const sale = expect.stringMatching(/^order-row-/);
  expect(rowIds()).toEqual([sale, 'history-row-901']);
  expect(screen.getByText('Showing 2 of 41')).not.toBeNull();
  await act(async () => { release(); });
  await vi.waitFor(() => expect(table().getByText('Synced')).not.toBeNull());
  expect(rowIds()).toEqual([sale, 'history-row-901']);
  // The store counts it now.
  expect(screen.getByText('Showing 2 of 40')).not.toBeNull();
  measure(600, 300);
  await screen.findByTestId('history-row-902');
  expect(rowIds()).toEqual([sale, 'history-row-901', 'history-row-902']);
}, 20_000);

test.each<[string, StoreOrderPage, StoreOrderPage, string | undefined]>([
  ['another total', { orders: storeOrders('901', '902', '903'), hasMore: true, total: 5 }, { orders: storeOrders('904'), hasMore: false, total: 4 }, NOTE],
  ['a total on one page only', { orders: storeOrders('901', '902', '903'), hasMore: true, total: 4 }, { orders: storeOrders('904'), hasMore: false }, NOTE],
  ['a repeated order', { orders: storeOrders('901', '902'), hasMore: true, total: 3 }, { orders: storeOrders('902', '904'), hasMore: false, total: 3 }, NOTE],
  ['every order once', { orders: storeOrders('901', '902'), hasMore: true, total: 3 }, { orders: storeOrders('904'), hasMore: false, total: 3 }, undefined],
  ['no total and nothing repeated', { orders: storeOrders('901'), hasMore: true }, { orders: storeOrders('904'), hasMore: false }, undefined],
])('two pages with %s: the note only where one may be missing, never by date, and not in the next sort', async (_, first, second, expected) => {
  const whole = { orders: storeOrders('901', '904'), hasMore: false, total: 2 };
  const list = vi.fn<OrderHistorySource['list']>(async (page, _search, _filters, sort) => sort?.key === 'number' ? whole : page === 1 ? first : second);
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  measure(600, 300);
  await screen.findByTestId('history-row-904');
  expect(note()).toBeUndefined();
  press('total');
  await screen.findByTestId('history-row-901');
  expect(note()).toBeUndefined();
  measure(600, 310);
  await screen.findByTestId('history-row-904');
  expect(note()).toBe(expected);
  press('number');
  await screen.findByTestId('history-row-904');
  expect(rowIds()).toEqual(['history-row-901', 'history-row-904']);
  expect(note()).toBeUndefined();
});

test('a list whose orders cannot be read shows the note, not the empty state', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async (_page, _search, _filters, sort) =>
    sort ? { orders: [], hasMore: false, total: 2, unreadable: 2 } : { orders: [storeOrder], hasMore: false });
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  press('total');
  await vi.waitFor(() => expect(screen.queryByTestId('orders-loading')).toBeNull());
  expect(note()).toBe(NOTE);
  expect(screen.getByTestId('orders-sort-by-date')).not.toBeNull();
  expect(screen.queryByTestId('no-data-message')).toBeNull();
});

test.each<[string, () => Promise<StoreOrderPage>]>([
  ['another total', async () => ({ orders: storeOrders('903'), hasMore: false, total: 9 })],
  ['a repeated order', async () => ({ orders: storeOrders('901', '902'), hasMore: false, total: 2 })],
  ['a failure', async () => { throw new Error('Offline'); }],
])('a late page of the old sort with %s changes nothing in the new one', async (_, late) => {
  let answer!: (page: Promise<StoreOrderPage>) => void;
  const list = vi.fn<OrderHistorySource['list']>()
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: false })
    .mockResolvedValueOnce({ orders: [storeOrder], hasMore: true, total: 2 })
    .mockReturnValueOnce(new Promise<StoreOrderPage>(resolve => { answer = resolve; }))
    .mockResolvedValueOnce({ orders: storeOrders('902', '904'), hasMore: false, total: 2 });
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  press('total');
  await screen.findByTestId('history-row-901');
  measure(600, 300);
  await screen.findByTestId('orders-page-spinner');
  press('total');
  await screen.findByTestId('history-row-904');
  await act(async () => { answer(late()); });
  expect(list.mock.calls).toEqual([[1], byTotal('asc'), byTotal('asc', 2), byTotal('desc')]);
  expect(rowIds()).toEqual(['history-row-902', 'history-row-904']);
  expect(screen.getByText('Showing 2 of 2')).not.toBeNull();
  expect(note()).toBeUndefined();
  expect(screen.queryByText("Store orders couldn't be loaded.")).toBeNull();
});

// A reload keeps the list mounted (a pressed head keeps the focus), so a new first page starts the list afresh.
const deferredPage = () => {
  let resolve!: (page: StoreOrderPage) => void;
  return { promise: new Promise<StoreOrderPage>(r => { resolve = r; }), resolve: (page: StoreOrderPage) => act(async () => { resolve(page); }) };
};
const pressSync = () => fireEvent.click(screen.getByTestId('data-table-sync'));
// RNW repeats the last scroll 100 ms late.
const scrollEnds = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });

// A low window. The placeholder rows are taller than the list (300) or fit it (210); page 1 is 1400 high both times.
test.each<[string, number, boolean]>([
  ['Sync by date', 300, false], ['a press on Total', 300, true], ['Sync by date', 210, false],
])('after %s, with placeholder rows %i high, a first page as tall as the old one asks for page 2 at its end and not before', async (_, placeholder, byHead) => {
  if (byHead) localStorage.setItem(SORT_KEY, JSON.stringify({ field: 'total', direction: 'asc' }));
  const first = { orders: storeOrders('901'), hasMore: true, total: 40 };
  const again = deferredPage();
  const list = vi.fn<OrderHistorySource['list']>().mockReturnValue(new Promise(() => {})).mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ ...first, orders: storeOrders('902') }).mockReturnValueOnce(again.promise);
  const asked = () => list.mock.calls.map(([page]) => page);
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  measure(200, 1400);
  scrollTo(1200, 1400, 200);
  await screen.findByTestId('history-row-902');
  measure(200, 2800);
  await scrollEnds();
  expect(asked()).toEqual([1, 2]);
  if (byHead) press('total'); else pressSync();
  expect(screen.getByTestId('orders-loading')).not.toBeNull();
  measure(200, placeholder);
  await again.resolve(first);
  expect(rowIds()).toEqual(['history-row-901']);
  measure(200, 1400);
  expect(asked()).toEqual([1, 2, 1]);
  scrollTo(1200, 1400, 200);
  expect(asked()).toEqual([1, 2, 1, 2]);
  if (byHead) expect(list.mock.calls).toEqual([byTotal('asc'), byTotal('asc', 2), byTotal('desc'), byTotal('desc', 2)]);
});

test('a reload takes the same list back to its top; a later page leaves it where it is', async () => {
  const [second, again] = [deferredPage(), deferredPage()];
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValueOnce({ orders: storeOrders('901'), hasMore: true })
    .mockReturnValueOnce(second.promise).mockReturnValueOnce(again.promise);
  await setup(sendApplied, { list }, false);
  await screen.findByTestId('history-row-901');
  const scroll = screen.getByTestId('orders-scroll');
  scrollTo(1400, 2000);
  await second.resolve({ orders: storeOrders('902'), hasMore: false });
  expect(rowIds()).toEqual(['history-row-901', 'history-row-902']);
  expect(scroll.scrollTop).toBe(1400);
  pressSync();
  expect(screen.getByTestId('orders-loading')).not.toBeNull();
  expect(scroll.scrollTop).toBe(0);
  await again.resolve({ orders: storeOrders('901'), hasMore: false });
  expect(rowIds()).toEqual(['history-row-901']);
  expect(screen.getByTestId('orders-scroll')).toBe(scroll);
  expect(list.mock.calls).toEqual([[1], [2], [1]]);
});

test.each<[string, boolean, string]>([
  ['by date', false, ''], ['sorted by Total', true, ''], ['under a search', false, 'espresso'],
])('%s a first page nobody can read is not the end: no empty state, and page 2 is asked for', async (_, byTotalSort, search) => {
  if (byTotalSort) localStorage.setItem(SORT_KEY, JSON.stringify({ field: 'total', direction: 'asc' }));
  const second = deferredPage();
  const list = vi.fn<OrderHistorySource['list']>(async (page, query) => (query ?? '') !== search ? { orders: storeOrders('901'), hasMore: false }
    : page === 1 ? { orders: [], unreadable: 25, total: 26, hasMore: true } : second.promise);
  await setup(sendApplied, { list, sorts }, false);
  if (search) {
    await screen.findByTestId('history-row-901');
    fireEvent.change(screen.getByPlaceholderText('Search Orders'), { target: { value: search } });
  }
  const asked = byTotalSort ? [byTotal('asc'), byTotal('asc', 2)] : search ? [[1], [1, search], [2, search]] : [[1], [2]];
  await vi.waitFor(() => expect(list.mock.calls).toEqual(asked));
  expect(screen.queryByTestId('no-data-message')).toBeNull();
  expect(screen.queryByText(/^No orders (yet|match these filters)$/)).toBeNull();
  measure(600, 57); // The table's header alone, while page 2 is on its way.
  expect(list.mock.calls).toEqual(asked);
  await second.resolve({ orders: storeOrders('902'), total: 26, hasMore: false });
  expect(screen.getByTestId('history-row-902')).not.toBeNull();
  expect(list.mock.calls).toEqual(asked);
});

test('an empty first page with nothing after it shows the empty state', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [], hasMore: false, total: 0 }));
  await setup(sendApplied, { list, sorts }, false);
  expect(await screen.findByText('No orders yet')).not.toBeNull();
  expect(screen.queryByTestId('orders-table')).toBeNull();
  expect(list.mock.calls).toEqual([[1]]);
});

// jsdom has no layout: the class and a measured height of 1 stand in here, and the height itself is proven in a browser.
test('touch rows: a first page nobody can read keeps a height, so page 2 is asked for once', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  const list = vi.fn<OrderHistorySource['list']>(async page => page === 1
    ? { orders: [], unreadable: 25, total: 26, hasMore: true } : { orders: storeOrders('902'), total: 26, hasMore: false });
  await setup(sendApplied, { list }, false);
  await vi.waitFor(() => expect(list).toHaveBeenCalled());
  await vi.waitFor(() => expect(screen.queryByTestId('orders-loading')).toBeNull());
  expect(screen.getByTestId('orders-rows')).not.toBeNull();
  expect(screen.queryByText('No orders yet')).toBeNull();
  expect(classesOf('orders-rows')).toContain('min-h-px');
  measure(600, 1);
  await screen.findByTestId('history-row-902');
  expect(list.mock.calls).toEqual([[1], [2]]);
});

// A page that adds no new order (#936): the list keeps its height and asks for nothing, so the screen asks for the next one.
const blankPage = (total = 26): StoreOrderPage => ({ orders: [], unreadable: 25, total, hasMore: true });
const lastPage: StoreOrderPage = { orders: storeOrders('902'), total: 26, hasMore: false };
const pagesOf = (list: { mock: { calls: unknown[][] } }) => list.mock.calls.map(([page]) => page);
const saveTotalSort = () => localStorage.setItem(SORT_KEY, JSON.stringify({ field: 'total', direction: 'asc' }));

test("under this till's sale a first page nobody can read asks for page 2, although the height stays", async () => {
  const first = deferredPage();
  const list = vi.fn<OrderHistorySource['list']>().mockReturnValueOnce(first.promise).mockResolvedValue(lastPage);
  await setup(sendApplied, { list });
  await payCash();
  await vi.waitFor(() => expect(tillRow()).not.toBeNull());
  measure(600, 120);
  expect(pagesOf(list)).toEqual([1]);
  await first.resolve(blankPage());
  await vi.waitFor(() => expect(pagesOf(list)).toEqual([1, 2]));
  expect(await screen.findByTestId('history-row-902')).not.toBeNull();
  expect(tillRow()).not.toBeNull();
}, 20_000);

test('a first page nobody can read asks for page 2 before the list is measured, and never says No orders yet', async () => {
  const [first, second] = [deferredPage(), deferredPage()];
  const list = vi.fn<OrderHistorySource['list']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await setup(sendApplied, { list }, false);
  expect(screen.queryByText('No orders yet')).toBeNull();
  await first.resolve(blankPage());
  expect(pagesOf(list)).toEqual([1, 2]);
  expect(screen.queryByText('No orders yet')).toBeNull();
  await second.resolve(lastPage);
  expect(screen.getByTestId('history-row-902')).not.toBeNull();
  expect(pagesOf(list)).toEqual([1, 2]);
});

test.each<[string, number[]]>([
  ['no height', []], ['the same height', [1, 1, 1]], ['a new height', [1, 2, 3]],
])('two pages nobody can read are passed, each asked for once (the list reports %s after each)', async (_, heights) => {
  const pages = [deferredPage(), deferredPage(), deferredPage()];
  const list = vi.fn<OrderHistorySource['list']>(page => pages[page - 1].promise);
  await setup(sendApplied, { list }, false);
  for (const [index, answer] of [blankPage(), blankPage(), lastPage].entries()) {
    await pages[index].resolve(answer);
    // A height asks once: in the shop it stays the same, and a new one asks beside the screen.
    if (heights[index]) measure(600, heights[index]);
  }
  expect(pagesOf(list)).toEqual([1, 2, 3]);
  expect(screen.getByTestId('history-row-902')).not.toBeNull();
});

test('five pages in a row without a new order stop the list, and Try again asks for five more', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => blankPage(500));
  await setup(sendApplied, { list }, false);
  for (const pages of [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]) {
    await vi.waitFor(() => expect(pagesOf(list)).toEqual(pages));
    expect(await screen.findByText("Store orders couldn't be loaded.")).not.toBeNull();
    await scrollEnds();
    expect(pagesOf(list)).toEqual(pages);
    expect(screen.queryByText('No orders yet')).toBeNull();
    if (pages.length === 5) fireEvent.click(screen.getByTestId('orders-history-retry'));
  }
  expect(screen.getByTestId('orders-history-retry')).not.toBeNull();
});

test('a page with a new order starts the count of five again', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async page => page === 5 ? { orders: storeOrders('901'), total: 26, hasMore: true }
    : page === 10 ? lastPage : blankPage());
  await setup(sendApplied, { list }, false);
  await screen.findByTestId('history-row-901');
  await scrollEnds();
  expect(pagesOf(list)).toEqual([1, 2, 3, 4, 5]);
  expect(screen.queryByText("Store orders couldn't be loaded.")).toBeNull();
  measure(600, 300); // The new row does not fill the list, so its end is reached.
  await vi.waitFor(() => expect(pagesOf(list)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
  await scrollEnds();
  expect(pagesOf(list)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(screen.queryByText("Store orders couldn't be loaded.")).toBeNull();
  expect(rowIds()).toEqual(['history-row-901', 'history-row-902']);
});

// Typed after three blank pages, not after five: a count carried on from five stops at ten, the search's fifth page all the same.
test('a new search counts its own pages without a new order', async () => {
  const fifth = deferredPage();
  const list = vi.fn<OrderHistorySource['list']>(async (page, query) => !query && page === 4 ? new Promise<StoreOrderPage>(() => {})
    : query && page === 5 ? fifth.promise : blankPage());
  await setup(sendApplied, { list }, false);
  await vi.waitFor(() => expect(list.mock.calls).toEqual([[1], [2], [3], [4]]));
  fireEvent.change(screen.getByPlaceholderText('Search Orders'), { target: { value: 'q' } });
  const searched = [[1, 'q'], [2, 'q'], [3, 'q'], [4, 'q'], [5, 'q']];
  await vi.waitFor(() => expect(list.mock.calls.slice(4)).toEqual(searched));
  expect(screen.queryByText("Store orders couldn't be loaded.")).toBeNull();
  await fifth.resolve(blankPage());
  expect(await screen.findByText("Store orders couldn't be loaded.")).not.toBeNull();
  await scrollEnds();
  expect(list.mock.calls.slice(4)).toEqual(searched);
});

test('a page nobody can read inside a sorted list whose total holds does not bring the note', async () => {
  saveTotalSort();
  const list = vi.fn<OrderHistorySource['list']>(async page => page === 1 ? { orders: storeOrders('901'), total: 1, hasMore: true }
    : page === 2 ? blankPage(1) : { orders: [], total: 1, hasMore: false });
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-901');
  measure(600, 300);
  await vi.waitFor(() => expect(pagesOf(list)).toEqual([1, 2, 3]));
  await scrollEnds();
  expect(screen.queryByTestId('orders-page-spinner')).toBeNull();
  expect(note()).toBeUndefined();
  expect(pagesOf(list)).toEqual([1, 2, 3]);
});

test('a late page of the old search that nobody can read asks for nothing', async () => {
  const [old, next] = [deferredPage(), deferredPage()];
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValueOnce({ orders: storeOrders('901'), hasMore: false })
    .mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  await setup(sendApplied, { list }, false);
  await screen.findByTestId('history-row-901');
  for (const value of ['old', 'new']) {
    fireEvent.change(screen.getByPlaceholderText('Search Orders'), { target: { value } });
    await vi.waitFor(() => expect(list.mock.lastCall).toEqual([1, value]));
  }
  await old.resolve(blankPage());
  await next.resolve(lastPage);
  expect(rowIds()).toEqual(['history-row-902']);
  expect(list.mock.calls).toEqual([[1], [1, 'old'], [1, 'new']]);
});

test.each([1, 2])('sorted by Total, %i page(s) of orders already listed do not stop the list', async repeats => {
  saveTotalSort();
  const end = repeats + 2;
  const list = vi.fn<OrderHistorySource['list']>(async page =>
    ({ orders: page === end ? storeOrders('903') : storeOrders('901', '902'), total: 3, hasMore: page < end }));
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-902');
  measure(600, 600);
  scrollTo(0, 600);
  await screen.findByTestId('history-row-903');
  await scrollEnds();
  expect(pagesOf(list)).toEqual([1, 2, 3, 4].slice(0, end));
  expect(rowIds()).toEqual(['history-row-901', 'history-row-902', 'history-row-903']);
  expect(note()).toBe(NOTE);
});

test("a sorted list that ends short of the store's count never looks complete", async () => {
  saveTotalSort();
  const second = deferredPage();
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValueOnce({ orders: storeOrders('901', '902'), total: 3, hasMore: true })
    .mockReturnValueOnce(second.promise);
  await setup(sendApplied, { list, sorts }, false);
  await screen.findByTestId('history-row-902');
  const count = () => screen.getByTestId('data-table-count').textContent;
  expect(count()).toBe('Showing 2 of 3');
  measure(600, 600);
  expect(count()).toBe('Showing 2 of 3');
  await second.resolve({ orders: storeOrders('902'), total: 3, hasMore: false });
  expect(count()).toBe('Showing 2 of 3');
  expect(note()).toBe(NOTE);
  expect(pagesOf(list)).toEqual([1, 2]);
});

test('after Sync the same first page counts as new: page 2 waits for the scroll', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async page =>
    ({ orders: page === 1 ? storeOrders('901', '902') : storeOrders('903'), total: 40, hasMore: page === 1 }));
  await setup(sendApplied, { list }, false);
  await screen.findByTestId('history-row-902');
  pressSync();
  await screen.findByTestId('history-row-902');
  await scrollEnds();
  expect(pagesOf(list)).toEqual([1, 1]);
  measure(600, 2000);
  expect(pagesOf(list)).toEqual([1, 1]);
  scrollTo(1400, 2000);
  await screen.findByTestId('history-row-903');
  expect(pagesOf(list)).toEqual([1, 1, 2]);
});

test('a first page nobody can read with nothing after it shows the empty state and asks for no page 2', async () => {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [], unreadable: 25, total: 25, hasMore: false }));
  await setup(sendApplied, { list }, false);
  expect(await screen.findByText('No orders yet')).not.toBeNull();
  expect(list.mock.calls).toEqual([[1]]);
});

// v2's Cashier pill (filter-bar/cashier-pill.tsx) offers every cashier of the store; ours those signed in on this device.
const cashierScope = (cashierId: string) => [1, undefined, { cashierId, createdVia: 'woocommerce-pos' }];
const BEA = { id: '8', name: 'Bea' };
async function setupCashiers(allowed: boolean, cashiers: Array<{ id: string; name: string }>, row = storeOrder) {
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [row], hasMore: false });
  // The same history and providers for every render, so a rerender changes the right and the cashiers alone.
  const history: OrderHistorySource = { fields: ['cashierId', 'createdVia'], list };
  const storage = getRxStorageMemory(), transportFor = () => ({ send: sendApplied });
  const ui = (right: boolean, signedIn: typeof cashiers) => <SessionProvider><OutboxProvider transportFor={transportFor} storage={storage}>
    <OrdersScreen onBack={() => {}} history={history} storeName={props.storeName} cashierName="Me" cashierId="7" cashiers={signedIn} canViewOthersSales={right} />
    <PortalHost />
  </OutboxProvider></SessionProvider>;
  const { rerender } = render(ui(allowed, cashiers));
  await screen.findByTestId('history-row-901');
  return { list, show: (right: boolean, signedIn: typeof cashiers) => rerender(ui(right, signedIn)) };
}
const cashierPill = () => screen.getByTestId('order-filter-cashier');
async function offeredCashiers() {
  fireEvent.click(cashierPill());
  await screen.findByTestId('order-filter-cashier-7');
  return screen.getAllByTestId(/^order-filter-cashier-\d+$/).map(option => [option.dataset.testid!.replace('order-filter-cashier-', ''), option.textContent]);
}

test('the Cashier pill offers each cashier of this device once, and a pick filters to them by name', async () => {
  const { list } = await setupCashiers(true, [{ id: '7', name: 'Me' }, BEA, { id: '7', name: 'Me' }]);
  expect(await offeredCashiers()).toEqual([['7', 'Me'], ['8', 'Bea']]);
  fireEvent.click(screen.getByTestId('order-filter-cashier-8'));
  await vi.waitFor(() => expect(list.mock.calls).toEqual([cashierScope('7'), cashierScope('8')]));
  expect(cashierPill().textContent).toContain('Bea');
});

test('a cashier picked from a row who then signs in on this device is offered once, by name', async () => {
  const { list, show } = await setupCashiers(true, [], { ...storeOrder, cashierId: '9' });
  fireEvent.click(screen.getByTestId('history-901-cashier-chip'));
  await vi.waitFor(() => expect(list).toHaveBeenLastCalledWith(...cashierScope('9')));
  expect(cashierPill().textContent).toContain('Cashier #9');
  show(true, [{ id: '9', name: 'Nia' }]);
  expect(await offeredCashiers()).toEqual([['7', 'Me'], ['9', 'Nia']]);
});

test("without the right to see others' sales the pill offers the signed-in cashier alone", async () => {
  await setupCashiers(false, [{ id: '7', name: 'Me' }, BEA]);
  expect(await offeredCashiers()).toEqual([['7', 'Me']]);
});

test("a filter picked from the pill goes with the right to see others' sales", async () => {
  const { list, show } = await setupCashiers(true, [BEA]);
  await offeredCashiers();
  fireEvent.click(screen.getByTestId('order-filter-cashier-8'));
  await vi.waitFor(() => expect(list).toHaveBeenLastCalledWith(...cashierScope('8')));
  show(false, [BEA]);
  await vi.waitFor(() => expect(list.mock.calls).toEqual([cashierScope('7'), cashierScope('8'), cashierScope('7')]));
  expect(await offeredCashiers()).toEqual([['7', 'Me']]);
  expect(list).toHaveBeenCalledTimes(3);
});

test('a cashier without a name is offered by number', async () => {
  await setupCashiers(true, [{ id: '8', name: '' }]);
  expect(await offeredCashiers()).toEqual([['7', 'Me'], ['8', 'Cashier #8']]);
});

test('a picked cashier who leaves this device keeps the filter by number, until another is picked', async () => {
  const { list, show } = await setupCashiers(true, [BEA]);
  await offeredCashiers();
  fireEvent.click(screen.getByTestId('order-filter-cashier-8'));
  await vi.waitFor(() => expect(list).toHaveBeenLastCalledWith(...cashierScope('8')));
  show(true, []);
  expect(cashierPill().textContent).toContain('Cashier #8');
  expect(await offeredCashiers()).toEqual([['7', 'Me'], ['8', 'Cashier #8']]);
  expect(list.mock.calls).toEqual([cashierScope('7'), cashierScope('8')]);
  fireEvent.click(screen.getByTestId('order-filter-cashier-7'));
  await vi.waitFor(() => expect(list).toHaveBeenLastCalledWith(...cashierScope('7')));
  expect(await offeredCashiers()).toEqual([['7', 'Me']]);
});

test("the receipt of another cashier's open order shows after the right goes and the list reloads without it", async () => {
  const { list, show } = await setupCashiers(true, [BEA]);
  const theirs: StoreOrder = { ...storeOrder, id: '902', reference: '902', cashierId: '8', totalMinor: 750 };
  list.mockImplementation(async (_page, _query, filters) => ({ orders: [filters?.cashierId === '8' ? theirs : storeOrder], hasMore: false }));
  await offeredCashiers();
  fireEvent.click(screen.getByTestId('order-filter-cashier-8'));
  fireEvent.click(await screen.findByTestId('history-open-902'));
  show(false, [BEA]);
  await screen.findByTestId('history-row-901');
  expect(list.mock.calls).toEqual([cashierScope('7'), cashierScope('8'), cashierScope('7')]);
  expect(screen.queryByTestId('history-row-902')).toBeNull();
  expect(screen.getByTestId('order-modal-title').textContent).toBe('Order #902');
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 902');
  expect(screen.getByTestId('receipt-print-area').textContent).toContain('$7.50');
});

test("the receipt of an open order shows the newer total its Sync brought", async () => {
  const held: StoreOrder = { ...storeOrder, modifiedAt: '2026-10-15T10:00:00.000Z' };
  const get = vi.fn(async () => ({ ...held, modifiedAt: '2026-10-15T10:10:00.000Z', totalMinor: 750 }));
  await setup(sendApplied, { list: async () => ({ orders: [held], hasMore: false }), get }, false);
  fireEvent.click(await screen.findByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-sync'));
  await vi.waitFor(() => expect(screen.getByTestId('order-modal-total-total').textContent).toContain('$7.50'));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 901');
  expect(screen.getByTestId('receipt-print-area').textContent).toContain('$7.50');
});

// The Receipt column (PARITY 143), off by default: it opens the row's receipt at once.
const showReceiptColumn = () => localStorage.setItem(areaColumnsKey('orders'), JSON.stringify(ORDERS_COLUMNS.map(({ id }) => ({ id, visible: true }))));

test("the Receipt column opens that store order's receipt without its sheet, and Back returns to the list", async () => {
  showReceiptColumn();
  const other: StoreOrder = { ...storeOrder, id: '902', reference: '902', totalMinor: 750 };
  await setup(sendApplied, { list: async () => ({ orders: [storeOrder, other], hasMore: false }) }, false);
  fireEvent.click(await screen.findByTestId('history-902-receipt-open'));
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 902');
  expect(screen.getByTestId('receipt-print-area').textContent).toContain('$7.50');
  expect(screen.queryByTestId('order-modal-title')).toBeNull();
  fireEvent.click(sheetBack());
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  expect(screen.queryByTestId('order-modal-title')).toBeNull();
  expect(screen.getByTestId('history-row-902')).not.toBeNull();
});

test("the Receipt column opens a till sale's receipt once the store has it, not the order sheet", async () => {
  showReceiptColumn();
  await setup(sendApplied);
  const reference = await payCash();
  await vi.waitFor(() => expect(table().getByText(`${reference} · #305`)).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  fireEvent.click(screen.getByTestId(/^order-.*-receipt-open$/));
  expect(screen.getByTestId('receipt-order').textContent).toBe(`Order ${reference} · #305`);
  expect(screen.queryByTestId('order-modal-title')).toBeNull();
}, 20_000);

// v2's use-rendered-order-refresh.ts: the orders on screen are read again at once and then every minute (#1016).
const [EARLIER, LATER] = ['2026-10-15T10:00:00.000Z', '2026-10-15T10:10:00.000Z'];
const copy = (id: string, status: string, modifiedAt?: string): StoreOrder => ({ ...storeOrder, id, status, ...(modifiedAt ? { modifiedAt } : {}) });
const pass = (ms = 60_000) => act(async () => { vi.advanceTimersByTime(ms); });
const statusOf = (id: string) => within(screen.getByTestId(`history-row-${id}`)).getByText(/^(Processing|Completed|Failed)$/).textContent;
const tabTurns = (state: DocumentVisibilityState) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  return act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
};
const manyOf = (answer: StoreOrder[] = []) => vi.fn<NonNullable<OrderHistorySource['getMany']>>(async () => answer);
const deferredOrders = () => {
  let resolve!: (orders: StoreOrder[]) => void;
  return { promise: new Promise<StoreOrder[]>(r => { resolve = r; }), resolve: (...orders: StoreOrder[]) => act(async () => { resolve(orders); }) };
};
async function setupRefresh(orders: StoreOrder[], getMany?: OrderHistorySource['getMany'], shown?: boolean) {
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders, hasMore: false }));
  const show = await setup(sendApplied, { list, ...(getMany ? { getMany } : {}) }, false, shown);
  if (orders.length) await screen.findByTestId(`history-row-${orders[0].id}`);
  else await screen.findByText('No orders yet');
  return { list, show };
}

test('the listed orders are read again after a minute, and a changed status shows in its place', async () => {
  const getMany = manyOf([copy('902', 'completed'), copy('901', 'processing')]);
  await setupRefresh([copy('901', 'processing'), copy('902', 'processing')], getMany);
  // `setup` moves the faked clock a little itself: vi.waitFor adds 50 ms a check, a second at most.
  await pass(58_000);
  expect(getMany).not.toHaveBeenCalled();
  await pass(2_000);
  expect(getMany.mock.calls).toEqual([[['901', '902']]]);
  expect(['901', '902'].map(statusOf)).toEqual(['Processing', 'Completed']);
  expect(rowIds()).toEqual(['history-row-901', 'history-row-902']);
  // The changed rows did not start the minute again.
  await pass();
  expect(getMany).toHaveBeenCalledTimes(2);
});

test('an older copy of an order changes nothing, a newer one does', async () => {
  const getMany = manyOf([copy('901', 'completed', '2026-10-15T09:00:00.000Z')]);
  await setupRefresh([copy('901', 'processing', EARLIER)], getMany);
  await pass();
  expect(getMany).toHaveBeenCalledTimes(1);
  expect(statusOf('901')).toBe('Processing');
  getMany.mockResolvedValue([copy('901', 'completed', LATER)]);
  await pass();
  expect(statusOf('901')).toBe('Completed');
});

test('an order the store left out keeps its row, and one nobody asked for gets none', async () => {
  await setupRefresh([copy('901', 'processing'), copy('902', 'processing')], manyOf([copy('902', 'completed'), copy('903', 'completed')]));
  await pass();
  expect(rowIds()).toEqual(['history-row-901', 'history-row-902']);
  expect(['901', '902'].map(statusOf)).toEqual(['Processing', 'Completed']);
});

test('a failed pass keeps the rows, says nothing, and the next one asks again', async () => {
  dismissToast(); // An earlier test's may still show.
  const getMany = manyOf([copy('901', 'completed')]).mockRejectedValueOnce(new Error('offline'));
  await setupRefresh([copy('901', 'processing')], getMany);
  await pass();
  expect(getMany).toHaveBeenCalledTimes(1);
  expect(statusOf('901')).toBe('Processing');
  expect(getToasts()).toEqual([]);
  expect(screen.queryByText("Store orders couldn't be loaded.")).toBeNull();
  await pass();
  expect(getMany).toHaveBeenCalledTimes(2);
  expect(statusOf('901')).toBe('Completed');
});

test('a pass asks for the first 100 orders only', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => String(1000 + i)), getMany = manyOf();
  await setupRefresh(storeOrders(...ids), getMany);
  await pass();
  expect(getMany.mock.calls).toEqual([[ids.slice(0, 100)]]);
});

test('an empty list asks for nothing', async () => {
  const getMany = manyOf();
  await setupRefresh([], getMany);
  await pass();
  await tabTurns('visible');
  expect(getMany).not.toHaveBeenCalled();
});

test('under another route nothing is read; back on screen the orders are read at once', async () => {
  const getMany = manyOf([copy('901', 'completed')]);
  const { show } = await setupRefresh([copy('901', 'processing')], getMany, false);
  await pass();
  await tabTurns('visible');
  expect(getMany).not.toHaveBeenCalled();
  await act(async () => { show(true); });
  expect(getMany).toHaveBeenCalledTimes(1);
  expect(statusOf('901')).toBe('Completed');
  await act(async () => { show(false); });
  await pass();
  expect(getMany).toHaveBeenCalledTimes(1);
});

test('once Orders is left, the browser tab coming to the front reads nothing', async () => {
  const getMany = manyOf();
  const { show } = await setupRefresh([copy('901', 'processing')], getMany, true);
  await pass();
  expect(getMany).toHaveBeenCalledTimes(1);
  await act(async () => { show(false); });
  await pass();
  await tabTurns('visible');
  expect(getMany).toHaveBeenCalledTimes(1);
});

test('a hidden browser tab reads nothing; in front again it reads at once', async () => {
  const getMany = manyOf([copy('901', 'completed')]);
  await setupRefresh([copy('901', 'processing')], getMany);
  await tabTurns('hidden');
  await pass();
  expect(getMany).not.toHaveBeenCalled();
  await tabTurns('visible');
  expect(getMany).toHaveBeenCalledTimes(1);
  expect(statusOf('901')).toBe('Completed');
});

test.each(['order sheet', 'receipt'])('with the %s open nothing is read and a late answer is dropped; closed, the orders are read at once', async what => {
  showReceiptColumn();
  const sheet = what === 'order sheet', late = deferredOrders();
  const getMany = manyOf().mockReturnValueOnce(late.promise).mockReturnValueOnce(new Promise(() => {}));
  await setupRefresh([copy('901', 'processing', EARLIER)], getMany);
  await pass();
  fireEvent.click(screen.getByTestId(sheet ? 'history-open-901' : 'history-901-receipt-open'));
  await late.resolve(copy('901', 'completed', LATER));
  if (sheet) expect(screen.getByTestId('order-modal-status').textContent).toBe('Processing');
  await pass();
  expect(getMany).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(sheet ? screen.getByTestId('order-modal-close') : sheetBack()); });
  expect(statusOf('901')).toBe('Processing');
  expect(getMany).toHaveBeenCalledTimes(2);
});

test('a sheet opened and closed while a pass is on its way asks again only once that one is answered', async () => {
  const late = deferredOrders(), getMany = manyOf([copy('901', 'completed')]).mockReturnValueOnce(late.promise);
  await setupRefresh([copy('901', 'processing')], getMany);
  await pass();
  for (const id of ['history-open-901', 'order-modal-close', 'history-open-901', 'order-modal-close']) fireEvent.click(screen.getByTestId(id));
  expect(getMany).toHaveBeenCalledTimes(1);
  await late.resolve(copy('901', 'failed'));
  expect(getMany).toHaveBeenCalledTimes(2);
  expect(statusOf('901')).toBe('Completed');
});

test('an answer asked for before Sync does not change the new list', async () => {
  const late = deferredOrders();
  const { list } = await setupRefresh([copy('901', 'processing')], manyOf().mockReturnValueOnce(late.promise));
  await pass();
  list.mockResolvedValue({ orders: [copy('901', 'completed')], hasMore: false });
  await act(async () => { pressSync(); });
  expect(statusOf('901')).toBe('Completed');
  await late.resolve(copy('901', 'failed'));
  expect(statusOf('901')).toBe('Completed');
});

test('one pass at a time, but one without an answer for a minute gives way and its late answer does nothing', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
  const late = deferredOrders(), getMany = manyOf([copy('901', 'completed')]).mockReturnValueOnce(late.promise);
  await setupRefresh([copy('901', 'processing')], getMany);
  await pass();
  await pass(30_000);
  await tabTurns('visible');
  await tabTurns('visible');
  expect(getMany).toHaveBeenCalledTimes(1);
  await pass(30_000);
  expect(getMany).toHaveBeenCalledTimes(2);
  expect(statusOf('901')).toBe('Completed');
  await late.resolve(copy('901', 'failed'));
  expect(statusOf('901')).toBe('Completed');
});

test('O-2: a pass without an answer gives way at the next minute, also when that comes half a second early by the clock', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
  const getMany = manyOf([copy('901', 'completed')]).mockReturnValueOnce(new Promise(() => {}));
  await setupRefresh([copy('901', 'processing')], getMany);
  await pass();
  expect(getMany).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() - 500);
  await pass();
  expect(getMany).toHaveBeenCalledTimes(2);
  expect(statusOf('901')).toBe('Completed');
});

test('a source that cannot read many orders leaves the list as it is', async () => {
  const { list } = await setupRefresh([copy('901', 'processing')]);
  await pass();
  await tabTurns('visible');
  expect(statusOf('901')).toBe('Processing');
  expect(list).toHaveBeenCalledTimes(1);
});
