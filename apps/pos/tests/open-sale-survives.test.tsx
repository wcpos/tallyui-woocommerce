import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase, type RxStorage } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import * as pos from '@tallyui/pos';
import { cashReturnId, createOrderBuilder, EARLIER_CASH_ALREADY_RETURNED, EARLIER_CASH_UNKNOWN_SESSION, PAYMENT_IN_MOTION, RegisterTenderInProgressError, SALE_HAS_PAYMENT, unbindRegister, type CommandTransport, type Order } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { heldMinor } from '../components/tender-pane';
import { Toaster } from '../components/toaster';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { loadSession, PENDING_KEY, saveCashiers, saveSession } from '../lib/auth/session';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { openOrderStore, ordersDatabaseName } from '../lib/sale/order-store';
import { cartLogger } from '../lib/sale/cart-log';
import * as tenderStart from '../lib/sale/use-tender-start';
import { startPass } from '../lib/sale/one-copy-at-start';
import { ORDER_STORE_OPEN_LIMIT_MS, OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { copiedOrderId, parkCart, parkedCartMigrationStrategies, parkedCartSchema, type ParkedCart, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { SCAN_ALERT_TOAST_ID } from '../lib/scan/sale-scan';
import { scanLogger } from '../lib/scan/scan-log';
import { SCAN_SOUND_KEY } from '../lib/scan/scan-sound';
import { heldFor } from '../lib/till-hold';
import { TILL_MESSAGE_TOAST_ID } from '../lib/toast/till-message';
import { dismissToast, getToasts } from '../lib/toast/toast';
import forkList from './fixtures/fork-payment-methods.json';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { noTaxSettings } from './fixtures/store-settings';
import variations from './fixtures/variations.json';
import { sessionsOff, toggleRegisterSessions } from './cart-head-helpers';
import { EMPTY_CART_TEXT, setLineQuantity } from './cart-line-helpers';
import { installFakeAudio, tones } from './fake-audio-context';
import { memoryStorage } from './memory-storage';
import { parkedRow, parkedTabs } from './open-orders-helpers';
import { cartTabCount, productsPane } from './phone-tabs-helpers';
import { takeCash, takeLeg } from './tender-helpers';

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 30_000 });
addRxPlugin(RxDBMigrationSchemaPlugin);

const connector = createWooCommerceConnector();
let storage: RxStorage<any, any>;
let parkedCarts: ParkedCartCollection;
let register: ReturnType<typeof useRegister>;
let outbox: ReturnType<typeof useOutbox>;
let signIn: ReturnType<typeof useSession>;
let send: ReturnType<typeof vi.fn<CommandTransport<OrderCreateEnvelope>['send']>>;
let status: OnlineStatus;

beforeEach(async () => {
  status = 'online-website-available';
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

function Probe() { register = useRegister(); outbox = useOutbox(); signIn = useSession(); return null; }
const cashierRef = '2';
function till(props: Partial<SaleScreenProps> | null) {
  return <OnlineStatusContext.Provider value={{ status }}><SessionProvider>
    <OutboxProvider transportFor={() => ({ send })} storage={storage}>
      <RegisterProvider>
        <Probe />
        <SessionHoldBanner />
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
async function openPage(props: Partial<SaleScreenProps> | null = {}) {
  startPass.runs.clear();
  startPass.storedHere.clear();
  const view = render(till(props));
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId).toBeTruthy());
  const openSessions = await orders().database.collections.register_sessions.find({ selector: { status: 'open' } }).exec();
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
/** The open sale as the register reads it. */
const saleId = async () => (await drafts()).find(draft => draft.live)?.id;

test('row 1: the till unmounts and comes back with the same $10 sale', async () => {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  const [id, prices] = [await saleId(), (await drafts())[0]?.lineItems.map(line => line.unitPriceMinor)];
  page.show(null);
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  page.show({});
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
  await draftSaved();
  expect([await saleId(), (await drafts())[0].lineItems.map(line => line.unitPriceMinor)]).toEqual([id, prices]);
});

test('row 2: a reload keeps the $10 sale', async () => {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  const id = await saleId();
  await page.close();
  await openPage();
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
  await draftSaved();
  expect(await saleId()).toBe(id);
});

/** The stored orders: the total and each payment's method and amount. */
const storedOrders = async () => (await orders().find().exec()).map(order => ({ total: order.totalMinor,
  payments: order.payments.map(p => [p.method, p.amountMinor]) }));
/** Changes the open sale's stored draft; the till must be off the page. */
async function editDraft(change: (draft: any) => void) {
  const [doc] = await orders().database.collections.drafts.find().exec();
  const draft = JSON.parse(doc.data);
  await change(draft);
  await doc.incrementalPatch({ data: JSON.stringify(draft) });
}
/** The split till took $4 cash of the $10 (`change` edits what it kept); then the page reloads into a till with `props`. */
async function reloadWithFourHeld(props: Partial<SaleScreenProps> = {}, change?: (draft: any) => void) {
  const page = await openPage({ multiplePayments: true });
  await ringTen();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(400);
  await draftSaved(400);
  page.show(null);
  if (change) await editDraft(change);
  await page.close();
  return openPage(props);
}
/** An unpaid $10 sale with a payment entered but not answered; then the page reloads. */
async function reloadWithEntered(amountMinor: number, props: Partial<SaleScreenProps> = {}) {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  page.show(null);
  await editDraft(draft => { draft.enteredPayment = { paymentId: 'entered', method: 'cash', amountMinor, at: new Date().toISOString() }; });
  await page.close();
  const reloaded = await openPage(props);
  await screen.findByTestId('cart-entered-payment');
  return reloaded;
}
const checkout = async (method: 'pos_cash' | 'pos_card') => {
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId(`checkout-method-${method}`));
};
const commit = () => screen.getByTestId('checkout-commit');
const receipt = () => screen.findByTestId('receipt-order');
const voids = async () => (await orders().database.collections.tender_voids.find().exec()).length;
const copies = async () => (await parkedCarts.find().exec()).length;
const leave = {
  Close: () => fireEvent.click(screen.getByTestId('checkout-close')),
  Escape: () => fireEvent.keyDown(document.body, { key: 'Escape' }),
};

test('row 3: a reload brings back the $10 sale with the $4 the split till took', async () => {
  await reloadWithFourHeld({ multiplePayments: true });
  await screen.findByTestId('cart-restored');
  expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await draftSaved(400);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId('tender-method-pos_cash'));
  expect(screen.getByTestId('tender-take').textContent).toBe('Take $6.00 in Cash');
});

test('a restored $4 keeps the till in this tab at the cart, until the payment is cancelled', async () => {
  await reloadWithFourHeld({ multiplePayments: true });
  await screen.findByTestId('cart-restored');
  expect(screen.queryByTestId('checkout-close')).toBeNull();
  expect(heldFor()).toBe('payment');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-close');
  leave.Close();
  fireEvent.click(await screen.findByTestId('checkout-cancel-confirm'));
  await screen.findByTestId('cart-checkout');
  await waitFor(async () => expect((await drafts())[0].payments).toMatchObject([{ status: 'voided', amountMinor: 400 }]));
  await waitFor(() => expect(heldFor()).toBeUndefined());
  expect(screen.queryByTestId('checkout-close')).toBeNull();
});

test.each([['row 4', 'pos_cash', 'Cash', 'cash'], ['row 5', 'pos_card', 'Card', 'external']] as const)(
  '%s: the single pane takes what is left with %s beside the held payment', async (_row, tile, title, method) => {
    await reloadWithFourHeld();
    await screen.findByTestId('cart-restored');
    await checkout(tile);
    expect(commit().textContent).toBe(`Take $6.00 in ${title}`);
    fireEvent.click(commit());
    await receipt();
    expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 400], [method, 600]] }]);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0][0].payload.payments.map(p => p.amountMinor)).toEqual([400, 600]);
  });

test('row 6: a sale paid in full before the reload completes without another payment', async () => {
  await reloadWithFourHeld({}, draft => { draft.payments[0].amountMinor = 1000; });
  await screen.findByTestId('cart-restored');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect((await screen.findByTestId('checkout-commit')).textContent).toBe('Complete sale');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
});

// Today's behaviour, not a wish: a pending payment is not paid, so the tiles stay, and it is in motion, so nothing more can be taken.
test('split: a restored sale whose pending payment covers the total shows it as Pending with the tiles; Take and Complete sale are disabled', async () => {
  await reloadWithFourHeld({ multiplePayments: true }, draft => { Object.assign(draft.payments[0], { amountMinor: 1000, tenderedMinor: 1000, status: 'pending' }); });
  await screen.findByTestId('cart-restored');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('split-tender');
  expect(screen.getAllByTestId(/^checkout-status-leg-/).map(status => status.textContent)).toEqual(['Pending']);
  expect(screen.getByTestId('tender-method-pos_card')).not.toBeNull();
  fireEvent.click(screen.getByTestId('tender-method-pos_cash'));
  expect(screen.getByTestId('tender-method-pos_cash').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('tender-take').getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByTestId('tender-complete').getAttribute('aria-disabled')).toBe('true');
  expect(await storedOrders()).toEqual([]);
});

test.each(['Close', 'Escape'] as const)('row 7: %s with $4 held asks first; Keep keeps it, Cancel voids it', async key => {
  await reloadWithFourHeld();
  await screen.findByTestId('cart-restored');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-commit');
  leave[key]();
  const legs = within(await screen.findByTestId('cancel-payment')).getAllByTestId(/^checkout-cancel-leg-/);
  expect(legs.map(leg => leg.textContent)).toEqual([expect.stringContaining('$4.00')]);
  fireEvent.click(screen.getByTestId('checkout-cancel-keep-going'));
  await screen.findByTestId('checkout-commit');
  await draftSaved(400);
  expect(await voids()).toBe(0);
  leave[key]();
  fireEvent.click(await screen.findByTestId('checkout-cancel-confirm'));
  await screen.findByTestId('cart-checkout');
  await draftSaved(0);
  expect(await voids()).toBe(1);
});

test.each([
  { row: 1, multiplePayments: false, method: 'cash' },
  { row: 1, multiplePayments: true, method: 'cash' },
  { row: 3, multiplePayments: false, method: 'external' },
])('#829 row $row: Remove restores the full balance for untimed $method (multiplePayments=$multiplePayments)', async ({ multiplePayments, method }) => {
  await reloadWithFourHeld({ multiplePayments }, draft => {
    delete draft.payments[0].takenAt;
    draft.payments[0].method = method;
  });
  await screen.findByTestId('cart-restored');
  const { id } = (await drafts())[0].payments[0];
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId(`checkout-remove-leg-${id}`));
  await waitFor(async () => expect((await drafts())[0].payments).toMatchObject([{ id, status: 'voided' }]));
  expect(await voids()).toBe(1);
  expect(await orders().database.collections.tender_voids.find().exec()).toMatchObject([{ paymentId: id, amountMinor: 400, method, reason: 'removed' }]);
  expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe('$10.00');
});

