import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope, RegisterInfo, ServerCapabilities, StoreClock } from '@tallyui/core';
import { adoptStoreCounters, advancePerpetual, bindRegister, ensureRegister, mintClosureNumber, readBoundRegister, readFresh, readRegister, RegisterHeldCashChangedError, unbindRegister, type Closure, type CommandTransport, type RegisterSession } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import type { CashierCapabilities } from '../lib/auth/capabilities';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { loadSession, PENDING_KEY, saveSession } from '../lib/auth/session';
import { CatalogueContext, NO_CATALOGUE } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { openOrderStore, ordersDatabaseName } from '../lib/sale/order-store';
import { parkedCartMigrationStrategies, parkedCartSchema, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { REGISTER_LIST_WAIT_MS, RegisterProvider, useRegister } from '../lib/register/register-context';
import { REGISTER_ID } from '../lib/register/register-id';
import { pressChord } from '../lib/sale/till-chords';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { openAddMenuItem, openRegisterPanel, sessionsOff } from './cart-head-helpers';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';
import { parkedTabs } from './open-orders-helpers';
import { takeCash } from './tender-helpers';

// The library's own binding writes and reads, wrapped so N7, R5, R8, S5, U1, U2 and N-8 can make one fail, and S8 and S9 can hold one.
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  return { ...pos, ensureRegister: vi.fn(pos.ensureRegister), adoptStoreCounters: vi.fn(pos.adoptStoreCounters), bindRegister: vi.fn(pos.bindRegister), unbindRegister: vi.fn(pos.unbindRegister), readBoundRegister: vi.fn(pos.readBoundRegister) };
});

const FRONT = { id: '11111111-1111-4111-8111-111111111111', name: 'Front Counter' };
const BACK = { id: '22222222-2222-4222-8222-222222222222', name: 'Back Counter' };
const GONE = { id: '33333333-3333-4333-8333-333333333333', name: 'Old Counter' };
const storeName = stores[0].name;

const siteAt = (home: string) =>
  ({ name: storeName, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` });
let storage: ReturnType<typeof getRxStorageMemory>;

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  storage = getRxStorageMemory();
  saveSession({
    site: siteAt(`https://shop.example/${crypto.randomUUID()}`),
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
});

afterEach(() => { cleanup(); dismissToast(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type ListRegisters = () => Promise<RegisterInfo[]>;
type RegisterTotals = (context: unknown, id: string) => Promise<RegisterInfo['counters']>;
const lists = (...registers: RegisterInfo[]) => vi.fn<ListRegisters>(async () => registers);
const pending = () => {
  let answer!: (registers: RegisterInfo[]) => void;
  return { list: vi.fn<ListRegisters>(() => new Promise(resolve => { answer = resolve; })), answer: (...registers: RegisterInfo[]) => answer(registers) };
};

// The cashier's rights at a store without the permission registry, where the reports right shows the expected cash.
const RIGHT: CashierCapabilities = { known: true, granted: ['view_woocommerce_pos_reports'], registry: false };
const NO_RIGHT: CashierCapabilities = { known: true, granted: ['edit_products'], registry: false };
const UNREAD: CashierCapabilities = { known: false, reason: 'Unavailable' };

/**
 * The till at a store whose register list is `listRegisters`, as register-sessions-default.test.tsx mounts it. Without
 * one the connector cannot list. `unread`: the store's capabilities could not be read. `props`: more for the sale screen.
 * `registerTotals`: the store's answer for a register listed without totals; none unless given, never the network.
 * `storeClock`: the store's own time, likewise.
 * `cashier`: null while there is no list yet. `context`: no catalogue provider, or one with no catalogue, in that status.
 */
function start(listRegisters: ListRegisters | undefined, { capable = true, unread = false, props = {} as Partial<ComponentProps<typeof SaleScreen>>,
  cashier = RIGHT as CashierCapabilities | null, context = undefined as 'none' | 'idle' | 'syncing' | 'error' | undefined,
  registerTotals = (async () => undefined) as RegisterTotals,
  storeClock = (async () => undefined) as () => Promise<StoreClock | undefined> } = {}) {
  let snapshot!: ReturnType<typeof useRegister>;
  let auth!: ReturnType<typeof useSession>;
  let outbox!: ReturnType<typeof useOutbox>;
  const renders: { bound: string | null; enabled: boolean }[] = [];
  function Probe() {
    snapshot = useRegister(); auth = useSession(); outbox = useOutbox();
    renders.push({ bound: snapshot.boundRegisterId, enabled: snapshot.enabled });
    return null;
  }
  const connector = { ...createWooCommerceConnector(), listRegisters, registerTotals, storeClock };
  const catalogue = { connector, capabilities: unread ? undefined : { orderCreate: 1, ...(capable ? { register: 1 } : {}) } } as unknown as Catalogue;
  let value = context === 'none' ? NO_CATALOGUE
    : { catalogue: context ? null : catalogue, cashier: cashier ?? undefined, products: [], status: context ?? 'ready' as const };
  const send: CommandTransport<OrderCreateEnvelope>['send'] = async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  });
  const transportFor = () => ({ send });
  const tree = (status: OnlineStatus) => (
    <OnlineStatusContext.Provider value={{ status }}>
      <SessionProvider>
        <CatalogueContext.Provider value={value}>
          <OutboxProvider transportFor={transportFor} storage={storage}>
            <RegisterProvider>
              <Probe />
              <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
                storeName={storeName} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
                onSwitchCashier={async () => null} cashiers={[]} {...props} />
              <PortalHost />
            </RegisterProvider>
          </OutboxProvider>
        </CatalogueContext.Provider>
      </SessionProvider>
    </OnlineStatusContext.Provider>
  );
  const view = render(tree('online-website-available'));
  return {
    get register() { return snapshot; },
    get auth() { return auth; },
    renders,
    get collections() { return (outbox as Extract<typeof outbox, { enabled: true }>).orders!.database.collections as Collections; },
    setOnline: (status: OnlineStatus) => view.rerender(tree(status)),
    setCashier: (next: CashierCapabilities) => { value = { ...value, cashier: next }; view.rerender(tree('online-website-available')); },
    stop: () => view.unmount(),
  };
}

type Collections = Awaited<ReturnType<typeof openOrderStore>>['orders']['database']['collections'];
/** Reads or seeds the till's database while no till is mounted. A stopped till closes its store a moment later. */
async function atRest<T>(work: (collections: Collections, storeKey: string) => Promise<T>, session = loadSession()!): Promise<T> {
  const storeKey = ordersDatabaseName(session);
  const store = await vi.waitFor(() => openOrderStore(storeKey, storage));
  try {
    return await work(store.orders.database.collections, storeKey);
  } finally {
    await store.close();
  }
}
const storedBinding = () => atRest((collections, storeKey) => readBoundRegister(collections.register_sessions, storeKey));
const bindTo = (register: { id: string; name: string }) =>
  atRest((collections, storeKey) => bindRegister(collections.register_sessions, storeKey, register).then(() => {}));
// A close stamps the session's own id as its closure's before the closure is written (session-store.ts).
const seedSession = (id: string, register_id: string, status: RegisterSession['status']) => atRest((collections, store_key) =>
  collections.register_sessions.insert({ id, closure_id: status === 'closed' ? id : null, register_id, store_key, status, opened_at_gmt: '2026-12-01T09:00:00Z', counted_float_minor: 10000 }));

const boundTo = (app: ReturnType<typeof start>, id: string) => waitFor(() => expect(app.register.boundRegisterId).toBe(id));
const place = () => screen.getByTestId('register-bar-place').textContent;
const pill = () => screen.queryByTestId('register-bar-pill')?.textContent;
function expectNoCart() {
  expect(screen.queryByTestId('cart-empty')).toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
}
async function pressOpen() {
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
}
async function openWithFloat(app: ReturnType<typeof start>) {
  await pressOpen();
  await screen.findByTestId('cart-empty');
  await act(async () => {});
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
}

test('T1: two registers draw the picker and no cart; the picked one is named and bound again at the next start', async () => {
  const app = start(lists(FRONT, BACK));
  expect(await screen.findByTestId(`register-picker-row-${FRONT.id}`)).not.toBeNull();
  expectNoCart();
  expect(pill()).toBe('Choose register');
  expect(place()).toBe(storeName);
  act(() => app.register.pickRegister('not-a-register'));
  fireEvent.click(screen.getByTestId(`register-picker-row-${BACK.id}`));
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(app.register.boundRegisterId).toBe(BACK.id);
  expect(place()).toBe(`${storeName} · ${BACK.name}`);
  // The picker is for an unbound till: a bound one does not move.
  await act(async () => app.register.pickRegister(FRONT.id));
  expect(app.register.boundRegisterId).toBe(BACK.id);
  app.stop();
  expect(await storedBinding()).toEqual(BACK);

  const again = start(lists(FRONT, BACK));
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  await waitFor(() => expect(again.register.registerList).toBe('ready'));
  expect(again.register.boundRegisterId).toBe(BACK.id);
  expect(screen.queryByTestId(`register-picker-row-${FRONT.id}`)).toBeNull();
}, 20_000);

test('T2: the only register is bound without asking, and its configured float is suggested', async () => {
  const app = start(lists({ ...FRONT, defaultFloatMinor: 20000 }));
  await boundTo(app, FRONT.id);
  await screen.findByTestId('open-register-card');
  expect((screen.getByTestId('open-register-amount') as HTMLInputElement).value).toBe('200.00');
  expect(app.register.configuredFloatMinor).toBe(20000);
  expect(app.register.registerName).toBe(FRONT.name);
  expect(place()).toBe(storeName);
});

test('T3: while the list is on its way and nothing is stored, loading rows stand in for the cart', async () => {
  start(pending().list);
  expect(await screen.findByTestId('register-list-loading')).not.toBeNull();
  expectNoCart();
  expect(pill()).toBeUndefined();
});

test('T4: a list that fails with nothing stored draws the unreachable card; Try again asks once more and binds', async () => {
  const second = pending();
  const list = vi.fn<ListRegisters>(second.list).mockRejectedValueOnce(new Error('offline'));
  const app = start(list);
  const retry = await screen.findByTestId('register-picker-unreachable-retry');
  expect(screen.getByTestId('register-picker-unreachable')).not.toBeNull();
  expectNoCart();
  expect(pill()).toBe('Offline');
  expect(list).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  await act(async () => {});
  // The card stays while the retry runs, and pressing it again asks nothing more.
  fireEvent.click(screen.getByTestId('register-picker-unreachable-retry'));
  await act(async () => {});
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => second.answer(FRONT));
  await boundTo(app, FRONT.id);
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(screen.queryByTestId('register-picker-unreachable')).toBeNull();
});

test('G-1: the unreachable card links to the register guide, and a press leaves the till as it was', async () => {
  const open = vi.spyOn(ReactNative.Linking, 'openURL').mockResolvedValue(true);
  const list = vi.fn<ListRegisters>().mockRejectedValue(new Error('offline'));
  start(list);
  const guide = await screen.findByTestId('register-picker-unreachable-guide');
  expect(guide.getAttribute('role')).toBe('link');
  expect(guide.textContent).toBe('Register guide');
  await act(async () => {});
  fireEvent.click(guide);
  await act(async () => {});
  expect(open).toHaveBeenCalledExactlyOnceWith('https://docs.wcpos.com/stores/registers-and-devices#choosing-a-store-and-a-register');
  expect(list).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('register-picker-unreachable')).not.toBeNull();
  open.mockRestore();
});

test('a failed list is asked for again when the till comes back online', async () => {
  const list = lists(FRONT).mockRejectedValueOnce(new Error('offline'));
  const app = start(list);
  await screen.findByTestId('register-picker-unreachable');
  app.setOnline('offline');
  expect(list).toHaveBeenCalledTimes(1);
  app.setOnline('online-website-available');
  await boundTo(app, FRONT.id);
  expect(list).toHaveBeenCalledTimes(2);
});

test('T5, T6: a session open at the device\'s own register keeps the till until it is closed; the next start moves it', async () => {
  const before = start(lists(), { capable: false });
  await openWithFloat(before);
  const own = before.register.deviceRegisterId!;
  expect(before.register.boundRegisterId).toBe(own);
  const sessionId = before.register.session!.id;
  before.stop();
  expect((await storedBinding())?.id).toBe(own);

  const app = start(lists(FRONT));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.boundRegisterId).toBe(own);
  await waitFor(() => expect(app.register.session?.id).toBe(sessionId));
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('count-close'));
  expect((await screen.findByTestId('closure-title')).textContent).toBe('Closure #1 written');
  // Still the old register's: the cashier is looking at its closure.
  expect(app.register.boundRegisterId).toBe(own);
  app.stop();
  const closures = await atRest(collections => readFresh(collections.closures, { selector: {} }));
  expect(closures).toEqual([expect.objectContaining({ session_id: sessionId, register_id: own })]);

  const next = start(lists(FRONT));
  await boundTo(next, FRONT.id);
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(next.register.session).toBeNull();
  expect(next.register.deviceRegisterId).toBe(own);
}, 30_000);

test('T7: a session closed without its closure keeps the till, so the close can be finished', async () => {
  await bindTo(GONE);
  await seedSession('half-closed', GONE.id, 'closed');
  const app = start(lists(FRONT));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.boundRegisterId).toBe(GONE.id);
  expect(await screen.findByTestId('register-column-finish-close-button')).not.toBeNull();
  app.stop();
  expect(await storedBinding()).toEqual(GONE);
});

test('T8: an unfinished session at a register the store does not list takes the till back', async () => {
  await bindTo(FRONT);
  await seedSession('left-open', GONE.id, 'open');
  const app = start(lists(FRONT, BACK));
  await boundTo(app, GONE.id);
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  expect(app.register.registerName).toBe('This till');
  app.stop();
  expect(await storedBinding()).toEqual({ id: GONE.id, name: 'This till' });
});

test('T9: a bound register removed at the store gives way to the one left', async () => {
  await bindTo(GONE);
  const app = start(lists(FRONT));
  await boundTo(app, FRONT.id);
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
});

test.each(['superseded', 'abandoned'] as const)('#797: a removed register whose last session is %s gives way to the one left', async status => {
  await bindTo(GONE);
  await seedSession('over', GONE.id, status);
  const app = start(lists(FRONT));
  await boundTo(app, FRONT.id);
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
});

