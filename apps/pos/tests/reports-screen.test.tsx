import { setLineQuantity, EMPTY_CART_TEXT } from './cart-line-helpers';
// Uniwind's runtime does not load under Vitest; the report cards' donut reads fixed colours.
vi.mock('uniwind', () => ({ Uniwind: { setTheme: vi.fn() }, useCSSVariable: (names: string[]) => names.map(() => '#000000') }));
// Each part throws while a test names it here: the Cashiers card, the hero's chart, the Payments table, the closures strip.
const broken = vi.hoisted(() => {
  const parts = new Set<string>();
  const breaks = <F extends (...args: any[]) => unknown>(part: string, real: F, when = (..._: any[]) => true) => ((...args: any[]) => {
    if (parts.has(part) && when(...args)) throw new Error(`broken ${part}`);
    return real(...args);
  }) as F;
  return { parts, breaks };
});
vi.mock('../lib/reports/sales-tables', async importOriginal => {
  const actual = await importOriginal<typeof import('../lib/reports/sales-tables')>();
  return { ...actual, cashierLabel: broken.breaks('card', actual.cashierLabel) };
});
vi.mock('../components/hourly-bars', async importOriginal => ({
  HourlyBars: broken.breaks('hero', (await importOriginal<typeof import('../components/hourly-bars')>()).HourlyBars) }));
vi.mock('../components/sales-table', async importOriginal => ({
  SalesTable: broken.breaks('table', (await importOriginal<typeof import('../components/sales-table')>()).SalesTable, props => props.table.title === 'Sales by payment method') }));
vi.mock('../components/closure-stats', async importOriginal => ({ ...await importOriginal<object>(),
  ClosureStats: broken.breaks('closures', (await importOriginal<typeof import('../components/closure-stats')>()).ClosureStats) }));
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { orderReference } from '@tallyui/components';
import type { OrderCreateEnvelope, StoreClosure, StoreOrder, StoreSettings, TallyConnector } from '@tallyui/core';
import { StoreRefundsUnsupportedError } from '@tallyui/core';
import { formatClosureDate, presetRange, type Closure, type CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { AppRailShown } from '../components/app-rail';
import { CatalogueView } from '../components/catalogue-view';
import { ReportCards } from '../components/report-cards';
import { ReportsScreen } from '../components/reports-screen';
import { SalesSummaryPrint } from '../components/sales-summary-print';
import { SaleScreen } from '../components/sale-screen';
import { drawerResultClass } from '../components/till-strip';
import type { CashierCapabilities } from '../lib/auth/capabilities';
import { SessionProvider } from '../lib/auth/session-context';
import { loadSession, saveCashiers, saveSession } from '../lib/auth/session';
import { StoreMoneyContext, type StoreMoney } from '../lib/money/store-money';
import * as onlineStatus from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { StoreSettingsProvider } from '../lib/sale/store-settings-context';
import * as tillSettings from '../lib/sale/use-till-store-settings';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { salesRoom } from '../lib/reports/sales-room';
import { dayRange } from '../lib/reports/today-sales';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash, takeLeg } from './tender-helpers';
import { openRegisterPanel, sessionsOff, toggleRegisterSessions } from './cart-head-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { classesOf } from './classes-of';

// Midday: a run that crosses midnight would leave a register closed "yesterday", outside the Today the Closures room lists.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
});
beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  sessionsOff();
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => { cleanup(); broken.parts.clear(); dismissToast(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const text = (testID: string) => screen.getByTestId(testID).textContent;

/** Opens a Reports menu chip and picks one of its rows. */
async function choose(name: 'cashier' | 'compare' | 'scope' | 'status', value: string) {
  fireEvent.click(screen.getByTestId(`hero-chip-${name}`));
  fireEvent.click(within(await screen.findByTestId(`hero-${name}-menu`)).getByTestId(`hero-${name}-${value}`));
  expect(screen.queryByTestId(`hero-${name}-menu`)).toBeNull();
}

type ClosuresList = NonNullable<TallyConnector['closures']>['list'];
/** The store's closures answered by `list`; nothing else of them is asked for. */
const closureReads = (list: ClosuresList) => ({ list, get: async () => null }) as unknown as NonNullable<TallyConnector['closures']>;
// A store with registers and no permission registry, where the reports right shows the expected cash.
const registerStore = { connector: { ...createWooCommerceConnector(), listRegisters: async () => [], storeClock: async () => undefined,
  closures: closureReads(async () => ({ items: [], hasMore: false })) }, capabilities: { orderCreate: 1, register: 1 } };
const SIGHTED: CashierCapabilities = { known: true, granted: ['view_woocommerce_pos_reports'], registry: false };
const BLIND: CashierCapabilities = { known: true, granted: [], registry: false };

/** `synced` stands in for the catalogue's synced products; without it ReportsScreen reads the default empty catalogue.
 *  `rights`: the till is at `registerStore` with that cashier, until `setRights`; without it at no store. */
async function setup({ multiplePayments, storeSettings = noTaxSettings, rail = false, synced, connector, storeMoney, rights }: { multiplePayments?: boolean; storeSettings?: StoreSettings; rail?: boolean; synced?: any[]; connector?: TallyConnector; storeMoney?: StoreMoney; rights?: CashierCapabilities } = {}) {
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const onBack = vi.fn();
  let setRights!: (next: CashierCapabilities) => void;
  function Store({ children }: { children: ReactNode }) {
    const [cashier, setCashier] = useState(rights);
    setRights = setCashier;
    return cashier ? <CatalogueContext.Provider value={{ catalogue: registerStore as never, cashier, products: [], status: 'ready' }}>{children}</CatalogueContext.Provider> : children;
  }
  let reports = (
    <StoreMoneyContext.Provider value={storeMoney}>
      <ReportsScreen storeName={stores[0].name} currency={stores[0].currency} locale={stores[0].locale} onBack={onBack} />
    </StoreMoneyContext.Provider>
  );
  if (storeSettings.timezone) {
    vi.spyOn(tillSettings, 'useTillStoreSettings').mockReturnValue({ state: 'ready', settings: storeSettings, refresh: vi.fn() });
    reports = <StoreSettingsProvider>{reports}</StoreSettingsProvider>;
  }
  const view = render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <Store><RegisterProvider>
          <Probe />
          <SaleScreen multiplePayments={multiplePayments} storeSettings={storeSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} locale={stores[0].locale} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
            onSwitchCashier={async () => null} cashiers={[]} />
          <AppRailShown.Provider value={rail}>
            {connector
              ? <CatalogueContext.Provider value={{ catalogue: { connector } as never, products: synced ?? [], productsLoaded: true, status: 'ready' }}>{reports}</CatalogueContext.Provider>
              : synced
              ? <CatalogueContext.Provider value={{ catalogue: null, products: synced, status: 'ready' }}>{reports}</CatalogueContext.Provider>
              : reports}
          </AppRailShown.Provider>
          <PortalHost />
        </RegisterProvider></Store>
      </OutboxProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(register.boundRegisterId).not.toBeNull());
  if (!outbox.enabled || !outbox.orders) throw new Error('Order store not ready');
  return { ...view, get register() { return register; }, orders: outbox.orders, onBack, setRights: (next: CashierCapabilities) => act(() => setRights(next)) };
}

async function payCash() {
  fireEvent.click(within(screen.getByTestId('product-tile-80')).getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await screen.findByText(EMPTY_CART_TEXT);
}

async function openRegister(enable = true) {
  if (enable) await toggleRegisterSessions();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  // The open's render comes from the session subscription, outside act, and RNW's Pressable takes its new onPress in a
  // passive effect: under CI load a tile tapped now still holds the closed till's refusal. The empty act waits a task.
  await act(async () => {});
}

async function closeRegister(counted: string) {
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: counted } });
  fireEvent.click(screen.getByTestId('count-close'));
  await screen.findByTestId('closure-print-document');
  fireEvent.click(await screen.findByTestId('closure-done'));
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
}

/** Opens the Closures room through the till strip's chevron (v2 `till-closures`). */
async function enterClosures() {
  fireEvent.click(screen.getByTestId('till-closures'));
  await screen.findByTestId('closures-scope-row');
}

/** The device's business day `days` before today, `yyyy-MM-dd`. */
const dayBefore = (days: number) => {
  const now = new Date();
  return formatClosureDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString(), { timezone: 'device', locale: 'en-US' }).date_ymd;
};

/** Writes a copy of the last real closure, moved to another day or closer, to the closures collection. */
async function copyClosure(app: Awaited<ReturnType<typeof setup>>, id: string, over: Partial<Closure>) {
  const source = (await app.orders.database.collections.closures.findOne(app.register.lastClosure!.id).exec())!.toJSON();
  await app.orders.database.collections.closures.insert({ ...source, id, session_id: id, ...over });
}

/** Reads the Export CSV of the current scope: its file name and its data rows' business days. */
async function exportClosures() {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:closures-test');
    static revokeObjectURL = vi.fn();
  });
  const anchors: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { anchors.push(this); });
  fireEvent.click(screen.getByTestId('closures-csv'));
  const csv = await (vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob).text();
  return { filename: anchors[0].download, days: csv.split('\r\n').slice(1).map(line => line.split(',')[0].slice(1, -1)), csv };
}

async function movement(type: 'paid-in' | 'paid-out' | 'no-sale', amount: string | null, reason: string) {
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId(`register-panel-${type}`));
  if (amount !== null) fireEvent.change(await screen.findByTestId('movement-amount'), { target: { value: amount } });
  fireEvent.change(await screen.findByTestId('movement-reason'), { target: { value: reason } });
  fireEvent.click(screen.getByTestId('movement-confirm'));
  await waitFor(() => expect(screen.queryByTestId('movement-confirm')).toBeNull());
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
}

test('the till strip shows no register while register sessions are off', async () => {
  await setup();
  expect(screen.getByTestId('till-title').textContent).toContain('No register on this device');
  expect(screen.queryByTestId('till-status')).toBeNull();
  expect(screen.queryByTestId('till-since')).toBeNull();
  expect(screen.queryByTestId('till-equation')).toBeNull();
  expect(screen.queryByTestId('till-last-closure')).toBeNull();
  expect(screen.queryByTestId('reports-session-card')).toBeNull();
}, 20_000);

test('the till strip adds the open session up to the expected cash', async () => {
  const app = await setup();
  await openRegister();
  await movement('paid-out', '20.00', 'Milk');
  await payCash();
  await waitFor(() => expect(app.register.expected.cash).toBe(8300));
  expect(screen.getByTestId('till-status').textContent).toBe('● Open');
  expect(screen.getByTestId('till-since').textContent).toMatch(/^since \d{2}:\d{2} · Paul$/);
  expect(screen.getByTestId('till-term-float-amount').textContent).toBe('$100.00');
  expect(screen.getByTestId('till-term-cash-sales').textContent).toContain('Cash sales · 1');
  expect(screen.getByTestId('till-term-cash-sales-amount').textContent).toBe('$3.00');
  expect(screen.getByTestId('till-term-paid-out').textContent).toContain('Paid out · Milk');
  expect(screen.getByTestId('till-term-paid-out-amount').textContent).toBe('$20.00');
  expect(screen.getByTestId('till-expected').textContent).toContain('Expected in drawer');
  expect(screen.getByTestId('till-expected-amount').textContent).toBe('$83.00');
  expect(screen.queryByTestId('till-note')).toBeNull();
  expect(screen.queryByTestId('till-last-closure')).toBeNull();
}, 20_000);

test('the till strip folds three paid-ins and counts no-sales and voids', async () => {
  const app = await setup();
  await openRegister();
  await movement('paid-in', '1.00', 'A');
  await movement('paid-in', '2.00', 'B');
  await movement('paid-in', '3.00', 'C');
  expect(screen.getByTestId('till-term-paid-in').textContent).toContain('Paid in · 3');
  expect(screen.getByTestId('till-term-paid-in-amount').textContent).toBe('$6.00');
  expect(screen.queryByTestId('till-term-paid-in-0')).toBeNull();
  expect(screen.getByTestId('till-expected-amount').textContent).toBe('$106.00');
  await movement('no-sale', null, 'Drawer check');
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-expected'));
  fireEvent.click(await screen.findByTestId(`movement-void-${app.register.movements.find(row => row.reason === 'A')!.id}`));
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  await waitFor(() => {
    const terms = [0, 1].map(index => [
      screen.getByTestId(`till-term-paid-in-${index}`).textContent ?? '',
      screen.getByTestId(`till-term-paid-in-${index}-amount`).textContent,
    ]);
    expect(terms.find(([label]) => label.includes('Paid in · B'))?.[1]).toBe('$2.00');
    expect(terms.find(([label]) => label.includes('Paid in · C'))?.[1]).toBe('$3.00');
    expect(screen.queryByTestId('till-term-paid-in')).toBeNull();
    expect(screen.getByTestId('till-expected-amount').textContent).toBe('$105.00');
    expect(screen.getByTestId('till-note').textContent).toBe('1 no-sale · 1 void');
  });
}, 20_000);

test('the till strip shows the last closure short in red after a close', async () => {
  const app = await setup();
  await openRegister();
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(1));
  await closeRegister('102.00');
  await waitFor(() => {
    expect(screen.getByTestId('till-status').textContent).toBe('● Closed');
    expect(screen.getByTestId('till-since').textContent).toMatch(/^Closed \d{2}:\d{2} · Paul$/);
    expect(screen.getByTestId('till-expected-amount').textContent).toBe('$103.00');
    expect(screen.getByTestId('till-counted-amount').textContent).toBe('$102.00');
    expect(screen.getByTestId('till-result-amount').textContent).toBe('$1.00 short');
    expect(screen.getByTestId('till-last-closure').textContent).toMatch(/^Last closure #1 · Today \d{2}:\d{2} · \$1\.00 short$/);
    expect(screen.queryByTestId('till-term-float')).toBeNull();
    expect(screen.queryByTestId('reports-session-card')).toBeNull();
  });
}, 20_000);

test('the session card shows the open session, its expected cash and sales count, and leaves on close', async () => {
  const app = await setup();
  await openRegister();
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(1));
  await enterClosures();
  const card = within(screen.getByTestId('reports-closures')).getByTestId('reports-session-card');
  expect(card.textContent).toContain(`● Open · ${app.register.registerName}`);
  expect(card.textContent).toMatch(/since \d{2}:\d{2} · Paul · 1 sale/);
  expect(within(card).getByTestId('session-expected').textContent).toBe('$103.00');
  expect(within(card).getByTestId('x-report-print').textContent).toBe('Print X-report');
  await closeRegister('103.00');
  await waitFor(() => {
    expect(screen.queryByTestId('reports-session-card')).toBeNull();
    expect(screen.queryByTestId('x-report-print')).toBeNull();
  });
}, 20_000);

test('Today starts empty and observes an Espresso cash sale', async () => {
  const app = await setup();
  // v2 draws an empty day whole: twelve 120-minute columns from 00:00.
  expect(screen.getAllByTestId(/^sales-hour-\d\d$/)).toHaveLength(12);
  const today = within(screen.getByTestId('reports-hero'));
  expect(today.getByText('No sales yet today.')).not.toBeNull();
  expect(text('card-payments-empty')).toBe('No payments in this period');
  // Closures is its own room now: the Sales page has no closures section.
  expect(screen.queryByTestId('reports-closures')).toBeNull();
  expect(screen.queryByTestId('x-report-print')).toBeNull();
  expect(screen.queryByTestId('closures-csv')).toBeNull();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  expect(text('hero-orders')).toBe('1');
  expect(text('hero-orders-delta')).toBe('—');
  expect(text('hero-average')).toBe('$3.00');
  expect(text('hero-average-delta')).toBe('—');
  expect(text('hero-items')).toBe('1');
  expect(text('hero-delta')).toBe('—');
  // The chart sits in the hero, and the Orders, Payments and Where sold cards right after it (v2 PeriodSection).
  expect(today.getByTestId('sales-room-hours')).not.toBeNull();
  expect(screen.getByTestId('reports-hero').nextElementSibling).toBe(screen.getByTestId('reports-period-section'));
  expect(text('card-orders-figure')).toBe('1');
  expect(text('card-where-sold-donut-row-store-value')).toBe('$3.00');
  expect(text('card-payments-donut-row-cash-value')).toBe('$3.00');
  expect(within(screen.getByTestId('card-payments-donut-row-cash')).getByText('1 order')).not.toBeNull();
  expect(screen.queryByTestId('card-payments-empty')).toBeNull();
  // The donut centres read the screen's whole-unit money: no decimals.
  expect(text('card-payments-donut-figure')).toBe('$3');
  expect(text('card-where-sold-donut-figure')).toBe('$3');
  expect(screen.queryByText(/^Split tenders/)).toBeNull();
  expect(today.queryByText('No sales yet today.')).toBeNull();
  expect(text('card-taxes-figure')).toBe('$0.00');
  expect(screen.queryByTestId('reports-back')).toBeNull();
}, 20_000);

test('the Top products card lists the product the sale rang up', async () => {
  await setup();
  expect(text('card-products-empty')).toBe('No sales in this period');
  expect(text('card-products-figure')).toBe('0');
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  expect(text('card-products-figure')).toBe('1');
  const product = within(screen.getByTestId('card-products-row-0'));
  expect(product.getByText('Espresso')).not.toBeNull();
  expect(product.getByText('$3.00')).not.toBeNull();
  expect(product.getByText('100.0% · 1 sold')).not.toBeNull();
  expect(screen.queryByTestId('card-products-row-1')).toBeNull();
});

// A refused order is not a sale (sales-room.ts): the Products card leaves its product and amount out, as the hero does.
test('the Top products card leaves out a sale the store refused', async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('card-products-figure')).toBe('1'));
  const [{ id }] = await app.orders.find().exec();
  await waitFor(async () => expect((await app.orders.findOne(id).exec())?.syncStatus).toBe('applied'));
  await act(async () => { await (await app.orders.findOne(id).exec())!.incrementalPatch({ syncStatus: 'rejected' }); });
  await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
  expect(text('card-products-figure')).toBe('0');
  expect(text('card-products-empty')).toBe('No sales in this period');
}, 20_000);

// The drawer still holds the cash a refused order took: the hero says how much (fixture: one $3.00 Espresso, paid cash).
test('the hero names the cash the orders the store refused took', async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('card-products-figure')).toBe('1'));
  const [{ id }] = await app.orders.find().exec();
  await waitFor(async () => expect((await app.orders.findOne(id).exec())?.syncStatus).toBe('applied'));
  await act(async () => { await (await app.orders.findOne(id).exec())!.incrementalPatch({ syncStatus: 'rejected' }); });
  await waitFor(() => expect(text('hero-not-accepted')).toBe('Not accepted by the store: 1 · $3.00 cash taken'));
}, 20_000);

test('a refused sale that a later sale replaced is not "Not accepted"', async () => {
  const app = await setup();
  await payCash();
  const [first] = await app.orders.find().exec();
  await payCash();
  const second = (await app.orders.find().exec()).find(order => order.id !== first.id)!;
  await waitFor(async () => expect((await app.orders.findOne(first.id).exec())?.syncStatus).toBe('applied'));
  await act(async () => { await first.incrementalPatch({ syncStatus: 'rejected' }); });
  await screen.findByTestId('hero-not-accepted');
  await act(async () => { await second.incrementalPatch({ saleId: first.id }); });
  await waitFor(() => expect(screen.queryByTestId('hero-not-accepted')).toBeNull());
}, 20_000);

test('a refused sale replaced by another cashier\'s sale is not "Not accepted" under the first cashier\'s chip', async () => {
  const me = loadSession()!;
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 5, uuid: 'ann', displayName: 'Ann' } } }] });
  const app = await setup();
  await payCash();
  const [first] = await app.orders.find().exec();
  await payCash();
  const second = (await app.orders.find().exec()).find(order => order.id !== first.id)!;
  await waitFor(async () => expect((await app.orders.findOne(first.id).exec())?.syncStatus).toBe('applied'));
  await act(async () => {
    await first.incrementalPatch({ syncStatus: 'rejected' });
    await second.incrementalPatch({ saleId: first.id, cashierRef: '5' });
  });
  await choose('cashier', '2');
  await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
  expect(screen.queryByTestId('hero-not-accepted')).toBeNull();
}, 20_000);

