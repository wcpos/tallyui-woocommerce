import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, type RxStorage, type RxStorageInstanceCreationParams } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { BehaviorSubject } from 'rxjs';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { getStorageHealth, WEB_STORAGE_ENGINE, type StorageHealth, type TallyDatabase } from '@tallyui/database';
import { TaxProvider, useSale, type CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CheckoutColumn } from '../components/checkout-column';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { loadSession, saveCashiers, saveSession } from '../lib/auth/session';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { getOrdersHealth } from '../lib/sale/order-store';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import { SENDING_A_SALE, useStorageStop } from '../lib/storage-health';
import { dismissToast, getToasts } from '../lib/toast/toast';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { noTaxSettings } from './fixtures/store-settings';
import { memoryStorage } from './memory-storage';
import { takeCash, takeLeg } from './tender-helpers';

vi.mock('@tallyui/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@tallyui/database')>()),
  getStorageHealth: vi.fn(),
}));

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });
addRxPlugin(RxDBMigrationSchemaPlugin);
const connector = createWooCommerceConnector();
const STOP = 'Local database unavailable — reload the app before taking payment or voiding a sale.';
const SEND_STOP = 'Local database unavailable — reload the app before sending a sale to the store.';
type Pane = 'single' | 'split';
const db = {} as TallyDatabase;
const catalogue = { catalogue: { db } as unknown as Catalogue, products: [], status: 'ready' as const };
let health: BehaviorSubject<StorageHealth>;
let outbox: ReturnType<typeof useOutbox>;

beforeEach(() => {
  health = new BehaviorSubject<StorageHealth>({ status: 'ok', stalledWrites: 0 });
  vi.mocked(getStorageHealth).mockImplementation(asked => asked === db ? health : undefined);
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

const storage = (status: StorageHealth['status']) => act(() => health.next({ status, stalledWrites: status === 'ok' ? 0 : 1 }));
const stops = () => getToasts().filter(item => item.id === 'pos-storage-stop').map(({ title, type }) => [title, type]);

test('G-1: a stalled or dead database refuses and says so in one toast; a database that is ok refuses nothing', () => {
  const { result } = renderHook(() => useStorageStop(db));
  const { refuses } = result.current;
  expect([refuses(), result.current.degraded, getToasts()]).toEqual([false, false, []]);
  for (const status of ['stalled', 'dead'] as const) {
    storage(status);
    expect([refuses(), result.current.degraded]).toEqual([true, true]);
    expect(getToasts()).toMatchObject([{ id: 'pos-storage-stop', type: 'error', title: STOP }]);
  }
  dismissToast();
  storage('ok');
  expect([refuses(), result.current.degraded, getToasts()]).toEqual([false, false, []]);
  expect(result.current.refuses).toBe(refuses);
});

test('G-2: a database that dies refuses before the till has drawn it', () => {
  const { result } = renderHook(() => useStorageStop(db));
  act(() => {
    health.next({ status: 'dead', stalledWrites: 1 });
    expect(result.current.degraded).toBe(false);
    expect(result.current.refuses()).toBe(true);
  });
});

test.each([['no database', undefined], ['a database without a watchdog', {} as TallyDatabase]])('G-3: %s refuses nothing', (_name, none) => {
  const { result } = renderHook(() => useStorageStop(none));
  expect([result.current.refuses(), result.current.degraded, getToasts()]).toEqual([false, false, []]);
});

test.each(['stalled', 'dead'] as const)('S-1: a %s database refuses a sale sent again, and the one toast names that act', status => {
  const { result } = renderHook(() => useStorageStop(db));
  storage(status);
  expect(result.current.refuses(SENDING_A_SALE)).toBe(true);
  expect(getToasts()).toMatchObject([{ id: 'pos-storage-stop', type: 'error', title: SEND_STOP }]);
});

function Probe() {
  outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}
const orders = () => (outbox as typeof outbox & { enabled: true }).orders!;
const stored = async () => (await orders().find().exec()).map(order => ({ total: order.totalMinor,
  payments: order.payments.map(p => [p.method, p.amountMinor]) }));
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 50)));
const press = async (testId: string) => { fireEvent.click(screen.getByTestId(testId)); await act(async () => {}); };
const ledger = () => within(screen.getByTestId('checkout-ledger')).queryAllByTestId(/^checkout-leg-/);