test('T9: with several registers left the cashier chooses, and the old binding is gone', async () => {
  await bindTo(GONE);
  const app = start(lists(FRONT, BACK));
  expect(await screen.findByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  expectNoCart();
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test('T10: a list that fails leaves a stored binding alone, and selling goes on', async () => {
  await bindTo(BACK);
  const app = start(vi.fn<ListRegisters>(async () => { throw new Error('offline'); }));
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  expect(app.register.boundRegisterId).toBe(BACK.id);
  expect(app.register.registerName).toBe(BACK.name);
  await openWithFloat(app);
  expect(screen.queryByTestId('register-picker-unreachable')).toBeNull();
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
});

test.each([
  ['without the register capability', false, 0],
  ['with an empty register list', true, 1],
])('T11: a store %s uses the device\'s own register', async (_store, capable, calls) => {
  const list = lists();
  const app = start(list, { capable });
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(app.register.boundRegisterId).toBe(app.register.deviceRegisterId);
  expect(app.register.deviceRegisterId).toEqual(expect.any(String));
  expect(app.register.registers).toEqual([]);
  expect(list).toHaveBeenCalledTimes(calls);
  expect(place()).toBe(storeName);
});

test('unread capabilities, nothing stored, two registers: the picker is drawn and nothing is bound', async () => {
  const list = lists(FRONT, BACK);
  const app = start(list, { unread: true });
  expect(await screen.findByTestId(`register-picker-row-${FRONT.id}`)).not.toBeNull();
  expect(screen.getByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  expectNoCart();
  expect(app.register.boundRegisterId).toBeNull();
  expect(list).toHaveBeenCalledTimes(1);
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test.each([
  ['an empty list: the list was asked once', lists(), 1],
  ['a connector that cannot list: nothing is asked', undefined, 0],
])('unread capabilities, nothing stored, %s and the till uses the device\'s own register', async (_row, list, calls) => {
  const app = start(list, { unread: true });
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  const own = app.register.deviceRegisterId;
  expect(own).toEqual(expect.any(String));
  expect(app.register.boundRegisterId).toBe(own);
  expect(list?.mock.calls.length ?? 0).toBe(calls);
  app.stop();
  expect((await storedBinding())?.id).toBe(own);
});

test('unread capabilities, nothing stored, a list that fails: the unreachable card, nothing bound; Try again asks again', async () => {
  const list = lists(FRONT, BACK).mockRejectedValueOnce(new Error('offline'));
  const app = start(list, { unread: true });
  const retry = await screen.findByTestId('register-picker-unreachable-retry');
  expectNoCart();
  expect(app.register.boundRegisterId).toBeNull();
  expect(list).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  expect(await screen.findByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  expect(list).toHaveBeenCalledTimes(2);
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test('unread capabilities, a stored register, a list that fails: the binding is kept and selling goes on', async () => {
  await bindTo(BACK);
  const list = vi.fn<ListRegisters>(async () => { throw new Error('offline'); });
  const app = start(list, { unread: true });
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  expect(list).toHaveBeenCalledTimes(1);
  await openWithFloat(app);
  expect(app.register.boundRegisterId).toBe(BACK.id);
  expect(screen.queryByTestId('register-picker-unreachable')).toBeNull();
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
});

test('T12: with register sessions off the plain cart stands, with no picker', async () => {
  sessionsOff();
  const app = start(lists(FRONT, BACK));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.unbound).toBe(false);
  expect(screen.getByTestId('cart-empty')).not.toBeNull();
  expect(screen.queryByTestId(`register-picker-row-${FRONT.id}`)).toBeNull();
  expect(pill()).toBeUndefined();
});

test('T13: a list that answers after the store changed writes no binding', async () => {
  const first = loadSession()!;
  const slow = pending();
  const list = vi.fn<ListRegisters>(() => new Promise(() => {})).mockImplementationOnce(slow.list);
  const app = start(list);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site: siteAt(`https://other.example/${crypto.randomUUID()}`) }));
  act(() => { app.auth.completeSignIn('?state=s&access_token=b&refresh_token=b&expires_at=2000000000&id=3&uuid=other&display_name=Other'); });
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  const second = loadSession()!;
  expect(ordersDatabaseName(second)).not.toBe(ordersDatabaseName(first));
  await act(async () => slow.answer(FRONT));
  expect(app.register.boundRegisterId).toBeNull();
  expect(screen.getByTestId('register-list-loading')).not.toBeNull();
  app.stop();
  for (const session of [first, second]) {
    expect(await atRest((collections, storeKey) => readBoundRegister(collections.register_sessions, storeKey), session)).toBeNull();
  }
});

// v2 core.json pos_products.no_register_bound, and its toast id (use-add-product.ts:36-50).
const NO_REGISTER = 'This device has no register yet. Choose a register to sell.';
const noRegisterToast = expect.objectContaining({ id: 'pos-price-check-refused', type: 'info', title: NO_REGISTER });
const espressoInCart = () => screen.queryByTestId('in-cart-tile-80')?.textContent ?? null;

test.each([
  ['N1: a product tap', () => fireEvent.click(screen.getByText('Espresso'))],
  ['N2: a scan', () => {
    const input = screen.getByPlaceholderText('Search products');
    fireEvent.change(input, { target: { value: '2000000000015' } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }],
])('%s at a till with no register adds nothing and says why', async (_name, add) => {
  const app = start(lists(FRONT, BACK));
  await screen.findByTestId(`register-picker-row-${FRONT.id}`);
  add();
  expect(espressoInCart()).toBeNull();
  expect(getToasts()).toEqual([noRegisterToast]);
  expect(screen.getByTestId('products-locked-notice-title').textContent).toBe('Price check only until the register is open.');
  expect(screen.getByTestId('products-locked-notice-lock')).not.toBeNull();
  fireEvent.click(screen.getByTestId(`register-picker-row-${FRONT.id}`));
  await openWithFloat(app);
  expect(screen.getByTestId('cart-empty')).not.toBeNull();
  expect(espressoInCart()).toBeNull();
});

test('N3: Alt+P on a sale with lines opens no checkout while the till has no register', async () => {
  sessionsOff();
  const app = start(lists(FRONT, BACK));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  fireEvent.click(screen.getByText('Espresso'));
  await waitFor(() => expect(espressoInCart()).toBe('1'));
  act(() => app.register.setSetting(true));
  await screen.findByTestId(`register-picker-row-${FRONT.id}`);
  act(() => dismissToast());
  await act(async () => pressChord('KeyP'));
  expect(screen.queryByTestId('checkout-method-pos_cash')).toBeNull();
  expect(screen.queryByTestId('checkout-tender')).toBeNull();
  expect(getToasts()).toEqual([]);
  expect(espressoInCart()).toBe('1');
  fireEvent.click(screen.getByTestId(`register-picker-row-${FRONT.id}`));
  await waitFor(() => expect(espressoInCart()).toBeNull());
  await openWithFloat(app);
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await waitFor(() => expect(espressoInCart()).toBe('1'));
  await act(async () => pressChord('KeyP'));
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
});

test('#1062 U-9: Alt+Right and Alt+Left leave both parked sales alone without a register', async () => {
  addRxPlugin(RxDBMigrationSchemaPlugin);
  const db = await createRxDatabase({ name: `parked_${crypto.randomUUID()}`, storage, multiInstance: false });
  onTestFinished(async () => { await db.close(); });
  const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  const stored = async () => (await parkedCarts.find().exec()).map(cart => cart.toJSON());
  sessionsOff();
  const app = start(lists(FRONT, BACK), { props: { parkedCarts } });
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  for (const count of [1, 2]) {
    await ringEspresso();
    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    await screen.findByTestId('cart-empty');
    await waitFor(() => expect(parkedTabs()).toHaveLength(count));
  }
  const before = await stored();
  expect(before).toHaveLength(2);
  act(() => app.register.setSetting(true));
  await screen.findByTestId(`register-picker-row-${FRONT.id}`);
  expect(app.register.unbound).toBe(true);
  act(() => dismissToast());
  for (const code of ['ArrowRight', 'ArrowLeft']) {
    await act(async () => pressChord(code));
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
    expect(getToasts()).toEqual([]);
    expect(await stored()).toEqual(before);
  }
}, 20_000);

/** A till bound to GONE whose first list request fails; `reconnect` has it asked for again, answering FRONT. */
async function listFailsAtGone() {
  await bindTo(GONE);
  const app = start(lists(FRONT).mockRejectedValueOnce(new Error('offline')));
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  expect(app.register.boundRegisterId).toBe(GONE.id);
  const reconnect = async () => {
    app.setOnline('offline');
    app.setOnline('online-website-available');
    await waitFor(() => expect(app.register.registerList).toBe('ready'));
  };
  return { app, reconnect };
}

test('N5: a list that answers after the session closed keeps the till; the next start moves it', async () => {
  const { app, reconnect } = await listFailsAtGone();
  await openWithFloat(app);
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('count-close'));
  await screen.findByTestId('closure-title');
  await waitFor(() => expect(app.register.session).toBeNull());
  await reconnect();
  expect(app.register.registers).toEqual([FRONT]);
  expect(app.register.boundRegisterId).toBe(GONE.id);
  expect(screen.getByTestId('closure-title').textContent).toBe('Closure #1 written');
  app.stop();
  expect(await storedBinding()).toEqual(GONE);

  const next = start(lists(FRONT));
  await boundTo(next, FRONT.id);
}, 30_000);

test('N6: with no session since the start, a later answer moves the till as at a start', async () => {
  const { app, reconnect } = await listFailsAtGone();
  await reconnect();
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
});

test('N7: a pick that cannot be saved says so and leaves the picker; a second pick works', async () => {
  const app = start(lists(FRONT, BACK));
  const row = await screen.findByTestId(`register-picker-row-${BACK.id}`);
  vi.mocked(bindRegister).mockRejectedValueOnce(new Error('disk full'));
  fireEvent.click(row);
  await waitFor(() => expect(getToasts()).toEqual([
    expect.objectContaining({ type: 'error', title: 'Could not save the register. Try again.' })]));
  expect(app.register.unbound).toBe(true);
  fireEvent.click(screen.getByTestId(`register-picker-row-${BACK.id}`));
  await boundTo(app, BACK.id);
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
});

/** Holds the storage reads of `collection` that `which` names: each reads at once and answers after `release`. */
function holdReads(collection: Collections[keyof Collections], which: (selector: string) => boolean = () => true) {
  const { storageInstance } = collection;
  const query = storageInstance.query.bind(storageInstance);
  const held = vi.fn();
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(storageInstance, 'query').mockImplementation(async prepared => {
    const result = await query(prepared as never);
    if (which(JSON.stringify(prepared.query.selector))) { held(); await released; }
    return result as never;
  });
  return { held, release };
}
/** Makes the storage reads of `collection` that `which` names fail until `mend`. */
function failReads(collection: Collections[keyof Collections], which: (selector: string) => boolean) {
  const { storageInstance } = collection;
  const query = storageInstance.query.bind(storageInstance);
  const failed = vi.fn();
  const reads = vi.spyOn(storageInstance, 'query').mockImplementation(async prepared => {
    if (which(JSON.stringify(prepared.query.selector))) { failed(); throw new Error('disk error'); }
    return await query(prepared as never) as never;
  });
  return { failed, mend: () => { reads.mockRestore(); } };
}
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));

/** A till with `register` stored and its open card drawn, while the store's list is still on its way. */
async function waitingAt(register: { id: string; name: string }) {
  await bindTo(register);
  const slow = pending();
  const app = start(slow.list);
  await screen.findByTestId('open-register-card');
  await waitFor(() => expect(slow.list).toHaveBeenCalledTimes(1));
  await settle();
  return { app, answer: slow.answer };
}

const waitingAtGone = () => waitingAt(GONE);
const sessionRows = () => atRest(collections => readFresh(collections.register_sessions, { selector: {} }));

/** The opened session kept its register: bound there, stored there, and beside `others` the only session on the device. */
async function expectOpenAt(register: { id: string; name: string }, app: ReturnType<typeof start>, { list = 'ready', others = [] as unknown[] } = {}) {
  await waitFor(() => expect(app.register.registerList).toBe(list));
  expect(app.register.boundRegisterId).toBe(register.id);
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  expect(app.register.session?.register_id).toBe(register.id);
  app.stop();
  expect(await storedBinding()).toEqual(register);
  const sessions = await sessionRows();
  expect(sessions).toHaveLength(others.length + 1);
  expect(sessions).toEqual(expect.arrayContaining([...others, expect.objectContaining({ status: 'open', register_id: register.id })]));
}
const expectOpenAtGone = (app: ReturnType<typeof start>) => expectOpenAt(GONE, app);

test('R1: a list that arrives while an opening is being written waits for it, and the till keeps its register', async () => {
  const { app, answer } = await waitingAtGone();
  const closures = holdReads(app.collections.closures);
  await pressOpen();
  await waitFor(() => expect(closures.held).toHaveBeenCalled());
  answer(FRONT);
  await settle();
  expect(await readFresh(app.collections.register_sessions, { selector: {} })).toEqual([]);
  await act(async () => closures.release());
  await expectOpenAtGone(app);
});

test('R2: an opening pressed while the list is being decided waits, and is refused at the register the till left', async () => {
  const { app, answer } = await waitingAtGone();
  // The decision reads the sessions of every register; the opening and the snapshot name theirs.
  const decision = holdReads(app.collections.register_sessions, selector => !selector.includes('register_id'));
  answer(FRONT);
  await waitFor(() => expect(decision.held).toHaveBeenCalledTimes(1));
  await pressOpen();
  await settle();
  expect(app.register.boundRegisterId).toBe(GONE.id);
  await act(async () => decision.release());
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await settle();
  // The new register's loading rows replaced the card and its error line: an empty card asks for the count again.
  expect((screen.getByTestId('open-register-amount') as HTMLInputElement).value).toBe('');
  expect(getToasts()).toEqual([]);
  expect(await readFresh(app.collections.register_sessions, { selector: {} })).toEqual([]);
  await openWithFloat(app);
  await expectOpenAt(FRONT, app);
});

test('R3: a refused opening does not hold the list back: the store\'s only register is bound once it is stored', async () => {
  const { app, answer } = await waitingAtGone();
  await act(async () => {
    await expect(app.register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000, heldCashMinor: 500 }))
      .rejects.toBeInstanceOf(RegisterHeldCashChangedError);
  });
  const write = vi.mocked(bindRegister).getMockImplementation()!;
  let store!: () => void;
  const stored = new Promise<void>(resolve => { store = resolve; });
  vi.mocked(bindRegister).mockImplementationOnce(async (...binding) => { await stored; return write(...binding); });
  const writes = vi.mocked(bindRegister).mock.calls.length;
  answer(FRONT);
  await waitFor(() => expect(bindRegister).toHaveBeenCalledTimes(writes + 1));
  await settle();
  expect(app.register.boundRegisterId).toBe(GONE.id);
  await act(async () => store());
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
  expect(await sessionRows()).toEqual([]);
});

test('R4: an opening handed out before the till moved is refused afterwards', async () => {
  const { app, answer } = await waitingAtGone();
  const { openSession } = app.register.actions;
  answer(FRONT);
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await act(async () => {
    await expect(openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 })).rejects.toThrow('The register has changed. Open it again.');
  });
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
  expect(await sessionRows()).toEqual([]);
});

