import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import type { RxCollection } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { of } from 'rxjs';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { loadSession, saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { cashierSalesTotal, drawerFigureText, drawerVerbs, useCashierSalesToday } from '../lib/cashier/sheet-figures';
import { CashierSheet } from '../components/cashier-sheet';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { sessionsOff } from './cart-head-helpers';
import { classesOf } from './classes-of';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';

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

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Midday of the real day, and running on: a sale made now is still today's when the sheet counts it, at midnight too.
function startAtMidday() {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
}

async function setup() {
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <RegisterProvider>
          <Probe />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
            onSwitchCashier={async () => null} cashiers={[{ uuid: 'b', name: 'Sam' }]} adminUrl="https://shop.example/admin-test/wp-admin" />
          <PortalHost />
        </RegisterProvider>
      </OutboxProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(register.boundRegisterId).not.toBeNull());
  if (!outbox.enabled || !outbox.orders) throw new Error('Order store not ready');
  return { get register() { return register; }, orders: outbox.orders, send };
}

const base: Omit<PosOrder, 'id' | 'totalMinor' | 'payments' | 'syncStatus'> = {
  createdAt: '2026-10-06T12:00:00.000Z', updatedAt: '2026-10-06T12:00:00.000Z',
  currency: 'USD', pricesIncludeTax: false, lines: [], subtotalMinor: 0, discountMinor: 0,
  taxMinor: 0, customer: null, commandId: 'command', taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
};

test("cashierSalesTotal counts only this cashier's sales today in the till currency", () => {
  const orders: PosOrder[] = [
    { ...base, id: 'applied', cashierRef: '2', totalMinor: 300, syncStatus: 'applied', payments: [] },
    { ...base, id: 'pending', cashierRef: '2', totalMinor: 700, syncStatus: 'pending', payments: [] },
    { ...base, id: 'rejected', cashierRef: '2', totalMinor: 100, syncStatus: 'rejected', payments: [] },
    { ...base, id: 'other', cashierRef: '3', totalMinor: 500, syncStatus: 'applied', payments: [] },
    { ...base, id: 'yesterday', cashierRef: '2', totalMinor: 900, syncStatus: 'applied', payments: [], createdAt: '2026-10-05T23:59:59.000Z' },
    { ...base, id: 'eur', cashierRef: '2', totalMinor: 400, syncStatus: 'applied', payments: [], currency: 'EUR' },
    { ...base, id: 'tomorrow', cashierRef: '2', totalMinor: 200, syncStatus: 'applied', payments: [], createdAt: '2026-10-07T00:00:00.000Z' },
  ];
  expect(cashierSalesTotal(orders, { cashierRef: '2', currency: 'USD',
    startIso: '2026-10-06T00:00:00.000Z', endIso: '2026-10-07T00:00:00.000Z' })).toEqual({ count: 2, totalMinor: 1000 });
});

test('drawerFigureText shows the expected cash while a session is open or counting', () => {
  const money = (m: number) => `$${(m / 100).toFixed(2)}`;
  expect(drawerFigureText({ enabled: true, session: { status: 'open' }, expected: { cash: 10300 } }, money)).toBe('$103.00');
  expect(drawerFigureText({ enabled: true, session: { status: 'counting' }, expected: { cash: 10300 } }, money)).toBe('$103.00');
  expect(drawerFigureText({ enabled: true, session: { status: 'open' }, expected: {} }, money)).toBe('$0.00');
});

test('drawerFigureText gives a blind cashier the number of sales in place of the expected cash', () => {
  const money = (m: number) => `$${(m / 100).toFixed(2)}`;
  const open = { enabled: true, session: { status: 'open' }, expected: { cash: 10300 }, lastClosure: { number: 4 }, blind: true };
  expect(drawerFigureText({ ...open, salesCount: 1 }, money)).toBe('1 sale');
  expect(drawerFigureText({ ...open, salesCount: 3 }, money)).toBe('3 sales');
  expect(drawerFigureText({ ...open, session: { status: 'counting' }, salesCount: 3 }, money)).toBe('3 sales');
  expect(drawerFigureText(open, money)).toBe('0 sales');
  expect(drawerFigureText({ ...open, blind: false, salesCount: 3 }, money)).toBe('$103.00');
  expect(drawerFigureText({ ...open, session: null, salesCount: 3 }, money)).toBe('Register closed · last closure 4');
  expect(drawerFigureText({ ...open, session: { status: 'conflict' }, salesCount: 3 }, money)).toBe('Open on another till');
});

