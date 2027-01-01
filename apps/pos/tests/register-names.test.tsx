import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderEditSnapshot, StoreOrder } from '@tallyui/core';
import type { Closure, PosOrder, RegisterSession } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { ReportsScreen } from '../components/reports-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { OnlineStatusContext } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { memoryStorage } from './memory-storage';

vi.mock('uniwind', async original => ({ ...await original<typeof import('uniwind')>(), Uniwind: { setTheme: vi.fn() },
  useCSSVariable: (names: string | string[]) => Array.isArray(names) ? names.map(() => '#000000') : '#000000' }));
const FRONT = { id: 'front', name: 'Front Counter' };
const BACK = { id: 'back', name: 'Back Bar' };
// The till is at Back Bar now, whatever register its sales were made at. One object, as the context keeps its fields stable.
let till: Record<string, unknown>;
vi.mock('../lib/register/register-context', async original => ({
  ...await original<typeof import('../lib/register/register-context')>(), useRegister: () => till }));

// Midday, as in reports-screen.test.tsx: a run that crosses midnight would move today's rows to yesterday.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
  till = { enabled: true, boundRegisterId: BACK.id, registerName: BACK.name, registers: [FRONT, BACK], registerList: 'ready',
    session: null, lastClosure: null, blind: false, salesCount: 0, movements: [], expected: { cash: 0 } };
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Shop', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const text = (id: string) => screen.getByTestId(id).textContent;
/** An instant `days` before now. */
const ago = (days: number) => { const at = new Date(); at.setDate(at.getDate() - days); return at.toISOString(); };
const session = (register: { id: string }, over: Partial<RegisterSession> = {}): RegisterSession =>
  ({ id: `at-${register.id}`, register_id: register.id, status: 'closed', opened_at_gmt: ago(0), counted_float_minor: 0, ...over });
const closure = (register: { id: string; name: string }, over: Partial<Closure> = {}): Closure => ({
  id: `closure-${register.id}`, number: 4, session_id: `at-${register.id}`, register_id: register.id, closed_by: '2', opened_at: ago(0), closed_at: ago(0),
  till_expected: {}, expected: { cash: 0 }, counted: { cash: 0 }, variance: { cash: 0 },
  period_sales_total_minor: 0, period_refunds_total_minor: 0, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0,
  unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test', breakdowns: { register_name: register.name },
  order_ids: [], movement_ids: [], print_count: 0, ...over,
});
const vera = { id: '7', name: 'Vera Vat', email: 'vera@example.invalid' };
/** A sale the store has, made in the session at `register`; its own `registerId` is the till's, as every sale's. */
const sale = (register: { id: string }, id = 'sale', createdAt = ago(0)): PosOrder => ({
  id, createdAt, updatedAt: createdAt, currency: 'USD', pricesIncludeTax: false, sessionId: `at-${register.id}`, registerId: 'web',
  lines: [{ id: 'line', productId: '1', name: 'Tea', sku: 'T', quantity: 1, unitPriceMinor: 300, netMinor: 300, discountMinor: 0, taxLines: [] }],
  payments: [{ id: 'cash', method: 'cash', amountMinor: 300 }],
  customer: vera, subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: `command-${id}`,
  syncStatus: 'applied', serverRefs: { orderId: '901', totalMinor: 300 },
});
const storeOrder = (over: Partial<StoreOrder> = {}): StoreOrder => ({
  id: '901', reference: '901', status: 'completed', placedAt: ago(0), currency: 'USD', pricesIncludeTax: false, customer: null, lines: [], fees: [],
  shipping: [], coupons: [], taxLines: [], refunds: [], payments: [], discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 2500, ...over,
});

/** Mounts `node` over the real order store, with a closed session at each register of the store's list. */
async function start(node: (offline: boolean) => React.ReactNode, sales: PosOrder[] = []) {
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { outbox = useOutbox(); return null; }
  const storage = getRxStorageMemory();
  const transportFor = () => ({ send: () => new Promise<never>(() => {}) });
  const tree = (offline: boolean) => <SessionProvider><OutboxProvider storage={storage} transportFor={transportFor}>
    <Probe />{node(offline)}<PortalHost />
  </OutboxProvider></SessionProvider>;
  const { rerender } = render(tree(false));
  await waitFor(() => expect(outbox.enabled && outbox.orders).toBeTruthy());
  const { orders } = outbox as Extract<typeof outbox, { enabled: true }>;
  await act(async () => {
    await orders!.database.collections.register_sessions.bulkInsert((till.registers as { id: string }[]).map(register => session(register)));
    await orders!.bulkInsert(sales);
  });
  return { closures: orders!.database.collections.closures, goOffline: () => rerender(tree(true)) };
}