test('R5: a move that cannot be stored leaves the till where it is, and it opens there', async () => {
  const { app, answer } = await waitingAtGone();
  vi.mocked(bindRegister).mockRejectedValueOnce(new Error('disk full'));
  answer(FRONT);
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  expect(app.register.boundRegisterId).toBe(GONE.id);
  await openWithFloat(app);
  await expectOpenAt(GONE, app, { list: 'unreachable' });
});

test('R6: a session just opened at the bound register keeps the till, over an older one at a register that is gone', async () => {
  await seedSession('left-open', GONE.id, 'open');
  const { app, answer } = await waitingAt(FRONT);
  // Only the snapshot of an open session reads the movements: the till has not seen the session when the list is decided.
  const snapshot = holdReads(app.collections.cash_movements);
  await pressOpen();
  await waitFor(() => expect(snapshot.held).toHaveBeenCalled());
  await settle();
  expect(app.register.session).toBeNull();
  answer(FRONT, BACK);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await act(async () => snapshot.release());
  await expectOpenAt(FRONT, app, { others: [expect.objectContaining({ id: 'left-open', status: 'open', register_id: GONE.id })] });
});

test('R7: an opening that never settles does not hold up the next cashier\'s till', async () => {
  await bindTo(GONE);
  const list = lists(FRONT).mockImplementationOnce(() => new Promise(() => {}));
  const app = start(list);
  await screen.findByTestId('open-register-card');
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  const opening = holdReads(app.collections.closures);
  await pressOpen();
  await waitFor(() => expect(opening.held).toHaveBeenCalled());
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site: siteAt(`https://other.example/${crypto.randomUUID()}`) }));
  act(() => { app.auth.completeSignIn('?state=s&access_token=b&refresh_token=b&expires_at=2000000000&id=3&uuid=other&display_name=Other'); });
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(await readFresh(app.collections.register_sessions, { selector: {} })).toEqual([]);
  await act(async () => opening.release());
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
  expect(await sessionRows()).toEqual([]);
});

test('R8: a binding that cannot be removed stays drawn, and an empty list then keeps it', async () => {
  await bindTo(GONE);
  vi.mocked(unbindRegister).mockRejectedValueOnce(new Error('disk full'));
  const app = start(lists().mockResolvedValueOnce([FRONT, BACK]));
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  app.setOnline('offline');
  app.setOnline('online-website-available');
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.boundRegisterId).toBe(GONE.id);
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  app.stop();
  expect(await storedBinding()).toEqual(GONE);
  expect(await sessionRows()).toEqual([]);
});

/** A closure of this till at register `at`: its session is closed and its row written; the close is finished once its
 *  reservation is applied. The register document is written by the library's own calls, in the order `writeClosure` makes them.
 *  `written: false` stops after the first of them: the closure has its number, but no row, and nothing is applied. */
const seedClosure = async (id: string, at: string, sales = 0, refunds = 0, { applied = true, written = true, store_key }: { applied?: boolean; written?: boolean; store_key?: string } = {}) => {
  await seedSession(id, at, 'closed');
  await atRest(async ({ register_sessions, closures }, ownKey) => {
    const storeKey = store_key ?? ownKey;
    await mintClosureNumber(register_sessions, storeKey, at, {
      id, session_id: id, register_id: at, number: 0, ...(store_key ? { store_key } : {}),
      opened_at: '2026-12-01T09:00:00Z', closed_at: '2026-12-01T17:00:00Z',
      till_expected: {}, expected: { cash: 10000 }, counted: { cash: 10000 }, variance: { cash: 0 },
      period_sales_total_minor: sales, period_refunds_total_minor: refunds, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0,
      unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test',
      breakdowns: {}, order_ids: [], movement_ids: [], print_count: 0,
    } as unknown as Closure);
    if (!written) return;
    const { row } = (await readRegister(register_sessions))!.stores[storeKey].registers![at].closure_reservation!;
    await closures.insert({ ...row, order_ids: [], movement_ids: [] });
    if (applied) await advancePerpetual(register_sessions, storeKey, at, { salesMinor: sales, refundsMinor: refunds, closureId: id });
  });
};
const seedClose = async ({ applied }: { applied: boolean }) => {
  await bindTo(GONE);
  await seedClosure('reserved', GONE.id, 0, 0, { applied });
};
/** Has the next call of `call` store, or read, at once and answer after `release`. */
function holdAnswer(call: typeof bindRegister | typeof unbindRegister | typeof readBoundRegister) {
  const mock = vi.mocked(call as (...args: unknown[]) => Promise<unknown>);
  const store = mock.getMockImplementation()!;
  const stored = vi.fn();
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  mock.mockImplementationOnce(async (...args) => { const answer = await store(...args); stored(); await released; return answer; });
  return { stored, release };
}
/** Signs in cashier `id` of the first cashier's store. */
function signInAs(app: ReturnType<typeof start>, id: number, site: ReturnType<typeof siteAt>) {
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site }));
  act(() => { app.auth.completeSignIn(`?state=s&access_token=b&refresh_token=b&expires_at=2000000000&id=${id}&uuid=cashier-${id}&display_name=Cashier`); });
}

test('S1: a close interrupted after its closure was written keeps its register, so it can be finished', async () => {
  await seedClose({ applied: false });
  let snapshot!: ReturnType<typeof holdReads>;
  // Only the snapshot of a session reads the movements: the till has not seen the session when the list is decided.
  const app = start(async () => { snapshot = holdReads(app.collections.cash_movements); return [FRONT]; });
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.boundRegisterId).toBe(GONE.id);
  await act(async () => snapshot.release());
  await waitFor(() => expect(app.register.session?.id).toBe('reserved'));
  expect(await screen.findByTestId('register-column-finish-close-button')).not.toBeNull();
  app.stop();
  expect(await storedBinding()).toEqual(GONE);
});

test('S2: a finished close at a register that is gone lets the till move', async () => {
  await seedClose({ applied: true });
  const app = start(lists(FRONT));
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.session).toBeNull();
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
});