test('#829 row 2: Cancel payments gives back untimed cash and the cart can be voided', async () => {
  await reloadWithFourHeld({ multiplePayments: true }, draft => { delete draft.payments[0].takenAt; });
  await screen.findByTestId('cart-restored');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId('checkout-cancel-payment'));
  fireEvent.click(await screen.findByTestId('checkout-cancel-confirm'));
  await screen.findByTestId('cart-checkout');
  await waitFor(async () => expect((await drafts())[0].payments).toMatchObject([{ status: 'voided', amountMinor: 400 }]));
  expect(await voids()).toBe(1);
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
  fireEvent.click(screen.getByTestId('order-details-void'));
  expect(await screen.findByText(EMPTY_CART_TEXT)).not.toBeNull();
  await waitFor(async () => expect(await drafts()).toEqual([]));
  await ringTen();
  await draftSaved();
});

test.each(['Close', 'Escape'] as const)('row 8: %s with nothing held goes back to the cart at once', async key => {
  await openPage();
  await ringTen();
  await checkout('pos_card');
  leave[key]();
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
});

test.each([[400, 'Take $6.00 in Cash', [['cash', 400], ['cash', 600]]], [1000, 'Complete sale', [['cash', 1000]]]] as const)(
  'row 9: an entered payment of %s answered "taken" is held once', async (amount, label, payments) => {
    await reloadWithEntered(amount);
    fireEvent.click(screen.getByTestId('cart-entered-payment-taken'));
    await draftSaved(amount);
    if (amount === 400) await checkout('pos_cash');
    else { fireEvent.click(screen.getByTestId('cart-checkout')); await screen.findByTestId('checkout-commit'); }
    expect(commit().textContent).toBe(label);
    fireEvent.click(commit());
    await receipt();
    expect(await storedOrders()).toEqual([{ total: 1000, payments }]);
  });

test('rows 10 and 12: Void waits for the entered payment; answered "not taken", the cart has no payment', async () => {
  await reloadWithEntered(400);
  const voidOffered = () => {
    fireEvent.click(screen.getByTestId('cart-foot-more'));
    fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
    const offered = screen.queryByTestId('order-details-void') !== null;
    fireEvent.click(screen.getByTestId('order-details-close'));
    return offered;
  };
  expect(voidOffered()).toBe(false);
  fireEvent.click(screen.getByTestId('cart-entered-payment-not-taken'));
  await waitFor(() => expect(screen.queryByTestId('cart-entered-payment')).toBeNull());
  expect(voidOffered()).toBe(true);
  await draftSaved(0);
  await checkout('pos_cash');
  expect(commit().textContent).toBe('Take $10.00 in Cash');
});

const ways: Record<string, () => void> = {
  '+ new': () => { fireEvent.click(screen.getByTestId('new-order-tab')); },
  'Alt+N': () => { fireEvent.keyDown(document.body, { altKey: true, key: '˜', code: 'KeyN' }); },
  'another sale': () => { fireEvent.click(parkedTabs()[0]); },
  'a cashier change': () => {
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-user-b'));
    fireEvent.click(screen.getByTestId('switch-confirm-confirm'));
  },
  'sign-out': () => {
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
    fireEvent.click(screen.getByTestId('sign-out-confirm-anyway'));
  },
};
test.each(['held', 'entered'].flatMap(kind => Object.keys(ways).map(way => [kind, way])))(
  'row 11: with a payment %s, %s is refused and no copy is stored', async (kind, way) => {
    const leaving = { cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: () => runBeforeLeave(), onSignOut: () => runBeforeLeave() };
    if (kind === 'held') await reloadWithFourHeld(leaving); else await reloadWithEntered(400, leaving);
    await screen.findByTestId(kind === 'held' ? 'cart-restored' : 'cart-entered-payment');
    const id = await waitFor(async () => { const open = await saleId(); expect(open).toBeTruthy(); return open; });
    const { live, enteredPayment, ...other } = (await drafts())[0] as any;
    await act(async () => { await orders().database.collections.drafts.insert({ id: 'other', data: JSON.stringify({ ...other, id: 'other', payments: [] }), parkedAt: '2026-12-01T00:00:00.000Z' }); });
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    ways[way]();
    expect(await screen.findAllByText('Finish or cancel the payment first.')).not.toHaveLength(0);
    expect(screen.getByLabelText('Edit quantity of Espresso')).not.toBeNull();
    expect([await copies(), await saleId(), (await drafts()).length]).toEqual([0, id, 2]);
  });

test('row 13: a sale whose order was stored before its draft went is not opened or made again', async () => {
  const page = await openPage();
  await ringTen();
  await checkout('pos_cash');
  fireEvent.click(commit());
  await receipt();
  // The library removes the draft of a paid sale with the next sale, so on the receipt both are stored.
  expect([await drafts(), await storedOrders()].map(rows => rows.length)).toEqual([1, 1]);
  await page.close();
  await openPage();
  await waitFor(async () => expect(await drafts()).toEqual([]));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(parkedTabs()).toHaveLength(0);
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
});

async function earlierCash(multiplePayments = false) {
  await reloadWithFourHeld({ multiplePayments }, draft => { draft.live.sessionId = draft.payments[0].sessionId = 'earlier'; });
  await screen.findByTestId('cart-demoted');
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  fireEvent.click(screen.getByTestId('cart-demoted-open'));
  await screen.findByTestId('open-orders-list');
  fireEvent.click(parkedRow());
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await draftSaved(400);
}

test('row 14: a sale of an earlier session waits in the open orders with its $4', async () => {
  await earlierCash();
  expect(parkedTabs()).toHaveLength(0);
  expect(await copies()).toBe(0);
});

test('row 15: a reload while a parked sale comes back line by line leaves it parked, once', async () => {
  const page = await openPage();
  await ringTen();
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await waitFor(async () => expect(await drafts()).toEqual([]));
  const tab = parkedTabs()[0];
  let left = false;
  const halfway = waitFor(() => {
    if (left) return;
    expect(screen.queryByLabelText('Edit quantity of Espresso')).not.toBeNull();
    expect(screen.queryByLabelText('Edit quantity of Cold Brew')).toBeNull();
    left = true;
    page.show(null);
  });
  // Outside act, which would run every step before the first line could be seen.
  tab.click();
  await halfway;
  for (let i = 0; i < 5; i++) expect(await drafts()).toEqual([]);
  await page.close();
  await openPage();
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(await copies()).toBe(1);
});

test('row 16: a sale held for a cashier change comes back once', async () => {
  let left: unknown[] | undefined;
  const page = await openPage({ cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: async () => {
    const refusal = await runBeforeLeave();
    left = await drafts();
    return refusal;
  } });
  await ringTen();
  await draftSaved();
  ways['a cashier change']();
  await waitFor(() => expect(left).toEqual([]));
  await page.close();
  await openPage();
  expect(await screen.findByLabelText('Edit quantity of Cold Brew')).not.toBeNull();
  await draftSaved();
  await waitFor(async () => expect(await copies()).toBe(0));
  expect(parkedTabs()).toHaveLength(0);
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
});

/** Counts the drawer and closes the register, as its panel does. */
async function closeRegister() {
  await act(async () => { await register.actions.startCounting(); });
  await waitFor(() => expect(register.session?.status).toBe('counting'));
  await act(async () => { await register.actions.closeSession({ counted: { cash: 10000 } }); });
  await waitFor(() => expect(register.session).toBeNull());
}
const parkedLines = async () => (await parkedCarts.find().exec()).map(cart => [cart.totalMinor, cart.lines.map(line => [line.name, line.quantity])]);
const TEN_PARKED = [[1000, [['Espresso', 2], ['Cold Brew', 1]]]];

test('#1057 C-1: a sale left open when the register closes waits in the strip after a reload', async () => {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  await closeRegister();
  await waitFor(async () => expect(await parkedLines()).toEqual(TEN_PARKED));
  await page.close();
  await openPage();
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  fireEvent.click(parkedTabs()[0]);
  expect(await screen.findByLabelText('Edit quantity of Cold Brew')).not.toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toContain('2');
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
  await draftSaved();
  await waitFor(async () => expect(await copies()).toBe(0));
  expect(parkedTabs()).toHaveLength(0);
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect([await copies(), (await drafts()).map(draft => !!draft.live), parkedTabs().length]).toEqual([0, [true], 0]);
});

test('#1057 D-4: a close that was interrupted keeps the sale too', async () => {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  const { id } = register.session!;
  await act(async () => { await register.actions.startCounting(); });
  await waitFor(() => expect(register.session?.status).toBe('counting'));
  vi.spyOn(orders().database.collections.closures, 'insert').mockRejectedValue(new Error('disk full'));
  await act(async () => { await expect(register.actions.closeSession({ counted: { cash: 10000 } })).rejects.toThrow('disk full'); });
  await waitFor(() => expect([register.session?.id, register.session?.status, register.saleSession]).toEqual([id, 'closed', undefined]));
  await waitFor(async () => expect(await parkedLines()).toEqual(TEN_PARKED));
  // The copy of a sale the till could not leave is taken back: the one that stands says the cart is empty.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect(await parkedLines()).toEqual(TEN_PARKED);
  // E-3: a product is refused here; added, it would be parked at once as a sale of its own.
  fireEvent.click(screen.getByText('Espresso'));
  expect(getToasts()).toContainEqual(expect.objectContaining({ id: 'pos-price-check-refused' }));
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect(await parkedLines()).toEqual(TEN_PARKED);
  // The tiles count the cart's lines: the till on screen holds none any more.
  expect([screen.queryByTestId('in-cart-tile-80'), screen.queryByTestId('in-cart-tile-84')]).toEqual([null, null]);
  await page.close();
  render(till({}));
  // The card to finish the close stands over the strip.
  fireEvent.click(await screen.findByTestId('register-column-finish-close-button'));
  await waitFor(() => expect(register.session).toBeNull());
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(await parkedLines()).toEqual(TEN_PARKED);
});

test('#1057 G-5: a start that is still reading its open session keeps the product in the cart', async () => {
  const page = await openPage();
  const { id } = register.saleSession!;
  await page.close();
  let openStore!: () => void;
  const store = new Promise<void>(resolve => { openStore = resolve; });
  let readSessions!: () => void;
  const sessions = new Promise<void>(resolve => { readSessions = resolve; });
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async params => {
    await store;
    const instance = await create(params);
    if (params.collectionName !== 'register_sessions') return instance;
    const query = instance.query.bind(instance);
    instance.query = async prepared => { await sessions; return query(prepared); };
    return instance;
  };
  render(till({}));
  fireEvent.click(await screen.findByText('Espresso'));
  const inCart = () => screen.queryByTestId('in-cart-tile-80')?.textContent;
  openStore();
  await waitFor(() => expect([register.enabled, register.loading]).toEqual([true, true]));
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect([register.loading, inCart(), await copies()]).toEqual([true, '1', 0]);
  readSessions();
  await waitFor(() => expect(register.saleSession?.id).toBe(id));
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect([inCart(), await copies(), parkedTabs().length]).toEqual(['1', 0, 0]);
});

test('#1057 C-2: without a reload the sale is in the strip once the register opens again', async () => {
  await openPage();
  await ringTen();
  await draftSaved();
  await closeRegister();
  await waitFor(async () => expect(await parkedLines()).toEqual(TEN_PARKED));
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(register.saleSession?.id).toBeTruthy());
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  await waitFor(async () => expect(await drafts()).toEqual([]));
  expect(await parkedLines()).toEqual(TEN_PARKED);
});