const reports = (sales: PosOrder[] = [], storeOrders?: StoreOrder[]) => {
  const connector = Object.assign(createWooCommerceConnector(),
    { listRefunds: undefined, listOrders: storeOrders && (async () => ({ orders: storeOrders, hasMore: false, total: storeOrders.length })) });
  const catalogue = { catalogue: { connector } as never, products: [], productsLoaded: true, status: 'ready' as const };
  const screenOf = () => <CatalogueContext.Provider value={catalogue}><ReportsScreen storeName="Shop" currency="USD" onBack={() => {}} /></CatalogueContext.Provider>;
  return start(screenOf, sales);
};
async function expectScopes(title: string, scope: string) {
  await waitFor(() => expect(text('reports-title')).toBe(`Shop · ${title}`));
  fireEvent.click(screen.getByTestId('reports-print-summary'));
  expect((await screen.findByTestId('print-sheet-description')).textContent).toBe(`Today · ${scope} · Everyone`);
  expect((await screen.findByTestId('sales-summary-scope')).textContent).toBe(`Today · ${scope} · Everyone`);
}

test.each<[string, () => PosOrder[], string, string]>([
  ['12: every sale at Front', () => [sale(FRONT), sale(FRONT, 'second')], '2', FRONT.name],
  ['13: one at Front, one at Back', () => [sale(FRONT), sale(BACK, 'second')], '2', 'This till'],
  ['14: today at Back, the day before at Front', () => [sale(BACK), sale(FRONT, 'second', ago(1))], '1', 'This till'],
])('the report of a till at Back Bar names the register of its sales, row %s', async (_row, sales, count, name) => {
  await reports(sales());
  await waitFor(() => expect(text('hero-orders')).toBe(count));
  await expectScopes(name, name);
  fireEvent.click(screen.getByTestId('card-payments-open'));
  expect((await screen.findByTestId('sales-table-scope')).textContent).toBe(`Today · ${name}`);
}, 20_000);

test('row 15: a report without sales names the register the till is at', async () => {
  await reports();
  await expectScopes(BACK.name, BACK.name);
}, 20_000);

test("row 16: over the store's figures the title says All registers and the summary names the store", async () => {
  await reports([], [storeOrder({ payments: [{ method: 'pos_cash', kind: 'cash', amountMinor: 2500 }] })]);
  await waitFor(() => expect(text('hero-total')).toBe('$25.00'));
  await expectScopes('All registers', 'Shop');
}, 20_000);

test('row 17: the Closures title names the one register of its closures', async () => {
  const { closures } = await reports();
  fireEvent.click(screen.getByTestId('till-closures'));
  expect(text('closures-title')).toBe('Shop · Back Bar');
  await act(async () => { await closures.insert(closure(FRONT)); });
  await waitFor(() => expect(text('closures-title')).toBe('Shop · Front Counter'));
  await act(async () => { await closures.insert(closure(BACK)); });
  await waitFor(() => expect(text('closures-title')).toBe('Shop · This till'));
}, 20_000);

test('row 17: a session open at Back counts beside a closure of Front, and its X-report names Back', async () => {
  till = { ...till, session: session(BACK, { id: 'open', status: 'open', opened_by: '2' }) };
  const { closures } = await reports();
  fireEvent.click(screen.getByTestId('till-closures'));
  await waitFor(() => expect(text('closures-title')).toBe('Shop · Back Bar'));
  await act(async () => { await closures.insert(closure(FRONT)); });
  await waitFor(() => expect(text('closures-title')).toBe('Shop · This till'));
  // The X-report shows the live session, so it keeps the bound register's name.
  fireEvent.click(screen.getAllByTestId('x-report-print')[0]);
  expect((await screen.findByTestId('print-sheet-description')).textContent).toBe('Back Bar');
  expect((await screen.findByTestId('closure-print-document')).textContent).toContain('Register: Back Bar');
}, 20_000);