test('S3: a binding removed as the cashier signed out is not drawn again when they return', async () => {
  await bindTo(GONE);
  const { site } = loadSession()!;
  const unbind = holdAnswer(unbindRegister);
  const app = start(vi.fn<ListRegisters>(async () => { throw new Error('offline'); }).mockResolvedValueOnce([FRONT, BACK]));
  await waitFor(() => expect(unbind.stored).toHaveBeenCalled());
  expect(app.register.boundRegisterId).toBe(GONE.id);
  act(() => app.auth.signOut());
  await act(async () => unbind.release());
  await settle();
  signInAs(app, 2, site);
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  expect(app.register.boundRegisterId).toBeNull();
  expect(screen.getByTestId('register-picker-unreachable-retry')).not.toBeNull();
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test('S4: a pick still being saved for one cashier does not refuse the next cashier\'s', async () => {
  const first = loadSession()!;
  const list = lists(FRONT, BACK);
  const app = start(list);
  const row = await screen.findByTestId(`register-picker-row-${FRONT.id}`);
  const pick = holdAnswer(bindRegister);
  fireEvent.click(row);
  await waitFor(() => expect(pick.stored).toHaveBeenCalled());
  signInAs(app, 3, first.site);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  fireEvent.click(await screen.findByTestId(`register-picker-row-${BACK.id}`));
  await boundTo(app, BACK.id);
  await act(async () => pick.release());
  expect(app.register.boundRegisterId).toBe(BACK.id);
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
});

test('S5: a register document that cannot be read at the start draws the unreachable card; Try again reads it again', async () => {
  // The first call is the order store's own, as it opens.
  const ensure = vi.mocked(ensureRegister).getMockImplementation()!;
  vi.mocked(ensureRegister).mockImplementationOnce(ensure).mockRejectedValueOnce(new Error('disk error'));
  const list = lists(FRONT);
  const app = start(list);
  const retry = await screen.findByTestId('register-picker-unreachable-retry');
  expectNoCart();
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(list).toHaveBeenCalledTimes(1);
});

test('U1: a first read that fails on the return draws no binding from the last time; Try again draws the picker', async () => {
  await bindTo(GONE);
  const { site } = loadSession()!;
  const unbind = holdAnswer(unbindRegister);
  const app = start(lists(FRONT, BACK));
  await waitFor(() => expect(unbind.stored).toHaveBeenCalled());
  expect(app.register.boundRegisterId).toBe(GONE.id);
  act(() => app.auth.signOut());
  await act(async () => unbind.release());
  await settle();
  // The first call is the order store's own, as it opens.
  const ensure = vi.mocked(ensureRegister).getMockImplementation()!;
  vi.mocked(ensureRegister).mockImplementationOnce(ensure).mockRejectedValueOnce(new Error('disk error'));
  signInAs(app, 2, site);
  await waitFor(() => expect(app.register.registerList).toBe('unreachable'));
  expect(app.register.boundRegisterId).toBeNull();
  fireEvent.click(screen.getByTestId('register-picker-unreachable-retry'));
  expect(await screen.findByTestId(`register-picker-row-${FRONT.id}`)).not.toBeNull();
  expect(screen.getByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test('U2: a first read that succeeds is used, though Try again was pressed once more and that read failed', async () => {
  const ensure = vi.mocked(ensureRegister).getMockImplementation()!;
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const held = vi.fn();
  const failed = vi.fn();
  // The first call is the order store's own, as it opens.
  vi.mocked(ensureRegister).mockImplementationOnce(ensure).mockRejectedValueOnce(new Error('disk error'))
    .mockImplementationOnce(async (...args) => { held(); await released; return ensure(...args); })
    .mockImplementationOnce(async () => { failed(); throw new Error('disk error'); });
  const list = lists(FRONT);
  const app = start(list);
  fireEvent.click(await screen.findByTestId('register-picker-unreachable-retry'));
  await waitFor(() => expect(held).toHaveBeenCalled());
  fireEvent.click(screen.getByTestId('register-picker-unreachable-retry'));
  await act(async () => release());
  await waitFor(() => expect(failed).toHaveBeenCalled());
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(list).toHaveBeenCalledTimes(1);
});

test('S6: a list request that never settles is asked again when the till comes back online', async () => {
  const stalled = pending();
  const list = lists(FRONT).mockImplementationOnce(stalled.list);
  const app = start(list);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId('register-list-loading')).not.toBeNull();
  app.setOnline('offline');
  app.setOnline('online-website-available');
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => stalled.answer(BACK));
  await settle();
  expect(app.register.registers).toEqual([FRONT]);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
});

/** The connection drops and comes back, which asks for a list that is not there yet once more. */
function reconnect(app: ReturnType<typeof start>) {
  app.setOnline('offline');
  app.setOnline('online-website-available');
}

test('S7: a decision still reading as a newer request takes over binds nothing', async () => {
  await bindTo(GONE);
  const slow = pending();
  const list = lists(FRONT, BACK).mockImplementationOnce(slow.list);
  const app = start(list);
  await screen.findByTestId('open-register-card');
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  await settle();
  const decision = holdReads(app.collections.register_sessions, selector => !selector.includes('register_id'));
  slow.answer(FRONT);
  await waitFor(() => expect(decision.held).toHaveBeenCalledTimes(1));
  reconnect(app);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await act(async () => decision.release());
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.registers).toEqual([FRONT, BACK]);
  expect(app.register.boundRegisterId).toBeNull();
  expect(await screen.findByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test('S8: the first read of a reconnect waits for a move being written, so the till is not drawn at the register it left', async () => {
  await bindTo(GONE);
  // The first two reads are the start's and the decision's; the third is the reconnect's.
  const read = vi.mocked(readBoundRegister).getMockImplementation()!;
  vi.mocked(readBoundRegister).mockImplementationOnce(read).mockImplementationOnce(read);
  const third = holdAnswer(readBoundRegister);
  const write = vi.mocked(bindRegister).getMockImplementation()!;
  const writing = vi.fn();
  let store!: () => void;
  const stored = new Promise<void>(resolve => { store = resolve; });
  vi.mocked(bindRegister).mockImplementationOnce(async (...binding) => { writing(); await stored; return write(...binding); });
  const list = vi.fn<ListRegisters>(pending().list).mockResolvedValueOnce([FRONT]);
  const app = start(list);
  await waitFor(() => expect(writing).toHaveBeenCalled());
  reconnect(app);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await settle();
  await act(async () => store());
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(third.stored).toHaveBeenCalled());
  await act(async () => third.release());
  await settle();
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  await openWithFloat(app);
  await expectOpenAt(FRONT, app, { list: 'loading' });
});

test('S9: a first read that answers after the next cashier signed in changes nothing at their till', async () => {
  await bindTo(GONE);
  const { site } = loadSession()!;
  const first = holdAnswer(readBoundRegister);
  const app = start(lists(FRONT));
  await waitFor(() => expect(first.stored).toHaveBeenCalled());
  signInAs(app, 3, site);
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  // From the render that stands as the read answers.
  const standing = app.renders.length - 1;
  await act(async () => first.release());
  await settle();
  expect(app.renders.slice(standing).filter(({ bound, enabled }) => bound !== FRONT.id || !enabled)).toEqual([]);
  expect(app.register.deviceRegisterId).not.toBeNull();
  await expectOpenAt(FRONT, app);
});

/** Takes the wait for the register list into the test's hand: `pass` ends each one that was not cleared. */
function holdWaits() {
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  const waits = new Map<unknown, () => void>();
  const started = vi.fn();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay?: number, ...args: []) => {
    if (delay !== REGISTER_LIST_WAIT_MS) return set(run, delay, ...args);
    const id = {};
    waits.set(id, run);
    started();
    return id;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(id => { if (!waits.delete(id)) clear(id); });
  const pass = () => act(async () => {
    const due = [...waits.values()];
    waits.clear();
    due.forEach(run => run());
  });
  return { started, pass };
}

test('W1: a list that never answers draws the unreachable card after the wait; Try again asks again each time', async () => {
  const { pass } = holdWaits();
  const [first, second, third] = [pending(), pending(), pending()];
  const list = vi.fn<ListRegisters>(third.list).mockImplementationOnce(first.list).mockImplementationOnce(second.list);
  const app = start(list);
  expect(await screen.findByTestId('register-list-loading')).not.toBeNull();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  for (const asked of [2, 3]) {
    await pass();
    expect(screen.getByTestId('register-picker-unreachable')).not.toBeNull();
    expectNoCart();
    fireEvent.click(screen.getByTestId('register-picker-unreachable-retry'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(asked));
  }
  await act(async () => third.answer(FRONT));
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await act(async () => first.answer(BACK));
  await settle();
  expect(app.register.registers).toEqual([FRONT]);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(list).toHaveBeenCalledTimes(3);
});

test('W2: an answer that comes after the wait is used without a press', async () => {
  const { pass } = holdWaits();
  const slow = pending();
  const app = start(slow.list);
  await waitFor(() => expect(slow.list).toHaveBeenCalledTimes(1));
  await pass();
  expect(screen.getByTestId('register-picker-unreachable')).not.toBeNull();
  await act(async () => slow.answer(FRONT));
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(slow.list).toHaveBeenCalledTimes(1);
});

test('W3: the wait covers the store\'s answer only, not the decision after it', async () => {
  const { started, pass } = holdWaits();
  const slow = pending();
  const app = start(slow.list);
  await waitFor(() => expect(slow.list).toHaveBeenCalledTimes(1));
  expect(started).toHaveBeenCalledTimes(1);
  const decision = holdReads(app.collections.register_sessions, selector => !selector.includes('register_id'));
  slow.answer(FRONT);
  await waitFor(() => expect(decision.held).toHaveBeenCalled());
  await pass();
  expect(app.register.registerList).toBe('loading');
  await act(async () => decision.release());
  await waitFor(() => expect(app.register.registerList).not.toBe('loading'));
  expect(app.register.registerList).toBe('ready');
  await pass();
  expect(app.register.registerList).toBe('ready');
  expect(app.register.boundRegisterId).toBe(FRONT.id);
});

test('W4: a till with its register stored keeps it through the wait, and opens there', async () => {
  const { pass } = holdWaits();
  const { app } = await waitingAt(BACK);
  expect(app.register.boundRegisterId).toBe(BACK.id);
  await pass();
  expect(app.register.registerList).toBe('unreachable');
  expect(screen.getByTestId('open-register-card')).not.toBeNull();
  await openWithFloat(app);
  await expectOpenAt(BACK, app, { list: 'unreachable' });
});

test.each([
  ['without registers', lists(FRONT), false],
  ['whose connector cannot list', undefined, true],
])('W5: at a store %s no wait is started', async (_store, list, capable) => {
  const { started } = holdWaits();
  const app = start(list, { capable });
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(started).not.toHaveBeenCalled();
});

test('W6: the wait of a request that was replaced never ends', async () => {
  const { started, pass } = holdWaits();
  const list = lists(FRONT).mockImplementationOnce(pending().list);
  const app = start(list);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  reconnect(app);
  await boundTo(app, FRONT.id);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(started).toHaveBeenCalledTimes(2);
  await pass();
  expect(app.register.registerList).toBe('ready');
  expect(app.register.registers).toEqual([FRONT]);
});

const BACK_OTHER: RegisterInfo = { ...BACK, currencyMismatch: 'other' };
const runningBinding = (app: ReturnType<typeof start>) => readBoundRegister(app.collections.register_sessions, ordersDatabaseName(loadSession()!));

test('C1, C2: a register in another currency says so and cannot be picked; the other one can', async () => {
  const app = start(lists(FRONT, BACK_OTHER));
  const row = await screen.findByTestId(`register-picker-row-${BACK.id}`);
  expect(screen.getByTestId(`register-picker-row-${BACK.id}-status`).textContent).toBe('Another store\'s currency');
  expect(row.getAttribute('aria-disabled') === 'true' || row.hasAttribute('disabled')).toBe(true);
  fireEvent.click(row);
  await settle();
  expect(await runningBinding(app)).toBeNull();
  act(() => app.register.pickRegister(BACK.id));
  await settle();
  expect(await runningBinding(app)).toBeNull();
  expect(app.register.boundRegisterId).toBeNull();
  fireEvent.click(screen.getByTestId(`register-picker-row-${FRONT.id}`));
  expect(await screen.findByTestId('open-register-button')).not.toBeNull();
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  app.stop();
  expect(await storedBinding()).toEqual(FRONT);
}, 20_000);

test('C3: the only register, in another currency, is offered in the picker and not bound', async () => {
  const app = start(lists(BACK_OTHER));
  expect(await screen.findByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  expect(screen.getAllByTestId(/^register-picker-row-.*-status$/)).toHaveLength(1);
  expectNoCart();
  expect(app.register.boundRegisterId).toBeNull();
  app.stop();
  expect(await storedBinding()).toBeNull();
});

test.each([
  ['C4: a till bound to a register in another currency', BACK.name],
  ['C8: the same till, its register renamed at the store,', 'Old name'],
])('%s cannot open; the cashier chooses another', async (_row, name) => {
  await bindTo({ id: BACK.id, name });
  const app = start(lists(FRONT, BACK_OTHER));
  expect(await screen.findByTestId('open-register-refused')).not.toBeNull();
  expect(screen.queryByTestId('open-register-button')).toBeNull();
  expectNoCart();
  expect(await runningBinding(app)).toEqual(BACK);
  expect(app.register.registerName).toBe(BACK.name);
  fireEvent.click(screen.getByTestId('open-register-choose'));
  const front = await screen.findByTestId(`register-picker-row-${FRONT.id}`);
  expect(await runningBinding(app)).toBeNull();
  fireEvent.click(front);
  await openWithFloat(app);
  await expectOpenAt(FRONT, app);
}, 20_000);

test.each(['superseded', 'abandoned'] as const)('#797: a till refused at a register whose last session is %s can choose another', async status => {
  await bindTo(BACK);
  await seedSession('over', BACK.id, status);
  const app = start(lists(FRONT, BACK_OTHER));
  expect(await screen.findByTestId('open-register-refused')).not.toBeNull();
  fireEvent.click(screen.getByTestId('open-register-choose'));
  fireEvent.click(await screen.findByTestId(`register-picker-row-${FRONT.id}`));
  await openWithFloat(app);
  await expectOpenAt(FRONT, app, { others: [expect.objectContaining({ id: 'over', status, register_id: BACK.id })] });
}, 20_000);

test('C5: a session open at a register in another currency goes on, and is counted and closed there', async () => {
  await bindTo(BACK);
  await seedSession('open-there', BACK.id, 'open');
  const app = start(lists(FRONT, BACK_OTHER));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  expect(await screen.findByTestId('cart-empty')).not.toBeNull();
  act(() => app.register.chooseAnotherRegister());
  await settle();
  expect(app.register.boundRegisterId).toBe(BACK.id);
  expect(await runningBinding(app)).toEqual(BACK);
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('count-close'));
  expect((await screen.findByTestId('closure-title')).textContent).toBe('Closure #1 written');
  await act(async () => {
    await expect(app.register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 })).rejects.toMatchObject({ name: 'RegisterOtherCurrencyError' });
  });
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
  const closures = await atRest(collections => readFresh(collections.closures, { selector: {} }));
  expect(closures).toEqual([expect.objectContaining({ session_id: 'open-there', register_id: BACK.id })]);
}, 20_000);

test('C6: a register whose currency is unknown is bound without asking and opens', async () => {
  const app = start(lists({ ...FRONT, currencyMismatch: 'unknown' }));
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  await expectOpenAt(FRONT, app);
});

test('C7: Choose does not leave a register whose session was stored but is not drawn yet', async () => {
  const { app, answer } = await waitingAt(BACK);
  const snapshot = holdReads(app.collections.cash_movements);
  await pressOpen();
  await waitFor(() => expect(snapshot.held).toHaveBeenCalled());
  await settle();
  expect(app.register.session).toBeNull();
  answer(FRONT, BACK_OTHER);
  fireEvent.click(await screen.findByTestId('open-register-choose'));
  await settle();
  expect(await runningBinding(app)).toEqual(BACK);
  await act(async () => snapshot.release());
  await expectOpenAt(BACK, app);
}, 20_000);

test('C9: nor one whose session was closed without its closure', async () => {
  const { app, answer } = await waitingAt(BACK);
  const snapshot = holdReads(app.collections.cash_movements);
  await app.collections.register_sessions.insert({ id: 'half-closed', closure_id: 'half-closed', register_id: BACK.id, store_key: ordersDatabaseName(loadSession()!),
    status: 'closed', opened_at_gmt: '2026-12-01T09:00:00Z', counted_float_minor: 10000 });
  await waitFor(() => expect(snapshot.held).toHaveBeenCalled());
  answer(FRONT, BACK_OTHER);
  fireEvent.click(await screen.findByTestId('open-register-choose'));
  await settle();
  expect(await runningBinding(app)).toEqual(BACK);
  await act(async () => snapshot.release());
  expect(await screen.findByTestId('register-column-finish-close-button')).not.toBeNull();
}, 20_000);

// PARITY 134: "Switch register" in the cashier sheet.
const CLOSE_FRONT = `Close ${FRONT.name} before switching registers.`;
const closeFirstToast = expect.objectContaining({ type: 'error', title: CLOSE_FRONT });
const saveFailedToast = expect.objectContaining({ type: 'error', title: 'Could not save the register. Try again.' });
const isOff = (element: HTMLElement) => element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled');
// The register asked for stands between the bound one and another, each with a float of its own.
const THREE: RegisterInfo[] = [{ ...FRONT, defaultFloatMinor: 11100 }, { ...BACK, defaultFloatMinor: 22200 }, { ...GONE, defaultFloatMinor: 33300 }];

/** A till bound to FRONT with its list read. */
async function atFront(list: ListRegisters = lists(...THREE)) {
  await bindTo(FRONT);
  const app = start(list);
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  await screen.findByTestId('open-register-card');
  return app;
}
async function openSheet() {
  fireEvent.click(within(screen.getByTestId('register-bar-shell')).getByTestId('register-bar-avatar'));
  await screen.findByTestId('user-sheet');
}
/** The sheet's Switch, and the reason under the register's name. */
const switchState = () => ({ off: isOff(screen.getByTestId('user-sheet-register-switch')), text: screen.queryByTestId('user-sheet-register-blocked')?.textContent });
/** Opens the sheet of a till that may not move: it says `text`, and pressing Switch opens nothing. */
async function expectHeld(text: string | undefined) {
  await openSheet();
  await waitFor(() => expect(switchState()).toEqual({ off: true, text }));
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  expect(screen.queryByTestId('user-sheet-register-band')).toBeNull();
}
const shownRegisters = () => Array.from(screen.getByTestId('user-sheet-register-band').querySelectorAll('[role="radio"]')).map(row => row.getAttribute('data-testid'));
const rowsOf = (...registers: RegisterInfo[]) => registers.map(({ id }) => `user-sheet-register-${id}`);
/** Opens the sheet of a till that may move, and asks for `register`. */
async function askFor(register: { id: string; name: string }) {
  await openSheet();
  expect(switchState()).toEqual({ off: false, text: undefined });
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  fireEvent.click(await screen.findByTestId(`user-sheet-register-${register.id}`));
  expect((await screen.findByTestId('switch-confirm')).textContent).toContain(`Switch to ${register.name}?`);
}
const confirmSwitch = () => act(async () => { fireEvent.click(screen.getByTestId('switch-confirm-confirm')); });
async function ringEspresso() {
  await act(async () => {});
  fireEvent.click(screen.getByText('Espresso'));
  await waitFor(() => expect(espressoInCart()).toBe('1'));
}
/** Sells one Espresso for cash, up to its receipt. */
async function sellEspresso() {
  await ringEspresso();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  await screen.findByTestId('receipt-order');
}
/** Counts and closes the drawer that took that sale, up to the opening card. */
async function closeAfterSale(app: ReturnType<typeof start>) {
  await openRegisterPanel();
  await waitFor(() => expect(screen.getByTestId('register-panel-session-sales').textContent).toContain('1 sale'));
  fireEvent.click(screen.getByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '103.00' } });
  fireEvent.click(screen.getByTestId('count-close'));
  await screen.findByTestId('closure-title');
  fireEvent.click(screen.getByTestId('closure-done'));
  await screen.findByTestId('open-register-card');
  await waitFor(() => expect(app.register.session).toBeNull());
  await settle();
}
const writes = () => vi.mocked(bindRegister).mock.calls.length + vi.mocked(unbindRegister).mock.calls.length;

test('134 table 1: with no session and an empty cart the sheet moves the till, and the next session is the new register\'s', async () => {
  const app = await atFront();
  await waitFor(() => expect((screen.getByTestId('open-register-amount') as HTMLInputElement).value).toBe('111.00'));
  await askFor(BACK);
  expect(screen.getByTestId('switch-confirm').textContent).toContain(`This device moves to ${BACK.name}. You'll open it with a float.`);
  expect(await runningBinding(app)).toEqual(FRONT);
  await confirmSwitch();
  await boundTo(app, BACK.id);
  await waitFor(() => expect(screen.queryByTestId('user-sheet')).toBeNull());
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(await runningBinding(app)).toEqual(BACK);
  expect(place()).toBe(`${storeName} · ${BACK.name}`);
  await waitFor(() => expect((screen.getByTestId('open-register-amount') as HTMLInputElement).value).toBe('222.00'));
  await openWithFloat(app);
  await expectOpenAt(BACK, app);
}, 20_000);

test('134 table 2 and 3: an open session holds the till at its register, and so does a counting one', async () => {
  const app = await atFront();
  await openWithFloat(app);
  await expectHeld(CLOSE_FRONT);
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  await screen.findByTestId('count-amount');
  await waitFor(() => expect(app.register.session?.status).toBe('counting'));
  await expectHeld(CLOSE_FRONT);
  await act(async () => { expect(await app.register.switchRegister(BACK.id)).toBe(false); });
  expect(await runningBinding(app)).toEqual(FRONT);
}, 20_000);

test('134 table 4: a sale in the cart with no session waits in the strip, so it does not hold the till (#1057)', async () => {
  await bindTo(FRONT);
  sessionsOff();
  const app = start(lists(...THREE));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await ringEspresso();
  act(() => app.register.setSetting(true));
  await screen.findByTestId('open-register-card');
  expect(app.register.session).toBeNull();
  await openSheet();
  await waitFor(() => expect(switchState()).toEqual({ off: false, text: undefined }));
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  // The opening card stands over the strip: with sessions off it is seen again.
  act(() => app.register.setSetting(false));
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(espressoInCart()).toBeNull();
  await act(async () => { fireEvent.click(parkedTabs()[0]); });
  await waitFor(() => expect(espressoInCart()).toBe('1'));
});

test('134 table 5 and 6: with a session open its register comes before the sale; while paying the sheet gives its own reason only', async () => {
  const app = await atFront();
  await openWithFloat(app);
  await ringEspresso();
  await expectHeld(CLOSE_FRONT);
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-keypad');
  await expectHeld(undefined);
  expect(screen.getByTestId('user-sheet-hold').textContent).toBe('Finish the payment first');
}, 20_000);

test('134 table 7: once the register is closed after a sale the till moves', async () => {
  const app = await atFront();
  await openWithFloat(app);
  await sellEspresso();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await screen.findByTestId('cart-empty');
  await closeAfterSale(app);
  await askFor(GONE);
  await confirmSwitch();
  await boundTo(app, GONE.id);
  app.stop();
  expect(await storedBinding()).toEqual(GONE);
}, 30_000);

const CHARGES: ServerCapabilities = { orderCreate: 5, lineTax: { none: true, classes: true }, taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false } };
const GEE = { id: '7', name: 'Gee Four', email: 'gee@example.invalid' };
function addCharge(item: 'fee' | 'shipping', label: string) {
  openAddMenuItem(item);
  const form = within(screen.getByTestId('charge-form'));
  fireEvent.change(form.getByLabelText(label), { target: { value: 'Extra' } });
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '5.00' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
}
async function addCustomer() {
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
}
/** An empty cart has no order details, so the note goes on beside a product that is then removed. */
async function addNote() {
  await ringEspresso();
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
  fireEvent.change(screen.getByLabelText('Customer note'), { target: { value: 'Leave at the door' } });
  fireEvent.click(screen.getByTestId('order-details-close'));
  fireEvent.click(screen.getByTestId('cart-line-total'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Espresso' }));
  await waitFor(() => expect(espressoInCart()).toBeNull());
}
test.each([
  ['a fee holds', () => addCharge('fee', 'Fee Name'), 'cart-fee-0', 'Extra', true],
  ['a shipping line holds', () => addCharge('shipping', 'Shipping Method Title'), 'cart-shipping-0', 'Extra', true],
  ['a customer does not hold', addCustomer, 'cart-customer-name', GEE.name, false],
  ['a note does not hold', addNote, 'cart-note-row', 'Leave at the door', false],
] as const)('134: a sale with only %s the till', async (_name, add, part, text, holds) => {
  await bindTo(FRONT);
  sessionsOff();
  const app = start(lists(...THREE), { props: { capabilities: CHARGES, customers: { search: async () => [GEE], create: async () => GEE } } });
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await act(async () => {});
  await add();
  const inCart = () => waitFor(() => expect(screen.getByTestId(part).textContent).toContain(text));
  await inCart();
  act(() => app.register.setSetting(true));
  await screen.findByTestId('open-register-card');
  if (holds) await expectHeld('Finish or park the current sale before switching registers.');
  else {
    await openSheet();
    expect(switchState()).toEqual({ off: false, text: undefined });
  }
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  act(() => app.register.setSetting(false));
  await inCart();
}, 20_000);

test('134: a finished sale does not hold the till: a refused switch leaves its receipt, a switch starts the next sale', async () => {
  const app = await atFront();
  await openWithFloat(app);
  await sellEspresso();
  await closeAfterSale(app);
  await askFor(BACK);
  vi.mocked(bindRegister).mockRejectedValueOnce(new Error('disk full'));
  await confirmSwitch();
  await waitFor(() => expect(getToasts()).toContainEqual(saveFailedToast));
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  // The opening card stands over the receipt: with sessions off it is seen again.
  act(() => app.register.setSetting(false));
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  act(() => app.register.setSetting(true));
  await screen.findByTestId('open-register-card');
  await askFor(BACK);
  await confirmSwitch();
  await boundTo(app, BACK.id);
  await waitFor(() => expect((screen.getByTestId('open-register-amount') as HTMLInputElement).value).toBe('222.00'));
  await openWithFloat(app);
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  expect(app.register.session?.register_id).toBe(BACK.id);
}, 30_000);

test.each([
  ['Cancel', () => fireEvent.click(screen.getByTestId('switch-confirm-cancel'))],
  ['Escape', () => fireEvent.keyDown(screen.getByTestId('switch-confirm'), { key: 'Escape' })],
])('134: %s on the question stores nothing and goes back to the registers', async (_name, dismiss) => {
  const app = await atFront();
  await askFor(BACK);
  dismiss();
  await waitFor(() => expect(screen.queryByTestId('switch-confirm')).toBeNull());
  await settle();
  expect(shownRegisters()).toEqual(rowsOf(...THREE));
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(await runningBinding(app)).toEqual(FRONT);
});

test('134: a switch asked for while an opening is being written waits for it, and is refused', async () => {
  const app = await atFront();
  const closures = holdReads(app.collections.closures);
  await pressOpen();
  await waitFor(() => expect(closures.held).toHaveBeenCalled());
  const moved = app.register.switchRegister(BACK.id);
  await settle();
  expect(await runningBinding(app)).toEqual(FRONT);
  await act(async () => { closures.release(); expect(await moved).toBe(false); });
  expect(getToasts()).toContainEqual(closeFirstToast);
  await expectOpenAt(FRONT, app);
});

test('134: an opening handed out before a switch waits for it, and is refused at the register the till left', async () => {
  const app = await atFront();
  const { openSession } = app.register.actions;
  // Held before it is stored: an opening that did not wait would still find FRONT, and open there.
  const write = vi.mocked(bindRegister).getMockImplementation()!;
  const writing = vi.fn();
  let store!: () => void;
  const stored = new Promise<void>(resolve => { store = resolve; });
  vi.mocked(bindRegister).mockImplementationOnce(async (...binding) => { writing(); await stored; return write(...binding); });
  const moved = app.register.switchRegister(BACK.id);
  await waitFor(() => expect(writing).toHaveBeenCalled());
  const opened = openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }).then(() => 'opened', (error: Error) => error.message);
  await settle();
  await act(async () => {
    store();
    expect(await moved).toBe(true);
    expect(await opened).toBe('The register has changed. Open it again.');
  });
  expect(app.register.boundRegisterId).toBe(BACK.id);
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
  expect(await sessionRows()).toEqual([]);
});

