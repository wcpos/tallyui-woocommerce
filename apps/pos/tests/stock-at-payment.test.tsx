import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { useStockStop } from '../components/tender-pane';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { stockStopText, type UnmetStock } from '../lib/stock/conditions';
import { dismissToast } from '../lib/toast/toast';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { noTaxSettings } from './fixtures/store-settings';
import { memoryStorage } from './memory-storage';
import { takeLeg } from './tender-helpers';

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });
addRxPlugin(RxDBMigrationSchemaPlugin);
const connector = createWooCommerceConnector();
const S = 'Only 1 available for Espresso. Go back to the cart to change it.';
const OUT = 'Espresso out of stock. Go back to the cart to change it.';
const VOIDED = expect.stringMatching(/^Cash\$4\.00Voided/);
type Pane = 'single' | 'split';
let outbox: ReturnType<typeof useOutbox>;
let pane: Pane;

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});
afterEach(() => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Probe() {
  outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}
const orders = () => (outbox as typeof outbox & { enabled: true }).orders!;
const stored = async () => (await orders().find().exec()).map(order => ({ total: order.totalMinor,
  lines: order.lines.map(line => [line.name, line.quantity]), payments: order.payments.map(p => [p.method, p.amountMinor]) }));
const button = () => screen.getByTestId(pane === 'split' ? 'tender-take' : 'checkout-commit');
const commit = async () => { fireEvent.click(button()); await act(async () => {}); };
const confirm = async () => { fireEvent.click(screen.getByTestId('checkout-offline-confirm')); await act(async () => {}); };
const question = () => screen.queryByTestId('checkout-offline-dialog');
const stopText = () => screen.queryByTestId('checkout-stock-stop')?.textContent;

/** The checkout, open on Cash with 3 Espresso ($9.00) in the cart and 3 in stock. */
async function openCheckout(shown: Pane = 'single', { status = 'online-website-available', preventOverselling = true }: { status?: OnlineStatus; preventOverselling?: boolean } = {}) {
  pane = shown;
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: envelope.payload.payments.reduce((sum, p) => sum + p.amountMinor, 0) } })) }));
  const storage = getRxStorageMemory();
  const till = (more: Partial<SaleScreenProps>) => <OnlineStatusContext.Provider value={{ status }}><SessionProvider>
    <OutboxProvider transportFor={() => ({ send })} storage={storage}>
      <Probe />
      <SaleScreen storeSettings={{ ...noTaxSettings, preventOverselling }} connector={connector} currency={stores[0].currency} products={[]}
        storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments={shown === 'split'} {...more} />
      <PortalHost />
    </OutboxProvider>
  </SessionProvider></OnlineStatusContext.Provider>;
  const inStock = (stock_quantity: number) => ({ products: [{ ...products[0], stock_quantity }] });
  const view = render(till(inStock(3)));
  await screen.findByText('Order store ready');
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId('product-tile-80'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId(shown === 'split' ? 'tender-method-pos_cash' : 'checkout-method-pos_card');
  const rerender = (more: Partial<SaleScreenProps>) => view.rerender(till(more));
  return { send, rerender, stock: (quantity: number) => rerender(inStock(quantity)) };
}
type App = Awaited<ReturnType<typeof openCheckout>>;

/** The payments on the ledger, which stands in the cart column beside both panes: each one's texts in a row. */
const ledger = () => within(screen.getByTestId('checkout-ledger')).queryAllByTestId(/^checkout-leg-/).map(leg => leg.textContent);