test('#1057 C-3: a held sale that comes back to a closed register is parked again, once', async () => {
  const page = await openPage({ cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: () => runBeforeLeave() });
  await ringTen();
  await draftSaved();
  ways['a cashier change']();
  await waitFor(() => expect(localStorage.getItem('held-test')).not.toBeNull());
  const held = localStorage.getItem('held-test');
  await waitFor(async () => expect(await drafts()).toEqual([]));
  await closeRegister();
  await page.close();
  render(till({}));
  await waitFor(() => expect(register?.enabled && !register.loading).toBe(true));
  expect(register.session).toBeNull();
  // The held copy goes with the resume; the one stored after it has an id of its own.
  const ids = async () => (await parkedCarts.find().exec()).map(cart => cart.id);
  await waitFor(async () => { const now = await ids(); expect(now).toHaveLength(1); expect(now).not.toContain(held); });
  const parkedAgain = await ids();
  expect(localStorage.getItem('held-test')).toBeNull();
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect([await ids(), await parkedLines()]).toEqual([parkedAgain, TEN_PARKED]);
});

test.each([
  ['U-5: a cashier change keeps the held sale through a reload until a register is chosen', 'choose'],
  ['T: switching registers off while waiting for a choice restores the held sale once', 'off'],
])('#1062 %s', async (_name, action) => {
  const page = await openPage({ cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: () => runBeforeLeave() });
  await ringTen();
  await draftSaved();
  ways['a cashier change']();
  await waitFor(() => expect(localStorage.getItem('held-test')).not.toBeNull());
  const held = localStorage.getItem('held-test');
  await waitFor(async () => expect(await drafts()).toEqual([]));
  const stored = async () => (await parkedCarts.find().exec()).map(cart => cart.toJSON());
  const before = await stored();
  expect(before.map(cart => cart.id)).toEqual([held]);
  expect(await parkedLines()).toEqual(TEN_PARKED);
  await closeRegister();
  await page.close();

  const key = ordersDatabaseName(loadSession()!);
  const store = await openOrderStore(key, storage);
  try {
    await unbindRegister(store.orders.database.collections.register_sessions, key);
  } finally {
    await store.close();
  }
  const front = { id: crypto.randomUUID(), name: 'Front' };
  const listed = { ...connector, listRegisters: async () => [front, { id: crypto.randomUUID(), name: 'Back' }],
    registerTotals: async () => undefined, storeClock: async () => undefined };
  const catalogue = { connector: listed, capabilities: { orderCreate: 1, register: 1 } } as unknown as Catalogue;
  render(<CatalogueContext.Provider value={{ catalogue, products, status: 'ready' }}>{till({ connector: listed })}</CatalogueContext.Provider>);
  await waitFor(() => expect(register.unbound && register.registerList === 'ready').toBe(true));
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect([await stored(), localStorage.getItem('held-test')]).toEqual([before, held]);

  if (action === 'off') {
    act(() => register.setSetting(false));
    await screen.findByLabelText('Edit quantity of Cold Brew');
    expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe('2');
    expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
    await waitFor(async () => expect([await copies(), parkedTabs().length]).toEqual([0, 0]));
    expect(localStorage.getItem('held-test')).toBeNull();
    return;
  }

  fireEvent.click(screen.getByTestId(`register-picker-row-${front.id}`));
  await screen.findByTestId('open-register-card');
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(register.session?.status).toBe('open'));
  await waitFor(() => expect(localStorage.getItem('held-test')).toBeNull());
  await waitFor(() => expect(parkedTabs().length + screen.queryAllByLabelText('Edit quantity of Espresso').length).toBe(1));
  if (parkedTabs().length) {
    expect(await parkedLines()).toEqual(TEN_PARKED);
    fireEvent.click(parkedTabs()[0]);
  }
  await screen.findByLabelText('Edit quantity of Cold Brew');
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toContain('2');
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
  await draftSaved();
  await waitFor(async () => expect([await copies(), parkedTabs().length]).toEqual([0, 0]));
});

test('#1062 U: a failed first read of the chosen register leaves the held sale parked once and the cart empty', async () => {
  const page = await openPage({ cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: () => runBeforeLeave() });
  await ringTen();
  await draftSaved();
  ways['a cashier change']();
  await waitFor(() => expect(localStorage.getItem('held-test')).not.toBeNull());
  const held = localStorage.getItem('held-test');
  await waitFor(async () => expect(await drafts()).toEqual([]));
  await page.close();

  vi.spyOn(pos, 'readBoundRegister').mockRejectedValueOnce(new Error('disk error'));
  const start = vi.spyOn(tenderStart, 'useTenderStart');
  render(till({}));
  await screen.findByTestId('register-picker-unreachable');
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect(register.unbound).toBe(true);
  expect(localStorage.getItem('held-test')).toBe(held);
  expect((await parkedCarts.find().exec()).map(cart => cart.id)).toEqual([held]);
  expect(await parkedLines()).toEqual(TEN_PARKED);
  expect(start.mock.lastCall?.[0].order.lineItems).toEqual([]);
});

test('row 17: a completed sale does not come back', async () => {
  const page = await openPage();
  await ringTen();
  await checkout('pos_cash');
  fireEvent.click(commit());
  await receipt();
  fireEvent.click(screen.getByText('New sale'));
  await waitFor(async () => expect(await drafts()).toEqual([]));
  await page.close();
  await openPage();
  expect(await screen.findByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(await storedOrders()).toHaveLength(1);
});

test('row 18: without an open session a reload loses the line and no draft is stored', async () => {
  sessionsOff();
  const page = render(till({}));
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId).toBeTruthy());
  expect(register.saleSession).toBeUndefined();
  fireEvent.click(screen.getByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(await drafts()).toEqual([]);
  const { database } = orders();
  page.unmount();
  await waitFor(() => expect(database.closed).toBe(true));
  render(till({}));
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId).toBeTruthy());
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(await drafts()).toEqual([]);
});

const [cashRow, cardRow] = forkList.methods;
const off = (row: object) => ({ ...row, pos_enabled: false });
const CASH = 'checkout-method-pos_cash';
const CARD = 'checkout-method-pos_card';
/** From now on the store answers a read of its payment methods with `rows`, once `ready` lets it. */
function storeSends(rows: object[], ready?: Promise<unknown>) {
  const rest = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    // The connector reads the store's currency before its methods.
    if (String(input).endsWith('/stores')) return Response.json(stores);
    if (!String(input).endsWith('/payment-methods')) return rest(input, init);
    await ready;
    return Response.json({ ...forkList, methods: rows });
  });
}
const tiles = () => screen.queryAllByTestId(/^checkout-method-pos_(cash|card)$/).map(tile => tile.dataset.testid);
const selected = (tile: string) => screen.getByTestId(tile).getAttribute('aria-selected');
const legs = () => screen.queryAllByTestId(/^checkout-leg-/).map(leg => leg.textContent);
const openCheckout = async () => { await screen.findByTestId('cart-restored'); fireEvent.click(screen.getByTestId('cart-checkout')); await screen.findByTestId('checkout-title-bar'); };
/** $4 held, Checkout open on Cash with the store's Cash and Card; `newAnswer` is a new start of the catalogue: its new connector reads the list again. */
async function checkoutWithBoth() {
  const page = await reloadWithFourHeld({}, () => storeSends([cashRow, cardRow]));
  await openCheckout();
  await screen.findByTestId(CARD);
  expect([tiles(), selected(CASH), commit().textContent]).toEqual([[CASH, CARD], 'true', 'Take $6.00 in Cash']);
  return { newAnswer: (rows: object[]) => { storeSends(rows); page.show({ connector: createWooCommerceConnector() }); } };
}
/** The till keeps each answer of the store, so this many kept methods switched on means the answer is in. */
const keptMethods = () => Object.values(JSON.parse(localStorage.getItem('tallywoo.payment_methods.v1') ?? '{}')).flat().map(method => (method as { id: string }).id);

test('row 19: with $4 held and no list read, Cash is alone until the store answers; then Card comes beside it', async () => {
  let letIn!: () => void;
  await reloadWithFourHeld({}, () => storeSends([cashRow, cardRow], new Promise<void>(resolve => { letIn = resolve; })));
  await openCheckout();
  expect([tiles(), commit().textContent]).toEqual([[CASH], 'Take $6.00 in Cash']);
  letIn();
  await screen.findByTestId(CARD);
  expect([tiles(), selected(CASH), commit().textContent]).toEqual([[CASH, CARD], 'true', 'Take $6.00 in Cash']);
  expect(legs()).toEqual([expect.stringContaining('$4.00')]);
  await draftSaved(400);
});

test('#773 13 Cash keeps $10 with $4 held', async () => {
  const { newAnswer } = await checkoutWithBoth();
  for (const key of '1000') fireEvent.click(screen.getByTestId(`checkout-keypad-key-${key}`));
  newAnswer([cashRow]);
  await waitFor(() => expect(tiles()).toEqual([CASH]));
  expect(selected(CASH)).toBe('true');
  expect(screen.getByTestId('checkout-entry').textContent).toBe('$10.00');
  expect(screen.getByTestId('checkout-entry-hint').textContent).toBe('Change $4.00');
  expect(commit().textContent).toBe('Take $6.00 in Cash');
  fireEvent.click(commit());
  await receipt();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0][0].payload.payments).toEqual([
    expect.objectContaining({ method: 'cash', amountMinor: 400 }),
    expect.objectContaining({ method: 'cash', amountMinor: 600, tenderedMinor: 1000, changeMinor: 400 }),
  ]);
});

test('row 20: with $4 held, an answer of Card alone moves the pane to Card, which takes the $6', async () => {
  const start = vi.spyOn(tenderStart, 'useTenderStart');
  const { newAnswer } = await checkoutWithBoth();
  expect(start.mock.lastCall?.[0].stage).toEqual({ kind: 'tender', method: 'cash' });
  newAnswer([off(cashRow), cardRow]);
  await waitFor(() => expect(tiles()).toEqual([CARD]));
  expect(start.mock.lastCall?.[0].stage).toEqual({ kind: 'tender', method: 'external' });
  expect([selected(CARD), commit().textContent]).toEqual(['true', 'Take $6.00 in Card']);
  expect(legs()).toEqual([expect.stringContaining('$4.00')]);
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 400], ['external', 600]] }]);
});

test('row 48: a voided payment without takenAt lets the tiles follow the next answer', async () => {
  const page = await reloadWithFourHeld({}, draft => {
    delete draft.payments[0].takenAt;
    draft.payments[0].status = 'voided';
    storeSends([cashRow, cardRow]);
  });
  await screen.findByLabelText('Edit quantity of Espresso');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId(CARD);
  expect(tiles()).toEqual([CASH, CARD]);
  expect(legs()).toEqual([]);
  storeSends([off(cashRow), cardRow]);
  page.show({ connector: createWooCommerceConnector() });
  await waitFor(() => expect(keptMethods()).toEqual(['pos_card']));
  expect(tiles()).toEqual([CARD]);
  expect(commit().textContent).toBe('Take $10.00 in Card');
});