/** The till with 3 Espresso ($9.00, or free) in the cart. `redraw` draws the same till again with the other pane. */
async function openTill(shown: Pane, { status = 'online-website-available', price = '3.00', refuseFirst = false, storage = getRxStorageMemory() }: { status?: OnlineStatus; price?: string; refuseFirst?: boolean; storage?: RxStorage<any, any> } = {}) {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 900 } })) }));
  if (refuseFirst) send.mockImplementationOnce(async batch => ({ kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'rejected',
    error: { code: 'store_configuration', message: 'A store setting needs changing.' } })) }));
  const transportFor = () => ({ send });
  const till = (pane: Pane) => <OnlineStatusContext.Provider value={{ status }}><SessionProvider><CatalogueContext.Provider value={catalogue}>
    <OutboxProvider transportFor={transportFor} storage={storage}>
      <Probe />
      <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={[{ ...products[0], price, regular_price: price }]}
        storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments={pane === 'split'} />
      <PortalHost />
    </OutboxProvider>
  </CatalogueContext.Provider></SessionProvider></OnlineStatusContext.Provider>;
  const { rerender } = render(till(shown));
  await screen.findByText('Order store ready');
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId('product-tile-80'));
  return { send, redraw: (pane: Pane) => rerender(till(pane)) };
}
async function openCheckout(shown: Pane, more?: Parameters<typeof openTill>[1]) {
  const till = await openTill(shown, more);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId(shown === 'split' ? more?.price ? 'tender-complete' : 'tender-method-pos_cash' : more?.price ? 'checkout-commit' : 'checkout-method-pos_card');
  return till;
}
/** The press was refused: the toast says why, and nothing is stored. */
async function refused() {
  await settle();
  expect(stops()).toEqual([[STOP, 'error']]);
  expect(await stored()).toEqual([]);
  expect(screen.queryByTestId('receipt-order')).toBeNull();
}
async function completed(payments: [string, number][], total = 900) {
  await screen.findByTestId('receipt-order');
  expect(await stored()).toEqual([{ total, payments }]);
}

test('G-6: a cash payment is refused and its amount stands; with the database back the sale completes once', async () => {
  await openCheckout('single');
  storage('dead');
  await takeCash(1000);
  await refused();
  expect(screen.getByTestId('checkout-entry').textContent).toBe('$10.00');
  storage('ok');
  await press('checkout-commit');
  await completed([['cash', 900]]);
});

test('G-7: a card payment is refused and keeps its reference', async () => {
  await openCheckout('single');
  fireEvent.click(screen.getByTestId('checkout-method-pos_card'));
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-1' } });
  storage('dead');
  await press('checkout-commit');
  await refused();
  expect(screen.getByLabelText<HTMLInputElement>('Terminal reference').value).toBe('T-1');
  storage('ok');
  await press('checkout-commit');
  await completed([['external', 900]]);
});

test.each<[Pane, string]>([['single', 'checkout-commit'], ['split', 'tender-take']])('G-8: %s pane, the database dies under the offline question: Confirm takes nothing', async (shown, button) => {
  await openCheckout(shown, { status: 'offline' });
  await press(button);
  expect(screen.getByTestId('checkout-offline-dialog')).not.toBeNull();
  storage('dead');
  await press('checkout-offline-confirm');
  await refused();
  expect(ledger()).toEqual([]);
});

test('G-9: the split pane refuses a payment, and takes it once the database is back', async () => {
  await openCheckout('split');
  storage('dead');
  await takeLeg(400);
  await refused();
  expect(ledger()).toEqual([]);
  storage('ok');
  await takeLeg(400);
  await waitFor(() => expect(ledger()).toHaveLength(1));
});