test('unticking the replacement does not make its refused sale "Not accepted"', async () => {
  const app = await setup();
  await payCash();
  const [first] = await app.orders.find().exec();
  await payCash();
  const second = (await app.orders.find().exec()).find(order => order.id !== first.id)!;
  await waitFor(async () => expect((await app.orders.findOne(first.id).exec())?.syncStatus).toBe('applied'));
  await act(async () => {
    await first.incrementalPatch({ syncStatus: 'rejected' });
    await second.incrementalPatch({ saleId: first.id });
  });
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  fireEvent.click(await screen.findByTestId(`orders-panel-tick-${second.id}`));
  await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
  expect(screen.queryByTestId('hero-not-accepted')).toBeNull();
}, 20_000);

test('a refused sale replaced after the shown period is not "Not accepted" in that period', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await salesAt(app, [new Date(2026, 9, 5, 10), new Date(2026, 9, 6, 9)]);
    const [first, second] = await app.orders.find({ sort: [{ createdAt: 'asc' }] }).exec();
    await waitFor(async () => expect((await app.orders.findOne(first.id).exec())?.syncStatus).toBe('applied'));
    await act(async () => { await first.incrementalPatch({ syncStatus: 'rejected' }); });
    await choosePeriod('yesterday');
    await screen.findByTestId('hero-not-accepted');
    await act(async () => { await second.incrementalPatch({ saleId: first.id }); });
    await waitFor(() => expect(screen.queryByTestId('hero-not-accepted')).toBeNull());
  } finally { vi.useRealTimers(); }
}, 20_000);

test("the Categories card names the synced product's category for a sale in the period", async () => {
  // The fixture's Espresso (id 80) is in Coffee (id 25); the screen must hand the synced products to the card.
  await setup({ synced: products });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const coffee = within(await screen.findByTestId('card-categories-donut-row-25'));
  expect(coffee.getByText('Coffee')).not.toBeNull();
  expect(screen.queryByTestId('card-categories-donut-row-unknown')).toBeNull();
  expect(screen.queryByTestId('card-categories-unknown')).toBeNull();
});

test('the Cashiers card names the signed-in cashier who made the sale', async () => {
  await setup();
  expect(text('card-cashiers-empty')).toBe('No sales in this period');
  expect(text('card-cashiers-figure')).toBe('0');
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  expect(text('card-cashiers-figure')).toBe('1');
  const cashier = within(screen.getByTestId('card-cashiers-donut-row-2'));
  expect(cashier.getByText('Paul')).not.toBeNull();
  expect(cashier.getByText('1 order')).not.toBeNull();
  expect(cashier.queryByText('#2')).toBeNull();
  expect(text('card-cashiers-donut-row-2-value')).toBe('$3.00');
}, 20_000);

test('Today removes a sale when its createdAt moves to yesterday', async () => {
  const app = await setup();
  await payCash();
  const today = within(screen.getByTestId('reports-hero'));
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const [order] = await app.orders.find().exec();
  const createdAt = new Date(Date.parse(dayRange(new Date()).startIso) - 60_000).toISOString();
  await act(async () => { await order.incrementalPatch({ createdAt }); });
  await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
  expect(today.getByText('No sales yet today.')).not.toBeNull();
  expect(text('card-payments-empty')).toBe('No payments in this period');
}, 20_000);

test('the hero chart switches between By hour and Running total', async () => {
  await setup();
  // v2 shows the toggle on an empty day too.
  expect(screen.getByTestId('hero-chart-toggle')).not.toBeNull();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const hero = within(screen.getByTestId('reports-hero'));
  const toggle = within(hero.getByTestId('hero-chart-toggle'));
  expect(toggle.getByTestId('hero-chart-toggle-segment-hour').getAttribute('aria-checked')).toBe('true');
  expect(toggle.getByTestId('hero-chart-toggle-segment-hour').textContent).toBe('By hour');
  expect(toggle.getByTestId('hero-chart-toggle-segment-run').getAttribute('aria-checked')).toBe('false');
  expect(hero.getByTestId('hero-chart-peak').textContent).toBe('$3.00 · 1 order');
  expect(hero.queryByTestId('hero-chart-total')).toBeNull();
  fireEvent.click(toggle.getByText('Running total'));
  await waitFor(() => expect(hero.getByTestId('hero-chart-total').textContent).toBe('$3.00 now'));
  expect(hero.queryByTestId('hero-chart-peak')).toBeNull();
  expect(toggle.getByTestId('hero-chart-toggle-segment-run').getAttribute('aria-checked')).toBe('true');
  // v2 segmented-control/index.tsx:123: the open segment is the --selected tint; a closed one is not.
  expect(classesOf('hero-chart-toggle-segment-run')).toContain('bg-selected');
  expect(classesOf('hero-chart-toggle-segment-hour')).not.toContain('bg-selected');
  // :123 keeps the open fill on hover; a closed segment takes the accent wash. :132 is the one selected ink.
  expect(classesOf('hero-chart-toggle-segment-run')).toContain('web:hover:bg-selected');
  expect(classesOf('hero-chart-toggle-segment-run')).not.toContain('web:hover:bg-accent');
  expect(classesOf('hero-chart-toggle-segment-hour')).toContain('web:hover:bg-accent');
  expect(classesOf('hero-chart-toggle-segment-run-label')).toContain('text-selected-foreground');
  expect(classesOf('hero-chart-toggle-segment-hour-label')).toContain('text-muted-foreground');
}, 20_000);

test('the hero compares with yesterday up to the same time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await payCash();
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    const [order] = await app.orders.find().exec();
    await act(async () => { await order.incrementalPatch({ createdAt: new Date(2026, 9, 5, 10, 0).toISOString() }); });
    await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
    expect(text('hero-delta')).toBe('−100.0% vs yesterday');
    expect(text('hero-orders')).toBe('0');
    expect(text('hero-orders-delta')).toBe('−1');
    expect(text('hero-average')).toBe('$0.00');
    expect(text('hero-average-delta')).toBe('−$3.00');
    expect(text('hero-items')).toBe('0');
    expect(text('hero-items-delta')).toBe('−1');
    // One hour of sales is two 30-minute steps (v2 getNiceMinuteInterval).
    expect(screen.getByTestId('sales-hour-1000').getAttribute('aria-label')).toBe('10:00 — today $0.00, 0 orders; yesterday $3.00');
    expect(screen.queryByTestId('hero-chart-peak')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
}, 20_000);

test("yesterday's sales after this time are not compared", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await payCash();
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    const [order] = await app.orders.find().exec();
    await act(async () => { await order.incrementalPatch({ createdAt: new Date(2026, 9, 5, 16, 0).toISOString() }); });
    await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
    expect(text('hero-delta')).toBe('—');
    expect(screen.getByTestId('hero-delta').getAttribute('aria-label')).toBe('No comparison');
    expect(text('hero-orders-delta')).toBe('—');
    expect(text('hero-items-delta')).toBe('—');
  } finally {
    vi.useRealTimers();
  }
}, 20_000);

test('a split tender counts once per method', async () => {
  await setup({ multiplePayments: true });
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(200);
  await takeLeg(400, 'pos_card');
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await screen.findByText(EMPTY_CART_TEXT);
  await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
  expect(text('hero-orders')).toBe('1');
  expect(text('hero-items')).toBe('2');
  const payments = within(screen.getByTestId('card-payments'));
  expect(text('card-payments-donut-row-cash-value')).toBe('$2.00');
  expect(within(screen.getByTestId('card-payments-donut-row-cash')).getByText('1 order')).not.toBeNull();
  expect(text('card-payments-donut-row-external-value')).toBe('$4.00');
  expect(within(screen.getByTestId('card-payments-donut-row-external')).getByText('Card terminal')).not.toBeNull();
  expect(within(screen.getByTestId('card-payments-donut-row-external')).getByText('1 order')).not.toBeNull();
  expect(payments.getByText('Split tenders: 1')).not.toBeNull();
}, 20_000);

test('taxes by rate', async () => {
  await setup({ storeSettings: { ...noTaxSettings, taxRatesPpm: { default: 100000 } } });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.30'));
  expect(text('card-taxes-figure')).toBe('$0.30');
  const row = within(screen.getByTestId('card-taxes-rate-100000'));
  expect(row.getByText('Tax 10%')).not.toBeNull();
  expect(row.getByText('$0.30')).not.toBeNull();
  expect(row.getByText('on $3.00')).not.toBeNull();
  expect(text('card-taxes-net')).toBe('$3.00');
  expect(text('card-taxes-gross')).toBe('$3.30');
  expect(screen.getByTestId('reports-period-section').contains(screen.getByTestId('card-taxes'))).toBe(true);
  expect(screen.queryByTestId('sales-room-taxes')).toBeNull();
}, 20_000);

test('Closures lists real counted closures newest first, each stamped with the register name', async () => {
  const app = await setup();
  await openRegister();
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(1));
  await closeRegister('103.00');
  await enterClosures();
  const room = within(screen.getByTestId('reports-closures'));
  await waitFor(() => expect(room.getAllByTestId(/^closure-title-/)).toHaveLength(1));
  const first = app.register.lastClosure!;
  const name = app.register.registerName;
  expect(name).toMatch(/^Register /);
  expect(first.breakdowns.register_name).toBe(name);
  expect(room.getByTestId(`closure-title-${first.id}`).textContent).toBe(`Closure 1 · ${name}`);
  expect(room.getByTestId(`closure-expected-${first.id}`).textContent).toBe('$103.00');
  expect(room.getByTestId(`closure-counted-${first.id}`).textContent).toBe('$103.00');
  expect(room.getByTestId(`closure-difference-${first.id}`).textContent).toBe('$0.00');
  expect(room.getByTestId(`closure-result-${first.id}`).textContent).toBe('Exact');
  await openRegister(false);
  await closeRegister('100.00');
  await waitFor(() => expect(room.getAllByTestId(/^closure-title-/).map(row => row.textContent)).toEqual([`Closure 2 · ${name}`, `Closure 1 · ${name}`]));
}, 20_000);

test('Print closure in the panel prints the mounted Copy document without changing the closure', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  expect(screen.queryByTestId('x-report-print')).toBeNull();
  const closure = app.register.lastClosure!;
  const collection = app.orders.database.collections.closures;
  const before = (await collection.findOne(closure.id).exec())!.toJSON();
  await enterClosures();
  const printedDocuments: { text: string | null; dataPrint: string | null | undefined; todayHidden: boolean }[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const document = screen.queryByTestId('closure-print-document');
    printedDocuments.push({ text: document?.textContent ?? null, dataPrint: document?.getAttribute('data-print'),
      todayHidden: screen.getByTestId('reports-closures').closest('[data-print="hide"]') !== null });
  });
  fireEvent.click(await screen.findByTestId(`closure-open-${closure.id}`));
  await screen.findByTestId('closure-panel');
  fireEvent.click(screen.getByTestId('closure-reprint'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printedDocuments[0].dataPrint).toBe('closure');
  expect(printedDocuments[0].todayHidden).toBe(true);
  expect(printedDocuments[0].text).toContain('Closure #1');
  expect(printedDocuments[0].text).toContain('Copy');
  expect(printedDocuments[0].text).toContain('Counted: $100.00');
  expect(screen.getByTestId('closure-print-document').textContent).toContain('Copy');
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  expect(printedDocuments[1].dataPrint).toBe('closure');
  expect(printedDocuments[1].todayHidden).toBe(true);
  expect(printedDocuments[1].text).toContain('Copy');
  expect((await collection.findOne(closure.id).exec())!.toJSON()).toEqual(before);
}, 20_000);

test('tapping a closure opens its panel, Print closure prints the Copy and Close returns', async () => {
  const app = await setup();
  await openRegister();
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(1));
  await closeRegister('103.00');
  const closure = app.register.lastClosure!;
  await enterClosures();
  fireEvent.click(await screen.findByTestId(`closure-open-${closure.id}`));
  await screen.findByTestId('closure-panel');
  expect(screen.getByTestId('closure-panel-title').textContent).toBe('Closure 1');
  expect(screen.getByTestId('closure-figure-expected').textContent).toBe('$103.00');
  expect(screen.getByTestId('closure-figure-counted').textContent).toBe('$103.00');
  expect(screen.getByTestId('closure-result-word').textContent).toBe('Variance · Exact');
  expect(screen.queryByTestId('closure-recount')).toBeNull();
  const printedDocuments: (string | null | undefined)[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printedDocuments.push(screen.queryByTestId('closure-print-document')?.textContent);
  });
  fireEvent.click(screen.getByTestId('closure-reprint'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printedDocuments[0]).toContain('Closure #1');
  expect(printedDocuments[0]).toContain('Copy');
  expect(screen.getByTestId('closure-panel')).not.toBeNull();
  fireEvent.click(screen.getByTestId('closure-panel-close'));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
}, 20_000);

test('Print X report prints the mounted open session with its expected cash', async () => {
  const app = await setup();
  await openRegister();
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-paid-out'));
  fireEvent.change(await screen.findByTestId('movement-amount'), { target: { value: '20.00' } });
  fireEvent.change(screen.getByTestId('movement-reason'), { target: { value: 'Milk' } });
  fireEvent.click(screen.getByTestId('movement-confirm'));
  await waitFor(() => expect(within(screen.getByTestId('register-panel-expected')).getByText('$80.00')).not.toBeNull());
  await waitFor(() => expect(screen.queryByTestId('movement-confirm')).toBeNull());
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  await payCash();
  await waitFor(() => expect(app.register.expected.cash).toBe(8300));
  const before = app.register.session;
  await enterClosures();
  const printedDocuments: { text: string | null; dataPrint: string | null; todayHidden: boolean; opened: boolean }[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const report = screen.getByTestId('closure-print-document');
    printedDocuments.push({ text: report.textContent, dataPrint: report.getAttribute('data-print'), opened: within(report).queryByText(/^Opened: .+ Paul$/) !== null,
      todayHidden: screen.getByTestId('reports-closures').closest('[data-print="hide"]') !== null });
  });
  const button = within(screen.getByTestId('reports-session-card')).getByTestId('x-report-print');
  expect(button.textContent).toBe('Print X-report');
  fireEvent.click(button);
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printedDocuments[0].opened).toBe(true);
  expect(printedDocuments[0].text).not.toContain('Closed:');
  expect(printedDocuments[0].dataPrint).toBe('closure');
  expect(printedDocuments[0].todayHidden).toBe(true);
  expect(printedDocuments[0].text).toContain('X report');
  expect(printedDocuments[0].text).toContain(`Register: ${app.register.registerName}`);
  expect(printedDocuments[0].text).toContain('Expected: $83.00');
  expect(printedDocuments[0].text).not.toContain('Closure #');
  expect(app.register.session).toEqual(before);
  expect(await app.orders.database.collections.closures.find().exec()).toHaveLength(0);
}, 20_000);

test("the till strip's Print X-report prints the mounted open session, as the session card's does", async () => {
  const app = await setup();
  await openRegister();
  await payCash();
  await waitFor(() => expect(app.register.expected.cash).toBe(10300));
  const before = app.register.session;
  const printedDocuments: { text: string | null; dataPrint: string | null; todayHidden: boolean; opened: boolean }[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const report = screen.getByTestId('closure-print-document');
    printedDocuments.push({ text: report.textContent, dataPrint: report.getAttribute('data-print'), opened: within(report).queryByText(/^Opened: .+ Paul$/) !== null,
      todayHidden: screen.getByTestId('reports-hero').closest('[data-print="hide"]') !== null });
  });
  expect(screen.queryByTestId('till-reprint')).toBeNull();
  const button = within(screen.getByTestId('till-actions')).getByTestId('till-xreport');
  expect(button.textContent).toBe('Print X-report');
  fireEvent.click(button);
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printedDocuments[0].opened).toBe(true);
  expect(printedDocuments[0].text).not.toContain('Closed:');
  expect(printedDocuments[0].dataPrint).toBe('closure');
  expect(printedDocuments[0].todayHidden).toBe(true);
  expect(printedDocuments[0].text).toContain('X report');
  expect(printedDocuments[0].text).toContain('Expected: $103.00');
  expect(printedDocuments[0].text).not.toContain('Closure #');
  expect(app.register.session).toEqual(before);
  expect(await app.orders.database.collections.closures.find().exec()).toHaveLength(0);
}, 20_000);

test("the till strip's last closure opens its panel, and its Print closure prints the Copy", async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const closure = app.register.lastClosure!;
  expect(screen.queryByTestId('till-xreport')).toBeNull();
  const printed: (string | null | undefined)[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(screen.queryByTestId('closure-print-document')?.textContent);
  });
  fireEvent.click(await screen.findByTestId('till-reprint'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printed[0]).toContain('Closure #1');
  expect(printed[0]).toContain('Copy');
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  fireEvent.click(screen.getByTestId('till-last-closure'));
  await screen.findByTestId('closure-panel');
  expect(screen.getByTestId('closure-panel-title').textContent).toBe(`Closure ${closure.number}`);
  fireEvent.click(screen.getByTestId('closure-panel-close'));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
}, 20_000);

test('Export CSV downloads the listed closures and revokes its object URL', async () => {
  await setup();
  await openRegister();
  await closeRegister('100.00');
  await enterClosures();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:closures-test');
    static revokeObjectURL = vi.fn();
  });
  const anchors: HTMLAnchorElement[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    anchors.push(this);
    expect(this.isConnected).toBe(true);
  });
  const button = await screen.findByTestId('closures-csv');
  expect(button.textContent).toBe('Export CSV');
  fireEvent.click(button);
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
  expect(blob).toBeInstanceOf(Blob);
  expect(blob.type).toBe('text/csv;charset=utf-8');
  expect(await blob.text()).toContain('"Business day","Closure"');
  expect(click).toHaveBeenCalledTimes(1);
  expect(anchors[0].download).toBe(`closures-${dayBefore(0)}-${dayBefore(0)}.csv`);
  expect(anchors[0].href).toBe('blob:closures-test');
  expect(anchors[0].isConnected).toBe(false);
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:closures-test');
}, 20_000);

test('the till strip chevron opens the Closures room under its own bar, and the arrow returns to Sales', async () => {
  const app = await setup();
  expect(screen.queryByTestId('reports-closures')).toBeNull();
  expect(screen.getByRole('button', { name: 'Closures' })).toBe(screen.getByTestId('till-closures'));
  await enterClosures();
  expect(screen.queryByTestId('reports-hero')).toBeNull();
  expect(screen.queryByTestId('reports-till')).toBeNull();
  expect(app.register.registerName).toBeTruthy();
  expect(text('closures-title')).toBe(`${stores[0].name} · ${app.register.registerName}`);
  const row = within(screen.getByTestId('closures-scope-row'));
  expect(row.getByTestId('reports-period').textContent).toContain('Today · ');
  expect(within(row.getByTestId('closures-cashier')).getByTestId('hero-chip-cashier').textContent).toContain('All cashiers');
  expect(row.getByTestId('closures-csv').textContent).toBe('Export CSV');
  expect(within(screen.getByTestId('reports-closures')).getByTestId('closures-empty').textContent).toBe('No closures in this period');
  fireEvent.click(screen.getByRole('button', { name: 'Sales' }));
  await screen.findByTestId('reports-hero');
  expect(screen.queryByTestId('closures-scope-row')).toBeNull();
  expect(screen.queryByTestId('reports-back-sales')).toBeNull();
}, 20_000);