test('row 52: a voided payment without takenAt lets checkout start on the method the store now puts first', async () => {
  const start = vi.spyOn(tenderStart, 'useTenderStart');
  const onSale = () => start.mock.lastCall?.[0].order.payments.map(p => [p.amountMinor, p.status, p.takenAt]);
  const page = await openPage({ multiplePayments: true });
  await ringTen();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(400);
  await draftSaved(400);
  storeSends([off(cashRow), cardRow]);
  page.show({ multiplePayments: true, connector: createWooCommerceConnector() });
  await waitFor(() => expect(keptMethods()).toEqual(['pos_card']));
  page.show(null);
  await editDraft(draft => { delete draft.payments[0].takenAt; draft.payments[0].status = 'voided'; });
  let letIn!: () => void;
  storeSends([cashRow, cardRow], new Promise<void>(resolve => { letIn = resolve; }));
  await page.close();
  await openPage({});
  // The sale is back in the cart with its voided payment, and the till has only the kept Card.
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(onSale()).toEqual([[400, 'voided', undefined]]);
  expect(keptMethods()).toEqual(['pos_card']);
  letIn();
  await waitFor(() => expect(keptMethods()).toEqual(['pos_cash', 'pos_card']));
  expect(onSale()).toEqual([[400, 'voided', undefined]]);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId(CARD);
  expect([tiles(), selected(CASH), commit().textContent]).toEqual([[CASH, CARD], 'true', 'Take $10.00 in Cash']);
  expect(legs()).toEqual([]);
});

test('row 21: after a failed save an answer of Card alone leaves the tiles and both payments', async () => {
  const { newAnswer } = await checkoutWithBoth();
  vi.spyOn(orders(), 'insert').mockRejectedValueOnce(new Error('disk full'));
  fireEvent.click(commit());
  await screen.findByText('The sale could not be saved: disk full');
  newAnswer([off(cashRow), cardRow]);
  await waitFor(() => expect(keptMethods()).toEqual(['pos_card']));
  expect([tiles(), selected(CASH)]).toEqual([[CASH, CARD], 'true']);
  expect(legs()).toEqual([expect.stringContaining('$4.00'), expect.stringContaining('$6.00')]);
  expect(await storedOrders()).toEqual([]);
});

test.each(['with a time', 'without a time'])('row 22: a sale paid in full completes with every method of the store switched off (%s)', async timing => {
  await reloadWithFourHeld({}, draft => {
    storeSends([off(cashRow), off(cardRow)]);
    draft.payments[0].amountMinor = 1000;
    if (timing === 'without a time') delete draft.payments[0].takenAt;
  });
  await waitFor(() => expect(localStorage.getItem('tallywoo.payment_methods.v1')).not.toBeNull());
  await openCheckout();
  expect(screen.queryByTestId('tender-methods-problem')).toBeNull();
  expect(commit().textContent).toBe('Complete sale');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
  // Guard: the held $10 is sent once, as it was taken.
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].map(envelope => envelope.payload.payments)).toEqual([[expect.objectContaining({ method: 'cash', amountMinor: 1000 })]]);
});

// Before, the split pane was not drawn without a method: only the message and Try again stood there.
test.each(['with a time', 'without a time'])('row 22 split: a sale paid in full completes with every method of the store switched off (%s)', async timing => {
  await reloadWithFourHeld({ multiplePayments: true }, draft => {
    storeSends([off(cashRow), off(cardRow)]);
    draft.payments[0].amountMinor = 1000;
    if (timing === 'without a time') delete draft.payments[0].takenAt;
  });
  await waitFor(() => expect(localStorage.getItem('tallywoo.payment_methods.v1')).not.toBeNull());
  await openCheckout();
  expect(screen.queryByTestId('tender-methods-problem')).toBeNull();
  fireEvent.click(await screen.findByTestId('tender-complete'));
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].map(envelope => envelope.payload.payments)).toEqual([[expect.objectContaining({ method: 'cash', amountMinor: 1000 })]]);
});

const type = (keys: string) => { for (const key of keys) fireEvent.keyDown(screen.getByTestId('checkout-tender'), { key }); };

test.each([
  [1, 'cash', 'captured', 'pos_cash', 'Take $6.00 in Cash',
    [{ method: 'cash', amountMinor: 400 }, { method: 'cash', amountMinor: 600, changeMinor: 0 }]],
  [2, 'cash', 'captured', 'pos_card', 'Take $6.00 in Card',
    [{ method: 'cash', amountMinor: 400 }, { method: 'external', amountMinor: 600 }]],
  [4, 'external', 'captured', 'pos_cash', 'Take $6.00 in Cash',
    [{ method: 'external', amountMinor: 400 }, { method: 'cash', amountMinor: 600 }]],
  [7, 'cash', 'failed', 'pos_cash', 'Take $10.00 in Cash',
    [{ method: 'cash', amountMinor: 1000 }]],
] as const)('#814 row %i: untimed %s (%s) followed by %s', async (_row, method, status, tile, label, payments) => {
  await reloadWithFourHeld({}, draft => {
    delete draft.payments[0].takenAt;
    draft.payments[0].method = method;
    draft.payments[0].status = status;
  });
  await screen.findByLabelText('Edit quantity of Espresso');
  await checkout(tile);
  expect(commit().textContent).toBe(label);
  fireEvent.click(commit());
  await receipt();
  expect(await orders().find().exec()).toMatchObject([{ totalMinor: 1000, payments }]);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].map(envelope => envelope.payload.payments)).toMatchObject([payments]);
});

test('#814 row 3: with untimed $4 held, $20 cash gives $14 change before and after Take', async () => {
  await reloadWithFourHeld({}, draft => { delete draft.payments[0].takenAt; });
  await screen.findByTestId('cart-restored');
  await checkout('pos_cash');
  for (const key of '2000') fireEvent.click(screen.getByTestId(`checkout-keypad-key-${key}`));
  expect(screen.getByTestId('checkout-entry-hint').textContent).toBe('Change $14.00');
  expect(commit().textContent).toBe('Take $6.00 in Cash');
  fireEvent.click(commit());
  await receipt();
  expect(screen.getByTestId('receipt-change-due').textContent).toBe('Change $14.00');
  const payments = [
    { method: 'cash', amountMinor: 400, changeMinor: 0 },
    { method: 'cash', amountMinor: 600, tenderedMinor: 2000, changeMinor: 1400 },
  ];
  expect(await orders().find().exec()).toMatchObject([{ totalMinor: 1000, payments }]);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].map(envelope => envelope.payload.payments)).toMatchObject([payments]);
});

test('#814 row 5: untimed $10 completes the sale alone', async () => {
  await reloadWithFourHeld({}, draft => {
    delete draft.payments[0].takenAt;
    draft.payments[0].amountMinor = 1000;
  });
  await openCheckout();
  expect(commit().textContent).toBe('Complete sale');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].map(envelope => envelope.payload.payments)).toMatchObject([[{ method: 'cash', amountMinor: 1000 }]]);
});

test('#814 row 8: untimed pending $4 leaves $6 due but prevents completion', async () => {
  await reloadWithFourHeld({}, draft => {
    delete draft.payments[0].takenAt;
    draft.payments[0].status = 'pending';
  });
  await screen.findByLabelText('Edit quantity of Espresso');
  await checkout('pos_cash');
  expect(commit().textContent).toBe('Take $6.00 in Cash');
  fireEvent.click(commit());
  expect(await within(screen.getByTestId('checkout-tender')).findByText(PAYMENT_IN_MOTION)).not.toBeNull();
  expect(await storedOrders()).toEqual([]);
  expect(send).not.toHaveBeenCalled();
});

test.each(['Close', 'Escape'] as const)('#814 row 10: %s after Card lists and voids only the untimed $4', async key => {
  await reloadWithFourHeld({}, draft => { delete draft.payments[0].takenAt; });
  await screen.findByTestId('cart-restored');
  const { id } = (await drafts())[0].payments[0];
  await checkout('pos_card');
  leave[key]();
  const listed = within(await screen.findByTestId('cancel-payment')).getAllByTestId(/^checkout-cancel-leg-/);
  expect(listed.map(leg => leg.textContent)).toEqual([expect.stringContaining('$4.00')]);
  fireEvent.click(screen.getByTestId('checkout-cancel-keep-going'));
  expect((await screen.findByTestId('checkout-commit')).textContent).toBe('Take $6.00 in Card');
  expect(await voids()).toBe(0);
  leave[key]();
  fireEvent.click(await screen.findByTestId('checkout-cancel-confirm'));
  await screen.findByTestId('cart-checkout');
  await waitFor(async () => expect((await drafts())[0].payments).toMatchObject([{ id, status: 'voided', amountMinor: 400 }]));
  expect(await voids()).toBe(1);
  expect(await orders().database.collections.tender_voids.find().exec()).toMatchObject([{ paymentId: id, amountMinor: 400 }]);
});

test('#814 row 11: untimed $4 held lets the tiles follow the store’s next answer', async () => {
  const page = await reloadWithFourHeld({}, draft => {
    delete draft.payments[0].takenAt;
    storeSends([cashRow, cardRow]);
  });
  await openCheckout();
  await screen.findByTestId(CARD);
  expect(tiles()).toEqual([CASH, CARD]);
  storeSends([off(cashRow), cardRow]);
  page.show({ connector: createWooCommerceConnector() });
  await waitFor(() => expect(keptMethods()).toEqual(['pos_card']));
  expect(tiles()).toEqual([CARD]);
  expect(commit().textContent).toBe('Take $6.00 in Card');
});

test.each([['failed', 'refunded', 0], ['pending', undefined, 400]] as const)(
  '#814 row 12: a held %s partial counts for %s resolution as %i', (status, resolution, expected) => {
    const order = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } }).getSnapshot();
    const partial = { chargedMinor: 200, status: 'captured' as const, providerRefs: {}, resolution };
    const payments = [{ id: 'card', method: 'external', amountMinor: 400, status, partial }];
    expect(heldMinor({ order: { ...order, payments }, tenderHeld: () => true })).toBe(expected);
  });

test('#793 row 1: a sale paid in full takes no typed amount and shows no change', async () => {
  await reloadWithFourHeld({}, draft => { draft.payments[0].amountMinor = 1000; });
  await openCheckout();
  type('1000');
  expect(screen.queryByText(/^Change/)).toBeNull();
  for (const id of ['checkout-tendered-line', 'checkout-entry-hint', 'checkout-keypad', 'checkout-helpers']) expect(screen.queryByTestId(id)).toBeNull();
  expect(tiles()).toEqual([]);
  expect(screen.queryByLabelText('Terminal reference')).toBeNull();
  expect(screen.getByTestId('checkout-label').textContent).toBe('To pay');
  expect(screen.getByTestId('checkout-entry').textContent).toBe('$0.00');
  expect(commit().textContent).toBe('Complete sale');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
});

test('#793 row 8: once the held $10 is removed the keypad is back, without what was typed before', async () => {
  await reloadWithFourHeld({}, draft => { draft.payments[0].amountMinor = 1000; });
  await openCheckout();
  type('7');
  fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(screen.getByTestId(/^checkout-status-leg-/).textContent).toBe('Voided'));
  type('1000');
  expect(screen.getByTestId('checkout-keypad')).not.toBeNull();
  expect(screen.getByTestId('checkout-entry').textContent).toBe('$10.00');
  expect(screen.queryByText(/^Change/)).toBeNull();
  expect(commit().textContent).toBe('Take $10.00 in Cash');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
});