test('drawerFigureText shows the last closure when the register is closed and nothing otherwise', () => {
  const money = (m: number) => `$${(m / 100).toFixed(2)}`;
  expect(drawerFigureText({ enabled: true, session: null, expected: {}, lastClosure: { number: 4 } }, money))
    .toBe('Register closed · last closure 4');
  expect(drawerFigureText({ enabled: true, session: { status: 'closed' }, expected: {}, lastClosure: { number: 4 } }, money))
    .toBe('Register closed · last closure 4');
  expect(drawerFigureText({ enabled: true, session: null, expected: {} }, money)).toBeUndefined();
  expect(drawerFigureText({ enabled: false, session: { status: 'open' }, expected: { cash: 10300 } }, money)).toBeUndefined();
  expect(drawerFigureText(null, money)).toBeUndefined();
});

test('a register open on another till reads so, with or without a last closure, and offers only a look at it', () => {
  const money = (minor: number) => `$${(minor / 100).toFixed(2)}`;
  const conflict = { enabled: true, session: { status: 'conflict' }, expected: { cash: 10300 } };
  expect(drawerFigureText({ ...conflict, lastClosure: { number: 4 } }, money)).toBe('Open on another till');
  expect(drawerFigureText(conflict, money)).toBe('Open on another till');
  expect(drawerFigureText({ ...conflict, enabled: false, lastClosure: { number: 4 } }, money)).toBeUndefined();
  expect(drawerVerbs({ session: { status: 'conflict', opened_at_gmt: '2026-10-06T08:00:00Z', opened_by: '2' } }, () => 'Ann'))
    .toEqual({ verbs: 'See the register' });
});

test("drawerVerbs offers v2's drawer verbs for an open session, with who opened it and when (local time)", () => {
  const openedAt = new Date(2026, 9, 6, 14, 40).toISOString();
  const nameOf = (id: string) => id === '2' ? 'Ann' : undefined;
  expect(drawerVerbs({ session: { status: 'open', opened_at_gmt: openedAt, opened_by: '2' } }, nameOf))
    .toEqual({ verbs: 'Pay in · Pay out · Close register', opener: 'opened 14:40 by', openerName: 'Ann' });
  const unnamed = drawerVerbs({ session: { status: 'open', opened_at_gmt: openedAt, opened_by: '9' } }, nameOf);
  expect(unnamed).toEqual({ verbs: 'Pay in · Pay out · Close register', opener: 'opened 14:40' });
  expect(unnamed.openerName).toBeUndefined();
});

test('drawerVerbs offers the last closure and opening with no session, and the way back to a count', () => {
  expect(drawerVerbs({ session: null })).toEqual({ verbs: 'Last closure · Open register' });
  expect(drawerVerbs({ session: { status: 'counting', opened_at_gmt: new Date(2026, 9, 6, 8, 0).toISOString(), opened_by: '2',
    counting_started_at_gmt: new Date(2026, 9, 6, 9, 5).toISOString() } }, () => 'Ann'))
    .toEqual({ verbs: 'Counting since 09:05 · back to the count' });
});

function hhmm(iso: string) {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

async function openSessionAndSheet() {
  const app = await setup();
  act(() => app.register.setSetting(true));
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  return app;
}

test('the drawer door names its verbs and opener, and opens the register panel (wide)', async () => {
  const app = await openSessionAndSheet();
  const door = await screen.findByTestId('user-sheet-drawer');
  expect(door.getAttribute('role')).toBe('button');
  expect(door.getAttribute('aria-label')).toBe('In the drawer, $100.00');
  expect(within(screen.getByTestId('user-sheet-drawer-verbs')).getByText('Pay in · Pay out · Close register')).not.toBeNull();
  expect(within(door).getByText(`opened ${hhmm(app.register.session!.opened_at_gmt)} by`)).not.toBeNull();
  expect(within(door).getByLabelText('Paul').getAttribute('data-testid')).toBe('user-sheet-drawer-opener-avatar');
  expect(screen.queryByTestId('register-panel')).toBeNull();
  fireEvent.click(door);
  await waitFor(() => expect(screen.queryByTestId('user-sheet')).toBeNull());
  expect(await screen.findByTestId('register-panel')).not.toBeNull();
}, 20_000);

// Front desk ruling, 2026-11-18: in the tender stage the sheet still opens, but its drawer door no longer reaches the
// register panel (Close register, Paid in/out) mid-payment.
test('in the tender stage the drawer door is held and the register panel stays shut', async () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const app = await setup();
  act(() => app.register.setSetting(true));
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  fireEvent.click(screen.getByText('Espresso'));
  // At 900px the cart is already open alongside the catalogue.
  fireEvent.click(screen.getByTestId('cart-checkout'));
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  // With a register the tender starts asynchronously; the hold notice shows once the sheet is paying.
  expect((await screen.findByTestId('user-sheet-hold')).textContent).toBe('Finish the payment first');
  const door = screen.getByTestId('user-sheet-drawer');
  expect(door.getAttribute('aria-disabled') === 'true' || door.hasAttribute('disabled')).toBe(true);
  fireEvent.click(door);
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
  expect(screen.queryByTestId('register-panel')).toBeNull();
}, 20_000);