test.each<[string, Pane, StorageHealth['status'], string]>([['G-10', 'split', 'dead', 'tender-complete'], ['G-18', 'single', 'stalled', 'checkout-commit']])('%s: %s pane, Complete sale on a free sale is refused (%s), and works once the database is back', async (_row, shown, status, button) => {
  await openCheckout(shown, { price: '0.00' });
  storage(status);
  await press(button);
  await refused();
  storage('ok');
  await press(button);
  await completed([], 0);
});

test.each<[Pane, string, string]>([['single', 'checkout-commit', 'checkout-commit'], ['split', 'tender-take', 'tender-complete']])('G-11: %s pane, Try again after a failed save is never refused', async (shown, take, again) => {
  await openCheckout(shown);
  const insert = vi.spyOn(orders(), 'insert').mockRejectedValueOnce(new Error('disk full'));
  await press(take);
  await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByTestId(again).getAttribute('aria-disabled')).not.toBe('true'));
  await settle();
  storage('dead');
  await press(again);
  await completed([['cash', 900]]);
  expect(insert).toHaveBeenCalledTimes(2);
  expect(stops()).toEqual([]);
});

const notice = () => screen.queryByTestId('checkout-storage-unavailable');
/** Every write of the order waits for `end`: with an error it fails, without one it goes through. */
function holdWrites() {
  const real = orders().insert.bind(orders());
  let end!: (error?: Error) => void;
  const insert = vi.spyOn(orders(), 'insert').mockImplementation(async row => {
    await new Promise<void>((resolve, reject) => { end = error => error ? reject(error) : resolve(); });
    return real(row);
  });
  return { held: (times: number) => waitFor(() => expect(insert).toHaveBeenCalledTimes(times)),
    end: async (error?: Error) => { end(error); await settle(); } };
}

test('G-15: no notice while the payment is being saved, and the held write goes through', async () => {
  await openCheckout('single');
  const write = holdWrites();
  await takeCash(900);
  await write.held(1);
  storage('stalled');
  expect(notice()).toBeNull();
  await write.end();
  await completed([['cash', 900]]);
});

test.each<[string, Pane, string]>([['G-16', 'single', 'checkout-commit'], ['G-16s', 'split', 'tender-complete']])('%s: %s pane, the notice is there after a failed save and gone while Try again runs', async (_row, shown, again) => {
  await openCheckout(shown);
  const write = holdWrites();
  await (shown === 'split' ? takeLeg : takeCash)(900);
  await write.held(1);
  storage('stalled');
  expect(notice()).toBeNull();
  const failed = async () => {
    await write.end(new Error('disk full'));
    expect(screen.getByText(/disk full/)).not.toBeNull();
    expect(screen.getByTestId(again).getAttribute('aria-disabled')).not.toBe('true');
    if (shown === 'single') expect(screen.getByTestId(again).textContent).toBe('Try again');
    expect(notice()).not.toBeNull();
  };
  await failed();
  await press(again);
  await write.held(2);
  expect(notice()).toBeNull();
  await failed();
  expect(await stored()).toEqual([]);
  await press(again);
  await write.held(3);
  await write.end();
  await completed([['cash', 900]]);
});

/** Keeps the callback of every timer of `limit` ms (65 s), to be run by hand: the library's own 60 s limit never fires. Every other timer is real. */
function holdLimits(limit = 65_000) {
  const real = globalThis.setTimeout;
  const limits: (() => void)[] = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== limit) return real(run, ms, ...rest as []);
    limits.push(run);
    return real(() => {}, 0);
  }) as typeof setTimeout);
  return limits;
}

test.each<Pane>(['single', 'split'])('G-19: %s pane, the notice comes back when a save outlasts its limit, and the save still completes', async shown => {
  await openCheckout(shown);
  const write = holdWrites();
  const limits = holdLimits();
  await (shown === 'split' ? takeLeg : takeCash)(900);
  await write.held(1);
  storage('stalled');
  expect(notice()).toBeNull();
  expect(limits).toHaveLength(1);
  act(() => limits[0]());
  expect(within(notice()!).getByText('Reload the app')).not.toBeNull();
  expect(await stored()).toEqual([]);
  await write.end();
  await completed([['cash', 900]]);
});

