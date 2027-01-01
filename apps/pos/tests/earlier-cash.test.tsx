import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase, type RxStorage } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { EARLIER_CASH_NOT_RECORDED, EARLIER_CASH_STILL_OPEN, EARLIER_CASH_UNKNOWN_SESSION,
  EARLIER_CASH_NO_SESSION, EARLIER_CASH_SALE_FINISHED, startCounting, type CommandTransport, type Order } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext } from '../lib/online/online-status';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { REGISTER_ID } from '../lib/register/register-id';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { parkedCartMigrationStrategies, parkedCartSchema, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { dismissToast } from '../lib/toast/toast';
import forkList from './fixtures/fork-payment-methods.json';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { noTaxSettings } from './fixtures/store-settings';
import { setLineQuantity } from './cart-line-helpers';
import { memoryStorage } from './memory-storage';
import { parkedRow, parkedTabs } from './open-orders-helpers';
import { takeLeg } from './tender-helpers';

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 30_000 });
addRxPlugin(RxDBMigrationSchemaPlugin);

const connector = createWooCommerceConnector();
let storage: RxStorage<any, any>;
let parkedCarts: ParkedCartCollection;
let register: ReturnType<typeof useRegister>;
let outbox: ReturnType<typeof useOutbox>;
let send: ReturnType<typeof vi.fn<CommandTransport<OrderCreateEnvelope>['send']>>;

beforeEach(async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const db = await createRxDatabase({ name: `parked_${crypto.randomUUID()}`, storage, multiInstance: false });
  await db.addCollections({ parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies } });
  parkedCarts = db.collections.parked_carts as ParkedCartCollection;
  send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 1000 } })) }));
});
afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await parkedCarts.database.close();
});

function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
const cashierRef = '2';
function till(props: Partial<SaleScreenProps> | null) {
  return <OnlineStatusContext.Provider value={{ status: 'online-website-available' }}><SessionProvider>
    <OutboxProvider transportFor={() => ({ send })} storage={storage}>
      <RegisterProvider>
        <Probe />
        {props ? <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef={cashierRef} status="ready" onSignOut={() => {}}
          parkedCarts={parkedCarts} heldCartKey="held-test" {...props} /> : null}
        <PortalHost />
        <Toaster />
      </RegisterProvider>
    </OutboxProvider>
  </SessionProvider></OnlineStatusContext.Provider>;
}
const orders = () => (outbox as typeof outbox & { enabled: true }).orders!;

/** Mounts the whole app on `storage`, as a page load does, and waits for the open session (opened here the first time). */
async function openPage(props: Partial<SaleScreenProps> | null) {
  const view = render(till(props));
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId).toBeTruthy());
  const openSessions = await orders().database.collections.register_sessions.find({ selector: { status: 'open', register_id: register.boundRegisterId } }).exec();
  if (!openSessions.length) await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(register.saleSession?.id).toBeTruthy());
  return {
    /** Puts another page in the till's place, or the till back. */
    show: (shown: Partial<SaleScreenProps> | null) => view.rerender(till(shown)),
    /** Leaves the page: everything unmounts and the order database closes. */
    async close() {
      const { database } = orders();
      view.unmount();
      await waitFor(() => expect(database.closed).toBe(true));
    },
  };
}
async function drafts(): Promise<Array<Order & { live?: object }>> {
  const collection = orders().database.collections.drafts;
  return (await collection.find().exec()).map((doc: any) => JSON.parse(doc.data));
}
/** Waits until the open sale's draft holds the $10 and `paidMinor`: a test leaves the page only then. */
async function draftSaved(paidMinor = 0) {
  await waitFor(async () => expect((await drafts()).filter(draft => draft.live).map(draft => [draft.totalMinor,
    draft.payments.filter(p => p.takenAt && p.status !== 'voided').reduce((sum, p) => sum + p.amountMinor, 0)])).toEqual([[1000, paidMinor]]));
}
/** Two Espresso and one Cold Brew: $10. */
async function ringTen() {
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  setLineQuantity('Espresso', 2);
  fireEvent.click(screen.getByText('Cold Brew'));
  await screen.findByLabelText('Edit quantity of Cold Brew');
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
}

const books = () => orders().database.collections;
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const remove = () => fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
const confirm = () => click('checkout-cancel-confirm');