test('row 18: a closure without a stamped name prints This till, not the register the till is at', async () => {
  const { closures } = await reports();
  fireEvent.click(screen.getByTestId('till-closures'));
  await act(async () => { await closures.insert(closure(FRONT, { breakdowns: {} })); });
  fireEvent.click(await screen.findByTestId('closure-open-closure-front'));
  await screen.findByTestId('closure-panel');
  fireEvent.click(screen.getByTestId('closure-reprint'));
  expect((await screen.findByTestId('print-sheet-description')).textContent).toBe('This till');
  for (const id of ['closure-preview-document', 'closure-print-document']) {
    const printed = (await screen.findByTestId(id)).textContent;
    expect(printed).toContain('Register: This till');
    expect(printed).not.toContain('Back Bar');
  }
}, 20_000);

const orders = (sales: PosOrder[], listed: StoreOrder[], buyer?: () => Promise<OrderEditSnapshot | null>) => {
  const history = { list: async () => ({ orders: listed, hasMore: false }), buyer };
  return start(offline => <OnlineStatusContext.Provider value={{ status: offline ? 'offline' : 'online-website-available' }}>
    <OrdersScreen onBack={() => {}} history={history} storeName="Shop" cashierName="Paul" />
  </OnlineStatusContext.Provider>, sales);
};
async function openStoreReceipt() {
  fireEvent.click(await screen.findByTestId('history-open-901'));
  fireEvent.click(await screen.findByTestId('order-modal-receipt'));
  await screen.findByTestId('receipt-print-area');
}
async function expectReceiptAt(name: string) {
  expect((await screen.findByTestId('receipt-register')).textContent).toBe(`Register: ${name}`);
  expect(text('receipt-print-area')).not.toContain('Back Bar');
}

test("row 19: a reprint names the register of its sale, and still does when the store's buyer arrives", async () => {
  let answer!: (buyer: OrderEditSnapshot) => void;
  const { goOffline } = await orders([sale(FRONT)], [], () => new Promise(resolve => { answer = resolve; }));
  fireEvent.click(await screen.findByTestId('order-open-sale'));
  // Offline the till's own copy is drawn while the buyer's read is still out.
  goOffline();
  await expectReceiptAt(FRONT.name);
  expect(text('receipt-print-area')).toContain('Customer: Vera Vat');
  await act(async () => { answer({ customer: { id: '12', label: '#12' }, billingAddress: { firstName: 'Tess', lastName: 'Town' }, taxIds: [] }); });
  expect(await screen.findByText('Customer: Tess Town')).not.toBeNull();
  await expectReceiptAt(FRONT.name);
}, 20_000);

test('row 20: a store order this till rang is named by its own sale, before the register the store records', async () => {
  await orders([sale(FRONT)], [storeOrder({ clientOrderId: 'sale', registerId: BACK.id })]);
  await openStoreReceipt();
  await expectReceiptAt(FRONT.name);
}, 20_000);

async function expectNoRegister() {
  // Long enough for the sessions, the closures and the sale behind it to be read.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
  expect(screen.queryByTestId('receipt-register')).toBeNull();
  expect(text('receipt-print-area')).not.toContain('Back Bar');
}

test('row 21: a store order with no sale here and no register names none', async () => {
  await orders([], [storeOrder()]);
  await openStoreReceipt();
  await expectNoRegister();
}, 20_000);

test("872b: a sale without a session names none, even when the store's list holds only the till's register", async () => {
  // Rung at Front, which the store has removed since: nothing here remembers it.
  till = { ...till, registers: [BACK] };
  const { sessionId: _none, ...unsessioned } = sale(FRONT);
  await orders([unsessioned], [storeOrder({ clientOrderId: 'sale' })]);
  await openStoreReceipt();
  await expectNoRegister();
}, 20_000);

test("row 22: a store order with a register of the store's list is named by it", async () => {
  await orders([], [storeOrder({ registerId: FRONT.id })]);
  await openStoreReceipt();
  await expectReceiptAt(FRONT.name);
}, 20_000);