test('134: a session stored for the register but not drawn yet holds the till', async () => {
  const app = await atFront();
  const snapshot = holdReads(app.collections.cash_movements);
  await pressOpen();
  await waitFor(() => expect(snapshot.held).toHaveBeenCalled());
  await settle();
  expect(app.register.session).toBeNull();
  await act(async () => { expect(await app.register.switchRegister(BACK.id)).toBe(false); });
  expect(getToasts()).toContainEqual(closeFirstToast);
  expect(await runningBinding(app)).toEqual(FRONT);
  await act(async () => snapshot.release());
  await expectOpenAt(FRONT, app);
});

test('134: a switch that cannot be saved says so and leaves the registers open; a second try works', async () => {
  const app = await atFront();
  await askFor(BACK);
  vi.mocked(bindRegister).mockRejectedValueOnce(new Error('disk full'));
  await confirmSwitch();
  await waitFor(() => expect(getToasts()).toEqual([saveFailedToast]));
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(await runningBinding(app)).toEqual(FRONT);
  const row = () => screen.getByTestId(`user-sheet-register-${BACK.id}`);
  await waitFor(() => expect(isOff(row())).toBe(false));
  fireEvent.click(row());
  await confirmSwitch();
  await boundTo(app, BACK.id);
  await waitFor(() => expect(screen.queryByTestId('user-sheet')).toBeNull());
  app.stop();
  expect(await storedBinding()).toEqual(BACK);
});

test('134: two switches at once write once, and a register the till cannot go to writes nothing', async () => {
  const app = await atFront(lists(FRONT, BACK_OTHER, GONE));
  const before = writes();
  for (const id of [FRONT.id, BACK.id, 'not-a-register']) {
    await act(async () => { expect(await app.register.switchRegister(id)).toBe(false); });
  }
  expect(writes()).toBe(before);
  const { switchRegister } = app.register;
  await act(async () => { expect(await Promise.all([switchRegister(GONE.id), switchRegister(GONE.id)])).toEqual([true, false]); });
  expect(writes()).toBe(before + 1);
  expect(app.register.boundRegisterId).toBe(GONE.id);
});

test('134: of two switches at once to different registers the second does not go when the first cannot be saved', async () => {
  const app = await atFront();
  const before = writes();
  vi.mocked(bindRegister).mockRejectedValueOnce(new Error('disk full'));
  const { switchRegister } = app.register;
  await act(async () => { expect(await Promise.all([switchRegister(BACK.id), switchRegister(GONE.id)])).toEqual([false, false]); });
  expect(writes()).toBe(before + 1);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(await runningBinding(app)).toEqual(FRONT);
});

test('134: a switch takes the register\'s last closure number over from the store', async () => {
  const app = await atFront(lists(FRONT, { ...BACK, counters: { lastClosureNumber: 12 } }));
  await act(async () => { expect(await app.register.switchRegister(BACK.id)).toBe(true); });
  const till = await readRegister(app.collections.register_sessions);
  expect(till!.stores[ordersDatabaseName(loadSession()!)].registers?.[BACK.id]?.last_closure_number).toBe(12);
});

test('134: a till whose stored register is no longer the one drawn does not move', async () => {
  const app = await atFront();
  await bindRegister(app.collections.register_sessions, ordersDatabaseName(loadSession()!), GONE);
  await act(async () => { expect(await app.register.switchRegister(BACK.id)).toBe(false); });
  expect(await runningBinding(app)).toEqual(GONE);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
});

test('134: opening the registers asks the store again, and a new one is offered', async () => {
  const list = lists(...THREE).mockResolvedValueOnce([FRONT, BACK]);
  await atFront(list);
  expect(list).toHaveBeenCalledTimes(1);
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(shownRegisters()).toEqual(rowsOf(...THREE)));
  expect(list).toHaveBeenCalledTimes(2);
});

test('134: opening the registers a second time asks the store a third time, and its answer is shown', async () => {
  const list = lists(...THREE).mockResolvedValueOnce([FRONT, BACK]).mockResolvedValueOnce([FRONT, GONE]);
  await atFront(list);
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(shownRegisters()).toEqual(rowsOf(FRONT, GONE)));
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('user-sheet')).toBeNull());
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(shownRegisters()).toEqual(rowsOf(...THREE)));
  expect(list).toHaveBeenCalledTimes(3);
});

test.each(['answered', 'failed'] as const)('N-7: after a request that %s the registers opened again ask the store again, and its new name is shown', async first => {
  const list = lists(FRONT, { ...BACK, name: 'Bar' }).mockResolvedValueOnce([FRONT, BACK]);
  if (first === 'failed') list.mockRejectedValueOnce(new Error('offline')); else list.mockResolvedValueOnce([FRONT, BACK]);
  await atFront(list);
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await settle();
  expect(screen.getByTestId(`user-sheet-register-${BACK.id}`).textContent).toContain(BACK.name);
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('user-sheet')).toBeNull());
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(screen.getByTestId(`user-sheet-register-${BACK.id}`).textContent).toContain('Bar'));
  expect(list).toHaveBeenCalledTimes(3);
});

test.each([
  ['and one other is left', [BACK]],
  ['and two others are left', [BACK, GONE]],
])('134: opening the registers when the till\'s own is gone at the store %s does not move the till', async (_name, left) => {
  const app = await atFront(lists(...left).mockResolvedValueOnce(THREE));
  const before = writes();
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(shownRegisters()).toEqual(rowsOf(...left)));
  await settle();
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(await runningBinding(app)).toEqual(FRONT);
  expect(writes()).toBe(before);
  fireEvent.click(screen.getByTestId('user-sheet-pane-back'));
  expect(screen.getByTestId('user-sheet-row-register').textContent).toBe(`Register${FRONT.name}Switch`);
});

test.each([
  ['is gone from', [FRONT, GONE]],
  ['has another currency in', [FRONT, BACK_OTHER, GONE]],
])('134: a register that %s the list read while its switch waits is not switched to', async (_name, newest) => {
  const slow = pending();
  const app = await atFront(lists().mockResolvedValueOnce(THREE).mockImplementationOnce(slow.list));
  await askFor(BACK);
  await waitFor(() => expect(slow.list).toHaveBeenCalledTimes(1));
  const before = writes();
  // The switch reads the sessions of every register before it writes.
  const turn = holdReads(app.collections.register_sessions, selector => !selector.includes('register_id'));
  await confirmSwitch();
  await waitFor(() => expect(turn.held).toHaveBeenCalled());
  await act(async () => slow.answer(...newest));
  await settle();
  await act(async () => turn.release());
  await waitFor(() => expect(getToasts()).toEqual([expect.objectContaining({ type: 'error', title: `${BACK.name} is no longer available. Choose another register.` })]));
  expect(writes()).toBe(before);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(await runningBinding(app)).toEqual(FRONT);
  // The sheet stays at the registers, for another choice.
  await settle();
  expect(screen.getByTestId('user-sheet-pane-back')).not.toBeNull();
});