const NOT_SAVED = 'The sale could not be saved: disk full';
/** Presses the commit button of the $10 sale paid in full; the store of orders refuses it, for the `time`th time. */
async function saveFails(insert: { mockRejectedValueOnce(error: Error): unknown }, time: number) {
  insert.mockRejectedValueOnce(new Error('disk full'));
  fireEvent.click(commit());
  await waitFor(() => expect(commit().textContent).toBe('Try again'));
  await screen.findByText(NOT_SAVED);
  expect(insert).toHaveBeenCalledTimes(time);
}
/** From wide to the phone layout, which alone has the tab bar: the pane keeps its place and its state (#907). */
function toPhone(page: Awaited<ReturnType<typeof openPage>>) {
  const old = screen.getByTestId('checkout-tender');
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  expect(screen.queryByTestId('pos-tab-cart')).toBeNull();
  page.show({});
  expect(screen.queryByTestId('pos-tab-cart')).not.toBeNull();
  expect(screen.getByTestId('checkout-tender')).toBe(old);
}

test.each([1, 2])('#763 a sale paid in full keeps no entry through %i failed save(s) and a layout change', async failures => {
  const page = await reloadWithFourHeld({}, draft => { draft.payments[0].amountMinor = 1000; });
  await openCheckout();
  type('1000');
  const insert = vi.spyOn(orders(), 'insert');
  expect(commit().textContent).toBe('Complete sale');
  for (let time = 1; time <= failures; time++) await saveFails(insert, time);
  toPhone(page);
  expect(screen.queryByText(/^Change/)).toBeNull();
  expect(screen.queryByTestId('checkout-tendered-line')).toBeNull();
  expect(screen.getByTestId('checkout-entry').textContent).toBe('$0.00');
  expect(commit().textContent).toBe('Try again');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
});

test('#763 methods that change on a sale paid in full do not break the pane after a failed save', async () => {
  const page = await reloadWithFourHeld({}, draft => { storeSends([cashRow, cardRow]); draft.payments[0].amountMinor = 1000; });
  await openCheckout();
  await waitFor(() => expect(keptMethods()).toEqual(['pos_cash', 'pos_card']));
  expect([tiles(), commit().textContent]).toEqual([[], 'Complete sale']);
  const answers = async (rows: object[], ids: string[]) => {
    storeSends(rows);
    page.show({ connector: createWooCommerceConnector() });
    await waitFor(() => expect(keptMethods()).toEqual(ids));
    expect(tiles()).toEqual([]);
  };
  const insert = vi.spyOn(orders(), 'insert');
  await saveFails(insert, 1);
  await answers([off(cashRow), cardRow], ['pos_card']);
  await saveFails(insert, 2);
  await answers([cashRow, cardRow], ['pos_cash', 'pos_card']);
  toPhone(page);
  await answers([cashRow, off(cardRow)], ['pos_cash']);
  expect([tiles(), commit().textContent]).toEqual([[], 'Try again']);
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
});

test('row 23: with $4 held and every method switched off there is the message, and Close lists the $4', async () => {
  await reloadWithFourHeld({}, () => storeSends([off(cashRow), off(cardRow)]));
  await openCheckout();
  await screen.findByTestId('tender-methods-problem');
  expect(screen.getByTestId('tender-methods-retry')).not.toBeNull();
  expect(screen.queryByTestId('checkout-commit')).toBeNull();
  leave.Close();
  const held = within(await screen.findByTestId('cancel-payment')).getAllByTestId(/^checkout-cancel-leg-/);
  expect(held.map(leg => leg.textContent)).toEqual([expect.stringContaining('$4.00')]);
});

// The library refuses a product while a payment is held, so the change here is the method (the press asked for Cash).
test('row 24: with $4 held and the offline question open a product is refused, and Confirm after a change takes nothing', async () => {
  // On a phone the products stay mounted beside the payment, so a scan reaches the sale.
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  await reloadWithFourHeld({}, () => { storeSends([cashRow, cardRow]); status = 'offline'; });
  await openCheckout();
  await screen.findByTestId(CARD);
  fireEvent.click(commit());
  expect(screen.getByTestId('checkout-offline-dialog').textContent).toContain('Take $6.00 in Cash while offline?');
  for (const key of [...'2000000000015', 'Enter']) fireEvent.keyDown(document, { key });
  expect(await screen.findAllByText(SALE_HAS_PAYMENT)).not.toHaveLength(0);
  fireEvent.click(screen.getByTestId(CARD));
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  expect(screen.getByTestId('checkout-cart-changed')).not.toBeNull();
  expect(commit().textContent).toBe('Take $6.00 in Card');
  expect(await storedOrders()).toEqual([]);
  await draftSaved(400);
  expect((await drafts())[0].payments).toHaveLength(1);
});

test.each([
  [25, 'entered', 'count'], [25, 'entered', 'close'], [26, 'held', 'count'], [26, 'held', 'close'],
] as const)('row %i: $4 %s blocks %s at the cart', async (_, kind, action) => {
  const entered = kind === 'entered';
  const page = entered ? await reloadWithEntered(400) : await reloadWithFourHeld();
  const notice = entered ? 'cart-entered-payment' : 'cart-restored';
  await screen.findByTestId(notice);
  await draftSaved(entered ? 0 : 400);
  const sessionId = register.session!.id;
  const id = await saleId();
  await act(async () => {
    const attempt = action === 'count' ? register.actions.startCounting() : register.actions.closeSession({ counted: { cash: 10000 } });
    await expect(attempt).rejects.toBeInstanceOf(RegisterTenderInProgressError);
  });
  expect(register.session).toMatchObject({ id: sessionId, status: 'open' });
  await draftSaved(entered ? 0 : 400);
  const [saved] = await drafts();
  expect(saved).toMatchObject(entered ? { id, enteredPayment: { amountMinor: 400 } }
    : { id, payments: [{ amountMinor: 400, takenAt: expect.any(String), sessionId }] });
  await page.close();
  await openPage();
  await screen.findByTestId(notice);
  expect(register.session?.id).toBe(sessionId);
  await draftSaved(entered ? 0 : 400);
  expect(await saleId()).toBe(id);
});

test.each(['not taken', 'voided'])('row 27: %s releases counting', async answer => {
  if (answer === 'not taken') await reloadWithEntered(400);
  else { await reloadWithFourHeld(); await screen.findByTestId('cart-restored'); }
  await expect(register.actions.startCounting()).rejects.toBeInstanceOf(RegisterTenderInProgressError);
  if (answer === 'not taken') {
    fireEvent.click(screen.getByTestId('cart-entered-payment-not-taken'));
    await waitFor(() => expect(screen.queryByTestId('cart-entered-payment')).toBeNull());
  } else {
    await openCheckout();
    leave.Close();
    fireEvent.click(screen.getByTestId('checkout-cancel-confirm'));
    await screen.findByTestId('cart-checkout');
    expect(await voids()).toBe(1);
  }
  await act(async () => { await register.actions.startCounting(); });
  await waitFor(() => expect(register.session?.status).toBe('counting'));
});

test.each([[31, 'Remove'], [31, 'Cancel'], [32, 'Cancel both']] as const)(
  'row %i: %s keeps earlier cash without a journal entry', async (row, action) => {
    await earlierCash(row === 32);
    fireEvent.click(screen.getByTestId('cart-checkout'));
    if (row === 32) {
      await takeLeg(200);
      await draftSaved(600);
    } else await screen.findByTestId('checkout-commit');
    if (action === 'Remove') fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
    else {
      leave.Close();
      fireEvent.click(screen.getByTestId('checkout-cancel-confirm'));
    }
    await waitFor(() => expect(screen.queryAllByText(EARLIER_CASH_UNKNOWN_SESSION)).toHaveLength(1));
    expect(await voids()).toBe(row === 32 ? 1 : 0);
    if (row === 32) {
      expect(await orders().database.collections.tender_voids.find().exec()).toMatchObject([{ amountMinor: 200 }]);
      expect((await drafts())[0].payments[1]).toMatchObject({ amountMinor: 200, sessionId: register.session!.id, status: 'voided' });
    }
    const held = (await drafts())[0].payments.filter(p => p.takenAt && p.status !== 'voided');
    expect(held.map(p => [p.amountMinor, p.sessionId])).toEqual([[400, 'earlier']]);
    if (action !== 'Remove') fireEvent.click(screen.getByTestId('checkout-cancel-keep-going'));
    expect(legs()).toHaveLength(row === 32 ? 2 : 1);
    if (row === 31) {
      expect(commit().textContent).toBe('Take $6.00 in Cash');
      fireEvent.click(commit());
      await receipt();
      expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 400], ['cash', 600]] }]);
    }
  });

test.each(['button', 'Enter', 'offline confirm', 'offline button'])('row 33: %s waits for removal', async press => {
  await reloadWithFourHeld({}, () => { if (press.startsWith('offline')) status = 'offline'; });
  await openCheckout();
  expect(commit().textContent).toBe('Take $6.00 in Cash');
  const journal = orders().database.collections.tender_voids;
  const insert = journal.bulkInsert.bind(journal);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const write = vi.spyOn(journal, 'bulkInsert').mockImplementationOnce(async rows => { await gate; return insert(rows); });
  if (press === 'offline confirm') fireEvent.click(commit());
  fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
  expect(write).toHaveBeenCalledOnce();
  try {
    if (press === 'offline confirm') fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
    // jsdom leaves the default click of an unprevented Enter to the test.
    else if (press !== 'Enter' || fireEvent.keyDown(commit(), { key: 'Enter' })) fireEvent.click(commit());
    await act(async () => {});
    expect(await storedOrders()).toEqual([]);
    expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
    expect(commit().textContent).toBe('Take $6.00 in Cash');
  } finally { release(); }
  await waitFor(() => expect(screen.getByTestId(/^checkout-status-leg-/).textContent).toBe('Voided'));
  expect(await voids()).toBe(1);
  expect(screen.getByTestId('checkout-balance').textContent).toBe('$10.00');
  expect(await storedOrders()).toEqual([]);
});

test('row 34: demoted cash counts through closure', async () => {
  const page = await openPage({ multiplePayments: true });
  await waitFor(() => expect(register.expected.cash).toBe(10000));
  const before = register.expected.cash;
  const sessionId = register.session!.id;
  await ringTen();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(400);
  await draftSaved(400);
  page.show(null);
  await editDraft(draft => { draft.live.registerId = 'other-till'; });
  await page.close();
  await openPage();
  await screen.findByTestId('cart-demoted');
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect((await drafts())[0].payments[0].sessionId).toBe(sessionId);
  await waitFor(() => expect(register.expected.cash).toBe(before + 400));
  await act(async () => { await register.actions.startCounting(); });
  await act(async () => { await register.actions.closeSession({ counted: { cash: before + 400 } }); });
  const closures = await orders().database.collections.closures.find().exec();
  expect(closures.map(row => [row.session_id, row.expected.cash])).toEqual([[sessionId, before + 400]]);
});

test.each([[35, 'out of stock'], [36, 'not loaded']] as const)('row %i: held sale opens when %s', async (row, _stock) => {
  await reloadWithFourHeld({
    storeSettings: { ...noTaxSettings, preventOverselling: true }, productsLoaded: row === 35,
    products: row === 35 ? [{ ...products[0], manage_stock: false, stock_status: 'outofstock' }, ...products.slice(1)] : [],
  });
  await screen.findByTestId('cart-restored');
  if (row === 35) expect(screen.getByTestId('cart-conditions-notice').textContent).toContain('Espresso out of stock');
  expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect((await screen.findByTestId('checkout-commit')).textContent).toBe('Take $6.00 in Cash');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 400], ['cash', 600]] }]);
});