test('G-20: Try again after an overdue save hides the notice again, until a limit of its own', async () => {
  await openCheckout('single');
  const write = holdWrites();
  const limits = holdLimits();
  await takeCash(900);
  await write.held(1);
  storage('stalled');
  act(() => limits[0]());
  expect(notice()).not.toBeNull();
  await write.end(new Error('disk full'));
  expect(notice()).not.toBeNull();
  expect(limits).toHaveLength(1);
  await press('checkout-commit');
  await write.held(2);
  expect(notice()).toBeNull();
  expect(limits).toHaveLength(2);
  act(() => limits[1]());
  expect(notice()).not.toBeNull();
  await write.end();
  await completed([['cash', 900]]);
});

/** The column on its own, drawn from the real sale once `shown`: it has started no save, and the till remembers none. */
function LateColumn({ shown, save, onSale }: { shown: boolean; save: () => Promise<void>; onSale: (sale: ReturnType<typeof useSale>) => void }) {
  const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 5 }, onSaleCompleted: save });
  const storage = useStorageStop(db);
  onSale(sale);
  const props = { sale, storage, outbox: true, multi: false, wide: true, cancel: { cancelling: false }, offlineLegs: { ids: new Set() },
    singleSave: { completing: false }, scanEnds: { current: null }, singleMethods: APP_PAYMENT_METHODS };
  return shown ? <CheckoutColumn {...props as unknown as Parameters<typeof CheckoutColumn>[0]} /> : null;
}

test('N-1: a column drawn while a save it did not start runs shows no notice, and shows it once that save has failed', async () => {
  let sale!: ReturnType<typeof useSale>;
  let fail!: (error: Error) => void;
  const save = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  const till = (shown: boolean) => <TaxProvider ratesPpm={{}} pricesIncludeTax={false}><LateColumn shown={shown} save={save} onSale={now => { sale = now; }} /></TaxProvider>;
  const { rerender } = render(till(false));
  act(() => { sale.addCustomLine({ name: 'Bag', priceMinor: 900 }); });
  act(() => { sale.startTender('cash'); });
  act(() => { sale.setTender({ method: 'cash', amountMinor: 900 }); });
  act(() => { void sale.complete(); });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  storage('stalled');
  rerender(till(true));
  expect([sale.saving, sale.error]).toEqual([true, null]);
  expect(screen.getByTestId('checkout-commit').textContent).toBe('Saving order…');
  expect(notice()).toBeNull();
  await act(async () => fail(new Error('disk full')));
  await waitFor(() => expect(sale.error).toMatch(/disk full/));
  expect(sale.saving).toBe(true);
  expect(notice()).not.toBeNull();
});

test('G-17: Checkout pressed on a dead database does not open, and the cart keeps its line', async () => {
  await openTill('single');
  storage('dead');
  await press('cart-checkout');
  await settle();
  expect(screen.queryByTestId('checkout-tender')).toBeNull();
  expect(stops()).toEqual([[STOP, 'error']]);
  expect(screen.getByTestId('cart-checkout').textContent).toBe('Checkout $9.00');
});

test('G-13: Void keeps the cart, and clears it once the database is back', async () => {
  await openTill('single');
  const pressVoid = async () => {
    fireEvent.click(screen.getByTestId('cart-foot-more'));
    fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
    await press('order-details-void');
  };
  storage('dead');
  await pressVoid();
  expect(screen.getByTestId('cart-checkout').textContent).toBe('Checkout $9.00');
  expect(stops()).toEqual([[STOP, 'error']]);
  expect(getToasts().some(item => item.title === 'Order removed')).toBe(false);
  storage('ok');
  await pressVoid();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
});