async function checkout(row: number, multiplePayments = true, readMethods?: () => Promise<Response>) {
  const page = await openPage({ multiplePayments: true });
  await ringTen();
  click('cart-checkout');
  await takeLeg(400, row === 11 ? 'pos_card' : 'pos_cash');
  await draftSaved(400);
  const yesterday = register.session!.id;
  const [sale] = await drafts();
  expect(sale.payments[0].sessionId).toBe(yesterday);
  if (row === 12) return page;
  await page.close();

  // Count with the sale saved and the till unmounted, as on leaving the sale page.
  const count = await openPage(null);
  const [doc] = await books().drafts.find().exec();
  if (row === 6 || row === 7) {
    const session = await books().register_sessions.findOne(yesterday).exec();
    if (row === 6) await session.incrementalPatch({ register_id: crypto.randomUUID() });
    else await session.remove();
  } else {
    if (row === 9) await doc.incrementalPatch({ data: JSON.stringify({ ...sale, payments: [] }) });
    if (row === 10) {
      Object.assign(sale.payments[0], { amountMinor: 1000, tenderedMinor: 2000, changeMinor: 1000 });
      await doc.incrementalPatch({ data: JSON.stringify(sale) });
    }
    const cash = row === 9 || row === 11 ? 10000 : row === 10 ? 11000 : 10400;
    await act(async () => { await register.actions.startCounting(); });
    await act(async () => { await register.actions.closeSession({ counted: { cash } }); });
    const [closure] = await books().closures.find().exec();
    expect(closure.expected.cash).toBe(cash);
    expect(closure.breakdowns.held_payments.map((p: any) => p.clientPaymentId)).toEqual(row === 9 ? [] : [sale.payments[0].id]);
    if (row === 9) await doc.incrementalPatch({ data: JSON.stringify(sale) });
  }
  await count.close();

  const today = await openPage(null);
  expect(register.session!.id).not.toBe(yesterday);
  if (readMethods) {
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/payment-methods') ? readMethods() : fetch(input, init));
  }
  today.show({ multiplePayments });
  await screen.findByTestId('cart-demoted');
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  click('cart-demoted-open');
  await screen.findByTestId('open-orders-list');
  fireEvent.click(parkedRow());
  await screen.findByLabelText('Edit quantity of Espresso');
  await draftSaved(row === 10 ? 1000 : 400);
  click('cart-checkout');
  await screen.findByTestId(/^checkout-remove-leg-/);
  if (row === 18) act(() => register.setSetting(false));
  return today;
}

async function check(paidOut: number, amounts: number[], kept = false, journalFailed = false) {
  await act(async () => {});
  const movements = await books().cash_movements.find().exec();
  expect(movements.map(m => [m.type, m.amountMinor, m.session_id])).toEqual(paidOut ? [['paid_out', paidOut, register.session!.id]] : []);
  await waitFor(() => expect(register.expected.cash).toBe(register.enabled ? 10000 - paidOut : undefined));
  await draftSaved(kept ? 400 : 0);
  const savedMovements = await books().cash_movements.find().exec();
  expect(savedMovements.map(m => [m.type, m.amountMinor, m.session_id])).toEqual(paidOut ? [['paid_out', paidOut, register.session!.id]] : []);
  const [{ payments }] = await drafts();
  expect(payments.map(p => [p.amountMinor, p.status === 'voided'])).toEqual(amounts.map((a, i) => [a, i > 0 || !kept]));
  const journal = await books().tender_voids.find().exec();
  expect(journal.map(v => v.paymentId).sort()).toEqual(journalFailed ? [] : payments.slice(kept ? 1 : 0).map(p => p.id).sort());
}

test.each([[1, 'Remove'], [2, 'Cancel'], [3, 'double Remove'], [9, 'uncounted'], [10, 'change'],
  [11, 'card'], [12, 'today'], [17, 'journal failure'], [18, 'sessions off']] as const)('row %i: %s', async (row, _name) => {
  await checkout(row);
  if (row === 17) vi.spyOn(books().tender_voids, 'bulkInsert').mockRejectedValueOnce(new Error('disk full'));
  if (row === 2) {
    click('checkout-cancel-payment');
    confirm();
  } else {
    remove();
    if (row === 3) remove();
  }
  await check(row === 10 ? 1000 : [9, 11, 12, 18].includes(row) ? 0 : 400, [row === 10 ? 1000 : 400], false, row === 17);
  if (row === 2) expect(screen.queryByTestId('cart-checkout')).not.toBeNull();
  else expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe('$10.00');
  if (row === 17) expect(screen.getByTestId('tender-void-error').textContent).toBe(
    'The cash was recorded as paid out and the payment cancelled, but the void was not noted: disk full');
});

test('row 4: reload after payout', async () => {
  const page = await checkout(4);
  const movements = books().cash_movements;
  const insert = movements.insert.bind(movements);
  vi.spyOn(movements, 'insert').mockImplementationOnce(async input => {
    const recorded = await insert(input);
    page.show(null);
    return recorded;
  });
  remove();
  await check(400, [400], true);
  await page.close();
  await openPage({ multiplePayments: true });
  await screen.findByLabelText('Edit quantity of Espresso');
  click('cart-checkout');
  fireEvent.click(await screen.findByTestId('tender-method-pos_cash'));
  expect(screen.getByTestId('tender-take').textContent).toBe('Take $10.00 in Cash');
  expect(screen.queryByTestId(/^checkout-remove-leg-/)).toBeNull();
  // The payout is the record: no void row (#939).
  await check(400, [400], false, true);
});