test('row 37: a restored unpaid sale waits at the cart, and says why, until the products are loaded', async () => {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  await page.close();
  const storeSettings = { ...noTaxSettings, preventOverselling: true };
  const reloaded = await openPage({ storeSettings, products: [], productsLoaded: false, status: 'syncing' });
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(screen.getByTestId('cart-stock-waiting').textContent).toContain('Products are still loading');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await act(async () => {});
  expect(screen.queryByTestId('checkout-commit')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  reloaded.show({ storeSettings, productsLoaded: true });
  expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect((await screen.findByTestId('checkout-commit')).textContent).toBe('Take $10.00 in Cash');
});

const stockUnknown: Partial<SaleScreenProps> = {
  storeSettings: { ...noTaxSettings, preventOverselling: true }, products: [], productsLoaded: false, status: 'syncing',
};

test('row 38: a restored sale holding a payment without takenAt is not held while the products are not loaded', async () => {
  await reloadWithFourHeld(stockUnknown, draft => { delete draft.payments[0].takenAt; });
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(await screen.findByTestId('checkout-commit')).not.toBeNull();
});

test('row 39: a restored sale whose only payment is voided is held, and says why, while the products are not loaded', async () => {
  await reloadWithFourHeld(stockUnknown, draft => {
    delete draft.payments[0].takenAt;
    draft.payments[0].status = 'voided';
  });
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(screen.getByTestId('cart-stock-waiting').textContent).toContain('Products are still loading');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await act(async () => {});
  expect(screen.queryByTestId('checkout-commit')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
});

test.each(['cancel', 'park', 'Log in'])('row 40: %s works on an unpaid sale that waits for the products', async action => {
  vi.stubGlobal('sessionStorage', memoryStorage());
  const page = await openPage();
  await ringTen();
  await draftSaved();
  await page.close();
  await openPage(stockUnknown);
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(screen.getByTestId('cart-stock-waiting')).not.toBeNull();
  if (action === 'cancel') {
    fireEvent.click(screen.getByTestId('cart-foot-more'));
    fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
    fireEvent.click(screen.getByTestId('order-details-void'));
    expect(await screen.findByText('Order removed')).not.toBeNull();
  } else if (action === 'park') {
    fireEvent.click(screen.getByTestId('new-order-tab'));
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  } else {
    act(() => signIn.hold('test'));
    fireEvent.click(await screen.findByTestId('session-hold-login'));
    // The till let go of the sale, and the sign-in started.
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null')).toMatchObject({ mode: 'reauth' }));
    expect(screen.queryByTestId('session-hold-refusal')).toBeNull();
  }
  expect(await screen.findByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
  expect(await copies()).toBe(action === 'cancel' ? 0 : 1);
  await waitFor(async () => expect(await drafts()).toEqual([]));
});

/** Overselling prevented, other products stored, the Espresso missing and the download not ended. */
const espressoMissing: Partial<SaleScreenProps> = {
  storeSettings: { ...noTaxSettings, preventOverselling: true }, products: products.slice(1),
  productsLoaded: true, productsDownloaded: false, status: 'syncing',
};

test('row 41 (E3, a guard: also true before this change): a sale holding a captured payment opens at once while a product of its lines is missing', async () => {
  await reloadWithFourHeld(espressoMissing);
  await screen.findByTestId('cart-restored');
  expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect((await screen.findByTestId('checkout-commit')).textContent).toBe('Take $6.00 in Cash');
});

test.each([['failed', espressoMissing, 'remove: Espresso.'], ['failed', stockUnknown, 'Products are still loading'],
  ['pending', espressoMissing, null], ['authorized', espressoMissing, null]] as const)(
  'row 42 (E4; pending and authorized are guards, also true before this change): a sale whose only payment is %s waits for a missing product only when that payment holds no money (%#)', async (legState, props, wait) => {
    await reloadWithFourHeld(props, draft => {
      delete draft.payments[0].takenAt;
      draft.payments[0].status = legState;
    });
    await screen.findByLabelText('Edit quantity of Espresso');
    if (wait) expect(screen.getByTestId('cart-stock-waiting').textContent).toContain(wait);
    else expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
    fireEvent.click(screen.getByTestId('cart-checkout'));
    if (wait) {
      await act(async () => {});
      expect(screen.queryByTestId('checkout-commit')).toBeNull();
      expect(screen.getByTestId('cart-checkout')).not.toBeNull();
    } else await waitFor(() => expect(screen.queryByTestId('cart-checkout')).toBeNull());
  });

/** #932: Cancel wrote the void row of the $4, but the draft that no longer counts it was never saved. */
async function voidRowOnly({ id: sale, payments: [{ id, method, amountMinor, sessionId }] }: any) {
  await orders().database.collections.tender_voids.insert({ paymentId: id, saleId: sale, type: 'void', method, amountMinor, sessionId,
    currency: stores[0].currency, reason: 'cancelled', deviceTime: new Date().toISOString(), deviceTz: 'Europe/Madrid', registerId: 'web', cashierRef });
}

test('#932 T1: a cancelled $4 whose draft was not saved stays cancelled after a reload: the split till takes $10', async () => {
  await reloadWithFourHeld({ multiplePayments: true }, voidRowOnly);
  await screen.findByLabelText('Edit quantity of Espresso');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId('tender-method-pos_cash'));
  expect(screen.getByTestId('tender-take').textContent).toBe('Take $10.00 in Cash');
  await takeLeg(2000);
  await receipt();
  const payments = [{ method: 'cash', amountMinor: 1000, tenderedMinor: 2000, changeMinor: 1000 }];
  expect(await orders().find().exec()).toMatchObject([{ totalMinor: 1000, payments }]);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].map(envelope => envelope.payload.payments)).toMatchObject([payments]);
});

test('#932 T2: the cancelled $4 is not expected in the drawer, and the closing report counts the $10 once', async () => {
  await reloadWithFourHeld({}, voidRowOnly);
  await screen.findByLabelText('Edit quantity of Espresso');
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  await act(async () => {});
  await waitFor(() => expect(register.expected.cash).toBe(10000));
  await takeCash(1000);
  await receipt();
  await waitFor(() => expect(register.expected.cash).toBe(11000));
  await act(async () => { await register.actions.startCounting(); });
  await act(async () => { await register.actions.closeSession({ counted: { cash: 11000 } }); });
  const closures = await orders().database.collections.closures.find().exec();
  expect(closures.map(row => row.expected.cash)).toEqual([11000]);
});

/** Takes the sale of an earlier session up again from the open orders. */
async function takeUp() {
  await screen.findByTestId('cart-demoted');
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  fireEvent.click(screen.getByTestId('cart-demoted-open'));
  await screen.findByTestId('open-orders-list');
  fireEvent.click(parkedRow());
  await screen.findByLabelText('Edit quantity of Espresso');
}

test.each([['T1', 'then switched off'], ['T2', 'on']])('#939 %s: $4 of an earlier session given back, void row and draft not saved, reload, sessions %s: checkout takes the whole $10', async row => {
  const page = await openPage({ multiplePayments: true });
  await ringTen();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(400);
  await draftSaved(400);
  const yesterday = register.session!.id;
  const [{ payments: [held] }] = await drafts();
  await page.close();

  // Count on a page without the till: its register still says that a payment is in progress.
  const count = await openPage(null);
  await act(async () => { await register.actions.startCounting(); });
  await act(async () => { await register.actions.closeSession({ counted: { cash: 10400 } }); });
  const [closure] = await orders().database.collections.closures.find().exec();
  expect(closure.expected.cash).toBe(10400);
  expect(closure.breakdowns.held_payments.map((p: any) => [p.clientPaymentId, p.amountMinor])).toEqual([[held.id, 400]]);
  await count.close();

  const next = await openPage(null);
  expect(register.session!.id).not.toBe(yesterday);
  next.show({ multiplePayments: true });
  await takeUp();
  await draftSaved(400);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  const books = orders().database.collections;
  const lost = [vi.spyOn(books.tender_voids, 'bulkInsert'), vi.spyOn(books.drafts, 'upsert')];
  for (const write of lost) write.mockRejectedValue(new Error('disk full'));
  fireEvent.click(await screen.findByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(lost.map(write => write.mock.calls.length > 0)).toEqual([true, true]));
  await draftSaved(400);
  await next.close();

  await openPage({ multiplePayments: true });
  await screen.findByLabelText('Edit quantity of Espresso');
  if (row === 'T1') {
    await toggleRegisterSessions();
    await waitFor(() => expect(register.enabled).toBe(false));
  }
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId('tender-method-pos_cash'));
  const asked = screen.getByTestId('tender-take').textContent;
  await takeLeg(Number(asked!.replace(/\D/g, '')));
  const finished = await waitFor(() => {
    const done = !!screen.queryByTestId('receipt-order');
    expect(done || screen.queryAllByText(EARLIER_CASH_ALREADY_RETURNED).length > 0).toBe(true);
    return done;
  });
  const books2 = orders().database.collections;
  const paidOut = (await books2.cash_movements.find().exec()).map((m: any) => [m.type, m.amountMinor]);
  expect({ asked, finished, orders: await storedOrders(), paidOut, voidRows: await voids() })
    .toEqual({ asked: 'Take $10.00 in Cash', finished: true, orders: [{ total: 1000, payments: [['cash', 1000]] }], paidOut: [['paid_out', 400]], voidRows: 0 });
  if (row === 'T2') await waitFor(() => expect(register.expected.cash).toBe(10600));
});

/** A till with $4 held, back at the cart, and what a press of a product must not do. */
async function refusedTill(props: Partial<SaleScreenProps> = {}, width = 600, view?: object) {
  await reloadWithFourHeld(props, () => {
    vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
    localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', ...view }));
  });
  await screen.findByTestId('cart-restored');
  await draftSaved(400);
  act(() => dismissToast());
  const logs = [vi.spyOn(cartLogger, 'info'), vi.spyOn(scanLogger, 'info')];
  return async () => {
    expect(logs.flatMap(log => log.mock.calls)).toEqual([]);
    await draftSaved(400);
    expect((await drafts())[0].lineItems.map(line => [line.name, line.quantity])).toEqual([['Espresso', 2], ['Cold Brew', 1]]);
  };
}
const reason = expect.objectContaining({ id: TILL_MESSAGE_TOAST_ID, type: 'warning', title: SALE_HAS_PAYMENT });

test('#796 A-1, A-5: with $4 held a tapped product says why it is refused, and is not "added to cart"', async () => {
  const nothingAdded = await refusedTill();
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(getToasts()).toEqual([reason]);
  expect(cartTabCount()).toBe('3');
  await nothingAdded();
});

test('#796 A-2: with $4 held a scanned product says why it is refused, with the failure tone', async () => {
  const nothingAdded = await refusedTill();
  installFakeAudio();
  localStorage.setItem(SCAN_SOUND_KEY, JSON.stringify({ enabled: true, theme: 'classic' }));
  const input = screen.getByPlaceholderText('Search products') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2000000000015' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(getToasts()).toHaveLength(2);
  expect(getToasts()).toEqual(expect.arrayContaining([reason,
    expect.objectContaining({ id: SCAN_ALERT_TOAST_ID, type: 'error', title: 'Couldn’t add to cart', description: 'Espresso' })]));
  expect(tones()).toEqual(['square 330', 'square 220']);
  expect(input.value).toBe('');
  await nothingAdded();
});