/** Refused with `text`: the tender is still open, the sale holds no payment (or only `payments`), and the button can be pressed again. */
async function refused(app: App, text = S, payments: unknown[] = []) {
  expect(stopText()).toBe(text);
  expect(screen.getByTestId('checkout-stock-stop').getAttribute('role')).toBe('alert');
  // Long enough for a payment that was let through to be stored and sent.
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(screen.getByTestId(pane === 'split' ? 'tender-keypad' : 'checkout-keypad')).not.toBeNull();
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  expect(ledger()).toEqual(payments);
  expect(await stored()).toEqual([]);
  expect(app.send).not.toHaveBeenCalled();
  expect(question()).toBeNull();
  expect(button().getAttribute('aria-disabled')).not.toBe('true');
}
/** The sale is finished as one order, for its full total. */
async function completed(app: App, payments: [string, number][] = [['cash', 900]], quantity = 3) {
  await screen.findByTestId('receipt-order');
  expect(await stored()).toEqual([{ total: quantity * 300, lines: [['Espresso', quantity]], payments }]);
  await waitFor(() => expect(app.send).toHaveBeenCalledTimes(1));
  expect(stopText()).toBeUndefined();
}

test('rows 1 and 2: the stock that drops under the payment says nothing until the press, which is refused; with the stock back the sale completes', async () => {
  const app = await openCheckout();
  app.stock(1);
  expect(stopText()).toBeUndefined();
  await commit();
  await refused(app);
  app.stock(3);
  expect(stopText()).toBeUndefined();
  await commit();
  await completed(app);
});

test('row 3: a card payment is refused too, and keeps its reference', async () => {
  const app = await openCheckout();
  fireEvent.click(screen.getByTestId('checkout-method-pos_card'));
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-1' } });
  app.stock(1);
  await commit();
  await refused(app);
  expect(screen.getByLabelText<HTMLInputElement>('Terminal reference').value).toBe('T-1');
  app.stock(3);
  await commit();
  await completed(app, [['external', 900]]);
});

test('row 4: a product sold out meanwhile is named as out of stock', async () => {
  const app = await openCheckout();
  app.stock(0);
  await commit();
  await refused(app, OUT);
});