/** The testIDs, in document order, each inside the bar row. */
function inBarInOrder(bar: HTMLElement, ids: string[]) {
  const elements = ids.map(id => screen.getByTestId(id));
  for (const element of elements) expect(bar.contains(element)).toBe(true);
  for (let i = 1; i < elements.length; i++) {
    expect(elements[i - 1].compareDocumentPosition(elements[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

test("beside the rail Sales opens with v2's bar: the scope title at the start, then the bell and the avatar", async () => {
  const app = await setup({ rail: true });
  const bar = await screen.findByTestId('reports-bar');
  expect(text('reports-title')).toBe(`${stores[0].name} · ${app.register.registerName}`);
  expect(screen.getByTestId('reports-bar-title-slot').contains(screen.getByTestId('reports-title'))).toBe(true);
  inBarInOrder(bar, ['reports-title', 'reports-bar-bell', 'reports-bar-avatar']);
  // The rail is the navigation: no title row and no Back.
  expect(screen.queryByTestId('reports-back')).toBeNull();
  expect(within(bar).queryByText('Reports')).toBeNull();
  // The rooms below keep their place: the till strip and the scope row are not in the bar.
  expect(bar.contains(screen.getByTestId('reports-scope-strip'))).toBe(false);
}, 20_000);

test('beside the rail Closures carries the arrow back, its title, the bell and the avatar in one row', async () => {
  await setup({ rail: true });
  await enterClosures();
  const bar = screen.getByTestId('reports-bar');
  inBarInOrder(bar, ['closures-bar', 'reports-back-sales', 'closures-title', 'reports-bar-bell', 'reports-bar-avatar']);
  expect(screen.queryByTestId('reports-title')).toBeNull();
  expect(bar.contains(screen.getByTestId('closures-scope-row'))).toBe(false);
  fireEvent.click(screen.getByTestId('reports-back-sales'));
  expect(await screen.findByTestId('reports-title')).not.toBeNull();
}, 20_000);

// react-native-web drops a ScrollView's contentContainerClassName from the DOM, so read it off the component that took the testID.
function contentClassesOf(testID: string): string[] {
  type Fiber = { memoizedProps?: { testID?: string; contentContainerClassName?: unknown }; return?: Fiber };
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  let fiber = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as Fiber | undefined;
  for (; fiber; fiber = fiber.return) {
    const { contentContainerClassName: classes, testID: id } = fiber.memoizedProps ?? {};
    if (id === testID && typeof classes === 'string') return classes.split(/\s+/);
  }
  return [];
}

// v2 leaves one page gutter between the bar and the first card (page-bar `ground.pt`, no bottom padding; the room's
// `ground.p`), and at the sides: 12 px in a window, 16 on a phone (ground.ts:46-72). The bar's row ends in pb-2 in both
// layouts, so each room starts at pt-2, never the p-4 that made 24.
test.each([true, false])('under the bar each room starts one gutter down and one gutter in, rail %s', async rail => {
  if (!rail) vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  const px = rail ? 'px-3' : 'px-4';
  await setup({ rail });
  expect(classesOf(rail ? 'reports-bar' : 'reports-bar-slot-row')).toContain(px);
  const room = (testID: string) => {
    const classes = contentClassesOf(testID);
    expect(classes).toEqual(expect.arrayContaining(['pt-2', px, 'pb-4', 'gap-4']));
    expect(classes).not.toContain(rail ? 'px-4' : 'px-3');
    expect(classes).not.toContain('p-4');
  };
  room('reports-sales-room');
  await enterClosures();
  room('reports-closures-room');
}, 20_000);

test('with no rail the bar keeps the menu and the Reports title, with the scope title on a row of its own', async () => {
  const app = await setup();
  const bar = await screen.findByTestId('reports-bar');
  expect(within(bar).getByText('Reports')).not.toBeNull();
  expect(bar.contains(screen.getByTestId('reports-menu'))).toBe(true);
  expect(screen.queryByTestId('reports-back')).toBeNull();
  expect(bar.contains(screen.getByTestId('reports-bar-bell'))).toBe(true);
  expect(text('reports-title')).toBe(`${stores[0].name} · ${app.register.registerName}`);
}, 20_000);

test('the Closures date menu scopes the list: Today shows only today, a wider period the earlier day too', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const today = app.register.lastClosure!;
  const earlier = dayBefore(3);
  const at = new Date(`${earlier}T12:00:00`).toISOString();
  await copyClosure(app, 'earlier', { number: 0, business_day: earlier, opened_at: at, closed_at: at });
  await enterClosures();
  await waitFor(() => expect(screen.getAllByTestId(/^closure-title-/)).toHaveLength(1));
  expect(screen.getByTestId(`closure-row-${today.id}`)).not.toBeNull();
  // Three days back always falls in this or last week or month; prefer a period that runs to today.
  const wider = (['thisWeek', 'thisMonth', 'lastWeek', 'lastMonth'] as const).find(preset => {
    const range = presetRange(preset, new Date(), 'device');
    return range.from <= earlier && earlier <= range.to;
  })!;
  fireEvent.click(screen.getByTestId('reports-period'));
  fireEvent.click(await screen.findByTestId(`reports-period-${wider}`));
  await waitFor(() => expect(screen.getByTestId('closure-row-earlier')).not.toBeNull());
  expect(screen.queryByTestId(`closure-row-${today.id}`) !== null).toBe(presetRange(wider, new Date(), 'device').to >= dayBefore(0));
  // The Sales page keeps its own date: still Today.
  fireEvent.click(screen.getByTestId('reports-back-sales'));
  expect((await screen.findByTestId('reports-period')).textContent).toContain('Today · ');
}, 20_000);

test('the Closures date menu scopes the list to a custom one-day range', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const today = app.register.lastClosure!;
  const earlier = dayBefore(3);
  const at = new Date(`${earlier}T12:00:00`).toISOString();
  await copyClosure(app, 'earlier', { number: 0, business_day: earlier, opened_at: at, closed_at: at });
  await enterClosures();
  fireEvent.click(screen.getByTestId('reports-period'));
  if (!screen.queryByTestId(`reports-period-calendar-day-${earlier}`)) {
    fireEvent.click(screen.getByTestId('reports-period-calendar-prev'));
  }
  fireEvent.click(screen.getByTestId(`reports-period-calendar-day-${earlier}`));
  fireEvent.click(screen.getByTestId(`reports-period-calendar-day-${earlier}`));
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  await waitFor(() => expect(screen.getByTestId('closure-row-earlier')).not.toBeNull());
  expect(screen.queryByTestId(`closure-row-${today.id}`)).toBeNull();
  expect(text('reports-period')).not.toContain('·');
}, 20_000);

test('the Closures cashier chip narrows the list to one closer; All cashiers lists both', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const paul = app.register.lastClosure!;
  expect(paul.closed_by).toBe('2');
  await copyClosure(app, 'ann', { number: 2, closed_by: '5' });
  await enterClosures();
  await waitFor(() => expect(screen.getAllByTestId(/^closure-title-/)).toHaveLength(2));
  await choose('cashier', '2');
  await waitFor(() => expect(screen.getAllByTestId(/^closure-title-/)).toHaveLength(1));
  expect(screen.getByTestId(`closure-row-${paul.id}`)).not.toBeNull();
  expect(text('hero-chip-cashier')).toContain('Paul');
  await choose('cashier', 'all');
  await waitFor(() => expect(screen.getAllByTestId(/^closure-title-/)).toHaveLength(2));
}, 20_000);

test('a closure by a roster cashier names them, and an unknown closer reads Cashier #id, in the list, panel and print', async () => {
  // v2 hooks/use-cashier-label.ts:57-62: a staff id reads the logged-in user's display_name, else "Cashier #{id}".
  const me = loadSession()!;
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 5, uuid: 'ann', displayName: 'Ann' } } }] });
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const paul = app.register.lastClosure!;
  // Closures written elsewhere carry no stamped names, so the screen resolves the ids itself.
  const labels = { ...(paul.breakdowns.labels as Record<string, unknown>), opened_by_name: '', closed_by_name: '' };
  const breakdowns = { ...paul.breakdowns, opened_by_name: '', closed_by_name: '', labels };
  const later = new Date(Date.parse(paul.closed_at) + 1000).toISOString();
  await copyClosure(app, 'ghost', { number: 2, closed_by: '7', breakdowns });
  await copyClosure(app, 'ann', { number: 3, closed_by: '5', breakdowns, closed_at: later });
  await waitFor(() => expect(app.register.lastClosure?.id).toBe('ann'));
  // Closed, the strip's line under the register name reads "Closed {time} · {closer}".
  expect(text('till-since')).toMatch(/^Closed .* · Ann$/);
  await openRegister(false);
  const live = await app.orders.database.collections.register_sessions.findOne(app.register.session!.id).exec();
  await act(async () => { await live!.incrementalPatch({ opened_by: '5' }); });
  await waitFor(() => expect(text('till-since')).toContain('· Ann'));
  await enterClosures();
  await waitFor(() => expect(screen.getAllByTestId(/^closure-title-/)).toHaveLength(3));
  expect(text(`closure-subline-${paul.id}`)).toContain('· Paul');
  expect(text('closure-subline-ann')).toContain('· Ann');
  expect(text('closure-subline-ghost')).toContain('· Cashier #7');
  expect(text('reports-session-card')).toContain('· Ann ·');
  fireEvent.click(screen.getByTestId('closure-open-ann'));
  await screen.findByTestId('closure-panel');
  expect(text('closure-panel-closer')).toBe('Ann');
  const printed: (string | null | undefined)[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(screen.queryByTestId('closure-print-document')?.textContent);
  });
  fireEvent.click(screen.getByTestId('closure-reprint'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printed[0]).toContain('Ann');
  fireEvent.click(screen.getByTestId('closure-panel-close'));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  fireEvent.click(screen.getByTestId('closure-open-ghost'));
  await screen.findByTestId('closure-panel');
  expect(text('closure-panel-closer')).toBe('Cashier #7');
}, 30_000);

test('the Closures CSV names each closer as the closures list does: a roster cashier, and Cashier #id for an unknown one', async () => {
  const me = loadSession()!;
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 5, uuid: 'ann', displayName: 'Ann' } } }] });
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  // Closures written with no stamped closer name: the CSV resolves the id as the list does.
  const breakdowns = { ...app.register.lastClosure!.breakdowns, closed_by_name: '' };
  await copyClosure(app, 'ann', { number: 2, closed_by: '5', breakdowns });
  await copyClosure(app, 'ghost', { number: 3, closed_by: '7', breakdowns });
  await enterClosures();
  await waitFor(() => expect(screen.getAllByTestId(/^closure-title-/)).toHaveLength(3));
  const [header, ...data] = (await exportClosures()).csv.split('\r\n').map(line => line.split(',').map(cell => cell.slice(1, -1)));
  const closerOf = (number: number) => data.find(row => row[header.indexOf('Closure')] === String(number))![header.indexOf('Closer')];
  for (const [id, number, name] of [['ann', 2, 'Ann'], ['ghost', 3, 'Cashier #7']] as const) {
    expect(closerOf(number)).toBe(name);
    expect(text(`closure-subline-${id}`).split(' · ').at(-1)).toBe(closerOf(number));
  }
}, 30_000);

test('the register stamps a roster cashier and Cashier #id into the closure as the Reports Cashiers card labels them', async () => {
  // One resolver serves useRegisterSession's labels and Reports, so a closure and the Cashiers card agree on an id.
  const me = loadSession()!;
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 5, uuid: 'ann', displayName: 'Ann' } } }] });
  const app = await setup();
  await openRegister();
  await payCash();
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(2));
  const [first, second] = await app.orders.find().exec();
  await act(async () => { await first.incrementalPatch({ cashierRef: '5' }); await second.incrementalPatch({ cashierRef: '7' }); });
  expect(within(await screen.findByTestId('card-cashiers-donut-row-5')).getByText('Ann')).not.toBeNull();
  expect(within(screen.getByTestId('card-cashiers-donut-row-7')).getByText('Cashier #7')).not.toBeNull();
  await closeRegister('106.00');
  const stamped = app.register.lastClosure!.breakdowns.cashiers as { id: string; name: string }[];
  expect([...stamped].sort((a, b) => a.id.localeCompare(b.id))).toEqual([{ id: '5', name: 'Ann' }, { id: '7', name: 'Cashier #7' }]);
}, 30_000);

test("the open session follows the Closures cashier chip: it counts only for its opener", async () => {
  // Ann is a second cashier on this till, so the chip offers her.
  const me = loadSession()!;
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 5, uuid: 'ann', displayName: 'Ann' } } }] });
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  await copyClosure(app, 'ann', { number: 2, closed_by: '5' });
  await openRegister(false);
  expect(app.register.session?.opened_by).toBe('2');
  await enterClosures();
  await waitFor(() => expect(text('closure-stat-sessions')).toBe('3'));
  expect(screen.getByTestId('reports-session-card')).not.toBeNull();
  await choose('cashier', '5');
  await waitFor(() => expect(text('closure-stat-sessions')).toBe('1'));
  expect(screen.queryByTestId('reports-session-card')).toBeNull();
  expect(text('closures-count')).toBe('1 session');
  expect(screen.getByTestId('closure-row-ann')).not.toBeNull();
  await choose('cashier', '2');
  await waitFor(() => expect(text('closure-stat-sessions')).toBe('2'));
  expect(screen.getByTestId('reports-session-card')).not.toBeNull();
  expect(text('closures-count')).toBe('2 sessions');
}, 20_000);

test('the open session follows the Closures date: a period that ends before today leaves it out', async () => {
  await setup();
  await openRegister();
  await enterClosures();
  await waitFor(() => expect(text('closure-stat-sessions')).toBe('1'));
  expect(screen.getByTestId('reports-session-card')).not.toBeNull();
  fireEvent.click(screen.getByTestId('reports-period'));
  fireEvent.click(await screen.findByTestId('reports-period-lastWeek'));
  await waitFor(() => expect(text('closure-stat-sessions')).toBe('0'));
  expect(screen.queryByTestId('reports-session-card')).toBeNull();
  expect(text('closures-count')).toBe('0 sessions');
}, 20_000);

test("the Sales strip's last closure opens its panel when it falls outside the Closures room's Today", async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const closure = app.register.lastClosure!;
  const earlier = dayBefore(3);
  const at = new Date(`${earlier}T12:00:00`).toISOString();
  const doc = (await app.orders.database.collections.closures.findOne(closure.id).exec())!;
  await doc.incrementalPatch({ business_day: earlier, opened_at: at, closed_at: at });
  await waitFor(() => expect(app.register.lastClosure?.business_day).toBe(earlier));
  expect(text('till-last-closure')).not.toContain('Today');
  fireEvent.click(screen.getByTestId('till-last-closure'));
  await screen.findByTestId('closure-panel');
  expect(text('closure-panel-title')).toBe(`Closure ${closure.number}`);
}, 20_000);

test('Closures Export CSV exports the rows in scope, and is disabled on the Open tab', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const earlier = dayBefore(3);
  const at = new Date(`${earlier}T12:00:00`).toISOString();
  await copyClosure(app, 'earlier', { number: 0, business_day: earlier, opened_at: at, closed_at: at });
  await enterClosures();
  const button = screen.getByTestId('closures-csv');
  expect(button.getAttribute('aria-disabled')).toBeNull();
  fireEvent.click(screen.getByTestId('closures-filter-open'));
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
  fireEvent.click(screen.getByTestId('closures-filter-all'));
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBeNull());
  const { filename, days } = await exportClosures();
  expect(filename).toBe(`closures-${dayBefore(0)}-${dayBefore(0)}.csv`);
  expect(days).toEqual([dayBefore(0)]);
}, 20_000);