test('134: a request answered after the next cashier signed in changes nothing at their till, and holds none of theirs back', async () => {
  const { site } = loadSession()!;
  const slow = pending();
  const list = lists(FRONT, GONE, BACK).mockResolvedValueOnce(THREE).mockImplementationOnce(slow.list).mockResolvedValueOnce([FRONT, BACK]);
  const app = await atFront(list);
  act(() => app.register.refreshRegisters());
  await waitFor(() => expect(slow.list).toHaveBeenCalledTimes(1));
  signInAs(app, 3, site);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  expect(app.register.registers).toEqual([FRONT, BACK]);
  // The first cashier's request still runs: the next one's own is sent all the same, and its answer shows.
  await act(async () => app.register.refreshRegisters());
  await waitFor(() => expect(list).toHaveBeenCalledTimes(4));
  await waitFor(() => expect(app.register.registers).toEqual([FRONT, GONE, BACK]));
  await act(async () => slow.answer(GONE));
  await settle();
  expect(app.register.registerList).toBe('ready');
  expect(app.register.registers).toEqual([FRONT, GONE, BACK]);
});

test.each(['fails', 'never answers'] as const)('134: a second request that %s leaves the registers as they were, and the till sells', async end => {
  const { pass } = holdWaits();
  let fail!: (error: Error) => void;
  let answer!: (registers: RegisterInfo[]) => void;
  const list = lists(FRONT, BACK).mockResolvedValueOnce([FRONT, BACK])
    .mockImplementationOnce(() => new Promise((resolve, reject) => { answer = resolve; fail = reject; }));
  const app = await atFront(list);
  await openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-register-switch'));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  // Asking again while a request runs starts no other.
  act(() => app.register.refreshRegisters());
  const unchanged = () => {
    expect(app.register.registerList).toBe('ready');
    expect(shownRegisters()).toEqual(rowsOf(FRONT, BACK));
  };
  unchanged();
  if (end === 'fails') await act(async () => fail(new Error('offline')));
  else await pass();
  await settle();
  unchanged();
  expect(list).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByTestId('user-sheet-close'));
  await openWithFloat(app);
  await sellEspresso();
  if (end === 'never answers') {
    await act(async () => answer([BACK, GONE]));
    await settle();
    expect(app.register.registers).toEqual([BACK, GONE]);
  }
  await expectOpenAt(FRONT, app);
}, 20_000);

test('134: a list that never loaded is unreachable still: only Try again asks for it', async () => {
  const list = lists(FRONT, BACK).mockRejectedValueOnce(new Error('offline'));
  const app = start(list);
  const retry = await screen.findByTestId('register-picker-unreachable-retry');
  act(() => app.register.refreshRegisters());
  await settle();
  expect(app.register.registerList).toBe('unreachable');
  expect(list).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  expect(await screen.findByTestId(`register-picker-row-${BACK.id}`)).not.toBeNull();
  expect(screen.getByTestId('register-picker-switch-hint').textContent).toBe('Change it later from your avatar · Switch register.');
});

test.each([
  ['with one register', lists(FRONT), true, true],
  ['with register sessions off', lists(FRONT, BACK), true, false],
  ['at a store without registers', lists(FRONT, BACK), false, true],
])('134: %s the sheet has no register row', async (_name, list, capable, sessions) => {
  await bindTo(FRONT);
  if (!sessions) sessionsOff();
  const app = start(list, { capable });
  await waitFor(() => expect(app.register.registerList).toBe('ready'));
  await openSheet();
  expect(screen.getByTestId('user-sheet-row-store').textContent).toBe(`Store${storeName}`);
  expect(screen.queryByTestId('user-sheet-row-register')).toBeNull();
  expect(screen.getByTestId('user-sheet-description').textContent).toBe(storeName);
});

// #1008, the truth table of `blind`. `at`: the register the till is bound to, stored before the start.
const noList = () => vi.fn<ListRegisters>(async () => { throw new Error('offline'); });
// The rights at a plugin known to have the reports right (2.0.0 or later), then at one with the permission registry (2.1.0) too.
const HOLDS: CashierCapabilities = { ...RIGHT, reports: true };
const LACKS: CashierCapabilities = { ...NO_RIGHT, reports: true };
const registryWith = (...granted: string[]): CashierCapabilities => ({ known: true, granted, registry: true, reports: true });
test.each<{ name: string; at: 'own' | 'front'; list?: ListRegisters; options: Parameters<typeof start>[1]; blind: boolean }>([
  { name: 'no catalogue provider', at: 'own', options: { context: 'none' }, blind: false },
  { name: 'a connector that cannot list, right missing', at: 'own', options: { cashier: NO_RIGHT }, blind: false },
  { name: 'a store without registers, right missing', at: 'own', list: lists(), options: { capable: false, cashier: NO_RIGHT }, blind: false },
  { name: 'a store without registers, list unread', at: 'own', list: lists(), options: { capable: false, cashier: UNREAD }, blind: false },
  { name: 'registers, right granted', at: 'front', list: lists(FRONT), options: { cashier: RIGHT }, blind: false },
  { name: 'registers, right missing', at: 'front', list: lists(FRONT), options: { cashier: NO_RIGHT }, blind: true },
  { name: 'registers but none listed, right missing', at: 'own', list: lists(), options: { cashier: NO_RIGHT }, blind: true },
  { name: 'registers, list unread', at: 'front', list: lists(FRONT), options: { cashier: UNREAD }, blind: true },
  { name: 'registers, no list yet', at: 'front', list: lists(FRONT), options: { cashier: null }, blind: true },
  { name: 'catalogue idle', at: 'own', options: { context: 'idle', cashier: null }, blind: true },
  { name: 'catalogue syncing', at: 'own', options: { context: 'syncing', cashier: null }, blind: true },
  { name: 'capabilities unread, own register', at: 'own', list: noList(), options: { unread: true, cashier: NO_RIGHT }, blind: false },
  { name: 'catalogue error, own register', at: 'own', options: { context: 'error', cashier: null }, blind: false },
  { name: 'capabilities unread, store register, right missing', at: 'front', list: noList(), options: { unread: true, cashier: NO_RIGHT }, blind: true },
  { name: 'capabilities unread, store register, right granted', at: 'front', list: noList(), options: { unread: true, cashier: RIGHT }, blind: false },
  { name: 'catalogue error, store register, no list yet', at: 'front', options: { context: 'error', cashier: null }, blind: true },
  { name: 'catalogue error, store register, right granted', at: 'front', options: { context: 'error', cashier: RIGHT }, blind: false },
  { name: 'registers switched off, reports right missing', at: 'own', list: lists(), options: { capable: false, cashier: LACKS }, blind: true },
  { name: 'registers switched off, list unread', at: 'own', list: lists(), options: { capable: false, cashier: { ...UNREAD, registry: false, reports: true } }, blind: true },
  { name: 'registers switched off, reports right granted', at: 'own', list: lists(), options: { capable: false, cashier: HOLDS }, blind: false },
  { name: 'registers switched off, registry, only the reports right', at: 'own', list: lists(), options: { capable: false, cashier: registryWith('view_woocommerce_pos_reports') }, blind: true },
  { name: 'registers switched off, registry, only the expected cash right', at: 'own', list: lists(), options: { capable: false, cashier: registryWith('view_woocommerce_pos_expected_cash') }, blind: false },
  { name: 'a connector that cannot list, reports right known and missing', at: 'own', options: { cashier: LACKS }, blind: true },
  { name: 'capabilities unread, own register, reports right known and missing', at: 'own', list: noList(), options: { unread: true, cashier: LACKS }, blind: true },
  { name: 'a store without registers, the plugin\'s rights unread', at: 'own', list: lists(), options: { capable: false, cashier: { ...NO_RIGHT, registry: true } }, blind: false },
])('blind: $name gives $blind', async ({ at, list, options, blind }) => {
  const id = at === 'front' ? FRONT.id : await atRest(async ({ register_sessions }, key) => {
    const own = await ensureRegister(register_sessions, REGISTER_ID);
    await bindRegister(register_sessions, key, { id: own.id, name: own.name });
    return own.id;
  });
  if (at === 'front') await bindTo(FRONT);
  const app = start(list, options);
  await boundTo(app, id);
  await waitFor(() => expect(app.register.deviceRegisterId).toEqual(expect.any(String)));
  await act(async () => {});
  expect(app.register.boundRegisterId).toBe(id);
  expect(app.register.blind).toBe(blind);
});

test('a store with registers switched off: the cashier sheet shows the number of sales and no cash to a cashier without the reports right', async () => {
  const app = start(lists(), { capable: false, cashier: LACKS });
  await openWithFloat(app);
  await openSheet();
  const drawer = await screen.findByTestId('user-sheet-drawer');
  expect(within(drawer).getByTestId('user-sheet-drawer-figure').textContent).toBe('0 sales');
  expect(drawer.getAttribute('aria-label')).toBe('In the drawer, 0 sales');
  expect(screen.getByTestId('user-sheet').textContent).not.toContain('100.00');
  app.setCashier(HOLDS);
  await waitFor(() => expect(within(screen.getByTestId('user-sheet-drawer')).getByTestId('user-sheet-drawer-figure').textContent).toBe('$100.00'));
}, 20_000);

test('the right to see expected cash going makes a mounted till blind and takes its open X-report away', async () => {
  const app = start(lists(FRONT));
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-print'));
  expect(await screen.findByTestId('register-panel-print-sheet')).not.toBeNull();
  expect((await screen.findByTestId('closure-print-document')).textContent).toContain('Expected: $100.00');
  expect(app.register.blind).toBe(false);
  app.setCashier(NO_RIGHT);
  expect(app.register.blind).toBe(true);
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
  expect(screen.queryByTestId('register-panel-print-sheet')).toBeNull();
  // It stays away when the right comes back.
  app.setCashier(RIGHT);
  await act(async () => {});
  expect(screen.queryByTestId('register-panel-print-sheet')).toBeNull();
});

/** Counts the untouched float and closes, up to the closing sheet. */
async function closeToSheet(button = 'Close & print') {
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  expect((await screen.findByTestId('count-close')).textContent).toBe(button);
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('count-close'));
  await screen.findByTestId('closure-title');
  await settle();
}

test('B-9: a blind cashier\'s closing sheet has no printed page behind it, and Done brings the opening card back', async () => {
  const app = start(lists(FRONT), { cashier: NO_RIGHT });
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  expect(app.register.blind).toBe(true);
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  await closeToSheet('Close register');
  expect(print).not.toHaveBeenCalled();
  expect(screen.queryByTestId('closure-print')).toBeNull();
  expect(screen.queryByTestId('closure-drawer-ledger')).toBeNull();
  expect(screen.getByTestId('closure-title')).not.toBeNull();
  expect(screen.queryByTestId('closure-print-document')).toBeNull();
  fireEvent.click(screen.getByTestId('closure-done'));
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(screen.queryByTestId('closure-title')).toBeNull();
}, 20_000);

/** A till closed once, with its register panel open. `become` gives the till and its sale screen another list. */
async function closedAtPanel(cashier: CashierCapabilities) {
  vi.spyOn(window, 'print').mockImplementation(() => {});
  const props = { cashier };
  const app = start(lists(FRONT), { cashier, props });
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  await closeToSheet(app.register.blind ? 'Close register' : undefined);
  fireEvent.click(screen.getByTestId('closure-done'));
  fireEvent.click(await screen.findByTestId('open-register-last-closure'));
  const row = await screen.findByTestId('register-panel-open-closure');
  await settle();
  return { app, row, note: () => screen.queryByTestId('register-panel-closure-note')?.textContent,
    become: async (next: CashierCapabilities) => { props.cashier = next; app.setCashier(next); await settle(); } };
}
const BLIND_NOTE = 'Closure details are restricted while blind counting is on';
const REPORTS_NOTE = 'You need the Reports permission to see closure details.';

test.each([
  ['L-4: lacks the Reports right', registryWith('view_woocommerce_pos_expected_cash'), false, REPORTS_NOTE],
  ['L-4: lacks the Reports right and counts blind', LACKS, true, REPORTS_NOTE],
  ['L-5: whose rights are unread', { ...UNREAD, reports: true } as CashierCapabilities, true, 'Unavailable Reload the app to try again.'],
])('#1008 %s: the last closure cannot be opened, shows no cash and says why', async (_name, cashier, blind, reason) => {
  const { app, row, note } = await closedAtPanel(cashier);
  expect(app.register.blind).toBe(blind);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.textContent).toMatch(/^Closure 1 · Today \d\d:\d\d$/);
  expect(screen.queryByTestId('register-panel-closure-result')).toBeNull();
  expect(note()).toBe(reason);
  fireEvent.click(row);
  await settle();
  expect(screen.queryByTestId('closure-panel')).toBeNull();
}, 20_000);

test('#1008 L-6: a cashier who counts blind opens the last closure without its result, its print button or a printed page', async () => {
  const { app, row, note } = await closedAtPanel(registryWith('view_woocommerce_pos_reports'));
  expect(app.register.blind).toBe(true);
  expect(row.textContent).toMatch(/^Closure 1 · Today \d\d:\d\d$/);
  expect(screen.queryByTestId('register-panel-closure-result')).toBeNull();
  expect(note()).toBe(BLIND_NOTE);
  fireEvent.click(row);
  expect((await screen.findByTestId('closure-panel-title')).textContent).toBe('Closure 1');
  await settle();
  for (const id of ['closure-result-word', 'closure-figure-expected', 'closure-reprint', 'closure-print-document']) expect(screen.queryByTestId(id)).toBeNull();
}, 20_000);