test('on a narrow screen the drawer door opens the cart so the register panel shows', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  await openSessionAndSheet();
  expect(screen.getByTestId('pos-tab-cart').getAttribute('aria-selected')).toBe('false');
  fireEvent.click(await screen.findByTestId('user-sheet-drawer'));
  expect(await screen.findByTestId('register-panel')).not.toBeNull();
  // Both phone panes stay mounted, so the panel only shows because the door switched to the Cart tab.
  expect(screen.getByTestId('pos-tab-cart').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('pos-pane-cart').style.display).not.toBe('none');
}, 20_000);

function openDoorSheet(paying: boolean) {
  const onOpenDrawer = vi.fn();
  render(<><CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} onAddAnother={() => {}}
    onSignOut={() => {}} drawer={{ figure: '$12.00', verbs: 'Pay in · Pay out · Close register' }} onOpenDrawer={onOpenDrawer}
    paying={paying} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  return { onOpenDrawer, door: screen.getByTestId('user-sheet-drawer') };
}

// Front desk ruling, 2026-11-18: v2's checkout is a modal route over the bar, so its drawer door is never reachable
// mid-payment; Tally's tender is inline, so the sheet holds the door while paying.
test('while paying the drawer door is held and does not open the drawer', () => {
  const { onOpenDrawer, door } = openDoorSheet(true);
  expect(door.getAttribute('aria-disabled') === 'true' || door.hasAttribute('disabled')).toBe(true);
  fireEvent.click(door);
  expect(onOpenDrawer).not.toHaveBeenCalled();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
});

test('without paying the drawer door is pressable and opens the drawer', () => {
  const { onOpenDrawer, door } = openDoorSheet(false);
  expect(door.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(door);
  expect(onOpenDrawer).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('user-sheet')).toBeNull();
});

test('without onOpenDrawer the drawer block shows the figure only and is not a button', () => {
  render(<><CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} onAddAnother={() => {}} onSignOut={() => {}}
    drawer={{ figure: '$12.00', verbs: 'Pay in · Pay out · Close register', opener: 'opened 10:00 by Bob' }} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  const block = screen.getByTestId('user-sheet-drawer');
  expect(within(block).getByText('$12.00')).not.toBeNull();
  expect(block.getAttribute('role')).toBeNull();
  expect(screen.queryByTestId('user-sheet-drawer-verbs')).toBeNull();
  expect(screen.queryByText('opened 10:00 by Bob')).toBeNull();
});

test("the sheet shows this cashier's sales today and the drawer while a session is open", async () => {
  startAtMidday();
  const app = await setup();
  act(() => app.register.setSetting(true));
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  const now = new Date().toISOString();
  await act(async () => { await app.orders.bulkInsert([
    { ...base, createdAt: now, updatedAt: now, id: 'mine', cashierRef: '2', totalMinor: 300, subtotalMinor: 300,
      syncStatus: 'applied', payments: [{ id: 'p1', method: 'cash', amountMinor: 300 }] },
    { ...base, createdAt: now, updatedAt: now, id: 'other', cashierRef: '3', totalMinor: 500, subtotalMinor: 500,
      syncStatus: 'applied', payments: [{ id: 'p2', method: 'cash', amountMinor: 500 }] },
    { ...base, createdAt: now, updatedAt: now, id: 'refused', cashierRef: '2', totalMinor: 100, subtotalMinor: 100,
      syncStatus: 'rejected', payments: [{ id: 'p3', method: 'cash', amountMinor: 100 }] },
  ]); });
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(await within(await screen.findByTestId('user-sheet-sales-today')).findByText('$3.00')).not.toBeNull();
  expect(within(screen.getByTestId('user-sheet-sales-today')).getByText('Your sales today')).not.toBeNull();
  // v2's `key` rank on the label (user-sheet.tsx:685; text/ladder.ts:14).
  expect(classesOf('user-sheet-sales-today-label')).toEqual(expect.arrayContaining(['text-sm', 'text-muted-foreground']));
  const drawer = within(screen.getByTestId('user-sheet-drawer'));
  expect(drawer.getByText('In the drawer')).not.toBeNull();
  expect(drawer.getByText('$100.00')).not.toBeNull();
}, 20_000);