test('the drawer offers Reports only when an onOpenReports handler is supplied', () => {
  const props = { connector: createWooCommerceConnector(), currency: stores[0].currency, products,
    storeName: stores[0].name, cashierName: 'Paul', status: 'ready' as const, onSignOut: () => {} };
  const onOpenReports = vi.fn();
  const { rerender } = render(<><CatalogueView {...props} onOpenReports={onOpenReports} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  fireEvent.click(screen.getByTestId('drawer-item-reports'));
  expect(onOpenReports).toHaveBeenCalledOnce();
  rerender(<><CatalogueView {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('pos-drawer-open-button'));
  expect(screen.queryByTestId('drawer-item-reports')).toBeNull();
}, 20_000);

test('the Payments tile opens a table of methods', async () => {
  const app = await setup({ multiplePayments: true });
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(200);
  await takeLeg(400, 'pos_card');
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await screen.findByText(EMPTY_CART_TEXT);
  await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
  fireEvent.click(screen.getByTestId('card-payments-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.getAllByTestId(/^sales-table-row-/).map(row => row.getAttribute('data-testid'))).toEqual([
    'sales-table-row-external', 'sales-table-row-cash',
  ]);
  expect(within(table.getByTestId('sales-table-row-external')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Card terminal', '1', '$4.00', '66.7%',
  ]);
  expect(within(table.getByTestId('sales-table-row-cash')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Cash', '1', '$2.00', '33.3%',
  ]);
  expect(within(table.getByTestId('sales-table-total')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Total', '1', '$6.00',
  ]);
  expect(table.getByTestId('sales-table-scope').textContent).toBe(`Today · ${app.register.registerName}`);
  expect(table.getByTestId('sales-table-status').textContent).toBe('1 order · $6.00');
  fireEvent.click(table.getByTestId('sales-table-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  expect(text('card-payments-donut-row-cash-value')).toBe('$2.00');
}, 20_000);

test('an open table follows live data', async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('card-payments-open'));
  expect(within(await screen.findByTestId('sales-table')).getByTestId('sales-table-row-cash')).not.toBeNull();
  const [order] = await app.orders.find().exec();
  const createdAt = new Date(Date.parse(dayRange(new Date()).startIso) - 60_000).toISOString();
  await act(async () => { await order.incrementalPatch({ createdAt }); });
  await waitFor(() => {
    const table = within(screen.getByTestId('sales-table'));
    expect(table.getByText('No payments in this period')).not.toBeNull();
    expect(table.getByTestId('sales-table-status').textContent).toBe('0 orders · $0.00');
  });
  expect(screen.getByTestId('sales-table')).not.toBeNull();
}, 20_000);

test('the Taxes card opens a table of rates', async () => {
  await setup({ storeSettings: { ...noTaxSettings, taxRatesPpm: { default: 100000 } } });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.30'));
  fireEvent.click(screen.getByTestId('card-taxes-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.getByText('Taxes collected')).not.toBeNull();
  expect(within(table.getByTestId('sales-table-row-100000')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Tax 10%', '$3.00', '$0.30', '$3.30',
  ]);
  expect(within(table.getByTestId('sales-table-total')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Total', '$3.00', '$0.30', '$3.30',
  ]);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
}, 20_000);

test('the Where sold card opens a table of channels', async () => {
  await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('card-where-sold-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.getByText('Channels')).not.toBeNull();
  expect(within(table.getByTestId('sales-table-row-store')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'In store', '1', '$3.00', '100.0%',
  ]);
  expect(within(table.getByTestId('sales-table-total')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Total', '1', '$3.00', '100.0%',
  ]);
  fireEvent.click(table.getByTestId('sales-table-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
}, 20_000);

/** Opens a card's table and reads its title, its rows' cells and its total. */
async function openCardTable(opener: string) {
  fireEvent.click(screen.getByTestId(opener));
  const table = within(await screen.findByTestId('sales-table'));
  const cells = (row: HTMLElement) => within(row).getAllByText(/./).map(cell => cell.textContent);
  return {
    hasText: (copy: string) => table.queryByText(copy) !== null,
    rows: table.getAllByTestId(/^sales-table-row-/).map(row => [row.getAttribute('data-testid'), ...cells(row)]),
    total: cells(table.getByTestId('sales-table-total')),
    close: async () => {
      fireEvent.click(table.getByTestId('sales-table-close'));
      await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
    },
  };
}

test('the Top products card opens a table of products', async () => {
  await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const table = await openCardTable('card-products-open');
  expect(table.hasText('Top products')).toBe(true);
  expect(table.rows).toEqual([['sales-table-row-80', 'Espresso', '1', '$3.00']]);
  expect(table.total).toEqual(['All products', '1', '$3.00']);
  await table.close();
}, 20_000);

// v2 panels/panel.tsx:207-226 and line-filters.ts: the Products panel's category chip. Espresso (80) stays in Coffee
// (25); Cold Brew (84) is moved to Tea (26) so the one sale spans two categories.
const twoCategories = products.map(product => product.id === 84 ? { ...product, categories: [{ id: 26, name: 'Tea', slug: 'tea' }] } : product);

async function sellTwoCategories() {
  await setup({ synced: twoCategories });
  fireEvent.click(within(screen.getByTestId('product-tile-80')).getByText('Espresso'));
  fireEvent.click(within(screen.getByTestId('product-tile-84')).getByText('Cold Brew'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await waitFor(() => expect(text('hero-total')).toBe('$7.00'));
}

async function chooseCategory(value: string, chip = 'detail-panel-category') {
  fireEvent.click(screen.getByTestId(chip));
  fireEvent.click(within(await screen.findByTestId(`${chip}-menu`)).getByTestId(`${chip}-${value}`));
  await waitFor(() => expect(screen.queryByTestId(`${chip}-menu`)).toBeNull());
}

const bothProducts = [['sales-table-row-84', 'Cold Brew', '1', '$4.00'], ['sales-table-row-80', 'Espresso', '1', '$3.00']];

test("the Top products panel draws v2's All categories chip above its table (detail-panel-filters)", async () => {
  await sellTwoCategories();
  const table = await openCardTable('card-products-open');
  const filters = screen.getByTestId('detail-panel-filters');
  expect(within(filters).getByTestId('detail-panel-category').textContent).toBe('All categories');
  expect(filters.compareDocumentPosition(screen.getByTestId('sales-table-body')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(table.rows).toEqual(bothProducts);
  await table.close();
}, 20_000);

test('choosing a category narrows Top products to it, and the total, status and scope follow', async () => {
  await sellTwoCategories();
  await openCardTable('card-products-open');
  const scope = text('sales-table-scope');
  await chooseCategory('25');
  expect(text('detail-panel-category')).toBe('Coffee');
  const table = within(screen.getByTestId('sales-table'));
  expect(table.getAllByTestId(/^sales-table-row-/).map(row => row.getAttribute('data-testid'))).toEqual(['sales-table-row-80']);
  expect(within(table.getByTestId('sales-table-total')).getAllByText(/./).map(cell => cell.textContent)).toEqual(['All products', '1', '$3.00']);
  expect(text('sales-table-status')).toBe('1 products · $3.00');
  expect(text('sales-table-scope')).toBe(`${scope} · Coffee`);
}, 20_000);

test("All categories or the chip's Clear shows every product again", async () => {
  await sellTwoCategories();
  await openCardTable('card-products-open');
  const status = text('sales-table-status');
  const rows = () => screen.getAllByTestId(/^sales-table-row-/).map(row => row.getAttribute('data-testid'));
  await chooseCategory('25');
  expect(rows()).toEqual(['sales-table-row-80']);
  fireEvent.click(screen.getByTestId('detail-panel-category-clear'));
  await waitFor(() => expect(rows()).toEqual(['sales-table-row-84', 'sales-table-row-80']));
  expect(text('sales-table-status')).toBe(status);
  expect(text('detail-panel-category')).toBe('All categories');
  await chooseCategory('26');
  expect(rows()).toEqual(['sales-table-row-84']);
  await chooseCategory('all');
  expect(rows()).toEqual(['sales-table-row-84', 'sales-table-row-80']);
  expect(screen.queryByTestId('detail-panel-category-clear')).toBeNull();
}, 20_000);

test('only the Top products panel draws the category chip', async () => {
  await sellTwoCategories();
  for (const opener of ['card-payments-open', 'card-taxes-open', 'card-where-sold-open', 'sales-room-orders-open', 'card-categories-open', 'card-cashiers-open']) {
    const table = await openCardTable(opener);
    expect(screen.queryByTestId('detail-panel-filters'), opener).toBeNull();
    expect(screen.queryByTestId('detail-panel-category'), opener).toBeNull();
    await table.close();
  }
}, 30_000);

const [coffee, tea, merch] = [{ id: 25, name: 'Coffee' }, { id: 26, name: 'Tea' }, { id: 27, name: 'Merch' }];
const [zenith, acme, yonder] = [{ id: 51, name: 'Zenith' }, { id: 52, name: 'Acme' }, { id: 53, name: 'Yonder' }];
// Only Mocha is both Coffee and Acme. Merch is on no Acme product and Yonder on no Coffee one.
const brandedProducts = [
  { id: 80, name: 'Espresso', categories: [coffee], brands: [zenith], minor: 300 },
  { id: 84, name: 'Cold Brew', categories: [tea], brands: [acme, zenith], minor: 900 },
  { id: 90, name: 'Mocha', categories: [coffee], brands: [acme], minor: 500 },
  { id: 91, name: 'Mug', categories: [merch], brands: [yonder], minor: 700 },
];

/** One paid sale whose order then holds a line of each branded product; returns a setter of which products it holds, with the app and the order on it. */
async function sellBranded(synced: any[] = brandedProducts) {
  const app = await setup({ synced });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const [order] = await app.orders.find().exec();
  const lines = synced.map(({ id, name, minor }) => ({ ...order.toMutableJSON().lines[0], id: `line-${id}`, productId: String(id), variantId: String(id), name, unitPriceMinor: minor, netMinor: minor }));
  const hold = async (ids: number[]) => {
    const held = lines.filter(line => ids.includes(Number(line.productId)));
    const totalMinor = held.reduce((sum, line) => sum + line.netMinor, 0);
    await act(async () => { await order.incrementalPatch({ lines: held, totalMinor }); });
    await waitFor(() => expect(text('hero-total')).toBe(`$${totalMinor / 100}.00`));
  };
  await hold([80, 84, 90, 91]);
  return Object.assign(hold, { app, order });
}
/** Exports the open table and returns the downloaded text's lines. */
async function exportedLines() {
  const createObjectURL = vi.fn((_: Blob) => 'blob:table-test');
  vi.stubGlobal('URL', class extends URL { static createObjectURL = createObjectURL; static revokeObjectURL = vi.fn(); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  fireEvent.click(screen.getByTestId('sales-table-export'));
  return (await createObjectURL.mock.calls[0][0].text()).split('\r\n');
}
const rowIds = () => screen.getAllByTestId(/^sales-table-row-/).map(row => row.getAttribute('data-testid')!.replace('sales-table-row-', ''));
/** The choices in a Top products chip's menu, which closes again on the choice already in force. */
async function chipChoices(chip: string, current: string) {
  fireEvent.click(screen.getByTestId(chip));
  const labels = within(await screen.findByTestId(`${chip}-menu`)).getAllByRole('menuitem').map(row => row.textContent!.replace('✓', ''));
  fireEvent.click(screen.getByTestId(`${chip}-${current}`));
  await waitFor(() => expect(screen.queryByTestId(`${chip}-menu`)).toBeNull());
  return labels;
}

test('choosing a brand narrows Top products to it, and the status and scope follow', async () => {
  await sellBranded();
  await openCardTable('card-products-open');
  const scope = text('sales-table-scope');
  expect(within(screen.getByTestId('detail-panel-filters')).getAllByTestId(/^detail-panel-(category|brand)$/).map(chip => chip.textContent))
    .toEqual(['All categories', 'All brands']);
  expect(screen.getByTestId('detail-panel-brand-icon')).not.toBeNull();
  expect(await chipChoices('detail-panel-brand', 'all')).toEqual(['All brands', 'Acme', 'Yonder', 'Zenith']);
  await chooseCategory('52', 'detail-panel-brand');
  expect(rowIds()).toEqual(['84', '90']);
  expect(text('sales-table-status')).toBe('2 products · $14.00');
  expect(text('sales-table-scope')).toBe(`${scope} · Acme`);
}, 20_000);

test('a category and a brand together keep the products that have both, and closing the table resets both', async () => {
  await sellBranded();
  const table = await openCardTable('card-products-open');
  const [scope, status] = [text('sales-table-scope'), text('sales-table-status')];
  await chooseCategory('25');
  expect(rowIds()).toEqual(['90', '80']);
  await chooseCategory('52', 'detail-panel-brand');
  expect(rowIds()).toEqual(['90']);
  expect(text('sales-table-status')).toBe('1 products · $5.00');
  expect(text('sales-table-scope')).toBe(`${scope} · Coffee · Acme`);
  expect(await chipChoices('detail-panel-category', '25')).toEqual(['All categories', 'Coffee', 'Merch', 'Tea']);
  expect(await chipChoices('detail-panel-brand', '52')).toEqual(['All brands', 'Acme', 'Yonder', 'Zenith']);
  await table.close();
  await openCardTable('card-products-open');
  expect(rowIds()).toEqual(['84', '91', '90', '80']);
  expect([text('detail-panel-category'), text('detail-panel-brand')]).toEqual(['All categories', 'All brands']);
  expect([text('sales-table-scope'), text('sales-table-status')]).toEqual([scope, status]);
}, 20_000);

test.each([
  ['a category and no brand', 'brands', 'category'],
  ['a brand and no category', 'categories', 'brand'],
])('products with %s get that chip alone', async (_, without, chip) => {
  await sellBranded(brandedProducts.map(product => ({ ...product, [without]: [] })));
  await openCardTable('card-products-open');
  expect(within(screen.getByTestId('detail-panel-filters')).getAllByTestId(/^detail-panel-(category|brand)$/).map(row => row.getAttribute('data-testid')))
    .toEqual([`detail-panel-${chip}`]);
}, 20_000);

test.each([
  ['brand', '53', 'Yonder', ['All brands', 'Acme', 'Zenith']],
  ['category', '27', 'Merch', ['All categories', 'Coffee', 'Tea']],
])('a chosen %s whose last sale goes no longer filters Top products, and filters again when the sale is back', async (name, value, label, left) => {
  const chip = `detail-panel-${name}`;
  const hold = await sellBranded();
  await openCardTable('card-products-open');
  const scope = text('sales-table-scope');
  await chooseCategory(value, chip);
  expect(rowIds()).toEqual(['91']);
  await hold([80, 84, 90]);
  await waitFor(() => expect(rowIds()).toEqual(['84', '90', '80']));
  expect(text('sales-table-scope')).toBe(scope);
  expect(text('sales-table-status')).toBe('1 order · $17.00');
  expect(text(chip)).toBe(left[0]);
  expect(screen.queryByTestId(`${chip}-clear`)).toBeNull();
  expect((await exportedLines()).map(line => line.split(',')[0])).toEqual(['"Product"', '"Cold Brew"', '"Mocha"', '"Espresso"', '"All products"']);
  const printed = await printTable();
  expect(printed.rows).toHaveLength(3);
  expect(printed.text).toContain(scope);
  expect(printed.text).not.toContain(`${scope} · `);
  await hold([80, 84, 90, 91]);
  await waitFor(() => expect(rowIds()).toEqual(['91']));
  expect(text('sales-table-scope')).toBe(`${scope} · ${label}`);
  expect(text(chip)).toBe(label);
  await hold([80, 84, 90]);
  await waitFor(() => expect(text(chip)).toBe(left[0]));
  expect(await chipChoices(chip, 'all')).toEqual(left);
}, 20_000);

test('when no product left has a brand, the brand chip goes and its choice no longer filters', async () => {
  const hold = await sellBranded(brandedProducts.map(product => product.id === 91 ? product : { ...product, brands: [] }));
  await openCardTable('card-products-open');
  const scope = text('sales-table-scope');
  await chooseCategory('53', 'detail-panel-brand');
  expect(rowIds()).toEqual(['91']);
  await hold([80, 84, 90]);
  await waitFor(() => expect(rowIds()).toEqual(['84', '90', '80']));
  expect(screen.queryByTestId('detail-panel-brand')).toBeNull();
  expect(text('sales-table-scope')).toBe(scope);
}, 20_000);

test("a product's second brand does not bring it into that brand's rows", async () => {
  await sellBranded();
  await openCardTable('card-products-open');
  await chooseCategory('51', 'detail-panel-brand');
  expect(rowIds()).toEqual(['80']);
}, 20_000);

test('the brand choices are by name, whatever order the products sold in', async () => {
  // Espresso sells most here, so the rows' brands run Zenith, Acme, Yonder.
  await sellBranded(brandedProducts.map(product => product.id === 80 ? { ...product, minor: 2000 } : product));
  await openCardTable('card-products-open');
  expect(rowIds()).toEqual(['80', '84', '91', '90']);
  expect(await chipChoices('detail-panel-brand', 'all')).toEqual(['All brands', 'Acme', 'Yonder', 'Zenith']);
}, 20_000);

test('the Brands table exports its rows and has the footer of the other tables', async () => {
  await sellBranded();
  await openCardTable('card-brands-open');
  const footer = screen.getByTestId('sales-table').querySelectorAll('[data-testid="sales-table-export"], [data-testid="detail-panel-print"], [data-testid="sales-table-close"]');
  expect(Array.from(footer).map(button => button.textContent)).toEqual(['Export CSV', 'Print report', 'Close']);
  expect(await exportedLines()).toEqual([
    '"Brand","Qty","Amount","Share"', '"Acme","2","$14.00","58.3%"', '"Yonder","1","$7.00","29.2%"', '"Zenith","1","$3.00","12.5%"',
    '"Total","4","$24.00",""',
  ]);
}, 20_000);

const allBrands = [['sales-table-row-52', 'Acme', '2', '$14.00', '58.3%'], ['sales-table-row-53', 'Yonder', '1', '$7.00', '29.2%'], ['sales-table-row-51', 'Zenith', '1', '$3.00', '12.5%']];

test.each([
  ['brand', '52', 'Acme'],
  ['category', '25', 'Coffee'],
])('a %s chosen in Top products neither names nor narrows a table opened over it', async (name, value, label) => {
  await sellBranded();
  await openCardTable('card-products-open');
  const scope = text('sales-table-scope');
  await chooseCategory(value, `detail-panel-${name}`);
  expect(text('sales-table-scope')).toBe(`${scope} · ${label}`);
  // Top products still stands: no close, which would reset the choice.
  const table = await openCardTable('card-brands-open');
  expect(table.hasText('Sales by brand')).toBe(true);
  expect(text('sales-table-scope')).toBe(scope);
  expect(table.rows).toEqual(allBrands);
}, 20_000);

test.each(['refused by the store', 'unticked in the Orders panel'])('the Brands table leaves out a sale %s', async how => {
  const { app, order } = await sellBranded();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$27.00'));
  if (how === 'refused by the store') {
    await waitFor(async () => expect((await app.orders.findOne(order.id).exec())?.syncStatus).toBe('applied'));
    await act(async () => { await order.incrementalPatch({ syncStatus: 'rejected' }); });
  } else {
    fireEvent.click(screen.getByTestId('sales-room-orders-open'));
    fireEvent.click(await screen.findByTestId(`orders-panel-tick-${order.id}`));
  }
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const table = await openCardTable('card-brands-open');
  expect(table.hasText('Sales by brand')).toBe(true);
  // The other sale's one Espresso.
  expect(table.rows).toEqual([['sales-table-row-51', 'Zenith', '1', '$3.00', '100.0%']]);
  expect(table.total).toEqual(['Total', '1', '$3.00']);
}, 20_000);

test('Print report prints the Brands table: title, scope, head, every row and the total', async () => {
  const { app } = await sellBranded();
  await openCardTable('card-brands-open');
  const printed = await printTable();
  expect(printed.dataPrint).toBe('table');
  expect(printed.text).toContain('Sales by brand');
  expect(text('sales-table-print-scope')).toBe(`Today · ${app.register.registerName}`);
  expect(text('sales-table-print-head')).toBe('Brand — Qty — Amount — Share');
  expect(printed.rows).toEqual(allBrands.map(([, ...cells]) => cells.join(' — ')));
  expect(text('sales-table-print-total')).toBe('Total — 4 — $24.00');
}, 20_000);

test('the Categories card opens a table of categories', async () => {
  // The fixture's Espresso (id 80) is in Coffee (id 25).
  await setup({ synced: products });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const table = await openCardTable('card-categories-open');
  expect(table.hasText('Sales by category')).toBe(true);
  expect(table.rows).toEqual([['sales-table-row-25', 'Coffee', '1', '$3.00', '100.0%']]);
  expect(table.total).toEqual(['Total', '1', '$3.00']);
  await table.close();
}, 20_000);

test('the Cashiers card opens a table of cashiers', async () => {
  await setup();
  await payCash();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
  const table = await openCardTable('card-cashiers-open');
  expect(table.hasText('Sales by cashier')).toBe(true);
  expect(table.rows).toEqual([['sales-table-row-2', 'Paul', '2', '$3.00', '$6.00']]);
  expect(table.total).toEqual(['Total', '2', '$3.00', '$6.00']);
  await table.close();
}, 20_000);

test("the hero's Orders line opens a table of today's orders", async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const [order] = await app.orders.find().exec();
  const date = new Date(order.createdAt);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const opener = screen.getByTestId('sales-room-orders-open');
  expect(opener.getAttribute('aria-label')).toBe('Open Orders table');
  expect(opener.contains(screen.getByTestId('hero-orders'))).toBe(true);
  fireEvent.click(opener);
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.getByText('Orders')).not.toBeNull();
  expect(table.getAllByTestId(/^sales-table-row-/)).toHaveLength(1);
  // The tick box's ✓ comes first; the Counted column is not painted on screen (v2 orders-panel.tsx).
  expect(within(table.getByTestId(`sales-table-row-${order.id}`)).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    '✓', orderReference(order), time, 'Paul', 'Cash', '$3.00',
  ]);
  expect(within(table.getByTestId('sales-table-total')).getAllByText(/./).map(cell => cell.textContent)).toEqual([
    'Counted', '$3.00',
  ]);
  expect(table.getByTestId('sales-table-status').textContent).toBe('1 of 1 counted');
  // v2 panels/specs.ts:190: Print report (and Export CSV) carry the Cashier column, Counted last.
  const printed = await printTable();
  expect(text('sales-table-print-head')).toBe('Order — Time — Cashier — Paid by — Total — Counted');
  expect(printed.rows).toEqual([`${orderReference(order)} — ${time} — Paul — Cash — $3.00 — Yes`]);
  fireEvent.click(table.getByTestId('sales-table-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  expect(text('hero-orders')).toBe('1');
}, 20_000);

test('an open Orders table follows live data', async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  const [order] = await app.orders.find().exec();
  expect(within(await screen.findByTestId('sales-table')).getByTestId(`sales-table-row-${order.id}`)).not.toBeNull();
  const createdAt = new Date(Date.parse(dayRange(new Date()).startIso) - 60_000).toISOString();
  await act(async () => { await order.incrementalPatch({ createdAt }); });
  await waitFor(() => {
    const table = within(screen.getByTestId('sales-table'));
    expect(table.getByText('No orders in this period')).not.toBeNull();
    expect(table.getByTestId('sales-table-status').textContent).toBe('0 of 0 counted');
  });
}, 20_000);

test('Export CSV downloads the open table', async () => {
  await setup();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:payments-test');
    static revokeObjectURL = vi.fn();
  });
  const anchors: HTMLAnchorElement[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    anchors.push(this);
    expect(this.isConnected).toBe(true);
  });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('card-payments-open'));
  const table = within(await screen.findByTestId('sales-table'));
  const button = table.getByTestId('sales-table-export');
  expect(button.textContent).toBe('Export CSV');
  fireEvent.click(button);
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
  expect(blob).toBeInstanceOf(Blob);
  expect(blob.type).toBe('text/csv;charset=utf-8');
  expect(await blob.text()).toBe('"Method","Orders","Amount","Share"\r\n"Cash","1","$3.00","100.0%"\r\n"Total","1","$3.00",""');
  expect(click).toHaveBeenCalledTimes(1);
  expect(anchors[0].download).toMatch(/^sales-payments-(\d{4}-\d{2}-\d{2})-\1\.csv$/);
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:payments-test');
  expect(screen.getByTestId('sales-table')).not.toBeNull();
}, 20_000);

test('Export CSV names the Orders table and carries its rows', async () => {
  const app = await setup();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:orders-test');
    static revokeObjectURL = vi.fn();
  });
  const anchors: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    anchors.push(this);
    expect(this.isConnected).toBe(true);
  });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const [order] = await app.orders.find().exec();
  const date = new Date(order.createdAt);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  const table = within(await screen.findByTestId('sales-table'));
  fireEvent.click(table.getByTestId('sales-table-export'));
  const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
  const csv = (await blob.text()).split('\r\n');
  expect(csv[0]).toBe('"Order","Time","Cashier","Paid by","Total","Counted"');
  expect(csv[1]).toBe(`"${orderReference(order)}","${time}","Paul","Cash","$3.00","Yes"`);
  expect(anchors[0].download).toMatch(/^sales-orders-(\d{4}-\d{2}-\d{2})-\1\.csv$/);
}, 20_000);

test('a short drawer result is red, an over one green, an exact one muted', () => {
  expect(drawerResultClass(-100)).toBe('text-destructive');
  expect(drawerResultClass(50)).toBe('text-success');
  expect(drawerResultClass(0)).toBe('text-muted-foreground');
});

test('the hero compares with the same weekday last week when chosen', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await payCash();
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    const [order] = await app.orders.find().exec();
    await act(async () => { await order.incrementalPatch({ createdAt: new Date(2026, 8, 29, 10, 0).toISOString() }); });
    await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
    expect(text('hero-delta')).toBe('—');
    expect(text('hero-orders-delta')).toBe('—');
    expect(text('hero-chip-compare')).toBe('vs yesterday');
    fireEvent.click(screen.getByTestId('hero-chip-compare'));
    expect(within(await screen.findByTestId('hero-compare-menu')).getByTestId('hero-compare-menu-hint').textContent)
      .toBe('A live day is compared at the same time of day');
    expect(screen.queryByTestId('hero-compare-hint')).toBeNull();
    expect(text('hero-compare-lastweek')).toBe('vs last Tuesday');
    fireEvent.click(screen.getByTestId('hero-compare-lastweek'));
    expect(screen.queryByTestId('hero-compare-menu')).toBeNull();
    await waitFor(() => expect(text('hero-delta')).toBe('−100.0% vs last Tuesday'));
    expect(text('hero-orders-delta')).toBe('−1');
    expect(text('hero-average-delta')).toBe('−$3.00');
    expect(text('hero-items-delta')).toBe('−1');
    expect(screen.getByTestId('sales-hour-1000').getAttribute('aria-label')).toBe('10:00 — today $0.00, 0 orders; last Tuesday $3.00');
    expect(text('hero-chip-compare')).toBe('vs last Tuesday');
    await choose('compare', 'yesterday');
    await waitFor(() => expect(text('hero-delta')).toBe('—'));
    expect(text('hero-orders-delta')).toBe('—');
  } finally {
    vi.useRealTimers();
  }
}, 20_000);

test('the cashier chip narrows every period figure to one cashier', async () => {
  const app = await setup();
  expect(text('hero-chip-cashier')).toBe('Everyone');
  fireEvent.click(screen.getByTestId('hero-chip-cashier'));
  expect(within(await screen.findByTestId('hero-cashier-menu')).getAllByRole('menuitem').map(row => row.textContent))
    .toEqual(['Everyone✓', 'Paul']);
  fireEvent.click(screen.getByTestId('hero-chip-cashier'));
  await waitFor(() => expect(screen.queryByTestId('hero-cashier-menu')).toBeNull());
  await payCash();
  const today = within(screen.getByTestId('reports-hero'));
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const [order] = await app.orders.find().exec();
  expect(order.cashierRef).toBe('2');
  await act(async () => { await order.incrementalPatch({ cashierRef: '7' }); });
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('hero-chip-cashier'));
  await screen.findByTestId('hero-cashier-menu');
  expect(screen.queryByTestId('hero-cashier-7')).toBeNull();
  fireEvent.click(screen.getByTestId('hero-cashier-2'));
  expect(text('hero-chip-cashier')).toBe('Paul');
  await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
  expect(today.getByText('No sales yet today.')).not.toBeNull();
  expect(text('card-payments-empty')).toBe('No payments in this period');
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.queryAllByTestId(/^sales-table-row-/)).toHaveLength(0);
  expect(table.getByTestId('sales-table-status').textContent).toBe('0 of 0 counted');
  fireEvent.click(table.getByTestId('sales-table-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  await act(async () => { await order.incrementalPatch({ cashierRef: '2' }); });
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('hero-chip-cashier-clear'));
  expect(text('hero-chip-cashier')).toBe('Everyone');
  expect(screen.queryByTestId('hero-chip-cashier-clear')).toBeNull();
  expect(screen.queryByTestId('hero-cashier-menu')).toBeNull();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
}, 20_000);