test('#1008 L-9: a cashier who starts to count blind keeps the view without its figures and loses the print sheet for good', async () => {
  const { row, become } = await closedAtPanel(HOLDS);
  expect(row.textContent).toContain(' · $100.00');
  expect(screen.getByTestId('register-panel-closure-result').textContent).toBe('Exact');
  fireEvent.click(row);
  expect(await screen.findByTestId('closure-result-word')).not.toBeNull();
  fireEvent.click(screen.getByTestId('closure-reprint'));
  expect(await screen.findByTestId('closure-written-print-sheet')).not.toBeNull();
  expect(await screen.findByTestId('closure-print-document')).not.toBeNull();
  await become(registryWith('view_woocommerce_pos_reports'));
  for (const id of ['closure-written-print-sheet', 'closure-print-document', 'closure-result-word', 'register-panel-closure-result']) expect(screen.queryByTestId(id)).toBeNull();
  expect(screen.getByTestId('closure-panel')).not.toBeNull();
  await become(HOLDS);
  expect(screen.getByTestId('closure-result-word')).not.toBeNull();
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
}, 20_000);

test('#1008 L-10: the Reports right going takes the open view away for good', async () => {
  const { row, note, become } = await closedAtPanel(HOLDS);
  fireEvent.click(row);
  expect(await screen.findByTestId('closure-panel')).not.toBeNull();
  await become(registryWith('view_woocommerce_pos_expected_cash'));
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  expect(note()).toBe(REPORTS_NOTE);
  await become(HOLDS);
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  expect(note()).toBeUndefined();
}, 20_000);

test('B-10: the printed page behind an open closing sheet goes with the right to see expected cash and comes back with it', async () => {
  const app = start(lists(FRONT), { cashier: RIGHT });
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  await closeToSheet();
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('closure-print'));
  expect((await screen.findByTestId('closure-preview-document')).textContent).toContain('Expected');
  expect((await screen.findByTestId('closure-print-document')).textContent).toContain('Expected');
  app.setCashier(NO_RIGHT);
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
  expect(screen.getByTestId('closure-title')).not.toBeNull();
  app.setCashier(RIGHT);
  expect((await screen.findByTestId('closure-print-document')).textContent).toContain('Expected');
  expect(screen.getByTestId('closure-title')).not.toBeNull();
  await settle();
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
  expect(print).toHaveBeenCalledTimes(1);
}, 20_000);

test('the right to see expected cash going before the close has printed takes its print away for good', async () => {
  const app = start(lists(FRONT), { cashier: RIGHT });
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  // Holds the close's print far longer than the test runs, and leaves every other timer alone.
  const { setTimeout: real, clearTimeout: clear } = globalThis;
  const timers: ReturnType<typeof setTimeout>[] = [];
  onTestFinished(() => { timers.forEach(timer => clear(timer)); });
  const held = vi.fn((run: () => void) => { timers.push(real(run, 30_000)); return timers.at(-1)!; });
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
    String(run).includes('printClosure') ? held(run) : real(run, ms)) as typeof setTimeout);
  const cleared = vi.spyOn(globalThis, 'clearTimeout');
  await closeToSheet();
  await waitFor(() => expect(held).toHaveBeenCalledTimes(1));
  app.setCashier(NO_RIGHT);
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
  app.setCashier(RIGHT);
  await screen.findByTestId('closure-print-document');
  await settle();
  // The app cancelled the print it had waiting, and the right's return started no new one.
  expect(cleared.mock.calls.map(([timer]) => timer)).toContain(timers[0]);
  expect(held).toHaveBeenCalledTimes(1);
  expect(print).not.toHaveBeenCalled();
}, 20_000);

/** A till bound to Front Counter, opened at 10:00 on the device's clock and drawn again, from a new list, at 12:00. */
async function openTenToNoon(...registers: RegisterInfo[]) {
  const list = lists(...registers);
  const app = await atFront(list);
  const setNow = (hour: number) => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 10, hour) }); };
  setNow(10);
  await openWithFloat(app);
  expect(app.register.overdue).toBe(false);
  setNow(12);
  list.mockResolvedValueOnce([...registers]);
  const before = app.register.registers;
  await act(async () => { app.register.refreshRegisters(); });
  await waitFor(() => expect(app.register.registers).not.toBe(before));
  return app;
}

test("the close time of another register does not make this till's overdue", async () => {
  const app = await openTenToNoon(FRONT, { ...BACK, expectedCloseTime: '11:00' });
  expect(app.register.registers[1]!.expectedCloseTime).toBe('11:00');
  expect(app.register.overdue).toBe(false);
  expect(screen.queryByTestId('register-column-overdue')).toBeNull();
}, 20_000);

test.each([
  ["the first one's", '11:00', undefined, false],
  ['its own', undefined, '11:00', true],
] as const)('a till at the second register listed goes by its own close time, here with %s past', async (_whose, first, own, overdue) => {
  const app = await openTenToNoon({ ...BACK, expectedCloseTime: first }, { ...FRONT, expectedCloseTime: own });
  expect(app.register.registers.map(({ id }) => id)).toEqual([BACK.id, FRONT.id]);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(app.register.overdue).toBe(overdue);
  expect(screen.queryByTestId('register-column-overdue') !== null).toBe(overdue);
}, 20_000);

test.each(['an empty', 'a filled'])('past its close time, with %s cart, the till offers Close register while the cart is empty', async cart => {
  const app = await openTenToNoon({ ...FRONT, expectedCloseTime: '11:00' }, BACK);
  expect(app.register.overdue).toBe(true);
  expect(screen.queryByTestId('register-column-overdue')).not.toBeNull();
  if (cart === 'a filled') {
    await ringEspresso();
    expect(screen.queryByTestId('register-column-overdue')).toBeNull();
    return;
  }
  fireEvent.click(screen.getByTestId('register-column-close-overdue'));
  await waitFor(() => expect(app.register.session?.status).toBe('counting'));
}, 20_000);

/** `register` as the store lists it, or as the till has it stored, with its last closure number. */
const numbered = (register: { id: string; name: string }, lastClosureNumber: number, more: Partial<RegisterInfo> = {}): RegisterInfo =>
  ({ ...register, counters: { lastClosureNumber }, ...more });
/** What the running till has stored for the register `id`. */
const countersOf = async (app: ReturnType<typeof start>, id: string) =>
  (await readRegister(app.collections.register_sessions))!.stores[ordersDatabaseName(loadSession()!)].registers?.[id];
const listReady = (app: ReturnType<typeof start>) => waitFor(() => expect(app.register.registerList).toBe('ready'));

test('#872 N-1: the register the cashier picks brings its last closure number from the store', async () => {
  const app = start(lists(FRONT, numbered(BACK, 12)));
  fireEvent.click(await screen.findByTestId(`register-picker-row-${BACK.id}`));
  await boundTo(app, BACK.id);
  expect((await countersOf(app, BACK.id))?.last_closure_number).toBe(12);
  expect(await runningBinding(app)).toEqual(BACK);
});

test('#872 N-2: the only register, bound without asking, brings its last closure number', async () => {
  const app = start(lists(numbered(FRONT, 12)));
  await boundTo(app, FRONT.id);
  expect((await countersOf(app, FRONT.id))?.last_closure_number).toBe(12);
  expect(await runningBinding(app)).toEqual(FRONT);
});

test.each([
  ['N-3: a till behind the store takes the store\'s last closure number', 3, 12],
  ['N-4: a till ahead of the store keeps its own last closure number', 12, 3],
])('#872 %s at the start, and stays at its register', async (_row, till, store) => {
  await bindTo(numbered(FRONT, till));
  const app = start(lists(numbered(FRONT, store), BACK));
  await listReady(app);
  expect((await countersOf(app, FRONT.id))?.last_closure_number).toBe(12);
  expect(await runningBinding(app)).toEqual(FRONT);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
});

test('#872 N-5: a till whose register was renamed at the store takes the new name, the last closure number and the store\'s running totals', async () => {
  await bindTo(numbered({ id: FRONT.id, name: 'Old name' }, 3, { counters: { lastClosureNumber: 3, perpetualSalesTotalMinor: 5300, perpetualRefundsTotalMinor: 200 } }));
  const app = start(lists(numbered(FRONT, 12, { counters: { lastClosureNumber: 12, perpetualSalesTotalMinor: 5400, perpetualRefundsTotalMinor: 250 } }), BACK));
  await listReady(app);
  expect(await countersOf(app, FRONT.id)).toEqual({ last_closure_number: 12, perpetual_sales_total_minor: 5400, perpetual_refunds_total_minor: 250 });
  expect(await runningBinding(app)).toEqual(FRONT);
  expect(app.register.registerName).toBe(FRONT.name);
});

test('#872 N-6: a till whose renamed register is in another currency still takes the new name', async () => {
  await bindTo({ id: BACK.id, name: 'Old name' });
  const app = start(lists(FRONT, numbered(BACK, 12, { currencyMismatch: 'other' })));
  await listReady(app);
  expect(await runningBinding(app)).toEqual(BACK);
  expect(app.register.registerName).toBe(BACK.name);
});

test('#872 N-7: at the start the till takes the number and the store\'s running totals', async () => {
  await bindTo(FRONT);
  const app = start(lists(numbered(FRONT, 12, { counters: { lastClosureNumber: 12, perpetualSalesTotalMinor: 5000, perpetualRefundsTotalMinor: 0 } }), BACK));
  await listReady(app);
  expect(await countersOf(app, FRONT.id)).toEqual({ last_closure_number: 12, perpetual_sales_total_minor: 5000 });
});

test('#872 N-8: a number that cannot be saved at the start changes nothing for the till', async () => {
  await bindTo(FRONT);
  const before = vi.mocked(adoptStoreCounters).mock.calls.length;
  vi.mocked(adoptStoreCounters).mockRejectedValueOnce(new Error('disk full'));
  const app = start(lists(numbered(FRONT, 12), BACK));
  await listReady(app);
  expect(adoptStoreCounters).toHaveBeenCalledTimes(before + 1);
  await settle();
  expect(app.register.registerList).toBe('ready');
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(getToasts()).toEqual([]);
});

test('#872 N-9: a list read again later leaves the till\'s own last closure number alone', async () => {
  const list = lists(numbered(FRONT, 12), BACK).mockResolvedValueOnce([numbered(FRONT, 3), BACK]);
  const app = await atFront(list);
  act(() => app.register.refreshRegisters());
  await waitFor(() => expect(app.register.registers[0].counters).toEqual({ lastClosureNumber: 12 }));
  await settle();
  expect((await countersOf(app, FRONT.id))?.last_closure_number).toBe(3);
});

test('#872 N-10: a till with no register takes the number and both running totals of the only one', async () => {
  const app = start(lists(numbered(FRONT, 12, { counters: { lastClosureNumber: 12, perpetualSalesTotalMinor: 5400, perpetualRefundsTotalMinor: 250 } })));
  await boundTo(app, FRONT.id);
  expect(await countersOf(app, FRONT.id)).toEqual({ last_closure_number: 12, perpetual_sales_total_minor: 5400, perpetual_refunds_total_minor: 250 });
});

/** `register` as the store lists it: number 12 and running totals 5400/250, other tills' closures only. */
const STORE_TOTALS = { lastClosureNumber: 12, perpetualSalesTotalMinor: 5400, perpetualRefundsTotalMinor: 250 };
const totalled = (register: { id: string; name: string }, more: Partial<RegisterInfo> = {}) => numbered(register, 12, { counters: STORE_TOTALS, ...more });
/** What the till has stored for FRONT: [last number, sales, refunds]. */
const figures = async (app: ReturnType<typeof start>) => {
  const till = await countersOf(app, FRONT.id);
  return [till?.last_closure_number, till?.perpetual_sales_total_minor ?? 0, till?.perpetual_refunds_total_minor ?? 0];
};
const expectFigures = (app: ReturnType<typeof start>, ...expected: number[]) => waitFor(async () => expect(await figures(app)).toEqual(expected));
/** A till bound to FRONT with 3000/0 from earlier and a closure of its own there of 1000/50: number 4, 4000/50. */
async function ownAtFront(name = FRONT.name, options: Parameters<typeof seedClosure>[4] = {}) {
  await bindTo(numbered({ id: FRONT.id, name }, 3, { counters: { lastClosureNumber: 3, perpetualSalesTotalMinor: 3000, perpetualRefundsTotalMinor: 0 } }));
  await seedClosure('own', FRONT.id, 1000, 50, options);
}

test('#872 W-1: a till that comes back to a register by a switch keeps its own closure beside the store\'s totals', async () => {
  await ownAtFront();
  await bindTo(BACK);
  const app = start(lists(totalled(FRONT), BACK));
  await listReady(app);
  expect(await figures(app)).toEqual([4, 4000, 50]);
  await act(async () => { expect(await app.register.switchRegister(FRONT.id)).toBe(true); });
  expect(await figures(app)).toEqual([12, 6400, 300]);
});

test('#872 W-2: a till that comes back to a register by the picker keeps its own closure beside the store\'s totals', async () => {
  await ownAtFront();
  await atRest((collections, storeKey) => unbindRegister(collections.register_sessions, storeKey));
  const app = start(lists(totalled(FRONT), BACK));
  const row = await screen.findByTestId(`register-picker-row-${FRONT.id}`);
  expect(await figures(app)).toEqual([4, 4000, 50]);
  fireEvent.click(row);
  await boundTo(app, FRONT.id);
  expect(await figures(app)).toEqual([12, 6400, 300]);
});

test('#872 W-3, W-5, W-10: a till that stays at its register takes the store\'s totals beside its own closure, once, from the list alone', async () => {
  await ownAtFront();
  const registerTotals = vi.fn<RegisterTotals>(async () => ({ ...STORE_TOTALS, perpetualSalesTotalMinor: 9900 }));
  for (const _start of ['first', 'again']) {
    const app = start(lists(totalled(FRONT), BACK), { registerTotals });
    await listReady(app);
    await settle();
    expect(await figures(app)).toEqual([12, 6400, 300]);
    app.stop();
    expect(await storedBinding()).toEqual(FRONT);
  }
  expect(registerTotals).not.toHaveBeenCalled();
});

test('#872 W-4: a till whose register was renamed takes the new name and the store\'s totals beside its own closure', async () => {
  await ownAtFront('Old name');
  const app = start(lists(totalled(FRONT), BACK));
  await listReady(app);
  expect(await figures(app)).toEqual([12, 6400, 300]);
  expect(await runningBinding(app)).toEqual(FRONT);
});