test.each<Pane>(['single', 'split'])('G-14: the %s pane shows the notice while the database is stopped, but not over the Cancel payment question', async shown => {
  await openCheckout(shown);
  if (shown === 'split') await takeLeg(400);
  expect(notice()).toBeNull();
  storage('stalled');
  expect(within(notice()!).getByText('Reload the app')).not.toBeNull();
  if (shown === 'split') {
    fireEvent.click(screen.getByTestId('checkout-close'));
    expect(screen.getByText('Cancel this payment?')).not.toBeNull();
    expect(notice()).toBeNull();
    fireEvent.click(screen.getByTestId('checkout-cancel-keep-going'));
    expect(notice()).not.toBeNull();
  }
  storage('ok');
  expect(notice()).toBeNull();
});

test('N-5: a payment held in the single pane: no notice over the Cancel payment question, and it is back after Keep going', async () => {
  const { redraw } = await openCheckout('split');
  await takeLeg(400);
  await waitFor(() => expect(ledger()).toHaveLength(1));
  // As a sale brought back at a store that takes one payment: the single pane then holds it.
  redraw('single');
  await screen.findByTestId('checkout-commit');
  storage('stalled');
  expect(notice()).not.toBeNull();
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.getByText('Cancel this payment?')).not.toBeNull();
  expect(notice()).toBeNull();
  fireEvent.click(screen.getByTestId('checkout-cancel-keep-going'));
  expect(screen.getByTestId('checkout-commit')).not.toBeNull();
  expect(notice()).not.toBeNull();
});

test("S-4: Save to store on the till's receipt is refused and leaves the sale as it was; with the database back it is sent", async () => {
  const { send } = await openCheckout('single', { refuseFirst: true });
  await takeCash(900);
  await screen.findByTestId('receipt-sync-order-button');
  const sale = async () => { const [{ syncStatus, updatedAt }] = await orders().find().exec(); return { syncStatus, updatedAt }; };
  const before = await sale();
  expect(before.syncStatus).toBe('rejected');
  storage('stalled');
  await press('receipt-sync-order-button');
  await settle();
  expect(stops()).toEqual([[SEND_STOP, 'error']]);
  expect(getToasts().some(item => item.title === 'Failed to save order')).toBe(false);
  expect(await sale()).toEqual(before);
  expect(send).toHaveBeenCalledTimes(1);
  storage('ok');
  await press('receipt-sync-order-button');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
});

/** A memory storage with the web engine's mark, so its writes are watched. `hold` keeps the next write to a collection waiting until `answer`. */
function webStorage() {
  const memory = getRxStorageMemory();
  let next = '';
  let answer!: () => void;
  let held!: () => void;
  const storage: RxStorage<any, any> = Object.assign(Object.create(memory), { tallyEngine: WEB_STORAGE_ENGINE,
    createStorageInstance: async (params: RxStorageInstanceCreationParams<any, any>) => {
      const instance = await memory.createStorageInstance(params);
      const write = instance.bulkWrite.bind(instance);
      instance.bulkWrite = async (...args) => {
        if (params.collectionName === next) { next = ''; await new Promise<void>(resolve => { answer = resolve; held(); }); }
        return write(...args);
      };
      return instance;
    } });
  return { storage, hold: (collection: string) => { next = collection; return new Promise<void>(resolve => { held = resolve; }); }, answer: () => answer() };
}

/** Holds a write of our own on the orders database. `pass` runs its 10 s limit out, `answer` lets it through. */
async function holdOrdersWrite(web: ReturnType<typeof webStorage>) {
  const limits = holdLimits(10_000);
  web.hold('cash_movements');
  const write = orders().database.collections.cash_movements.insert({ id: crypto.randomUUID(), session_id: 's1', type: 'no_sale', amountMinor: 0, reason: '', created_at_gmt: '2026-12-31T09:00:00' });
  await waitFor(() => expect(limits).toHaveLength(1));
  return { pass: () => limits[0](), answer: () => act(async () => { web.answer(); await write; }) };
}
/** `useStorageStop` beside the real order store, without a till. */
async function openHook(web: ReturnType<typeof webStorage>) {
  const transport = { send: async () => ({ kind: 'results' as const, results: [] }) };
  const { result } = renderHook(() => { outbox = useOutbox(); return { ...useStorageStop(db), session: useSession() }; }, { wrapper: ({ children }) =>
    <SessionProvider><OutboxProvider transportFor={() => transport} storage={web.storage}>{children}</OutboxProvider></SessionProvider> });
  await waitFor(() => expect(outbox.enabled && outbox.orders).toBeTruthy());
  return { stop: () => [result.current.degraded, result.current.refuses()], session: () => result.current.session };
}