test('the scope strip holds the cashier chip and Print summary; the compare chip sits in the hero', async () => {
  await setup();
  const strip = within(screen.getByTestId('reports-scope-strip'));
  expect(strip.getByTestId('hero-chip-cashier')).not.toBeNull();
  expect(strip.getByTestId('reports-print-summary').textContent).toBe('Print summary');
  expect(strip.queryByTestId('hero-chip-compare')).toBeNull();
  expect(within(screen.getByTestId('reports-hero')).getByTestId('hero-chip-compare').textContent).toBe('vs yesterday');
}, 20_000);

/** Presses Print summary and returns what the mounted summary held when `window.print` ran. */
/** Presses the open table's Print report and returns what the print area held when `window.print` ran. */
async function printTable() {
  const printed: { text: string | null; dataPrint: string | null | undefined; heroHidden: boolean; rows: string[] }[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const area = screen.queryByTestId('sales-table-print');
    printed.push({ text: area?.textContent ?? null, dataPrint: area?.getAttribute('data-print'),
      heroHidden: screen.getByTestId('reports-hero').closest('[data-print="hide"]') !== null,
      rows: area ? within(area).queryAllByTestId(/^sales-table-print-row-/).map(row => row.textContent ?? '') : [] });
  });
  fireEvent.click(within(screen.getByTestId('sales-table')).getByTestId('detail-panel-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  return printed[0];
}

test('each Reports table dialog has Print report after Export CSV (v2 detail-panel-print)', async () => {
  await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  for (const opener of ['card-payments-open', 'card-taxes-open', 'card-where-sold-open', 'sales-room-orders-open', 'card-products-open', 'card-categories-open', 'card-cashiers-open']) {
    fireEvent.click(screen.getByTestId(opener));
    const dialog = await screen.findByTestId('sales-table');
    const footer = Array.from(dialog.querySelectorAll('[data-testid="sales-table-export"], [data-testid="detail-panel-print"], [data-testid="sales-table-close"]'));
    expect(footer.map(button => button.textContent), opener).toEqual(['Export CSV', 'Print report', 'Close']);
    fireEvent.click(within(dialog).getByTestId('sales-table-close'));
    await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  }
}, 20_000);

test('Print report prints the open table: title, scope, every row and the total', async () => {
  const app = await setup({ multiplePayments: true });
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(200);
  await takeLeg(400, 'pos_card');
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await screen.findByText(EMPTY_CART_TEXT);
  await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
  fireEvent.click(screen.getByTestId('card-payments-open'));
  await screen.findByTestId('sales-table');
  const printed = await printTable();
  expect(printed.dataPrint).toBe('table');
  expect(printed.heroHidden).toBe(true);
  expect(printed.text).toContain('Sales by payment method');
  expect(printed.text).toContain(stores[0].name);
  expect(text('sales-table-print-scope')).toBe(`Today · ${app.register.registerName}`);
  expect(text('sales-table-print-head')).toBe('Method — Orders — Amount — Share');
  expect(printed.rows).toEqual(['Card terminal — 1 — $4.00 — 66.7%', 'Cash — 1 — $2.00 — 33.3%']);
  expect(text('sales-table-print-total')).toBe('Total — 1 — $6.00');
  expect(printed.text).toMatch(/Printed: .+/);
  expect(screen.queryByTestId('sales-table-print-empty')).toBeNull();
  expect(screen.getByTestId('sales-table')).not.toBeNull();
}, 20_000);

test('Print report stays enabled on an empty table and prints its empty line', async () => {
  await setup();
  fireEvent.click(screen.getByTestId('card-payments-open'));
  const dialog = within(await screen.findByTestId('sales-table'));
  expect(dialog.getByText('No payments in this period')).not.toBeNull();
  expect(dialog.getByTestId('detail-panel-print').getAttribute('aria-disabled')).toBeNull();
  const printed = await printTable();
  expect(printed.dataPrint).toBe('table');
  expect(printed.text).toContain('No payments in this period');
  expect(printed.rows).toEqual([]);
}, 20_000);

async function printSummary() {
  const printed: { text: string | null; dataPrint: string | null | undefined; todayHidden: boolean }[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const summary = screen.queryByTestId('sales-summary-print');
    printed.push({ text: summary?.textContent ?? null, dataPrint: summary?.getAttribute('data-print'),
      todayHidden: screen.getByTestId('reports-hero').closest('[data-print="hide"]') !== null });
  });
  fireEvent.click(screen.getByTestId('reports-print-summary'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  // The sheet stays open: the print document leaves with it, and the callers read that document.
  return printed[0];
}

test('Print summary prints the shown sales: scope, total, orders and a row per payment method', async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  const printed = await printSummary();
  expect(printed.dataPrint).toBe('summary');
  expect(printed.todayHidden).toBe(true);
  expect(printed.text).toContain('Sales summary');
  expect(printed.text).toContain(stores[0].name);
  expect(text('sales-summary-scope')).toBe(`Today · ${app.register.registerName} · Everyone`);
  expect(text('sales-summary-total')).toBe('Total sales — 1 — $3.00');
  expect(text('sales-summary-sales-row-orders')).toBe('Orders — 1');
  expect(within(screen.getByTestId('sales-summary-group-payments')).getAllByTestId(/^sales-summary-payments-row-/).map(row => row.textContent))
    .toEqual(['Cash — $3.00']);
  expect(text('sales-summary-payments-subtotal')).toBe('Taken — $3.00');
  expect(text('sales-summary-head')).toBe('Line — Count — Amount');
  expect(printed.text).toMatch(/Printed: .+/);
  expect(screen.queryByTestId('sales-summary-group-taxes')).toBeNull();
  expect(screen.queryByTestId('sales-summary-group-cashiers')).toBeNull();
  expect(screen.queryByTestId('closure-print-document')).toBeNull();
}, 20_000);

test("with a cashier chosen, the summary counts only that cashier's sales", async () => {
  const app = await setup();
  await payCash();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
  const [order] = await app.orders.find().exec();
  await act(async () => { await order.incrementalPatch({ cashierRef: '7' }); });
  await choose('cashier', '2');
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  await printSummary();
  expect(text('sales-summary-scope')).toBe(`Today · ${app.register.registerName} · Paul`);
  expect(text('sales-summary-total')).toBe('Total sales — 1 — $3.00');
  expect(text('sales-summary-sales-row-orders')).toBe('Orders — 1');
  expect(text('sales-summary-payments-row-cash')).toBe('Cash — $3.00');
}, 30_000);

test('the summary groups sales by cashier when more than one sold', async () => {
  const app = await setup();
  await payCash();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
  const [order] = await app.orders.find().exec();
  await act(async () => { await order.incrementalPatch({ cashierRef: '7' }); });
  await printSummary();
  await waitFor(() => expect(within(screen.getByTestId('sales-summary-group-cashiers')).getAllByTestId(/^sales-summary-cashiers-row-/)).toHaveLength(2));
  expect(text('sales-summary-cashiers-row-2')).toBe('Paul — 1 — $3.00');
  expect(text('sales-summary-cashiers-subtotal')).toBe('Total — 2 — $6.00');
}, 30_000);

test('the summary lists taxes by rate when there is tax', async () => {
  await setup({ storeSettings: { ...noTaxSettings, taxRatesPpm: { default: 100000 } } });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.30'));
  await printSummary();
  expect(within(screen.getByTestId('sales-summary-group-taxes')).getByText('Tax 10% — $0.30')).not.toBeNull();
  expect(text('sales-summary-taxes-subtotal')).toBe('Tax collected — $0.30');
}, 20_000);

/** Opens the date button's menu and picks a preset. */
async function choosePeriod(preset: string) {
  fireEvent.click(screen.getByTestId('reports-period'));
  fireEvent.click(within(await screen.findByTestId('reports-period-menu')).getByTestId(`reports-period-${preset}`));
  expect(screen.queryByTestId('reports-period-menu')).toBeNull();
}

/** Pays one cash sale per moment, then moves each to its moment. */
async function salesAt(app: Awaited<ReturnType<typeof setup>>, moments: Date[]) {
  for (const _ of moments) await payCash();
  await waitFor(() => expect(text('hero-orders')).toBe(String(moments.length)));
  const docs = await app.orders.find().exec();
  await act(async () => { for (const [i, doc] of docs.entries()) await doc.incrementalPatch({ createdAt: moments[i].toISOString() }); });
}

test('the date menu lists the presets; Yesterday counts only yesterday against the whole day before, and prints it', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    const strip = within(screen.getByTestId('reports-scope-strip'));
    expect(strip.getByTestId('reports-period').textContent).toBe('Today · Tue 6 Oct');
    fireEvent.click(screen.getByTestId('reports-period'));
    expect(within(await screen.findByTestId('reports-period-menu')).getAllByRole('menuitem').map(row => row.textContent))
      .toEqual(['Today✓', 'Yesterday', 'This week', 'Last week', 'This month', 'Last month']);
    fireEvent.click(screen.getByTestId('reports-period-today'));
    await salesAt(app, [new Date(2026, 9, 6, 9, 0), new Date(2026, 9, 5, 10, 0), new Date(2026, 9, 5, 11, 0), new Date(2026, 9, 4, 16, 0)]);
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    await choosePeriod('yesterday');
    expect(text('reports-period')).toBe('Yesterday · Mon 5 Oct');
    await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
    // The day before's 16:00 sale is after now's time of day, and a closed day is compared whole.
    expect(text('hero-delta')).toBe('+100.0% vs yesterday');
    expect(text('hero-orders-delta')).toBe('+1');
    expect(text('hero-chip-compare')).toBe('vs yesterday');
    expect(text('hero-chart-toggle-segment-hour')).toBe('By hour');
    expect(screen.getByTestId('sales-hour-10')).not.toBeNull();
    // A closed day's running total is the amount alone; Today's reads "… now".
    fireEvent.click(screen.getByText('Running total'));
    await waitFor(() => expect(text('hero-chart-total')).toBe('$6.00'));
    fireEvent.click(screen.getByTestId('sales-room-orders-open'));
    const table = within(await screen.findByTestId('sales-table'));
    expect(table.getAllByTestId(/^sales-table-row-/).map(row => within(row).getAllByText(/./)[2].textContent)).toEqual(['11:00', '10:00']);
    expect(table.getByTestId('sales-table-status').textContent).toBe('2 of 2 counted');
    fireEvent.click(table.getByTestId('sales-table-close'));
    await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
    await printSummary();
    expect(text('sales-summary-scope')).toBe(`Yesterday · ${app.register.registerName} · Everyone`);
    expect(text('sales-summary-total')).toBe('Total sales — 2 — $6.00');
  } finally {
    vi.useRealTimers();
  }
}, 40_000);

test('This week counts the week by day against the week before, cut at now on its last day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await salesAt(app, [new Date(2026, 9, 6, 9, 0), new Date(2026, 9, 5, 10, 0), new Date(2026, 8, 28, 10, 0), new Date(2026, 8, 29, 16, 0)]);
    await choosePeriod('thisWeek');
    expect(text('reports-period')).toBe('This week · 5–6 Oct');
    await waitFor(() => expect(text('hero-total')).toBe('$6.00'));
    // Tuesday the week before at 16:00 is after now's 14:30: only Monday's sale is compared.
    expect(text('hero-delta')).toBe('+100.0% vs the week before');
    expect(screen.getByTestId('sales-day-2026-10-05').getAttribute('aria-label')).toMatch(/; last week \$3\.00$/);
    expect(screen.getAllByTestId(/^sales-day-\d{4}-\d\d-\d\d$/).map(column => column.getAttribute('data-testid')))
      .toEqual(['sales-day-2026-10-05', 'sales-day-2026-10-06']);
    expect(text('hero-chart-toggle-segment-hour')).toBe('By day');
    const chip = screen.getByTestId('hero-chip-compare');
    expect(chip.textContent).toBe('vs the week before');
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(chip);
    expect(screen.queryByTestId('hero-compare-menu')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
}, 40_000);

const runPoints = () => screen.getByTestId('hero-chart-run').getAttribute('points')!.split(' ');

test('Last month is compared with the month before', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await salesAt(app, [new Date(2026, 8, 28, 10, 0), new Date(2026, 7, 10, 10, 0), new Date(2026, 7, 11, 10, 0)]);
    await choosePeriod('lastMonth');
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    // v2 hero/index.tsx:476-481: September against August's two sales, "vs the month before"; chart.tsx:150-158 "last month".
    expect(text('hero-delta')).toBe('−50.0% vs the month before');
    expect(text('hero-chip-compare')).toBe('vs the month before');
    expect(screen.getByTestId('sales-day-2026-09-10').getAttribute('aria-label')).toMatch(/; last month \$3\.00$/);
  } finally {
    vi.useRealTimers();
  }
}, 40_000);

test("Last month's running total runs through a late sale to the month's last day", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const app = await setup();
    await salesAt(app, [new Date(2026, 8, 28, 10, 0)]);
    await choosePeriod('lastMonth');
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    fireEvent.click(screen.getByText('Running total'));
    // A closed month has no future: the line reaches day 28's sale and the 30th.
    await waitFor(() => expect(text('hero-chart-total')).toBe('$3.00'));
    expect(runPoints()).toHaveLength(30);
    expect(runPoints().slice(26)).toEqual(['26.5,100', '27.5,0', '28.5,0', '29.5,0']);
  } finally {
    vi.useRealTimers();
  }
}, 40_000);

test("This month, live late in the month, runs the line to today's day", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 28, 14, 30));
  try {
    const app = await setup();
    await salesAt(app, [new Date(2026, 9, 27, 10, 0)]);
    await choosePeriod('thisMonth');
    await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
    fireEvent.click(screen.getByText('Running total'));
    // The range ends today, the 28th: today is the last bucket and none is the future.
    await waitFor(() => expect(text('hero-chart-total')).toBe('$3.00 now'));
    expect(runPoints()).toHaveLength(28);
    expect(screen.queryAllByTestId(/^sales-day-.*-future$/)).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
}, 40_000);

test('Sales shows the picked custom dates without a preset separator', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    await setup();
    fireEvent.click(screen.getByTestId('reports-period'));
    await screen.findByTestId('reports-period-calendar');
    fireEvent.click(screen.getByTestId('reports-period-calendar-day-2026-10-02'));
    fireEvent.click(screen.getByTestId('reports-period-calendar-day-2026-10-04'));
    fireEvent.click(screen.getByTestId('reports-period-apply'));
    expect(text('reports-period')).toContain('2–4 Oct');
    expect(text('reports-period')).not.toContain('·');
  } finally {
    vi.useRealTimers();
  }
}, 40_000);

function storeConnector(listOrders: TallyConnector['listOrders'], listRefunds: TallyConnector['listRefunds'] = undefined) {
  return Object.assign(createWooCommerceConnector(), { listOrders, listRefunds });
}

function storeOrder(over: Partial<StoreOrder>): StoreOrder {
  return { reference: 'store-order', pricesIncludeTax: false, customer: null, lines: [], fees: [], shipping: [],
    coupons: [], taxLines: [], discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, payments: [], refunds: [],
    currency: stores[0].currency, status: 'completed', placedAt: new Date().toISOString(), id: '900', totalMinor: 0, ...over };
}

const refundToday = (orderId: string, amountMinor = 500) => ({
  id: `r-${orderId}`, orderId, amountMinor, currency: stores[0].currency, refundedAt: new Date().toISOString(), reason: 'Broken',
});

test('S-1 a dated refund counts its same-day sale once in both status modes', async () => {
  const orders = [
    storeOrder({ id: '900', createdVia: 'woocommerce-pos', totalMinor: 1000, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 1000 }] }),
    storeOrder({ id: '901', createdVia: 'woocommerce-pos', status: 'refunded', totalMinor: 500,
      payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 500 }] }),
  ];
  const connector = storeConnector(async () => ({ orders, hasMore: false, total: 2 }),
    async () => ({ refunds: [refundToday('901', 500)], orphans: [], hasMore: false }));
  connector.getOrders = async () => [orders[1]];
  await setup({ connector });
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$5.00'));
  expect(text('hero-total')).toBe('$15.00');
  expect(text('hero-orders')).toBe('2');
  expect(text('card-refunds-orders')).toBe('1 of 2');
  await choose('status', 'all');
  expect(text('hero-chip-status')).toBe('Every status');
  expect(text('hero-total')).toBe('$15.00');
  expect(text('hero-orders')).toBe('2');
  expect(text('card-refunds-figure')).toBe('$5.00');
  expect(text('card-refunds-orders')).toBe('1 of 2');
}, 20_000);

test('V-1 Store counts a refund today of an earlier POS sale and excludes a web refund', async () => {
  const at = new Date();
  const [y, m, d] = [at.getFullYear(), at.getMonth(), at.getDate()];
  const placedAt = new Date(y, m, d - 7).toISOString();
  const listRefunds = vi.fn<NonNullable<TallyConnector['listRefunds']>>(async () => ({
    refunds: [{ ...refundToday('900'), refundedAt: new Date(y, m, d, 9, 15).toISOString() }, refundToday('901')],
    orphans: [], hasMore: false,
  }));
  const connector = storeConnector(async () => ({ orders: [], hasMore: false, total: 0 }), listRefunds);
  connector.getOrders = async () => [
    storeOrder({ id: '900', reference: '1042', placedAt, createdVia: 'woocommerce-pos' }),
    storeOrder({ id: '901', placedAt, createdVia: 'checkout' }),
  ];
  await setup({ connector });
  await waitFor(() => expect(text('hero-refunded')).toBe('Refunded: $5.00'));
  expect(text('card-refunds-figure')).toBe('$5.00');
  expect(listRefunds.mock.calls[0][1]?.dateRange).toEqual({
    after: new Date(y, m, d).toISOString(), before: new Date(y, m, d + 1).toISOString(),
  });
  fireEvent.click(screen.getByTestId('card-refunds-open'));
  const table = within(await screen.findByTestId('sales-table'));
  for (const heading of ['Order', 'Time', 'Reason', 'Amount']) table.getByText(heading);
  expect(table.getByTestId('sales-table-row-r-900').textContent).toBe('#104209:15Broken$5.00');
  expect(table.queryByTestId('sales-table-row-r-901')).toBeNull();
}, 20_000);