test('#872 W-6: closures at another register or for another store are not counted', async () => {
  await ownAtFront();
  await seedClosure('own-back', BACK.id, 700, 70);
  await seedClosure('other-store', FRONT.id, 900, 90, { store_key: 'another-store' });
  const app = start(lists(totalled(FRONT), BACK));
  await listReady(app);
  expect(await figures(app)).toEqual([12, 6400, 300]);
});

test('#872 W-7: totals in a currency the till does not know are left alone; the number is taken', async () => {
  await ownAtFront();
  const app = start(lists(totalled(FRONT, { currencyMismatch: 'unknown' }), BACK));
  await listReady(app);
  await settle();
  expect(await figures(app)).toEqual([12, 4000, 50]);
});

test('#872 W-8: totals the list leaves out are asked for, and stand beside the till\'s own closure', async () => {
  await ownAtFront();
  const app = start(lists(numbered(FRONT, 12), BACK), { registerTotals: async () => STORE_TOTALS });
  await expectFigures(app, 12, 6400, 300);
});

test.each<[string, RegisterTotals]>([
  ['gives none', async () => undefined],
  ['fails', async () => { throw new Error('offline'); }],
])('#872 W-9: a store that %s when asked for the totals changes nothing for the till', async (_row, answer) => {
  await ownAtFront();
  const registerTotals = vi.fn(answer);
  const app = start(lists(numbered(FRONT, 12), BACK), { registerTotals });
  await waitFor(() => expect(registerTotals).toHaveBeenCalledWith(expect.anything(), FRONT.id));
  await settle();
  expect(await figures(app)).toEqual([12, 4000, 50]);
  expect(getToasts()).toEqual([]);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
});

test('#872 W-11: the totals asked for after a close stand beside the closure just written too', async () => {
  await ownAtFront();
  const registerTotals = vi.fn<RegisterTotals>(async () => STORE_TOTALS);
  const app = start(lists(numbered(FRONT, 12), BACK), { registerTotals });
  await expectFigures(app, 12, 6400, 300);
  await openWithFloat(app);
  await sellEspresso();
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  await screen.findByTestId('cart-empty');
  registerTotals.mockResolvedValue({ ...STORE_TOTALS, perpetualSalesTotalMinor: 5600 });
  await closeAfterSale(app);
  const closed = (await readFresh(app.collections.closures, { selector: {} })).find(row => row.id !== 'own')!;
  expect(closed.period_sales_total_minor).toBeGreaterThan(0);
  expect(closed.period_refunds_total_minor).toBe(0);
  await expectFigures(app, 13, 6600 + closed.period_sales_total_minor, 300);
}, 30_000);

test('#872 W-12: a closure whose close is not finished counts once, before and after it is finished', async () => {
  await ownAtFront(FRONT.name, { applied: false });
  // Finishing needs the time the session closed.
  await atRest(async ({ register_sessions }) => {
    await (await register_sessions.findOne('own').exec())!.incrementalPatch({ closed_at_gmt: '2026-12-01T17:00:00Z', counted: { cash: 10000 } });
  });
  const app = start(lists(totalled(FRONT), BACK));
  await listReady(app);
  expect(await figures(app)).toEqual([12, 6400, 300]);
  expect((await countersOf(app, FRONT.id))?.closure_reservation?.applied).toBe(false);
  fireEvent.click(await screen.findByTestId('register-column-finish-close-button'));
  await waitFor(async () => expect((await countersOf(app, FRONT.id))?.closure_reservation?.applied).toBe(true));
  expect(await figures(app)).toEqual([12, 6400, 300]);
});

test('#872 W-13: a first pick at a till with no closure of its own takes the store\'s totals as they are', async () => {
  const app = start(lists(totalled(FRONT), BACK));
  fireEvent.click(await screen.findByTestId(`register-picker-row-${FRONT.id}`));
  await boundTo(app, FRONT.id);
  expect(await figures(app)).toEqual([12, 5400, 250]);
});

test('#872 X-1: a closure with its number but no row yet counts once, before and after its close is finished', async () => {
  await ownAtFront(FRONT.name, { written: false });
  // Finishing needs the time the session closed.
  await atRest(async ({ register_sessions }) => {
    await (await register_sessions.findOne('own').exec())!.incrementalPatch({ closed_at_gmt: '2026-12-01T17:00:00Z', counted: { cash: 10000 } });
  });
  const app = start(lists(totalled(FRONT), BACK));
  await listReady(app);
  expect(await readFresh(app.collections.closures, { selector: {} })).toEqual([]);
  expect(await figures(app)).toEqual([12, 6400, 300]);
  fireEvent.click(await screen.findByTestId('register-column-finish-close-button'));
  await waitFor(async () => expect((await countersOf(app, FRONT.id))?.closure_reservation?.applied).toBe(true));
  expect(await figures(app)).toEqual([12, 6400, 300]);
  expect(await readFresh(app.collections.closures, { selector: {} })).toEqual([expect.objectContaining({ id: 'own', number: 4 })]);
});

test('#872 X-2: totals the list leaves out stand beside a closure with its number but no row yet', async () => {
  await ownAtFront(FRONT.name, { written: false });
  const app = start(lists(numbered(FRONT, 12), BACK), { registerTotals: async () => STORE_TOTALS });
  await expectFigures(app, 12, 6400, 300);
});

test('#872 X-3: a closure written and applied just after the till read its closures still counts once', async () => {
  await ownAtFront(FRONT.name, { written: false });
  const slow = pending();
  const app = start(slow.list);
  // The session's snapshot reads the closures of this register too: it is through before the reads are held.
  await screen.findByTestId('register-column-finish-close-button');
  await waitFor(() => expect(slow.list).toHaveBeenCalledTimes(1));
  await settle();
  const closures = holdReads(app.collections.closures, selector => selector.includes(FRONT.id));
  slow.answer(totalled(FRONT), BACK);
  await waitFor(() => expect(closures.held).toHaveBeenCalledTimes(1));
  const { row } = (await countersOf(app, FRONT.id))!.closure_reservation!;
  await app.collections.closures.insert({ ...row, order_ids: [], movement_ids: [] });
  await advancePerpetual(app.collections.register_sessions, ordersDatabaseName(loadSession()!), FRONT.id, { salesMinor: 1000, refundsMinor: 50, closureId: 'own' });
  expect(await figures(app)).toEqual([4, 4000, 50]);
  await act(async () => closures.release());
  await listReady(app);
  expect(await figures(app)).toEqual([12, 6400, 300]);
});

test('#872 X-4: a closure with its number but no row yet for another store is not counted', async () => {
  await bindTo(FRONT);
  await seedClosure('other-store', FRONT.id, 900, 90, { written: false, store_key: 'another-store' });
  const app = start(lists(totalled(FRONT), BACK));
  await listReady(app);
  expect(await figures(app)).toEqual([12, 5400, 250]);
});

/** The read of the till's own closures for FRONT, which goes on top of the store's totals. */
const ownClosures = (selector: string) => selector.includes(FRONT.id);

test('#872 W-14: a till that leaves while its own closures are read binds nothing', async () => {
  let closures!: ReturnType<typeof holdReads>;
  const app = start(async () => { closures = holdReads(app.collections.closures, ownClosures); return [totalled(FRONT)]; });
  await waitFor(() => expect(closures?.held).toHaveBeenCalledTimes(1));
  app.stop();
  await act(async () => closures.release());
  await settle();
  expect(await storedBinding()).toBeNull();
});

test('#872 W-15: a till with no register whose own closures cannot be read binds nothing; Try again takes both totals', async () => {
  await ownAtFront();
  await atRest((collections, storeKey) => unbindRegister(collections.register_sessions, storeKey));
  let closures!: ReturnType<typeof failReads>;
  const list = lists(totalled(FRONT)).mockImplementationOnce(async () => { closures = failReads(app.collections.closures, ownClosures); return [totalled(FRONT)]; });
  const app = start(list);
  const retry = await screen.findByTestId('register-picker-unreachable-retry');
  expect(closures.failed).toHaveBeenCalledTimes(1);
  expect(await runningBinding(app)).toBeNull();
  expect(await figures(app)).toEqual([4, 4000, 50]);
  closures.mend();
  fireEvent.click(retry);
  await boundTo(app, FRONT.id);
  await listReady(app);
  expect(await runningBinding(app)).toEqual(FRONT);
  expect(await figures(app)).toEqual([12, 6400, 300]);
});

test('#872 W-16: a till that has its register starts there though its own closures cannot be read', async () => {
  await ownAtFront();
  // The library reads the same rows for the opening card, so that read is done before the reads start to fail.
  const { app, answer } = await waitingAt(FRONT);
  const adopted = vi.mocked(adoptStoreCounters).mock.calls.length;
  const closures = failReads(app.collections.closures, ownClosures);
  answer(totalled(FRONT), BACK);
  await waitFor(() => expect(app.register.registerList).not.toBe('loading'));
  expect(app.register.registerList).toBe('ready');
  expect(closures.failed).toHaveBeenCalled();
  expect(adoptStoreCounters).toHaveBeenCalledTimes(adopted);
  expect(app.register.boundRegisterId).toBe(FRONT.id);
  expect(await figures(app)).toEqual([4, 4000, 50]);
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
});

test('#872 X-5: a closure whose number is reserved after the till read its own closures is counted beside the store\'s totals', async () => {
  const { app, answer } = await waitingAt(FRONT);
  const { closures, register_sessions } = app.collections;
  const rows = holdReads(closures, ownClosures);
  answer(totalled(FRONT), BACK);
  // The rows are read, none, and their answer is held. The register document was read before, for the binding; it is
  // read again for the reserved closure only after these rows.
  await waitFor(() => expect(rows.held).toHaveBeenCalledTimes(1));
  await mintClosureNumber(register_sessions, ordersDatabaseName(loadSession()!), FRONT.id, {
    id: 'late', session_id: 'late', register_id: FRONT.id, number: 0, opened_at: '2026-12-01T09:00:00Z', closed_at: '2026-12-01T17:00:00Z',
    period_sales_total_minor: 1000, period_refunds_total_minor: 50, order_ids: [], movement_ids: [],
  } as unknown as Closure);
  expect(rows.held).toHaveBeenCalledTimes(1);
  expect(app.register.registerList).toBe('loading');
  expect(await figures(app)).toEqual([1, 0, 0]);
  await act(async () => rows.release());
  await listReady(app);
  // The late closure is this till's number 1, so the store's 12 is the higher one and stays.
  expect(await figures(app)).toEqual([12, 6400, 300]);
  expect(await readFresh(closures, { selector: {} })).toEqual([]);
});

test('#872 Y-1: the only register, bound without asking, brings its number alone when its currency is unknown', async () => {
  await ownAtFront();
  await atRest((collections, storeKey) => unbindRegister(collections.register_sessions, storeKey));
  const app = start(lists(totalled(FRONT, { currencyMismatch: 'unknown' })));
  await boundTo(app, FRONT.id);
  await listReady(app);
  expect(await figures(app)).toEqual([12, 4000, 50]);
});

test('#872 Y-2: the register the cashier picks brings its number alone when its currency is unknown', async () => {
  await ownAtFront();
  await atRest((collections, storeKey) => unbindRegister(collections.register_sessions, storeKey));
  const app = start(lists(totalled(FRONT, { currencyMismatch: 'unknown' }), BACK));
  fireEvent.click(await screen.findByTestId(`register-picker-row-${FRONT.id}`));
  await boundTo(app, FRONT.id);
  expect(await figures(app)).toEqual([12, 4000, 50]);
});

const openedSessions = (app: ReturnType<typeof start>) => app.collections.register_sessions.find().exec();
const openButton = () => screen.getByTestId('open-register-button');

test('a device clock 15 minutes off the store\'s is asked about, and the second press opens the register once', async () => {
  const storeClock = vi.fn(async () => ({ at: new Date(Date.now() + 15 * 60_000).toISOString() }));
  const app = start(lists(FRONT), { storeClock });
  await boundTo(app, FRONT.id);
  await pressOpen();
  await waitFor(() => expect(openButton().textContent).toBe('Open anyway'));
  expect(screen.getByText(/^This device's clock shows .+, but the online store's shows /)).not.toBeNull();
  expect([app.register.session, await openedSessions(app), storeClock.mock.calls.length]).toEqual([null, [], 1]);
  // The card ignores a press in the first half second of its question.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 600); }));
  fireEvent.click(openButton());
  await screen.findByTestId('cart-empty');
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  expect(await openedSessions(app)).toHaveLength(1);
}, 20_000);

test.each<[string, () => Promise<StoreClock | undefined>]>([['no time', async () => undefined], ['no answer', () => new Promise(() => {})]])(
  'a store clock with %s opens the register without a question', async (_, answer) => {
    const storeClock = vi.fn<() => Promise<StoreClock | undefined>>(answer);
    const app = start(lists(FRONT), { storeClock });
    await boundTo(app, FRONT.id);
    await pressOpen();
    // The library stops waiting for the store after three seconds.
    await waitFor(() => expect(app.register.session?.status).toBe('open'), { timeout: 5_000 });
    expect([storeClock.mock.calls.length, (await openedSessions(app)).length]).toEqual([1, 1]);
    expect(screen.queryByText('Open anyway')).toBeNull();
  }, 20_000);

test("the register's actions know this till's own cash", async () => {
  const app = start(lists(FRONT));
  await boundTo(app, FRONT.id);
  await openWithFloat(app);
  const cash = { paymentId: crypto.randomUUID(), takenAt: new Date().toISOString() };
  const asked = (noSessionRegisterId: string) => app.register.actions.noSessionCash({ ...cash, noSessionRegisterId });
  const returned = (noSessionRegisterId: string) =>
    app.register.actions.returnEarlierCash({ ...cash, saleId: crypto.randomUUID(), noSessionRegisterId, amountMinor: 400, reason: 'Cash given back' });
  const answers: string[] = [];
  await act(async () => {
    for (const id of [REGISTER_ID, BACK.id]) answers.push(await asked(id), await returned(id));
  });
  expect(answers).toEqual(['not_named', 'same_session', 'other_register', 'other_register']);
  expect(await app.collections.cash_movements.find().exec()).toEqual([]);
}, 20_000);