test.each<Pane>(['single', 'split'])('D-1: %s pane, a stopped orders database refuses a payment, and takes it once the write is answered', async shown => {
  const web = webStorage();
  await openCheckout(shown, { storage: web.storage });
  const write = await holdOrdersWrite(web);
  act(write.pass);
  const take = shown === 'split' ? takeLeg : takeCash;
  await take(900);
  await refused();
  expect(ledger()).toEqual([]);
  expect(notice()).not.toBeNull();
  await write.answer();
  expect(notice()).toBeNull();
  await take(900);
  await completed([['cash', 900]]);
});

test("D-2: a stopped orders database refuses Checkout without the products side's banner, which the catalogue alone draws", async () => {
  const web = webStorage();
  await openTill('single', { storage: web.storage });
  const write = await holdOrdersWrite(web);
  act(write.pass);
  expect(screen.queryByTestId('storage-outage-banner')).toBeNull();
  await press('cart-checkout');
  await settle();
  expect(screen.queryByTestId('checkout-tender')).toBeNull();
  expect(stops()).toEqual([[STOP, 'error']]);
  expect(screen.getByTestId('cart-checkout').textContent).toBe('Checkout $9.00');
  storage('dead');
  expect(screen.getByTestId('storage-outage-banner')).not.toBeNull();
  await write.answer();
});

test('D-3: with both databases stopped, one coming back is not enough', async () => {
  const web = webStorage();
  const { stop } = await openHook(web);
  const write = await holdOrdersWrite(web);
  act(write.pass);
  storage('dead');
  expect(stop()).toEqual([true, true]);
  await write.answer();
  expect(stop()).toEqual([true, true]);
  storage('ok');
  expect(stop()).toEqual([false, false]);
});

test("D-4: a sale's own save that outlasts the write limit shows no notice, and completes when it is answered", async () => {
  const web = webStorage();
  await openCheckout('single', { storage: web.storage });
  const limits = holdLimits(10_000);
  const limit = web.hold('pos_orders').then(() => limits.at(-1)!);
  await takeCash(900);
  act(await limit);
  let status = '';
  getOrdersHealth(orders())!.subscribe(now => { status = now.status; }).unsubscribe();
  expect(status).toBe('stalled');
  expect([notice(), stops()]).toEqual([null, []]);
  await act(async () => web.answer());
  await completed([['cash', 900]]);
  expect(stops()).toEqual([]);
});

test('D-5: an orders database that stalls refuses before the till has drawn it', async () => {
  const web = webStorage();
  const { stop } = await openHook(web);
  const write = await holdOrdersWrite(web);
  act(() => {
    write.pass();
    expect(stop()).toEqual([false, true]);
  });
  expect(stop()).toEqual([true, true]);
  await write.answer();
});

test('D-6: after a cashier switch the stopped orders database of the one before no longer counts', async () => {
  const web = webStorage();
  const { site, tokens } = loadSession()!;
  saveCashiers({ [site.home]: [{ site, tokens: { ...tokens, user: { id: 3, uuid: 'other', displayName: 'Ann' } } }] });
  const { stop, session } = await openHook(web);
  const before = orders();
  const write = await holdOrdersWrite(web);
  act(write.pass);
  expect(stop()).toEqual([true, true]);
  await act(async () => { await session().switchCashier('other'); });
  await waitFor(() => expect(outbox.enabled && outbox.orders).toBeTruthy());
  expect(orders()).not.toBe(before);
  expect(stop()).toEqual([false, false]);
  await write.answer();
});