test('V-4 only a missing order counts as unmatched when another order has no createdVia', async () => {
  const connector = storeConnector(statusRead(), async () => ({
    refunds: [refundToday('900'), refundToday('901'), refundToday('902')], orphans: [], hasMore: false,
  }));
  connector.getOrders = async () => [
    storeOrder({ id: '900', createdVia: 'woocommerce-pos' }), storeOrder({ id: '901' }),
  ];
  await setup({ connector });
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.getAllByTestId(/^sales-table-row-/)).toEqual([table.getByTestId('sales-table-row-r-900')]);
  expect(text('sales-table-status')).toBe('1 refund · $5.00 · 1 not counted');
}, 20_000);

test('V-5 This week shows the refund day beside its time', async () => {
  const at = new Date();
  at.setHours(9, 15, 0, 0);
  const connector = storeConnector(statusRead(), async () => ({
    refunds: [{ ...refundToday('900'), refundedAt: at.toISOString() }], orphans: [], hasMore: false,
  }));
  connector.getOrders = async () => [storeOrder({ id: '900', reference: '1042', createdVia: 'woocommerce-pos' })];
  await setup({ connector });
  await choosePeriod('thisWeek');
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  const row = await screen.findByTestId('sales-table-row-r-900');
  expect(row.textContent).toMatch(/^#\S+?[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} · 09:15Broken\$5\.00$/);
}, 20_000);

test('V-6 opening the table keeps the POS refund figures without reading again', async () => {
  const listRefunds = vi.fn<NonNullable<TallyConnector['listRefunds']>>(async () => ({
    refunds: [refundToday('900'), refundToday('901')], orphans: [], hasMore: false,
  }));
  const connector = storeConnector(statusRead(), listRefunds);
  connector.getOrders = async () => [storeOrder({ createdVia: 'woocommerce-pos' }), storeOrder({ id: '901' })];
  await setup({ connector });
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$5.00'));
  fireEvent.click(screen.getByTestId('card-refunds-open'));
  const status = await screen.findByTestId('sales-table-status');
  expect(listRefunds).toHaveBeenCalledTimes(1);
  expect(status.textContent).toBe('1 refund · $5.00');
}, 20_000);

test('N-3 the Refunds table counts a matched refund and reports an orphan as not counted', async () => {
  const connector = storeConnector(statusRead(), async () => ({
    refunds: [refundToday('900')], orphans: [{ id: 'r-999', orderId: '999', refundedAt: new Date().toISOString() }], hasMore: false,
  }));
  connector.getOrders = async () => [storeOrder({ createdVia: 'woocommerce-pos' })];
  await setup({ connector });
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  expect((await screen.findByTestId('sales-table-status')).textContent).toBe('1 refund · $5.00 · 1 not counted');
}, 20_000);

test('N-7 a refund whose order cannot be read is named as not counted, and the others still count', async () => {
  const connector = storeConnector(statusRead(), async () => ({
    refunds: [refundToday('900'), refundToday('901')], orphans: [], hasMore: false,
  }));
  connector.getOrders = async (_context, _ids, options) => {
    if (!options?.onUnreadable) throw new Error('order 901 cannot be read');
    options.onUnreadable('901');
    return [storeOrder({ id: '900', createdVia: 'woocommerce-pos' })];
  };
  await setup({ connector });
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  expect((await screen.findByTestId('sales-table-status')).textContent).toBe('1 refund · $5.00 · 1 not counted');
  expect(text('card-refunds-figure')).toBe('$5.00');
}, 20_000);

const BASIS = 'Refunds count on the day they were given. Tax, items, payment methods and cashiers stay on the day of the sale and are not reduced by refunds.';
test.each([['taxes', BASIS], ['payments', undefined]])('W-6 the %s table on screen and in print, beside dated refunds', async (name, basis) => {
  const connector = storeConnector(statusRead(), async () => ({ refunds: [refundToday('900')], orphans: [], hasMore: false }));
  connector.getOrders = async () => [storeOrder({ createdVia: 'woocommerce-pos' })];
  await setup({ connector });
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$5.00'));
  fireEvent.click(screen.getByTestId(`card-${name}-open`));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.queryByTestId('sales-table-basis')?.textContent).toBe(basis);
  expect(table.queryAllByText(BASIS)).toHaveLength(basis ? 1 : 0);
  await printTable();
  expect(within(screen.getByTestId('sales-table-print')).queryByTestId('sales-table-print-basis')?.textContent).toBe(basis);
}, 20_000);

test('X-4 the Taxes card says it for a day with a sale and no refunds: the sale may be refunded on a later day', async () => {
  const sale = storeOrder({ createdVia: 'woocommerce-pos', totalMinor: 1000, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 1000 }] });
  await setup({ connector: storeConnector(async () => ({ orders: [sale], hasMore: false, total: 1 }),
    async () => ({ refunds: [], orphans: [], hasMore: false })) });
  await waitFor(() => expect(text('card-refunds-none')).toBe('No refunds in this period'));
  await waitFor(() => expect(text('hero-orders')).toBe('1'));
  expect(screen.queryByTestId('card-taxes-basis')?.textContent).toBe(BASIS);
}, 20_000);

test('N-4 changing cashier closes the Refunds table when the new read is unknown', async () => {
  const listRefunds = vi.fn<NonNullable<TallyConnector['listRefunds']>>(async () => ({ refunds: [], orphans: [], hasMore: false }));
  await setup({ connector: storeConnector(statusRead(), listRefunds) });
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  await screen.findByTestId('sales-table');
  listRefunds.mockImplementationOnce(() => new Promise(() => {}));
  await choose('cashier', '2');
  await screen.findByTestId('card-refunds-unknown');
  expect(listRefunds).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('sales-table')).toBeNull();
  // An unknown read also hides an open table. It must stay closed when refunds are known again.
  await choose('cashier', 'all');
  await screen.findByTestId('card-refunds-open');
  expect(screen.queryByTestId('sales-table')).toBeNull();
}, 20_000);

test('N-5 changing the period on This till makes no refund read', async () => {
  const listRefunds = vi.fn<NonNullable<TallyConnector['listRefunds']>>(async () => ({ refunds: [], orphans: [], hasMore: false }));
  await setup({ connector: storeConnector(statusRead(), listRefunds) });
  await choose('scope', 'till');
  listRefunds.mockClear();
  await choosePeriod('yesterday');
  await waitFor(() => expect(text('reports-period')).toContain('Yesterday'));
  expect(listRefunds).not.toHaveBeenCalled();
}, 20_000);

test('N-6 the refund query and the Refunds table use the store’s day and clock', async () => {
  const now = new Date('2026-11-10T16:40:00Z');
  vi.setSystemTime(now);
  const tokyo = now.getTimezoneOffset() >= 0;
  const timezone = tokyo ? 'Asia/Tokyo' : 'Pacific/Gambier';
  const listRefunds = vi.fn<NonNullable<TallyConnector['listRefunds']>>(async () => ({
    refunds: [refundToday('900')], orphans: [], hasMore: false,
  }));
  const connector = storeConnector(statusRead(), listRefunds);
  connector.getOrders = async () => [storeOrder({ createdVia: 'woocommerce-pos' })];
  await setup({ connector, storeSettings: { ...noTaxSettings, timezone } });
  await waitFor(() => expect(listRefunds.mock.calls.at(-1)?.[1]?.dateRange).toEqual(tokyo
    ? { after: '2026-11-10T15:00:00.000Z', before: '2026-11-11T15:00:00.000Z' }
    : { after: '2026-11-10T09:00:00.000Z', before: '2026-11-11T09:00:00.000Z' }));
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  const row = await screen.findByTestId('sales-table-row-r-900');
  within(row).getByText(tokyo ? '01:40' : '07:40');
}, 20_000);

test('V-2 an unfinished refund read hides even a refund on the order', async () => {
  await setup({ connector: storeConnector(statusRead(), () => new Promise(() => {})) });
  expect((await screen.findByTestId('card-refunds-unknown')).textContent).toBe('Reading refunds 0');
  expect(screen.queryByTestId('hero-refunded')).toBeNull();
}, 20_000);

test('V-3 a failed refund read hides even a refund on the order', async () => {
  await setup({ connector: storeConnector(statusRead(), async () => { throw new Error('offline'); }) });
  await waitFor(() => expect(text('card-refunds-unknown')).toBe("The store's refunds could not be read"));
  expect(screen.queryByTestId('hero-refunded')).toBeNull();
}, 20_000);

test('V-4 unticking a till sale removes its dated refund by store order id', async () => {
  const orders: StoreOrder[] = [];
  const connector = storeConnector(async () => ({ orders, hasMore: false, total: orders.length }),
    async () => ({ refunds: orders.map(order => refundToday(order.id, 300)), orphans: [], hasMore: false }));
  connector.getOrders = async () => orders;
  const app = await setup({ connector });
  await choose('scope', 'till');
  await payCash();
  const id = (await app.orders.find().exec())[0].id;
  orders.push(storeOrder({ clientOrderId: id, createdVia: 'woocommerce-pos', totalMinor: 300 }));
  await choose('scope', 'store');
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$3.00'));
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  fireEvent.click(await screen.findByTestId(`orders-panel-tick-${id}`));
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$0.00'));
  expect(screen.queryByTestId('hero-refunded')).toBeNull();
  expect(screen.queryByTestId('card-refunds-not-counted')).toBeNull();
}, 20_000);

test('V-5 choosing a cashier removes another cashier’s dated refund', async () => {
  const orders = [storeOrder({ createdVia: 'woocommerce-pos', cashierId: '2' }),
    storeOrder({ id: '901', createdVia: 'woocommerce-pos', cashierId: '9' })];
  const connector = storeConnector(async () => ({ orders, hasMore: false, total: 2 }),
    async () => ({ refunds: [refundToday('900'), refundToday('901', 200)], orphans: [], hasMore: false }));
  connector.getOrders = async () => orders;
  await setup({ connector });
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$7.00'));
  await choose('cashier', '2');
  await waitFor(() => expect(text('card-refunds-figure')).toBe('$5.00'));
}, 20_000);

test('V-6 guard (passes on old code too): This till closes the open Refunds table', async () => {
  await setup({ connector: storeConnector(statusRead(), async () => ({ refunds: [], orphans: [], hasMore: false })) });
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  await screen.findByTestId('sales-table');
  await choose('scope', 'till');
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
}, 20_000);

test('V-7 a store that rejects dated refunds keeps the order-day figure and hero explanation', async () => {
  await setup({ connector: storeConnector(statusRead(), async () => { throw new StoreRefundsUnsupportedError('old plugin'); }) });
  await waitFor(() => expect(text('hero-refunded')).toBe("Refunded: $5.00 · counted on each order's day"));
  expect(text('card-refunds-figure')).toBe('$5.00');
}, 20_000);

test("Store scope counts the store's POS orders once the read lands, as v2 does", async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [storeOrder({
    id: '900', totalMinor: 2500, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }],
    refunds: [{ id: 'r1', amountMinor: 500 }],
  })], hasMore: false, total: 1 }));
  await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  expect(text('hero-orders')).toBe('1');
  expect(screen.queryByTestId('hero-store-line')).toBeNull();
  expect(text('hero-refunded')).toBe("Refunded: $5.00 · counted on each order's day");
  expect(text('card-refunds-figure')).toBe('$5.00');
  expect(text('card-refunds-kept')).toBe('80.0%');
  const at = new Date(); const [y, m, d] = [at.getFullYear(), at.getMonth(), at.getDate()];
  expect(listOrders.mock.calls[0][1]).toMatchObject({
    createdVia: 'woocommerce-pos', dateRange: { after: new Date(y, m, d - 1).toISOString(), before: new Date(y, m, d + 1).toISOString() },
  });
  expect(listOrders.mock.calls[0][1]).not.toHaveProperty('status');
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$28.00'));
  expect(text('hero-orders')).toBe('2');
  await printSummary();
  expect(text('sales-summary-scope')).toBe(`Today · ${stores[0].name} · Everyone`);
  expect(text('sales-summary-sales-row-refunds')).toContain('Refunded');
  expect(text('sales-summary-sales-row-refunds')).toContain('5.00');
  await choose('cashier', '2');
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
}, 20_000);

test('the Refunds card opens its table from the store orders, exports it, and closes it when the scope leaves the store', async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [storeOrder({
    id: '900', reference: '1042', totalMinor: 2500, refunds: [{ id: 'r1', amountMinor: 500, reason: 'Broken' }],
  })], hasMore: false, total: 1 }));
  await setup({ connector: storeConnector(listOrders) });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:refunds-test');
    static revokeObjectURL = vi.fn();
  });
  const anchors: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { anchors.push(this); });
  fireEvent.click(await screen.findByTestId('card-refunds-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(text('sales-table-scope')).toBe(`Today · ${stores[0].name}`);
  for (const cell of ['#1042', 'Broken', '$5.00']) expect(table.getByTestId('sales-table-row-store:900:r1').textContent).toContain(cell);
  expect(text('sales-table-total')).toContain(text('card-refunds-figure'));
  fireEvent.click(table.getByTestId('sales-table-export'));
  const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
  expect(await blob.text()).toBe('"Order","Reason","Amount"\r\n"#1042","Broken","$5.00"\r\n"Refunded","","$5.00"');
  expect(anchors[0].download).toMatch(/^sales-refunds-(\d{4}-\d{2}-\d{2})-\1\.csv$/);
  // A till's own sales know no refunds: the table goes with its card, and does not come back with it.
  await choose('scope', 'till');
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  await choose('scope', 'store');
  await screen.findByTestId('card-refunds-open');
  expect(screen.queryByTestId('sales-table')).toBeNull();
}, 20_000);

test('under Store scope a refused sale replaced after the shown period is not "Not accepted" in that period', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const listOrders = vi.fn(async () => ({ orders: [storeOrder({
      id: '900', totalMinor: 2500, placedAt: new Date(2026, 9, 5, 12).toISOString(),
      payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }],
    })], hasMore: false, total: 1 }));
    const app = await setup({ connector: storeConnector(listOrders) });
    await salesAt(app, [new Date(2026, 9, 5, 10), new Date(2026, 9, 6, 9)]);
    const [first, second] = await app.orders.find({ sort: [{ createdAt: 'asc' }] }).exec();
    await waitFor(async () => expect((await app.orders.findOne(first.id).exec())?.syncStatus).toBe('applied'));
    await act(async () => { await first.incrementalPatch({ syncStatus: 'rejected' }); });
    await choosePeriod('yesterday');
    await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
    await screen.findByTestId('hero-not-accepted');
    await act(async () => { await second.incrementalPatch({ saleId: first.id }); });
    await waitFor(() => expect(screen.queryByTestId('hero-not-accepted')).toBeNull());
  } finally { vi.useRealTimers(); }
}, 20_000);

test("This till shows the till's own sales and no store line", async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [storeOrder({
    id: '900', totalMinor: 2500, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }],
    refunds: [{ id: 'r1', amountMinor: 500 }],
  })], hasMore: false, total: 1 }));
  const app = await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  await choose('scope', 'till');
  await waitFor(() => expect(within(screen.getByTestId('reports-hero')).getByText('No sales yet today.')).not.toBeNull());
  expect(screen.queryByTestId('hero-store-line')).toBeNull();
  expect(screen.queryByTestId('hero-refunded')).toBeNull();
  expect(screen.queryByTestId('card-refunds')).toBeNull();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  await printSummary();
  expect(text('sales-summary-scope')).toBe(`Today · ${app.register.registerName} · Everyone`);
}, 20_000);

test("a store read that fails keeps the till's figures under a line", async () => {
  const listOrders = vi.fn(async () => { throw new Error('offline'); });
  const app = await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-store-line')).toBe("Store unreachable: this till's sales only"));
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  await printSummary();
  expect(text('sales-summary-scope')).toBe(`Today · ${app.register.registerName} · Everyone`);
}, 20_000);

test('the progress line shows while the store is read', async () => {
  const listOrders = vi.fn(() => new Promise<never>(() => {}));
  await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-store-line')).toBe('Reading store orders 0'));
}, 20_000);

test('under Store, an order left out in the Orders table leaves the store figures, and the table names this till', async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [storeOrder({
    id: '900', totalMinor: 2500, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }],
    refunds: [{ id: 'r1', amountMinor: 500 }],
  })], hasMore: false, total: 1 }));
  const app = await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$28.00'));
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  await screen.findByTestId('sales-table');
  expect(text('sales-table-scope')).toBe(`Today · ${app.register.registerName}`);
  const id = (await app.orders.find().exec())[0].id;
  fireEvent.click(screen.getByTestId(`orders-panel-tick-${id}`));
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  expect(text('hero-orders')).toBe('1');
}, 20_000);

test("under Store, products and categories keep this till's totals and name, and a chosen cashier's print names the store", async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [storeOrder({
    id: '900', totalMinor: 2500, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }],
    refunds: [{ id: 'r1', amountMinor: 500 }],
  })], hasMore: false, total: 1 }));
  const app = await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$28.00'));
  expect(text('card-categories-figure')).toBe('$3.00');
  fireEvent.click(screen.getByTestId('card-categories-open'));
  await screen.findByTestId('sales-table');
  expect(text('sales-table-scope')).toBe(`Today · ${app.register.registerName}`);
  fireEvent.click(screen.getByTestId('sales-table-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  await choose('cashier', '2');
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  await printSummary();
  expect(text('sales-summary-scope')).toBe(`Today · ${stores[0].name} · Paul`);
}, 20_000);

test("under Store, a chosen cashier's figures include orders from other tills", async () => {
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [
    storeOrder({ id: '900', cashierId: '2', totalMinor: 2500, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }] }),
    storeOrder({ id: '901', cashierId: '9', totalMinor: 1000, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 1000 }] }),
  ], hasMore: false, total: 2 }));
  await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-total')).toBe('$35.00'));
  await choose('cashier', '2');
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  expect(text('hero-orders')).toBe('1');
}, 20_000);

/** A completed order of $10.00, a pending one of $30.00 and a refunded one that gave $5.00 back. */
const statusRead = () => vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [
  storeOrder({ id: '900', totalMinor: 1000, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 1000 }] }),
  storeOrder({ id: '901', status: 'pending', totalMinor: 3000 }),
  storeOrder({ id: '902', status: 'refunded', totalMinor: 500, payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 500 }], refunds: [{ id: 'r1', amountMinor: 500 }] }),
], hasMore: false, total: 3 }));
/** The scope line the summary would print now. */
async function summaryLine() {
  fireEvent.click(screen.getByTestId('reports-print-summary'));
  await screen.findByTestId('sales-summary-print');
  const [line, description] = [text('sales-summary-scope'), text('print-sheet-description')];
  expect(description).toBe(line);
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-summary-print')).toBeNull());
  return line;
}