test('with register sessions off the sheet shows sales today but no drawer', async () => {
  startAtMidday();
  const app = await setup();
  const now = new Date().toISOString();
  await act(async () => { await app.orders.insert({ ...base, createdAt: now, updatedAt: now,
    id: 'mine', cashierRef: '2', totalMinor: 300, subtotalMinor: 300, syncStatus: 'applied',
    payments: [{ id: 'p1', method: 'cash', amountMinor: 300 }] }); });
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(await within(await screen.findByTestId('user-sheet-sales-today')).findByText('$3.00')).not.toBeNull();
  expect(screen.queryByTestId('user-sheet-drawer')).toBeNull();
  expect(screen.queryByTestId('user-sheet-drawer-verbs')).toBeNull();
}, 20_000);

test('the sheet names the store, bands the hand-off and links to WordPress admin', async () => {
  await setup();
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(screen.getByTestId('user-sheet-description').textContent).toBe(stores[0].name);
  const switchUser = within(screen.getByTestId('user-sheet-switch-user'));
  expect(switchUser.getByText('Hand the till to')).not.toBeNull();
  expect(switchUser.getByTestId('user-sheet-another-account')).not.toBeNull();
  expect(screen.getByTestId('user-sheet-sign-out')).not.toBeNull();
  const openURL = vi.spyOn(ReactNative.Linking, 'openURL').mockResolvedValue(true);
  fireEvent.click(screen.getByTestId('user-sheet-wp-admin'));
  expect(openURL).toHaveBeenCalledWith('https://shop.example/admin-test/wp-admin');
}, 20_000);