test.each([[5, 'write failure', EARLIER_CASH_NOT_RECORDED], [6, 'still open', EARLIER_CASH_STILL_OPEN],
  [7, 'unknown', EARLIER_CASH_UNKNOWN_SESSION], [8, 'counting', EARLIER_CASH_NO_SESSION],
  [16, 'stored order', EARLIER_CASH_SALE_FINISHED]] as const)('row %i: %s', async (row, _, message) => {
  await checkout(row);
  if (row === 5) vi.spyOn(books().cash_movements, 'insert').mockRejectedValueOnce(new Error('disk full'));
  if (row === 16) {
    const [sale] = await drafts(), now = new Date().toISOString();
    await orders().insert({ id: crypto.randomUUID(), saleId: sale.id, createdAt: now, updatedAt: now,
      currency: 'USD', pricesIncludeTax: false, lines: [], payments: [{ ...sale.payments[0], method: 'cash' }], customer: null,
      subtotalMinor: 1000, discountMinor: 0, taxMinor: 0, totalMinor: 1000,
      taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(), syncStatus: 'pending' });
  }
  // The count lands in storage just before the tap, before the count screen replaces the ledger.
  if (row === 8) await startCounting(books().register_sessions, register.session!.id);
  remove();
  await check(0, [400], true);
  if (row === 8) expect(register.session?.status).toBe('counting');
  expect(screen.queryAllByText(message)).toHaveLength(1);
});

test.each([[13, 'mixed'], [14, 'partial'], [15, 'retry']] as const)('row %i: %s', async (row, _name) => {
  await checkout(row);
  await takeLeg(200);
  await takeLeg(100, 'pos_card');
  await draftSaved(700);
  if (row !== 13) vi.spyOn(books().cash_movements, 'insert').mockRejectedValueOnce(new Error('disk full'));
  click('checkout-cancel-payment');
  confirm();
  if (row !== 13) {
    await check(0, [400, 200, 100], true);
    expect(screen.queryAllByText(EARLIER_CASH_NOT_RECORDED)).toHaveLength(1);
    expect(screen.queryAllByTestId(/^checkout-cancel-leg-/).map(el => el.textContent)).toEqual(['Return $4.00 cash to the customer']);
    if (row === 14) return;
    confirm();
  }
  await check(400, [400, 200, 100]);
  expect(screen.queryByTestId('cart-checkout')).not.toBeNull();
});

test.each([true, false])('one refusal with multiplePayments=%s', async multi => {
  await checkout(5, multi);
  vi.spyOn(books().cash_movements, 'insert').mockRejectedValueOnce(new Error('disk full'));
  remove();
  await act(async () => {});
  expect(screen.queryAllByText(EARLIER_CASH_NOT_RECORDED)).toHaveLength(1);
});

test.each([
  [true, 'tender-methods-loading'],
  [false, 'tender-methods-problem'],
] as const)('one refusal with multiplePayments=%s and %s', async (multi, view) => {
  await checkout(5, multi, async () => multi ? new Promise<Response>(() => {})
    : Response.json({ ...forkList, methods: [{ ...forkList.methods[0], pos_enabled: false, defaults: {} }] }));
  const message = await screen.findByTestId(view);
  if (multi) expect(message.textContent).toBe('Loading payment methods…');
  vi.spyOn(books().cash_movements, 'insert').mockRejectedValueOnce(new Error('disk full'));
  remove();
  await act(async () => {});
  const refusals = screen.queryAllByText(EARLIER_CASH_NOT_RECORDED);
  expect(refusals).toHaveLength(1);
  expect(refusals[0].getAttribute('role')).toBe('alert');
});

// The cashier turns register sessions on in the middle of the payment and opens the register: the sale stays at the till.
test.each(['Remove', 'Cancel'])('cash this till took while register sessions were off comes off without a pay-out: %s', async way => {
  const page = render(till(null));
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId).toBeTruthy());
  act(() => register.setSetting(false));
  page.rerender(till({ multiplePayments: true }));
  await ringTen();
  click('cart-checkout');
  await takeLeg(400);
  act(() => register.setSetting(true));
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(register.saleSession?.id).toBeTruthy());
  await screen.findByTestId(/^checkout-remove-leg-/);
  await draftSaved(400);
  const [{ payments: [payment] }] = await drafts();
  expect([payment.sessionId, payment.noSessionRegisterId]).toEqual([undefined, REGISTER_ID]);
  if (way === 'Cancel') {
    click('checkout-cancel-payment');
    confirm();
  } else remove();
  await check(0, [400]);
  expect(screen.queryByText(/taken on another register/)).toBeNull();
});