test('the status chip counts every status or, cleared, completed and processing again, with one store read', async () => {
  const listOrders = statusRead();
  await setup({ connector: storeConnector(listOrders) });
  await waitFor(() => expect(text('hero-total')).toBe('$10.00'));
  expect(text('hero-chip-status')).toBe('Completed & processing');
  expect(screen.getByTestId('hero-chip-status-icon')).not.toBeNull();
  expect(within(screen.getByTestId('hero-chips')).getAllByTestId(/^hero-chip-\w+$/).map(chip => chip.getAttribute('data-testid')))
    .toEqual(['hero-chip-cashier', 'hero-chip-status', 'hero-chip-scope']);
  fireEvent.click(screen.getByTestId('hero-chip-status'));
  expect((await screen.findByTestId('hero-status-menu-hint')).textContent).toBe('Every status adds pending and on hold');
  fireEvent.click(screen.getByTestId('hero-status-all'));
  await waitFor(() => expect(text('hero-total')).toBe('$40.00'));
  expect(text('hero-chip-status')).toBe('Every status');
  expect(text('hero-orders')).toBe('2');
  expect(text('card-payments-donut-row-unpaid-value')).toBe('$30.00');
  expect(text('card-refunds-figure')).toBe('$5.00');
  fireEvent.click(screen.getByTestId('hero-chip-status-clear'));
  await waitFor(() => expect(text('hero-total')).toBe('$10.00'));
  expect(text('hero-chip-status')).toBe('Completed & processing');
  expect(text('hero-orders')).toBe('1');
  expect(screen.queryByTestId('card-payments-donut-row-unpaid-value')).toBeNull();
  expect(text('card-refunds-figure')).toBe('$5.00');
  expect(listOrders).toHaveBeenCalledTimes(1);
}, 20_000);

test('This till has no status chip, and back under Store the choice still stands', async () => {
  const app = await setup({ connector: storeConnector(statusRead()) });
  await choose('status', 'all');
  await waitFor(() => expect(text('hero-total')).toBe('$40.00'));
  await choose('scope', 'till');
  expect(screen.queryByTestId('hero-chip-status')).toBeNull();
  await waitFor(() => expect(text('hero-total')).toBe('$0.00'));
  expect(await summaryLine()).toBe(`Today · ${app.register.registerName} · Everyone`);
  await choose('scope', 'store');
  expect(text('hero-chip-status')).toBe('Every status');
  await waitFor(() => expect(text('hero-total')).toBe('$40.00'));
}, 20_000);

test("with every status chosen, a store read that fails keeps the till's figures and its summary scope", async () => {
  const app = await setup({ connector: storeConnector(vi.fn(async () => { throw new Error('offline'); })) });
  await choose('status', 'all');
  expect(text('hero-chip-status')).toBe('Every status');
  await waitFor(() => expect(text('hero-store-line')).toBe("Store unreachable: this till's sales only"));
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  expect(await summaryLine()).toBe(`Today · ${app.register.registerName} · Everyone`);
}, 20_000);

test('the summary names every status at the end of its scope, and nothing more in the default mode', async () => {
  await setup({ connector: storeConnector(statusRead()) });
  await waitFor(() => expect(text('hero-total')).toBe('$10.00'));
  expect(await summaryLine()).toBe(`Today · ${stores[0].name} · Everyone`);
  await choose('status', 'all');
  await waitFor(() => expect(text('hero-total')).toBe('$40.00'));
  expect(await summaryLine()).toBe(`Today · ${stores[0].name} · Everyone · Every status`);
}, 20_000);

/** Opens each card's table, exports it, and returns the scope line and the file name, its days checked and written <day>. */
async function tableNames(ids: string[]) {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:status-test');
    static revokeObjectURL = vi.fn();
  });
  const anchors: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { anchors.push(this); });
  const names: (string | null)[][] = [];
  for (const id of ids) {
    const table = await openCardTable(`card-${id}-open`);
    fireEvent.click(screen.getByTestId('sales-table-export'));
    names.push([text('sales-table-scope'), anchors[names.length].download.replace(/(\d{4}-\d{2}-\d{2})-\1\.csv$/, '<day>-<day>.csv')]);
    await table.close();
  }
  return names;
}

test('with every status chosen, the tables that count it say so in their scope and file name, and the others do not', async () => {
  const app = await setup({ connector: storeConnector(statusRead()) });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$13.00'));
  const store = `Today · ${stores[0].name}`;
  expect(await tableNames(['payments'])).toEqual([[store, 'sales-payments-<day>-<day>.csv']]);
  await choose('status', 'all');
  await waitFor(() => expect(text('hero-total')).toBe('$43.00'));
  expect(text('hero-chip-status')).toBe('Every status');
  expect(await tableNames(['products', 'refunds'])).toEqual([
    [`Today · ${app.register.registerName}`, 'sales-products-<day>-<day>.csv'],
    [store, 'sales-refunds-<day>-<day>.csv'],
  ]);
  const counting = ['payments', 'where-sold', 'cashiers', 'taxes'];
  expect(await tableNames(counting)).toEqual(counting.map(id => [`${store} · Every status`, `sales-${id}-every-status-<day>-<day>.csv`]));
}, 20_000);

test("under Store with every status chosen, the Brands table is this till's sales in its scope and file name", async () => {
  const app = await setup({ connector: storeConnector(statusRead()), synced: brandedProducts });
  await payCash();
  await choose('status', 'all');
  await waitFor(() => expect(text('hero-total')).toBe('$43.00'));
  expect(text('card-brands-figure')).toBe('$3.00');
  expect(await tableNames(['brands'])).toEqual([[`Today · ${app.register.registerName}`, 'sales-brands-<day>-<day>.csv']]);
  const table = await openCardTable('card-brands-open');
  expect(table.hasText('Sales by brand')).toBe(true);
  expect(table.rows).toEqual([['sales-table-row-51', 'Zenith', '1', '$3.00', '100.0%']]);
}, 20_000);

test("under Store, the product cards name the till their table names, and under Till they name none", async () => {
  const app = await setup({ connector: storeConnector(statusRead()), synced: brandedProducts });
  const cardSources = () => screen.queryAllByTestId(/^card-.*-source$/).map(line => [line.getAttribute('data-testid'), line.textContent]);
  await waitFor(() => expect(text('hero-total')).toBe('$10.00'));
  expect(text('card-products-empty')).toBe('No sales on this till in this period');
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$13.00'));
  const till = app.register.registerName;
  expect(await tableNames(['products'])).toEqual([[`Today · ${till}`, 'sales-products-<day>-<day>.csv']]);
  expect(cardSources()).toEqual(['products', 'categories', 'brands'].map(id => [`card-${id}-source`, till]));
  await choose('scope', 'till');
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  expect(cardSources()).toEqual([]);
}, 20_000);

test('with every status chosen, a store read that fails leaves the payments table its till scope and file name', async () => {
  const app = await setup({ connector: storeConnector(vi.fn(async () => { throw new Error('offline'); })) });
  await choose('status', 'all');
  expect(text('hero-chip-status')).toBe('Every status');
  await waitFor(() => expect(text('hero-store-line')).toBe("Store unreachable: this till's sales only"));
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  expect(await tableNames(['payments'])).toEqual([[`Today · ${app.register.registerName}`, 'sales-payments-<day>-<day>.csv']]);
}, 20_000);

test('with every status chosen, the printed payments table carries the scope line of its dialog', async () => {
  await setup({ connector: storeConnector(statusRead()) });
  await choose('status', 'all');
  await waitFor(() => expect(text('hero-total')).toBe('$40.00'));
  expect(text('hero-chip-status')).toBe('Every status');
  fireEvent.click(screen.getByTestId('card-payments-open'));
  await screen.findByTestId('sales-table');
  const line = `Today · ${stores[0].name} · Every status`;
  expect(text('sales-table-scope')).toBe(line);
  expect((await printTable()).text).toContain(line);
}, 20_000);

test("every status counts yesterday's pending order in the comparison too", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 14, 30));
  try {
    const order = (id: string, day: number, totalMinor: number, status = 'completed') =>
      storeOrder({ id, status, totalMinor, placedAt: new Date(2026, 9, day, 10).toISOString() });
    await setup({ connector: storeConnector(vi.fn(async () => ({
      orders: [order('900', 6, 6000), order('901', 5, 1000), order('902', 5, 3000, 'pending')], hasMore: false, total: 3 }))) });
    await waitFor(() => expect(text('hero-delta')).toBe('+500.0% vs yesterday'));
    await choose('status', 'all');
    await waitFor(() => expect(text('hero-delta')).toBe('+50.0% vs yesterday'));
    expect(text('hero-orders-delta')).toBe('−1');
    expect(screen.getByTestId('sales-hour-1000').getAttribute('aria-label')).toBe('10:00 — today $60.00, 1 order; yesterday $40.00');
  } finally { vi.useRealTimers(); }
}, 20_000);

/** Presses `button` and checks its sheet: the document is shown and nothing prints, until the sheet's button prints that
 *  same document once. Returns the shown document's lines, less its Printed line. */
async function checkSheet(button: HTMLElement, kind: 'closure' | 'sales-summary', want: { title: string; description: string; label: string }) {
  const [previewId, printId] = kind === 'closure' ? ['closure-preview-document', 'closure-print-document'] : ['sales-summary-preview-print', 'sales-summary-print'];
  const lines = (id: string) => Array.from(screen.getByTestId(id).children, line => line.textContent ?? '').filter(line => !line.startsWith('Printed:'));
  const printed: string[][] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => { printed.push(lines(printId)); });
  fireEvent.click(button);
  const sheet = within(await screen.findByTestId('reports-print-sheet'));
  // A print on opening would come from a timer: let it run.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(print).not.toHaveBeenCalled();
  expect(sheet.getAllByRole('heading')[0].textContent).toBe(want.title);
  expect(sheet.getByTestId('print-sheet-description').textContent).toBe(want.description);
  expect(sheet.getByTestId('print-sheet-print').textContent).toBe(want.label);
  const preview = sheet.getByTestId(previewId);
  expect(preview.hasAttribute('data-print')).toBe(false);
  expect(getComputedStyle(preview).display).not.toBe('none');
  const shown = lines(previewId);
  // The browser's own print command prints this too, before the sheet's button is pressed.
  expect(lines(printId)).toEqual(shown);
  fireEvent.click(sheet.getByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printed).toEqual([shown]);
  await waitFor(() => expect(text('print-sheet-print')).toBe('Print again'));
  expect(print).toHaveBeenCalledTimes(1);
  return shown;
}

test("the session card's Print X-report opens the X-report in a sheet before it prints", async () => {
  const app = await setup();
  await openRegister();
  await payCash();
  await waitFor(() => expect(app.register.expected.cash).toBe(10300));
  await enterClosures();
  const shown = await checkSheet(screen.getByTestId('x-report-print'), 'closure', { title: 'X-report', description: app.register.registerName!, label: 'Print X-report' });
  // The cash expected in the drawer: the float and the sale.
  expect(shown.join()).toContain('Expected: $103.00');
}, 20_000);

test("the till strip's Print X-report opens the same sheet, which closes with the session", async () => {
  const app = await setup();
  await openRegister();
  const want = { title: 'X-report', description: app.register.registerName!, label: 'Print X-report' };
  expect((await checkSheet(screen.getByTestId('till-xreport'), 'closure', want))[0]).toContain('X report');
  await closeRegister('100.00');
  await waitFor(() => expect(screen.queryByTestId('reports-print-sheet')).toBeNull());
  await openRegister(false);
  await screen.findByTestId('till-xreport');
  expect(screen.queryByTestId('reports-print-sheet')).toBeNull();
}, 20_000);

test("the till strip's Print closure opens the Copy in a sheet before it prints", async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const shown = await checkSheet(await screen.findByTestId('till-reprint'), 'closure', { title: 'Closure', description: app.register.registerName!, label: 'Print closure' });
  expect(shown[0]).toContain('Closure #1');
  expect(shown).toContain('Copy');
}, 20_000);

test("the closure panel's Print closure opens the sheet over the panel, and Escape or Close leaves the panel open", async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  await enterClosures();
  fireEvent.click(await screen.findByTestId(`closure-open-${app.register.lastClosure!.id}`));
  await screen.findByTestId('closure-panel');
  const want = { title: 'Closure', description: app.register.registerName!, label: 'Print closure' };
  expect(await checkSheet(screen.getByTestId('closure-reprint'), 'closure', want)).toContain('Copy');
  fireEvent.keyDown(screen.getByTestId('reports-print-sheet'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('reports-print-sheet')).toBeNull());
  expect(screen.getByTestId('closure-panel')).not.toBeNull();
  // Opened again, the button has its first label back.
  fireEvent.click(screen.getByTestId('closure-reprint'));
  expect((await screen.findByTestId('print-sheet-print')).textContent).toBe('Print closure');
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('reports-print-sheet')).toBeNull());
  expect(screen.getByTestId('closure-panel')).not.toBeNull();
}, 20_000);

test('Print summary opens the summary in a sheet under its own test ids before it prints', async () => {
  const app = await setup();
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe('$3.00'));
  await checkSheet(screen.getByTestId('reports-print-summary'), 'sales-summary',
    { title: 'Sales summary', description: `Today · ${app.register.registerName} · Everyone`, label: 'Print summary' });
  expect(text('sales-summary-preview-total')).toBe('Total sales — 1 — $3.00');
  // With the print mounted beside the preview, no id is on screen twice.
  const ids = screen.getAllByTestId(/^sales-summary/).map(node => node.getAttribute('data-testid'));
  expect(new Set(ids).size).toBe(ids.length);
}, 20_000);

test("closing the summary's sheet, with Close or Escape, takes its print document away and prints nothing", async () => {
  await setup();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const hidden = () => screen.getByTestId('reports-hero').closest('[data-print="hide"]') !== null;
  const openSheet = async () => {
    fireEvent.click(screen.getByTestId('reports-print-summary'));
    await screen.findByTestId('sales-summary-print');
    expect(hidden()).toBe(true);
  };
  const closed = async () => {
    await waitFor(() => expect(screen.queryByTestId('reports-print-sheet')).toBeNull());
    await waitFor(() => expect(screen.queryByTestId('sales-summary-print')).toBeNull());
    expect(hidden()).toBe(false);
  };
  await openSheet();
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  await closed();
  await openSheet();
  fireEvent.keyDown(screen.getByTestId('reports-print-sheet'), { key: 'Escape' });
  await closed();
  // A print on opening or closing would come from a timer: let it run.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(print).toHaveBeenCalledTimes(1);
}, 20_000);

test("closing the summary's sheet right after Print cancels that print; the next one prints once", async () => {
  await setup();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  // The print's timer cannot run between two synchronous events; then it gets its time.
  const pressPrint = async () => {
    fireEvent.click(screen.getByTestId('reports-print-summary'));
    fireEvent.click(await screen.findByTestId('print-sheet-print'));
  };
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  for (const close of [
    () => fireEvent.click(screen.getByTestId('print-sheet-close')),
    () => fireEvent.click(screen.getByTestId('print-sheet-x')),
    () => fireEvent.keyDown(screen.getByTestId('reports-print-sheet'), { key: 'Escape' }),
  ]) {
    await pressPrint();
    close();
    await settle();
    expect(screen.queryByTestId('reports-print-sheet')).toBeNull();
    expect(print).not.toHaveBeenCalled();
  }
  await pressPrint();
  await settle();
  expect(print).toHaveBeenCalledTimes(1);
}, 20_000);

test("closing a sales table right after Print report cancels that print; the next one prints once", async () => {
  await setup();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const pressPrint = async () => {
    fireEvent.click(screen.getByTestId('card-payments-open'));
    fireEvent.click(within(await screen.findByTestId('sales-table')).getByTestId('detail-panel-print'));
  };
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  await pressPrint();
  fireEvent.click(screen.getByTestId('sales-table-close'));
  await settle();
  expect(screen.queryByTestId('sales-table')).toBeNull();
  expect(print).not.toHaveBeenCalled();
  await pressPrint();
  await settle();
  expect(print).toHaveBeenCalledTimes(1);
}, 20_000);

test.each([
  ['throws', () => { throw new Error('blocked'); }, 'The report did not print: blocked'],
  ['is missing', undefined, 'This browser cannot open the print dialog.'],
])('the Sales summary sheet: a window.print that %s leaves the first label and says why; a print that ran says Print again', async (_, broken, title) => {
  await setup();
  fireEvent.click(screen.getByTestId('reports-print-summary'));
  dismissToast();
  vi.stubGlobal('print', broken);
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(getToasts()).toEqual([expect.objectContaining({ title, type: 'error' })]));
  await act(async () => {});
  expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print summary');
  dismissToast();
  const print = vi.fn();
  vi.stubGlobal('print', print);
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await waitFor(() => expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print again'));
  expect(print).toHaveBeenCalledTimes(1);
  expect(getToasts()).toEqual([]);
}, 20_000);

const CARDS = ['orders', 'payments', 'where-sold', 'products', 'categories', 'cashiers', 'taxes'];
const cardsShown = () => CARDS.filter(id => screen.queryByTestId(`card-${id}`));
const bars = () => screen.queryAllByTestId('error-boundary-fallback-message').map(bar => bar.textContent);

test('a broken card shows one bar in its place, and another cashier, scope or status choice draws it again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await setup();
  broken.parts.add('card');
  await payCash();
  await waitFor(() => expect(bars()).toEqual(['broken card']));
  expect(text('hero-total')).toBe('$3.00');
  expect(cardsShown()).toEqual(CARDS.filter(id => id !== 'cashiers'));
  broken.parts.clear();
  await choose('cashier', '2');
  expect(bars()).toEqual([]);
  expect(cardsShown()).toEqual(CARDS);
  broken.parts.add('card');
  await choose('scope', 'till');
  expect(bars()).toEqual(['broken card']);
  broken.parts.clear();
  await choose('scope', 'store');
  expect(bars()).toEqual([]);
  expect(text('card-cashiers-donut-row-2-value')).toBe('$3.00');
  broken.parts.add('card');
  await choose('status', 'all');
  expect(bars()).toEqual(['broken card']);
  broken.parts.clear();
  await choose('status', 'done');
  expect(bars()).toEqual([]);
}, 20_000);

test('a broken card keeps its own bar when the columns change', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const day = presetRange('today', new Date(), 'device');
  const { today } = salesRoom([], { now: new Date(), currency: 'USD', range: day, preset: 'today', comparison: day });
  // Only the Payments card reads `byMethod`.
  render(<ReportCards period={{ ...today, byMethod: null as never }} money={String} moneyWhole={String} onOpenTable={() => {}} />);
  const section = screen.getByTestId('reports-period-section') as HTMLElement & { __reactLayoutHandler(event: object): void };
  for (const width of [1200, 700, 400]) {
    act(() => section.__reactLayoutHandler({ nativeEvent: { layout: { width } } }));
    expect(bars()).toHaveLength(1);
    expect(cardsShown()).toEqual(CARDS.filter(id => id !== 'payments'));
  }
});

test('a broken hero shows one bar above the seven cards, and another scope draws it again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken.parts.add('hero');
  await setup();
  expect(bars()).toEqual(['broken hero']);
  expect(cardsShown()).toEqual(CARDS);
  broken.parts.clear();
  await choose('scope', 'till');
  expect(bars()).toEqual([]);
  expect(text('hero-total')).toBe('$0.00');
}, 20_000);

test('a broken table shows the bar above the room, and Dismiss closes it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken.parts.add('table');
  await setup();
  fireEvent.click(screen.getByTestId('card-payments-open'));
  expect(bars()).toEqual(['broken table']);
  expect(screen.getByTestId('error-boundary-fallback').nextElementSibling).toBe(screen.getByTestId('reports-sales-room'));
  expect(cardsShown()).toEqual(CARDS);
  fireEvent.click(screen.getByTestId('error-boundary-fallback-dismiss'));
  expect(bars()).toEqual([]);
  fireEvent.click(screen.getByTestId('card-taxes-open'));
  expect(await screen.findByTestId('sales-table')).not.toBeNull();
  expect(bars()).toEqual([]);
}, 20_000);

test('a broken closures list shows the bar under its scope row, and another cashier draws it again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken.parts.add('closures');
  await setup();
  await enterClosures();
  expect(bars()).toEqual(['broken closures']);
  expect(screen.queryByTestId('reports-closures')).toBeNull();
  expect(screen.getByTestId('reports-back-sales')).not.toBeNull();
  broken.parts.clear();
  await choose('cashier', '2');
  expect(bars()).toEqual([]);
  expect(screen.getByTestId('reports-closures')).not.toBeNull();
}, 20_000);