test('without the order store the sheet shows no sales today and no drawer', async () => {
  render(<><SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
    storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
    cashiers={[{ uuid: 'b', name: 'Sam' }]} heldCartKey="held-test" onSwitchCashier={async () => null} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(screen.queryByTestId('user-sheet-sales-today')).toBeNull();
  expect(screen.queryByTestId('user-sheet-drawer')).toBeNull();
  expect(screen.queryByTestId('user-sheet-foot')).toBeNull();
  expect(screen.getByTestId('user-sheet-user-b')).not.toBeNull();
}, 20_000);

test("the sheet opens on today's sales already counted, with no $0.00 first", async () => {
  startAtMidday();
  const app = await setup();
  const now = new Date().toISOString();
  await act(async () => { await app.orders.insert({ ...base, createdAt: now, updatedAt: now,
    id: 'mine', cashierRef: '2', totalMinor: 300, subtotalMinor: 300, syncStatus: 'applied',
    payments: [{ id: 'p1', method: 'cash', amountMinor: 300 }] }); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  const row = within(screen.getByTestId('user-sheet-sales-today'));
  expect(row.getByText('$3.00')).not.toBeNull();
  expect(row.queryByText('$0.00')).toBeNull();
}, 20_000);

// PARITY 5, v2 switch-confirm.tsx:141-160: the tile's sum and count are the sheet row's own, live while the question is open.
test.each([
  ['two sales, signed in at 09:05', [300, 700], true, '$10.00', '2 sales · since 09:05', ['$11.00', '3 sales · since 09:05']],
  ['one sale, no sign-in time', [300], false, '$3.00', '1 sale', ['$4.00', '2 sales']],
])('the hand-over shows your sales today: %s', async (_name, mine, signedIn, sum, sub, grown) => {
  startAtMidday();
  if (signedIn) saveSession({ ...loadSession()!, signedInAt: new Date().setHours(9, 5, 0, 0) });
  const app = await setup();
  const now = new Date().toISOString();
  const sale = (id: string, cashierRef: string, totalMinor: number): PosOrder => ({ ...base, createdAt: now, updatedAt: now, id, cashierRef,
    totalMinor, subtotalMinor: totalMinor, syncStatus: 'applied', payments: [{ id: `p-${id}`, method: 'cash', amountMinor: totalMinor }] });
  await act(async () => { await app.orders.bulkInsert([...mine.map((minor, at) => sale(`mine-${at}`, '2', minor)), sale('other', '3', 500)]); });
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(await within(screen.getByTestId('user-sheet-sales-today')).findByText(sum)).not.toBeNull();
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  const tile = screen.getByTestId('switch-confirm-sales-today');
  expect(tile.textContent).toBe(`Your sales today${sum}${sub}`);
  expect(screen.getByTestId('switch-confirm-sales-today-sub').textContent).toBe(sub);
  expect(screen.queryByTestId('switch-confirm-drawer')).toBeNull();
  await act(async () => { await app.orders.insert(sale('late', '2', 100)); });
  await waitFor(() => expect(tile.textContent).toBe(`Your sales today${grown.join('')}`));
}, 20_000);

// #962: a till left open overnight moves on to the store's new day.
function mountSalesToday(now: Date | string, zone?: string) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const timersBefore = vi.getTimerCount();
  const sale = (id: string, createdAt: string, totalMinor: number, cashierRef = '2'): PosOrder =>
    ({ ...base, id, createdAt, cashierRef, totalMinor, syncStatus: 'applied', payments: [] });
  const sales = [sale('A', '2026-12-30T12:00:00.000Z', 300), sale('B', '2026-12-30T23:30:00.000Z', 500),
    sale('C', '2026-12-31T10:00:00.000Z', 700), sale('other', '2026-12-31T11:00:00.000Z', 900, '9')];
  const bounds: [string, string][] = [];
  const find = ({ selector: { createdAt: { $gte, $lt } } }: { selector: { createdAt: { $gte: string; $lt: string } } }) => {
    bounds.push([$gte, $lt]);
    return { $: of(sales.filter(({ createdAt }) => $gte <= createdAt && createdAt < $lt).map(order => ({ toMutableJSON: () => order }))) };
  };
  const orders = { find } as unknown as RxCollection<PosOrder>;
  let renders = 0;
  const hook = renderHook((props: { zone?: string }) => { renders += 1; return useCashierSalesToday(orders, '2', 'USD', props.zone); },
    { initialProps: { zone } });
  return { ...hook, bounds, timersBefore, renders: () => renders };
}
const pass = (minutes: number) => act(() => { vi.advanceTimersByTime(minutes * 60_000); });
const berlin30 = ['2026-12-29T23:00:00.000Z', '2026-12-30T23:00:00.000Z'];
const berlin31 = ['2026-12-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z'];
const newYork30 = ['2026-12-30T05:00:00.000Z', '2026-12-31T05:00:00.000Z'];

test("sales today move on at the store's midnight, and read the orders once per day", () => {
  const { result, bounds, renders } = mountSalesToday('2026-12-30T22:58:00Z', 'Europe/Berlin');
  expect(result.current).toEqual({ count: 1, totalMinor: 300 });
  expect(bounds).toEqual([berlin30]);
  pass(2.5);
  expect(bounds).toEqual([berlin30, berlin31]);
  expect(result.current).toEqual({ count: 2, totalMinor: 1200 });
  const rendered = renders();
  pass(10);
  expect(bounds).toHaveLength(2);
  expect(renders()).toBe(rendered);
});

test("a minute before the store's midnight the orders are not read again", () => {
  const { result, bounds } = mountSalesToday('2026-12-30T22:58:00Z', 'Europe/Berlin');
  expect(bounds).toEqual([berlin30]);
  pass(1);
  expect(bounds).toHaveLength(1);
  expect(result.current).toEqual({ count: 1, totalMinor: 300 });
});

test("sales today keep to the store's day after midnight UTC", () => {
  const { bounds } = mountSalesToday('2026-12-31T00:30:00Z', 'America/New_York');
  expect(bounds).toEqual([newYork30]);
  pass(10);
  expect(bounds).toEqual([newYork30]);
});

test("sales today take a new zone's day at once", () => {
  const { rerender, bounds } = mountSalesToday('2026-12-30T23:30:00Z', 'Europe/Berlin');
  expect(bounds).toEqual([berlin31]);
  rerender({ zone: 'America/New_York' });
  expect(bounds).toEqual([berlin31, newYork30]);
});

test("without a zone sales today move on at the device's midnight", () => {
  const { bounds } = mountSalesToday(new Date(2026, 11, 30, 23, 59));
  expect(bounds.map(([start]) => start)).toEqual([new Date(2026, 11, 30).toISOString()]);
  pass(2);
  expect(bounds.map(([start]) => start)).toEqual([new Date(2026, 11, 30).toISOString(), new Date(2026, 11, 31).toISOString()]);
});

test('sales today leave no timer behind', () => {
  const { unmount, timersBefore } = mountSalesToday('2026-12-30T22:58:00Z', 'Europe/Berlin');
  expect(vi.getTimerCount()).toBe(timersBefore + 1);
  unmount();
  expect(vi.getTimerCount()).toBe(timersBefore);
});