test('row 5: after the refusal the cart offers Reduce, and the smaller sale completes', async () => {
  const app = await openCheckout();
  app.stock(1);
  await commit();
  await refused(app);
  fireEvent.click(screen.getByTestId('checkout-close'));
  fireEvent.click(within(await screen.findByTestId('cart-conditions-notice')).getByText('Reduce'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-keypad');
  expect(stopText()).toBeUndefined();
  await commit();
  await completed(app, [['cash', 300]], 1);
});

test.each<[string, Pane]>([['row 6', 'single'], ['row 10', 'split']])('%s: %s pane, the stock drops under the offline question: Confirm is refused, and works once the stock is back', async (_row, shown) => {
  const app = await openCheckout(shown, { status: 'offline' });
  await commit();
  expect(question()).not.toBeNull();
  app.stock(1);
  expect(stopText()).toBeUndefined();
  await confirm();
  await refused(app);
  app.stock(3);
  await commit();
  await confirm();
  await completed(app);
});

test('row 7: offline, a press with too little stock is refused before the question', async () => {
  const app = await openCheckout('single', { status: 'offline' });
  app.stock(1);
  await commit();
  await refused(app);
});

test('row 8: the split pane refuses the first payment, and takes it once the stock is back', async () => {
  const app = await openCheckout('split');
  app.stock(1);
  await takeLeg(900);
  await refused(app);
  app.stock(3);
  expect(stopText()).toBeUndefined();
  await takeLeg(900);
  await completed(app);
});

test('row 9: with a part of the sale paid, the stock no longer refuses the rest', async () => {
  const app = await openCheckout('split');
  await takeLeg(400);
  expect(screen.getAllByTestId(/^checkout-leg-/)).toHaveLength(1);
  app.stock(1);
  expect(stopText()).toBeUndefined();
  await takeLeg(500);
  expect(stopText()).toBeUndefined();
  await completed(app, [['cash', 400], ['cash', 500]]);
});

test.each<Pane>(['single', 'split'])('row 11: with prevent overselling off the %s pane takes the payment', async shown => {
  const app = await openCheckout(shown, { preventOverselling: false });
  app.stock(1);
  await commit();
  await completed(app);
});

const unread: [string, Partial<SaleScreenProps>][] = [
  ['row 12: products that are not loaded', { products: [], productsLoaded: false }],
  ['row 13: a product missing from an unfinished download', { products: [products[1]], productsLoaded: true, productsDownloaded: false, status: 'syncing' }],
];
test.each(unread.flatMap(([row, now]) => (['single', 'split'] as const).map(shown => [row, shown, now] as const)))('%s refuse nothing in the %s pane', async (_row, shown, now) => {
  const app = await openCheckout(shown);
  app.rerender(now);
  await commit();
  await completed(app);
});

test('row 14: a product missing once the download has ended is out of stock', async () => {
  const app = await openCheckout();
  app.rerender({ products: [products[1]], productsLoaded: true, productsDownloaded: true });
  await commit();
  await refused(app, OUT);
});

test('row 15: the text is of the first line to change; a line that waits for its product gives none', () => {
  const [wait, remove, reduce] = (['wait', 'remove', 'reduce'] as const).map((fix): UnmetStock => ({ lineId: fix, name: `To ${fix}`, available: 2, fit: 2, fix }));
  expect(stockStopText([wait, remove, reduce])).toBe('To remove out of stock. Go back to the cart to change it.');
  expect(stockStopText([wait])).toBeUndefined();
  expect(stockStopText([])).toBeUndefined();
});

test('row 16: Try again after a failed save is never refused', async () => {
  const app = await openCheckout();
  const insert = vi.spyOn(orders(), 'insert').mockRejectedValueOnce(new Error('disk full'));
  await commit();
  await waitFor(() => expect(button().textContent).toBe('Try again'));
  app.stock(1);
  await commit();
  expect(stopText()).toBeUndefined();
  await completed(app);
  const [first, again] = insert.mock.calls.map(([order]) => (order as { id: string }).id);
  expect(again).toBe(first);
});

test('row 17: a payment taken and removed again no longer counts: the next one is refused, and taken once the stock is back', async () => {
  const app = await openCheckout('split');
  await takeLeg(400);
  fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(ledger()).toEqual([VOIDED]));
  app.stock(1);
  await takeLeg(900);
  await refused(app, S, [VOIDED]);
  app.stock(3);
  await takeLeg(900);
  await completed(app);
});

type Sale = Parameters<typeof useStockStop>[0];
/** The stock check on its own, for a sale with `payments`; `held` is the library's answer for each of them. */
const stockStop = (payments: Partial<Sale['order']['payments'][number]>[], held: boolean, stop?: string) =>
  renderHook(() => useStockStop({ order: { payments }, tenderHeld: () => held } as unknown as Sale, stop)).result;
const cash = { id: 'p1', method: 'cash', amountMinor: 400 } as const;

test.each([
  ['no payment', [], false, true],
  ['a captured payment that is not held (the library\'s preset for Card)', [{ ...cash, method: 'external', status: 'captured' }], false, true],
  ['a held captured payment', [{ ...cash, status: 'captured' }], true, false],
  ['a voided payment', [{ ...cash, status: 'voided' }], true, true],
  // The library holds such a payment too; not held here, so that only its status can answer.
  ['a payment waiting on a reader', [{ ...cash, method: 'external', status: 'pending' }], false, false],
] as const)('row 18: with %s on the sale', (_name, payments, held, refuses) => {
  const hook = stockStop([...payments], held, S);
  expect(hook.current.text).toBeUndefined();
  act(() => { expect(hook.current.refuses()).toBe(refuses); });
  expect(hook.current.text).toBe(refuses ? S : undefined);
});

test('row 19: with enough stock nothing is refused', () => {
  const hook = stockStop([], false);
  act(() => { expect(hook.current.refuses()).toBe(false); });
  expect(hook.current.text).toBeUndefined();
});