test('a table cell React cannot draw shows the bar in the sheet, and Dismiss closes it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = await setup();
  await payCash();
  const [order] = await app.orders.find().exec();
  const [line] = order.toMutableJSON().lines;
  // The fifth product by amount: the card draws four, so only the table reads its name.
  const lines = [500, 400, 300, 200, 100].map((netMinor, index) => ({ ...line, productId: `p${index}`, variantId: `v${index}`, netMinor,
    name: (index === 4 ? { en: 'Tea' } : `Product ${index}`) as string }));
  await act(async () => { await order.incrementalPatch({ lines }); });
  await waitFor(() => expect(screen.getByTestId('card-products-row-3')).not.toBeNull());
  fireEvent.click(screen.getByTestId('card-products-open'));
  const sheet = within(await screen.findByTestId('sales-table'));
  expect(sheet.getByTestId('error-boundary-fallback-message').textContent).toContain('not valid as a React child');
  expect(bars()).toHaveLength(1);
  expect(screen.getByTestId('reports-sales-room')).not.toBeNull();
  expect(cardsShown()).toEqual(CARDS);
  fireEvent.click(sheet.getByTestId('error-boundary-fallback-dismiss'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  expect(bars()).toEqual([]);
  fireEvent.click(screen.getByTestId('card-taxes-open'));
  expect(within(await screen.findByTestId('sales-table')).getByTestId('sales-table-total')).not.toBeNull();
  expect(bars()).toEqual([]);
}, 20_000);

test('a closure panel React cannot draw shows the bar in the panel, and Dismiss closes it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // The list writes the closer's name into a string; only the panel draws it as it is.
  const me = loadSession()!;
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 5, uuid: 'ann', displayName: { en: 'Ann' } as never } } }] });
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const { breakdowns } = app.register.lastClosure!;
  await copyClosure(app, 'ann', { number: 2, closed_by: '5', breakdowns: { ...breakdowns, closed_by_name: '',
    labels: { ...(breakdowns.labels as Record<string, unknown>), closed_by_name: '' } } });
  await enterClosures();
  fireEvent.click(await screen.findByTestId('closure-open-ann'));
  const panel = within(await screen.findByTestId('closure-panel'));
  expect(panel.getByTestId('error-boundary-fallback-message').textContent).toContain('not valid as a React child');
  expect(bars()).toHaveLength(1);
  fireEvent.click(panel.getByTestId('error-boundary-fallback-dismiss'));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  expect(bars()).toEqual([]);
  expect(screen.getByTestId('closure-row-ann')).not.toBeNull();
}, 20_000);

test("Sales and Closures each have their own scroll view, so neither opens at the other's position", async () => {
  await setup();
  const sales = screen.getByTestId('reports-sales-room');
  await enterClosures();
  const closures = screen.getByTestId('reports-closures-room');
  expect(closures).not.toBe(sales);
  fireEvent.click(screen.getByTestId('reports-back-sales'));
  expect(await screen.findByTestId('reports-sales-room')).not.toBe(closures);
}, 20_000);

test('a closure whose figures cannot be worked out shows the bar with the list, and Dismiss closes it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const { breakdowns } = app.register.lastClosure!;
  // Only the panel's sums read the movements; the list does not.
  await copyClosure(app, 'odd', { number: 2, breakdowns: { ...breakdowns, movements: { id: 'm1' } } });
  await enterClosures();
  fireEvent.click(await screen.findByTestId('closure-open-odd'));
  await waitFor(() => expect(bars()).toHaveLength(1));
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  expect(screen.getByTestId('closure-row-odd')).not.toBeNull();
  fireEvent.click(screen.getByTestId('error-boundary-fallback-dismiss'));
  await waitFor(() => expect(bars()).toEqual([]));
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  expect(screen.getByTestId('closure-row-odd')).not.toBeNull();
}, 20_000);

const euFormat: StoreMoney['format'] = { position: 'left', thousandSeparator: '.', decimalSeparator: ',' };

// R2: the separators are the store's whatever the report's currency; only the money itself follows the currency.
test.each([
  ["the store's currency", stores[0].currency, '$3,00'],
  ['another currency', 'EUR', '$3.00'],
])("every table reads its shares in the store's number format, the report in %s", async (_, currency, amount) => {
  await setup({ synced: brandedProducts.slice(0, 1), storeMoney: { currency, format: euFormat } });
  await payCash();
  await waitFor(() => expect(text('hero-total')).toBe(amount));
  for (const [opener, row] of [
    ['card-payments-open', ['sales-table-row-cash', 'Cash', '1', amount, '100,0%']],
    ['card-where-sold-open', ['sales-table-row-store', 'In store', '1', amount, '100,0%']],
    ['card-categories-open', ['sales-table-row-25', 'Coffee', '1', amount, '100,0%']],
    ['card-brands-open', ['sales-table-row-51', 'Zenith', '1', amount, '100,0%']],
    ['card-products-open', ['sales-table-row-80', 'Espresso', '1', amount]],
  ] as const) {
    const table = await openCardTable(opener);
    expect(table.rows, opener).toEqual([row]);
    await table.close();
  }
  await openCardTable('card-payments-open');
  expect((await exportedLines())[1]).toBe(`"Cash","1","${amount}","100,0%"`);
}, 30_000);

// The Orders and Refunds tables count their rows, so only a period of over 999 shows the separator there.
test.each([
  ['card-products-open', 'All products1.234$3.702,00', '1.234 orders · $3.702,00'],
  ['sales-room-orders-open', 'Counted$3.702,00', '1.234 of 1.234 counted'],
  ['card-cashiers-open', 'Total1.234$3,00$3.702,00', '1.234 orders · $3.702,00'],
  ['card-taxes-open', 'Total$3.702,00$0,00$3.702,00', '1.234 orders · $3.702,00'],
  ['card-refunds-open', 'Refunded$12,34', '1.234 refunds · $12,34'],
])("the table behind %s counts in the store's number format", async (opener, total, status) => {
  const refunds = Array.from({ length: 1234 }, (_, index) => ({ id: `r${index}`, amountMinor: 1 }));
  const app = await setup({ storeMoney: { currency: stores[0].currency, format: euFormat },
    ...(opener === 'card-refunds-open' && { connector: storeConnector(async () => ({ orders: [storeOrder({ totalMinor: 1234, refunds })], hasMore: false, total: 1 })) }) });
  if (opener !== 'card-refunds-open') {
    await payCash();
    await waitFor(async () => expect((await app.orders.findOne().exec())?.syncStatus).toBe('applied'));
    const order = (await app.orders.findOne().exec())!.toMutableJSON();
    const copies = Array.from({ length: 1233 }, () => ({ ...order, id: crypto.randomUUID(), commandId: crypto.randomUUID() }));
    await act(async () => { expect((await app.orders.bulkInsert(copies)).error).toEqual([]); });
    await waitFor(() => expect(text('hero-orders')).toBe('1.234'), { timeout: 10_000 });
  }
  fireEvent.click(await screen.findByTestId(opener));
  await screen.findByTestId('sales-table');
  expect([text('sales-table-total'), text('sales-table-status')]).toEqual([total, status]);
}, 60_000);

test("the printed summary counts in the store's number format", () => {
  const day = presetRange('today', new Date(), 'device');
  const { today } = salesRoom([], { now: new Date(), currency: 'USD', range: day, preset: 'today', comparison: day });
  const period = { ...today, count: 1235, items: 1234, refundsByDay: true as const, refundedMinor: 500 };
  render(
    <StoreMoneyContext.Provider value={{ currency: 'USD', format: euFormat }}>
      <SalesSummaryPrint storeName="Shop" scope="Today" date="Today" period={period} money={String} cashierName={String} />
    </StoreMoneyContext.Provider>,
  );
  expect(text('sales-summary-orders-row-items')).toBe('Items sold — 1.234');
  expect(text('sales-summary-sales-row-orders')).toBe('Orders — 1.235');
  // W-5: the note is drawn once.
  expect(screen.getAllByText(BASIS)).toEqual([screen.getByTestId('sales-summary-note')]);
});

test('an open X-report and an open closure print close when the right to see expected cash goes, and the export goes too', async () => {
  const app = await setup({ rights: SIGHTED, synced: [] });
  await openRegister();
  fireEvent.click(screen.getByTestId('till-xreport'));
  expect(await screen.findByTestId('reports-print-sheet')).not.toBeNull();
  expect((await screen.findByTestId('closure-print-document')).textContent).toContain('Expected: $100.00');
  app.setRights(BLIND);
  expect(app.register.blind).toBe(true);
  await waitFor(() => expect(screen.queryByTestId('reports-print-sheet')).toBeNull());
  expect(screen.queryByTestId('closure-print-document')).toBeNull();
  expect(screen.queryByTestId('till-xreport')).toBeNull();
  app.setRights(SIGHTED);
  await closeRegister('100.00');
  await enterClosures();
  expect(screen.getByTestId('closures-csv')).not.toBeNull();
  fireEvent.click(await screen.findByTestId(`closure-open-${app.register.lastClosure!.id}`));
  fireEvent.click(await screen.findByTestId('closure-reprint'));
  expect(await screen.findByTestId('reports-print-sheet')).not.toBeNull();
  app.setRights(BLIND);
  await waitFor(() => expect(screen.queryByTestId('reports-print-sheet')).toBeNull());
  expect(screen.queryByTestId('closure-print-document')).toBeNull();
  expect(screen.queryByTestId('closure-reprint')).toBeNull();
  expect(screen.queryByTestId('closures-csv')).toBeNull();
  expect(screen.getByTestId('closures-scope-row')).not.toBeNull();
}, 20_000);

test('an open sales summary stays when the right to see expected cash goes', async () => {
  const app = await setup({ rights: SIGHTED, synced: [] });
  fireEvent.click(await screen.findByTestId('reports-print-summary'));
  expect(await screen.findByTestId('reports-print-sheet')).not.toBeNull();
  app.setRights(BLIND);
  await act(async () => {});
  expect(app.register.blind).toBe(true);
  expect(screen.getByTestId('reports-print-sheet')).not.toBeNull();
}, 20_000);

/** A connector with no store orders, whose closures are `list`'s. */
function closuresConnector(list: ClosuresList | TallyConnector['closures']) {
  const connector = storeConnector(async () => ({ orders: [], hasMore: false, total: 0 }), async () => ({ refunds: [], orphans: [], hasMore: false }));
  return Object.assign(connector, { closures: typeof list === 'function' ? closureReads(list) : list });
}

/** Another till's closure of this morning, by Ann: $50.00 float, $120.00 expected, $121.00 counted. */
function storeClosure(over: Partial<StoreClosure> = {}): StoreClosure {
  const at = (hour: number) => new Date(new Date().setHours(hour, 0, 0, 0)).toISOString();
  return { id: 's1', number: 7, registerId: 'r9', sessionId: 'x9', reason: '', businessDay: dayBefore(0), openedAt: at(8), closedAt: at(9), closedBy: { id: '5', name: 'Ann' },
    openingFloat: { counted: 5000, expected: 5000 }, expected: { cash: 12000 }, counted: { cash: 12100 }, variance: { cash: 100 }, unsyncedCount: 0, printCount: 0, ...over };
}
const page = (...items: StoreClosure[]) => ({ items, hasMore: false });
const statNote = (id: string) => screen.getByTestId(`closure-stat-${id}`).nextSibling?.textContent;

test('store closures: read only while the room is shown, for its period, and again on the next visit', async () => {
  const list = vi.fn<ClosuresList>(async () => page());
  await setup({ connector: closuresConnector(list) });
  await act(async () => {});
  expect(list).not.toHaveBeenCalled();
  await enterClosures();
  await screen.findByTestId('closures-empty');
  expect(list.mock.calls.map(([, query]) => query)).toEqual([{ registerId: undefined, after: dayBefore(0), before: dayBefore(0), page: 1, perPage: 50 }]);
  fireEvent.click(screen.getByRole('button', { name: 'Sales' }));
  await screen.findByTestId('reports-hero');
  expect(list).toHaveBeenCalledTimes(1);
  await enterClosures();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
}, 20_000);

test("store closures: another till's closure is listed, summed and exported beside ours", async () => {
  const app = await setup({ connector: closuresConnector(async () => page(storeClosure())) });
  await openRegister();
  await closeRegister('98.00');
  await enterClosures();
  await screen.findByTestId('closure-row-s1');
  const name = app.register.registerName;
  expect(screen.getAllByTestId(/^closure-title-/).map(title => title.textContent)).toEqual([`Closure 1 · ${name}`, 'Closure 7 · Another register']);
  expect(text('closure-subline-s1')).toBe('08:00 → 09:00 · Ann');
  expect(text('closures-title')).toBe(`${stores[0].name} · All registers`);
  // Ours: $100.00 float and expected, $98.00 counted.
  expect(['discrepancy', 'sessions', 'cash-at-open', 'cash-activity', 'cash-at-close'].map(id => text(`closure-stat-${id}`)))
    .toEqual(['−$1.00', '2', '$150.00', '+$70.00', '$219.00']);
  expect(text(`closure-day-summary-${dayBefore(0)}`)).toBe('$219.00 counted · $1.00 short');
  act(() => dismissToast());
  const [header, ...data] = (await exportClosures()).csv.split('\r\n').map(line => line.split(',').map(cell => cell.slice(1, -1)));
  const column = (label: string) => data.map(cells => cells[header.indexOf(label)]);
  expect([column('Closure'), column('Register'), column('Closer')]).toEqual([['1', '7'], [name, 'Another register'], ['Paul', 'Ann']]);
  expect(getToasts()).toEqual([]);
}, 20_000);

test('store closures: the title names the one register that made every row', async () => {
  let registerId = '';
  const app = await setup({ connector: closuresConnector(async () => page(storeClosure({ registerId }))) });
  registerId = app.register.boundRegisterId!;
  await enterClosures();
  await screen.findByTestId('closure-row-s1');
  expect(text('closures-title')).toBe(`${stores[0].name} · ${app.register.registerName}`);
  expect(text('closure-title-s1')).toBe(`Closure 7 · ${app.register.registerName}`);
}, 20_000);

test("store closures: a store row opens the library's panel without print, our own row opens ours", async () => {
  const app = await setup({ connector: closuresConnector(async () => page(storeClosure())) });
  await openRegister();
  await closeRegister('100.00');
  await enterClosures();
  fireEvent.click(await screen.findByTestId('closure-open-s1'));
  await screen.findByTestId('closure-panel-figures');
  expect(text('closure-panel-scope')).toBe(`${stores[0].name} · Another register`);
  expect(text('closure-panel-expected-cash')).toBe('$120.00');
  expect(text('closure-panel-counted-cash')).toBe('$121.00');
  for (const id of ['closure-panel-print', 'closure-panel-recount', 'closure-reprint']) expect(screen.queryByTestId(id)).toBeNull();
  fireEvent.click(screen.getByTestId('closure-panel-close'));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  fireEvent.click(screen.getByTestId(`closure-open-${app.register.lastClosure!.id}`));
  expect(await screen.findByTestId('closure-reprint')).not.toBeNull();
  expect(screen.queryByTestId('closure-panel-figures')).toBeNull();
}, 20_000);

test('store closures: a blind till sees only what was counted', async () => {
  await setup({ rights: BLIND, connector: closuresConnector(async () => page(storeClosure())) });
  await enterClosures();
  expect((await screen.findByTestId('closure-counted-s1')).textContent).toBe('$121.00');
  for (const id of ['closure-expected-s1', 'closure-difference-s1', 'closure-result-s1', 'closure-stats', 'closures-csv']) expect(screen.queryByTestId(id)).toBeNull();
  fireEvent.click(screen.getByTestId('closure-open-s1'));
  const panel = await screen.findByTestId('closure-panel');
  expect(text('closure-panel-title')).toContain('7');
  expect(screen.queryByTestId('closure-panel-expected-cash')).toBeNull();
  expect(panel.textContent).not.toContain('120.00');
}, 20_000);

test('store closures: while the answer is out the room says loading, never that there are none', async () => {
  let answer!: (value: ReturnType<typeof page>) => void;
  await setup({ connector: closuresConnector(() => new Promise(resolve => { answer = resolve; })) });
  await enterClosures();
  expect(text('closures-loading')).toBe('Loading closures from the store…');
  expect(screen.queryByTestId('closures-empty')).toBeNull();
  await act(async () => { answer(page()); });
  expect(screen.queryByTestId('closures-loading')).toBeNull();
  expect(text('closures-empty')).toBe('No closures in this period');
}, 20_000);

// The real connector's read, against a store that answers every request with `status`.
test.each([[403, 'denied', 'The store does not let this cashier read its closures'], [401, 'error', "Could not load the store's closures"]])(
  'store closures: HTTP %i ends in %s', async (status, line, words) => {
    const connector = closuresConnector(createWooCommerceConnector().closures);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    await setup({ connector });
    await enterClosures();
    expect((await screen.findByTestId(`closures-${line}`)).textContent).toBe(words);
    expect(screen.queryByTestId('closures-retry') !== null).toBe(line === 'error');
    expect(screen.queryByTestId('closures-empty')).toBeNull();
  }, 20_000);

test('store closures: Try again after a failed read reads once more, and the line goes', async () => {
  const list = vi.fn<ClosuresList>(async () => page(storeClosure())).mockRejectedValueOnce(new Error('down'));
  await setup({ connector: closuresConnector(list) });
  await enterClosures();
  fireEvent.click(await screen.findByTestId('closures-retry'));
  await screen.findByTestId('closure-row-s1');
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('closures-error')).toBeNull();
  expect(screen.queryByTestId('closures-retry')).toBeNull();
}, 20_000);

test('store closures: offline our own stay, with a line that the store is not there', async () => {
  const list = vi.fn<ClosuresList>(async () => page(storeClosure()));
  const app = await setup({ connector: closuresConnector(list) });
  await openRegister();
  await closeRegister('100.00');
  vi.spyOn(onlineStatus, 'useIsOnline').mockReturnValue(false);
  await enterClosures();
  expect(text('closures-unavailable')).toBe('Closures from the store are unavailable offline');
  expect(screen.getByTestId(`closure-row-${app.register.lastClosure!.id}`)).not.toBeNull();
  expect(statNote('sessions')).toBe('0 open · 1 closed so far');
  expect(list).not.toHaveBeenCalled();
}, 20_000);

test('store closures: until the last page is read the sums are "so far" and the file says it is not whole', async () => {
  const list = vi.fn<ClosuresList>(async (_, query) => query?.page === 1 ? { items: [storeClosure()], hasMore: true } : page(storeClosure({ id: 's2', number: 6 })));
  await setup({ connector: closuresConnector(list) });
  await enterClosures();
  const more = await screen.findByTestId('closures-load-more');
  expect(more.textContent).toBe('Load more');
  expect(statNote('sessions')).toBe('0 open · 1 closed so far');
  expect(classesOf('closure-stat-discrepancy')).not.toContain('text-success');
  expect((await exportClosures()).days).toHaveLength(1);
  expect(getToasts().map(({ title }) => title)).toEqual(['The file holds only the closures loaded so far.']);
  act(() => dismissToast());
  fireEvent.click(more);
  await screen.findByTestId('closure-row-s2');
  expect(list.mock.calls.map(([, query]) => query?.page)).toEqual([1, 2]);
  expect(screen.queryByTestId('closures-load-more')).toBeNull();
  expect(statNote('sessions')).toBe('0 open · 2 closed');
  expect(classesOf('closure-stat-discrepancy')).toContain('text-success');
  fireEvent.click(screen.getByTestId('closures-csv'));
  expect(getToasts()).toEqual([]);
}, 20_000);

test('store closures: without a connector the room is as it was', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('99.00');
  await enterClosures();
  await screen.findByTestId(`closure-row-${app.register.lastClosure!.id}`);
  expect(screen.queryByTestId(/^closures-(loading|unavailable|denied|error|retry|load-more)$/)).toBeNull();
  expect(text('closures-title')).toBe(`${stores[0].name} · ${app.register.registerName}`);
  expect(text('closure-stat-discrepancy')).toBe('−$1.00');
  expect(classesOf('closure-stat-discrepancy')).toContain('text-destructive');
  expect(statNote('sessions')).toBe('0 open · 1 closed');
}, 20_000);

test.each(['period', 'cashier'])('store closures: another %s drops the rows at once, and the open panel with them', async what => {
  const list = vi.fn<ClosuresList>(() => new Promise(() => {})).mockResolvedValueOnce(page(storeClosure()));
  await setup({ connector: closuresConnector(list) });
  await enterClosures();
  fireEvent.click(await screen.findByTestId('closure-open-s1'));
  await screen.findByTestId('closure-panel-figures');
  if (what === 'cashier') await choose('cashier', '2');
  else {
    fireEvent.click(screen.getByTestId('reports-period'));
    fireEvent.click(await screen.findByTestId('reports-period-lastWeek'));
  }
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  expect(screen.queryByTestId('closure-row-s1')).toBeNull();
  expect(screen.getByTestId('closures-loading')).not.toBeNull();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
}, 20_000);