test('#796 A-3: with $4 held a refused variation says why and leaves the chooser open', async () => {
  // "Any" size: a variant that leaves an attribute open waits on the cashier's pick, so the tap opens the chooser.
  const [black] = variations.documents.map(doc => doc.payload);
  const shirt = { ...products[2], variation_docs: [{ ...black, attributes: black.attributes.filter(({ name }) => name === 'Colour') }],
    attributes: [['Size', 'S', 'M'], ['Colour', 'Black']].map(([name, ...options], position) => ({ id: 0, name, position, visible: true, variation: true, options })) };
  const nothingAdded = await refusedTill({ products: [products[0], products[1], shirt] as typeof products }, 900, { view: 'table' });
  fireEvent.click(screen.getByText('T-Shirt'));
  const chooser = within(screen.getByTestId('variation-picker'));
  fireEvent.click(chooser.getByText('M'));
  fireEvent.click(chooser.getByTestId('variation-popover-add-to-cart'));
  expect(getToasts()).toEqual([reason]);
  expect(screen.getByTestId('variation-picker')).not.toBeNull();
  await nothingAdded();
});

test('#796 A-4: with $4 held a refused product on backorder gets no backorder message', async () => {
  const nothingAdded = await refusedTill({ storeSettings: { ...noTaxSettings, preventOverselling: true },
    products: [{ ...products[0], stock_quantity: 0, stock_status: 'onbackorder', backorders: 'notify' }, products[1]] as typeof products },
  600, { showOutOfStock: true });
  fireEvent.click(productsPane().getByText('Espresso'));
  expect(getToasts()).toEqual([reason]);
  await nothingAdded();
});

const draftRows = async () => (await orders().database.collections.drafts.find().exec()).map((doc: any) => doc.toJSON(true));
/** #964: the split till took $4 of the $10 and the cashier left the sale screen. The order store stays open; the page's last write has ended. */
async function leaveWithFourHeld() {
  const page = await openPage({ multiplePayments: true });
  await ringTen();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(400);
  await draftSaved(400);
  page.show(null);
  let last: unknown;
  await waitFor(async () => {
    const [before, now] = [last, await draftRows()];
    last = now;
    expect(now).toEqual(before);
  }, { interval: 100 });
  return page;
}
/** The sale is back on the sale screen: what the split till asks for, and the status of the stored $4. */
async function askedOnReturn() {
  await screen.findByLabelText('Edit quantity of Espresso');
  const [{ payments }] = await drafts();
  // The notice is there only while a payment still stands.
  if (payments.some(p => p.status !== 'voided')) await screen.findByTestId('cart-restored');
  else expect(screen.queryByTestId('cart-restored')).toBeNull();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(await screen.findByTestId('tender-method-pos_cash'));
  return [screen.getByTestId('tender-take').textContent, payments.map(p => [p.amountMinor, p.status === 'voided'])];
}
const cancelledFour = ['Take $10.00 in Cash', [[400, true]]];

/** The $4 of an earlier session was paid out in a later one, which is closed and lists the payout. */
async function paidOutOnly(draft: any) {
  const books = orders().database.collections;
  const [{ id: paymentId }] = draft.payments;
  const [id, at, movement] = ['later', new Date().toISOString(), cashReturnId(paymentId, 0)];
  draft.payments[0].sessionId = 'earlier';
  await books.register_sessions.insert({ id, register_id: 'web', status: 'closed', opened_at_gmt: at, counted_float_minor: 0 });
  await books.cash_movements.insert({ id: movement, session_id: id, type: 'paid_out', amountMinor: 400, reason: `Cash given back, sale ${draft.id}`, created_at_gmt: at });
  await books.closures.insert({ id, session_id: id, register_id: 'web', number: 99, opened_at: at, closed_at: at, till_expected: {}, expected: {}, counted: {}, variance: {},
    period_sales_total_minor: 0, period_refunds_total_minor: 0, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0, unsynced_count: 0,
    unsynced_total_minor: 0, software_version: 'test', breakdowns: {}, order_ids: [], movement_ids: [movement], print_count: 0 });
}

test.each<[string, ((draft: any) => Promise<void>) | undefined, unknown[]]>([
  ['A-1 a void row', voidRowOnly, cancelledFour],
  ['A-2 a payout', paidOutOnly, cancelledFour],
  ['A-3 no cancel', undefined, ['Take $6.00 in Cash', [[400, false]]]],
])('#964 %s of the held $4 is on the sale when the cashier comes back to the sale screen', async (_row, cancel, expected) => {
  const page = await leaveWithFourHeld();
  if (cancel) await editDraft(cancel);
  page.show({ multiplePayments: true });
  expect(await askedOnReturn()).toEqual(expected);
});

test('#964 A-4 until the correction has ended no sale is put back and no draft is written', async () => {
  const page = await leaveWithFourHeld();
  await editDraft(voidRowOnly);
  const before = await draftRows();
  const journal = orders().database.collections.tender_voids;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const find = journal.findByIds.bind(journal);
  const read = vi.spyOn(journal, 'findByIds').mockImplementationOnce((ids: string[]) => ({ exec: () => gate.then(() => find(ids).exec()) }) as any);
  page.show({ multiplePayments: true });
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 500); }));
  expect(read).toHaveBeenCalledOnce();
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(await draftRows()).toEqual(before);
  await act(async () => { release(); });
  expect(await askedOnReturn()).toEqual(cancelledFour);
});

test('#964 A-8 a void row of the held $4 is on the sale when the till comes back to its cashier from another one', async () => {
  const page = await leaveWithFourHeld();
  await editDraft(voidRowOnly);
  const [me, mine] = [loadSession()!, orders().database];
  saveCashiers({ [me.site.home]: [{ ...me, tokens: { ...me.tokens, user: { id: 3, uuid: 'sam', displayName: 'Sam' } } }] });
  const switchTo = async (uuid: string, name: string) => {
    await act(async () => { await signIn.switchCashier(uuid); });
    await waitFor(() => expect(outbox.enabled && outbox.orders?.database.name).toBe(name));
  };
  await switchTo('sam', ordersDatabaseName({ ...me, tokens: { ...me.tokens, user: { ...me.tokens.user, id: 3 } } }));
  await waitFor(() => expect(mine.closed).toBe(true));
  await switchTo('cashier', mine.name);
  await waitFor(() => expect(register.saleSession?.id).toBeTruthy());
  page.show({ multiplePayments: true });
  expect(await askedOnReturn()).toEqual(cancelledFour);
});

/** A till without an open sale is left, after `before`; the correction of the next mount waits for `release`. Without a payment in a draft it reads the drafts alone. */
async function leaveWithCorrectionHeld(before?: () => Promise<void>, opening = openPage({ multiplePayments: true })) {
  const page = await opening;
  await before?.();
  page.show(null);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { drafts: stored } = orders().database.collections;
  const find = stored.find.bind(stored);
  const read = vi.spyOn(stored, 'find').mockImplementationOnce(() => ({ exec: () => gate.then(() => find().exec()) }) as any);
  return { page, read, release };
}
const said = () => getToasts().map(({ title }) => title);
const STARTING = 'The till is still starting. Try again in a moment.';

test('#964 A-5 checkout waits for the correction, so a payment taken after it survives a reload', async () => {
  const { page, read, release } = await leaveWithCorrectionHeld();
  page.show({ multiplePayments: true });
  await ringTen();
  expect(read).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await act(async () => {});
  expect(said().filter(title => title === STARTING)).toHaveLength(1);
  expect(screen.queryByTestId('checkout-title-bar')).toBeNull();
  await act(async () => { release(); });
  await waitFor(() => expect(said()).not.toContain(STARTING));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(400);
  await draftSaved(400);
  await page.close();
  await openPage({ multiplePayments: true });
  expect(await askedOnReturn()).toEqual(['Take $6.00 in Cash', [[400, false]]]);
});

test('#964 A-6 a correction that does not end by the limit: checkout says that the till cannot save sales', async () => {
  const { page, read } = await leaveWithCorrectionHeld();
  // Every step is synchronous here: the finders of testing-library wait on setTimeout.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    page.show({ multiplePayments: true });
    const [espresso, coldBrew] = ['Espresso', 'Cold Brew'].map(name => screen.getByText(name));
    for (const tile of [espresso, espresso, coldBrew]) fireEvent.click(tile);
    expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
    act(() => { vi.advanceTimersByTime(ORDER_STORE_OPEN_LIMIT_MS - 1); });
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect([said().includes(STARTING), read.mock.calls.length]).toEqual([true, 1]);
    act(() => { vi.advanceTimersByTime(1); });
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(said()).toContain("This till can't save sales right now. Reload the page before you take payment. The items in this cart will have to be added again.");
    expect(screen.queryByTestId('checkout-title-bar')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

/** Keeps the limits of ORDER_STORE_OPEN_LIMIT_MS off the clock; the answer lets the last one pass. */
function holdLimit() {
  const real = globalThis.setTimeout;
  let limit: (() => void) | undefined;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
    ms === ORDER_STORE_OPEN_LIMIT_MS ? (limit = run, 0) : real(run, ms)) as unknown as typeof setTimeout);
  return () => act(() => { limit!(); });
}
async function parkTen() {
  await ringTen();
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await waitFor(async () => expect(await drafts()).toEqual([]));
}
const tapParked = () => act(async () => { fireEvent.click(parkedTabs()[0]); });

test('#964 A-7 a check that never ends: the parked sale is refused, and comes back after a reload', async () => {
  const { page } = await leaveWithCorrectionHeld(parkTen);
  const passLimit = holdLimit();
  page.show({ multiplePayments: true });
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  passLimit();
  await tapParked();
  expect(said()).toContain("This till can't open parked sales right now. Reload the page, then resume the sale.");
  expect([await copies(), !!screen.queryByText(EMPTY_CART_TEXT)]).toEqual([1, true]);
  await page.close();
  await openPage({ multiplePayments: true });
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await tapParked();
  await screen.findByLabelText('Edit quantity of Cold Brew');
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
  await waitFor(async () => expect([await copies(), parkedTabs().length]).toEqual([0, 0]));
});

test('#964 S-1 an order store that could not be opened at all: a parked sale comes back', async () => {
  storage.createStorageInstance = async () => { throw new Error('storage failed'); };
  render(till({}));
  await waitFor(() => expect(outbox.enabled && outbox.openFailed).toBe(true));
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await tapParked();
  await screen.findByLabelText('Edit quantity of Espresso');
  await waitFor(async () => expect(await copies()).toBe(0));
});

test('#964 S-2 after a first opening that ended late a return to the sale screen waits for its check alone', async () => {
  let open!: () => void;
  const late = new Promise<void>(resolve => { open = resolve; });
  const create = storage.createStorageInstance.bind(storage);
  storage.createStorageInstance = async params => { await late; return create(params); };
  const passLimit = holdLimit();
  const opening = openPage({ multiplePayments: true });
  await waitFor(() => { passLimit(); expect(outbox.enabled && outbox.openFailed).toBe(true); });
  open();
  const { page } = await leaveWithCorrectionHeld(parkTen, opening);
  expect(outbox.enabled && outbox.openFailed).toBe(true);
  page.show({ multiplePayments: true });
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  fireEvent.click(await screen.findByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await waitFor(() => expect(said()).toContain(STARTING));
  expect(said().join()).not.toContain("can't save sales");
  act(() => dismissToast());
  await tapParked();
  expect(said()).toContain(STARTING);
  expect(await copies()).toBe(1);
});

/** Parks the $10 with "+"; the page stops after the copy is stored and before the library has removed its draft. */
async function stopWhileParking(change: (draft: any) => void = () => {}, before?: () => Promise<void> | void) {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  const [doc] = await orders().database.collections.drafts.find().exec();
  const row = doc.toJSON();
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(async () => expect([await copies(), (await drafts()).length]).toEqual([1, 0]));
  page.show(null);
  await before?.();
  const draft = JSON.parse(row.data);
  change(draft);
  await orders().database.collections.drafts.insert({ ...row, data: JSON.stringify(draft) });
  await page.close();
  act(() => dismissToast());
}
async function reloadWhileParking(change?: (draft: any) => void) {
  await stopWhileParking(change);
  return openPage();
}
/** A page load that opens no register session. */
async function loadWithoutSession() {
  startPass.runs.clear();
  startPass.storedHere.clear();
  const page = render(till({}));
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId && !register.loading).toBe(true));
  expect(register.saleSession).toBeUndefined();
  return page;
}

test('#955 P-1 A: with sessions off the $4 stays on the $10 sale through two reloads and is paid only once', async () => {
  const page = await leaveWithFourHeld();
  page.show({ multiplePayments: true });
  await screen.findByTestId('cart-restored');
  await toggleRegisterSessions();
  await waitFor(() => expect(register.enabled).toBe(false));
  const id = await saleId();
  await page.close();

  for (const finish of [false, true]) {
    const reopened = await loadWithoutSession();
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    expect(within(parkedTabs()[0]).getByTestId(`open-order-chip-${id}`).getAttribute('aria-label')).toContain('$6.00 due');
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
    await tapParked();
    await screen.findByLabelText('Edit quantity of Espresso');
    expect(parkedTabs()).toHaveLength(0);
    await draftSaved(400);
    expect(await saleId()).toBe(id);
    expect(parkedTabs()).toHaveLength(0);
    await checkout('pos_cash');
    expect(legs()).toEqual([expect.stringContaining('$4.00')]);
    expect(commit().textContent).toBe('Take $6.00 in Cash');
    if (finish) {
      fireEvent.click(commit());
      await receipt();
      fireEvent.click(screen.getByText('New sale'));
      await waitFor(async () => expect(await drafts()).toEqual([]));
    } else expect(await storedOrders()).toEqual([]);
    const { database } = orders();
    reopened.unmount();
    await waitFor(() => expect(database.closed).toBe(true));
  }
  await loadWithoutSession();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 400], ['cash', 600]] }]);
  expect([parkedTabs().length, await drafts()]).toEqual([0, []]);
});

test('#955 P-2 C: sessions switched back on before reload leave exactly one copy in the cart or list', async () => {
  const page = await leaveWithFourHeld();
  page.show({ multiplePayments: true });
  await screen.findByTestId('cart-restored');
  await toggleRegisterSessions();
  await waitFor(() => expect(register.enabled).toBe(false));
  await toggleRegisterSessions();
  await waitFor(() => expect(register.enabled).toBe(true));
  await page.close();
  await openPage();
  await waitFor(() => expect(screen.queryAllByLabelText('Edit quantity of Espresso').length + parkedTabs().length).toBe(1));
  expect((await drafts()).map(draft => draft.payments.map(p => p.amountMinor))).toEqual([[400]]);
});

test('#955 P-3 L: taking up a leftover draft of a completed sale cannot take another payment', async () => {
  const page = await reloadWithFourHeld();
  await screen.findByTestId('cart-restored');
  await checkout('pos_cash');
  fireEvent.click(commit());
  await receipt();
  expect([await drafts(), await storedOrders()].map(rows => rows.length)).toEqual([1, 1]);
  // With its good note the finished sale is not listed (#1085): a damaged one keeps it there to be taken up.
  page.show(null);
  await editDraft(draft => { draft.enteredPayment.amountMinor = String(draft.enteredPayment.amountMinor); });
  await page.close();
  sessionsOff();
  await loadWithoutSession();
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await tapParked();
  await waitFor(async () => expect(await drafts()).toEqual([]));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  expect(screen.queryByTestId('checkout-commit')).toBeNull();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 400], ['cash', 600]] }]);
});

async function openOnce() {
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await waitFor(async () => expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([0, 0, 1]));
  expect(screen.getByTestId('cart-checkout').textContent).toContain('$10.00');
}

test('#1052 C-1: a reload in the moment of parking leaves the sale open, and not parked too', async () => {
  await reloadWhileParking();
  await openOnce();
});

test('#1052 C-2: in another register session that sale is in the strip once', async () => {
  await reloadWhileParking(draft => { draft.live.sessionId = 'earlier'; });
  await waitFor(async () => expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([0, 1, 1]));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
});

test('#1052 C-3: that sale is paid once, and nothing of it comes back', async () => {
  const page = await reloadWhileParking();
  await openOnce();
  await checkout('pos_cash');
  fireEvent.click(commit());
  await receipt();
  const paid = [{ total: 1000, payments: [['cash', 1000]] }];
  expect([await storedOrders(), await copies()]).toEqual([paid, 0]); // the receipt shows no strip
  await page.close();
  await openPage();
  await waitFor(async () => expect(await drafts()).toEqual([]));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect([await storedOrders(), parkedTabs().length, await copies()]).toEqual([paid, 0, 0]);
});

test('#1052 C-4 guard: the draft was changed after the copy was stored: both are there', async () => {
  await reloadWhileParking(draft => { draft.lineItems[0].quantity = 3; });
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await waitFor(async () => expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([1, 1, 1]));
});

test('#1052 C-5 guard: three copies of one sale without its draft all stay after a reload', async () => {
  const page = await openPage();
  await parkTen();
  const cart = (await parkedCarts.findOne().exec())!.toMutableJSON() as ParkedCart;
  await parkedCarts.bulkInsert(['copy0001', 'copy0002'].map(end => ({ ...cart, id: `${copiedOrderId(cart.id)}~${end}` })));
  await page.close();
  await openPage();
  await waitFor(() => expect(startPass.runs.size).toBe(1));
  await act(async () => { await Promise.all(startPass.runs.values()); });
  await waitFor(async () => expect([await copies(), parkedTabs().length]).toEqual([3, 3]));
});

test('#1052 C-6 guard: a pair stored while the page runs stays when the sale screen comes back', async () => {
  const page = await openPage();
  await ringTen();
  await draftSaved();
  page.show(null);
  const [draft] = await drafts();
  await parkedCarts.insert(parkCart(draft));
  page.show({});
  expect(await screen.findByLabelText('Edit quantity of Espresso')).not.toBeNull();
  await waitFor(async () => expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([1, 1, 1]));
});

test('#1052 C-7 guard: a parked sale without a stored live draft stays in one tab', async () => {
  const { page, release } = await leaveWithCorrectionHeld();
  startPass.runs.clear(); // the next mount is the first of its page load
  page.show({});
  await ringTen();
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(async () => expect([await copies(), parkedTabs().length]).toEqual([1, 1]));
  await act(async () => { release(); });
  await ringTen();
  await draftSaved();
  expect([await copies(), parkedTabs().length]).toEqual([1, 1]);
});

test('#1052 C-8: with the register closed the draft alone stays, and the sale is there once after the register opens', async () => {
  await stopWhileParking(undefined, closeRegister);
  await loadWithoutSession();
  await waitFor(async () => expect([await copies(), (await drafts()).length]).toEqual([0, 1]));
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  await tapParked();
  expect(await screen.findByLabelText('Edit quantity of Cold Brew')).not.toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toContain('2');
  await openOnce();
});

test('#1052 C-9 guard: with register sessions off the copy stays, in one tab: the draft would not be shown', async () => {
  await stopWhileParking(undefined, sessionsOff);
  await loadWithoutSession();
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await waitFor(() => expect(startPass.runs.size).toBe(1));
  await act(async () => { await Promise.all(startPass.runs.values()); });
  expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([1, 1, 1]);
});

function voidedCash(draft: any) {
  draft.payments = [{ id: 'p-cash', method: 'cash', amountMinor: 400, tenderedMinor: 500, changeMinor: 100,
    status: 'voided', takenAt: draft.live.at, sessionId: draft.live.sessionId }];
}

test('C-10: with sessions on, a sale with a voided payment opens once after a stop while parking', async () => {
  await reloadWhileParking(voidedCash);
  await openOnce();
});

test('C-11: with sessions off, a sale with a voided payment is listed once and paid once', async () => {
  await stopWhileParking(voidedCash, sessionsOff);
  const page = await loadWithoutSession();
  await waitFor(async () => expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([0, 1, 1]));
  await tapParked();
  await screen.findByLabelText('Edit quantity of Espresso');
  await checkout('pos_cash');
  expect(commit().textContent).toBe('Take $10.00 in Cash');
  fireEvent.click(commit());
  await receipt();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
  fireEvent.click(screen.getByText('New sale'));
  await waitFor(async () => expect(await drafts()).toEqual([]));
  const { database } = orders();
  page.unmount();
  await waitFor(() => expect(database.closed).toBe(true));
  await loadWithoutSession();
  expect(await storedOrders()).toEqual([{ total: 1000, payments: [['cash', 1000]] }]);
  expect([parkedTabs().length, await drafts(), await copies()]).toEqual([0, [], 0]);
});

test('C-12 guard: with sessions off, another register’s draft with a voided payment keeps its copy in one tab', async () => {
  await stopWhileParking(draft => { voidedCash(draft); draft.live.registerId = 'other'; }, sessionsOff);
  await loadWithoutSession();
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await waitFor(() => expect(startPass.runs.size).toBe(1));
  await act(async () => { await Promise.all(startPass.runs.values()); });
  expect([await copies(), parkedTabs().length, (await drafts()).length]).toEqual([1, 1, 1]);
});

test('#1085 T-13: a cash sale completed with the filled-in amount, its page closed on the receipt, is not listed with sessions off', async () => {
  const page = await openPage();
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  await checkout('pos_cash');
  const left = async () => (await drafts()).map((draft: any) => [draft.payments, draft.enteredPayment]);
  const noteOnly = [[[], expect.objectContaining({ paymentId: expect.any(String), method: 'cash', amountMinor: 300 })]];
  await waitFor(async () => expect(await left()).toEqual(noteOnly));
  fireEvent.click(commit());
  await receipt();
  const paid = [{ total: 300, payments: [['cash', 300]] }];
  // The leftover draft still carries the amount as a note, and no payment.
  expect(await left()).toEqual(noteOnly);
  expect(await storedOrders()).toEqual(paid);
  await page.close();
  sessionsOff();
  await loadWithoutSession();
  await waitFor(() => expect(parkedTabs()).toHaveLength(0));
  // The list is read after the first paint: look again once it has settled.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 500); }));
  expect([(await drafts()).length, parkedTabs().length, await storedOrders()]).toEqual([1, 0, paid]);
});
