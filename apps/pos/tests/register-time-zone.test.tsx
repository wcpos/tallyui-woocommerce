import { useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { RegisterInfo } from '@tallyui/core';
import type { Closure, PosOrder, RegisterSession, StoreSettingsState } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CashierSheet } from '../components/cashier-sheet';
import { ClosureList } from '../components/closure-list';
import { ClosurePanel } from '../components/closure-panel';
import { ClosurePrint } from '../components/closure-print';
import { ReportsScreen } from '../components/reports-screen';
import { SaleScreen } from '../components/sale-screen';
import { SessionCard } from '../components/session-card';
import { TillStrip } from '../components/till-strip';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { drawerVerbs } from '../lib/cashier/sheet-figures';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { StoreSettingsProvider, useTillStoreSettingsState } from '../lib/sale/store-settings-context';
import { deviceTime } from '../lib/time/store-zone';
import { sessionsOff } from './cart-head-helpers';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import { memoryStorage } from './memory-storage';
import { takeCash } from './tender-helpers';

const [tokyo, losAngeles, unknown] = ['Asia/Tokyo', 'America/Los_Angeles', 'Not/AZone'];
/** A device time in November 2026. An unknown zone, and none, must answer as the device whatever zone the tests run in. */
const local = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString();
type Zone = string | undefined;
let zone: Zone;
let loading = false;
let finishLoading: () => void;
vi.mock('../lib/sale/use-till-store-settings', () => ({
  useTillStoreSettings() {
    const ready = (): StoreSettingsState => ({ state: 'ready', settings: { ...noTaxSettings, timezone: zone }, refresh: vi.fn() });
    const [store, setStore] = useState<StoreSettingsState>(() => loading ? { state: 'loading' } : ready());
    finishLoading = () => setStore(ready());
    return store;
  },
}));
vi.mock('uniwind', async original => ({ ...await original<typeof import('uniwind')>(), Uniwind: { setTheme: vi.fn() },
  useCSSVariable: (names: string | string[]) => Array.isArray(names) ? names.map(() => '#000000') : '#000000' }));
// The card and the strip read a register at a chosen instant; every other test uses the real one.
let fakeRegister: ReturnType<typeof useRegister> | null = null;
vi.mock('../lib/register/register-context', async original => {
  const real = await original<typeof import('../lib/register/register-context')>();
  return { ...real, useRegister: () => fakeRegister ?? real.useRegister() };
});

beforeEach(() => {
  [fakeRegister, loading] = [null, false];
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  sessionsOff();
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const setNow = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) }); };
function StoreZone() {
  const store = useTillStoreSettingsState();
  return <span data-testid="store-zone">{store.state === 'ready' ? store.settings.timezone ?? 'none' : store.state}</span>;
}
const zoneRead = () => waitFor(() => expect(screen.getByTestId('store-zone').textContent).toBe(loading ? 'loading' : zone ?? 'none'));
const text = (id: string) => screen.getByTestId(id).textContent;

async function show(node: ReactNode, storeZone: Zone) {
  zone = storeZone;
  render(<SessionProvider><StoreSettingsProvider><StoreZone />{node}</StoreSettingsProvider></SessionProvider>);
  await zoneRead();
}

const common = { currency: 'USD', locale: 'en-US', resolveCashierName: (id: string) => id === 'u1' ? 'Paul' : id };
const session = (opened: string): RegisterSession =>
  ({ id: 's1', register_id: 'till', status: 'open', opened_at_gmt: opened, opened_by: 'u1', counted_float_minor: 10000 });
const closure = (opened: string, closed: string, over: Partial<Closure> = {}): Closure => ({
  id: 'c1', number: 4, session_id: 's1', register_id: 'till', closed_by: 'u1', opened_at: opened, closed_at: closed,
  till_expected: {}, expected: { cash: 10000 }, counted: { cash: 9900 }, variance: { cash: -100 },
  period_sales_total_minor: 0, period_refunds_total_minor: 0, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0,
  unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test', breakdowns: { register_name: 'Front till' },
  order_ids: [], movement_ids: [], print_count: 0, ...over,
});
const register = (over: { session?: RegisterSession; lastClosure?: Closure }) => {
  fakeRegister = { enabled: true, registerName: 'Front till', blind: false, salesCount: 3, movements: [],
    expected: { cash: 10000 }, session: null, lastClosure: null, ...over } as never;
};

// Rows 1, 2 and 11.
test.each<[Zone, string, string, string]>([
  [tokyo, '2026-11-10T14:52Z', '2026-11-10T15:30Z', 'Tue 23:52'],
  [losAngeles, '2026-11-10T14:52Z', '2026-11-10T15:30Z', '06:52'],
  [unknown, local(10, 23, 52), local(11, 0, 30), 'Tue 23:52'],
  [undefined, local(10, 23, 52), local(11, 0, 30), 'Tue 23:52'],
])('the open session reads "since" in zone %s on the card and the strip', async (storeZone, opened, now, since) => {
  setNow(now);
  register({ session: session(opened) });
  await show(<><SessionCard {...common} onPrintXReport={vi.fn()} /><TillStrip {...common} orders={null} /></>, storeZone);
  expect(text('reports-session-card')).toContain(`since ${since} · Paul · 3 sales`);
  expect(text('till-since')).toBe(`since ${since} · Paul`);
});

const list = (rows: Closure[], today: string) => <ClosureList {...common} rows={rows} openSessions={0} blind={false} today={today} />;

// Row 3, and the closure list's own times.
test.each<[Zone, string[], string, string, string[]]>([
  [tokyo, ['2026-11-10T14:15Z', '2026-11-10T14:30Z', '2026-11-10T16:00Z'], '2026-11-11', 'Yesterday', ['23:15', '23:30']],
  [losAngeles, ['2026-11-10T14:15Z', '2026-11-10T14:30Z', '2026-11-10T16:00Z'], '2026-11-10', 'Today', ['06:15', '06:30']],
  [unknown, [local(10, 23, 15), local(10, 23, 30), local(11, 1)], '2026-11-11', 'Yesterday', ['23:15', '23:30']],
])('the strip and the closure list date the last closure in zone %s', async (storeZone, [opened, closed, now], today, day, times) => {
  setNow(now!);
  const last = closure(opened!, closed!, { business_day: '2026-11-10' });
  register({ lastClosure: last });
  await show(<><TillStrip {...common} orders={null} />{list([last], today)}</>, storeZone);
  expect(text('till-since')).toBe(`Closed ${times[1]} · Paul`);
  expect(text('till-last-closure')).toBe(`Last closure #4 · ${day} ${times[1]} · $1.00 short`);
  expect(text('closure-day-label-2026-11-10')).toBe(day);
  expect(text('closure-subline-c1')).toBe(`${times[0]} → ${times[1]} · Paul`);
});

// Row 4: New York's clocks go back on 1 November, a day of 25 hours.
test.each([
  ['2026-11-02T04:30Z', '2026-10-31T16:00Z', '2026-11-01', '2026-10-31'],
  ['2026-11-02T12:00Z', '2026-11-01T17:00Z', '2026-11-02', '2026-11-01'],
])('at %s in New York yesterday is the calendar day before', async (now, closed, today, yesterday) => {
  setNow(now);
  const last = closure(closed, closed, { business_day: yesterday });
  register({ lastClosure: last });
  await show(<><TillStrip {...common} orders={null} />{list([last], today)}</>, 'America/New_York');
  expect(text('till-last-closure')).toBe('Last closure #4 · Yesterday 12:00 · $1.00 short');
  expect(text(`closure-day-label-${yesterday}`)).toBe('Yesterday');
});

// Day heads: the stored business day, else the opening's store day. The second row opened on the 11th in UTC.
test.each<[Zone, string | undefined, string, string, string]>([
  [tokyo, '2026-11-10', '2026-11-10T15:30Z', '2026-11-10', 'Tue 10 Nov'],
  [losAngeles, '2026-11-10', '2026-11-11T07:30Z', '2026-11-10', 'Tue 10 Nov'],
  [tokyo, undefined, '2026-11-10T15:30Z', '2026-11-11', 'Yesterday'],
  [losAngeles, undefined, '2026-11-10T15:30Z', '2026-11-10', 'Tue 10 Nov'],
  [unknown, undefined, local(11, 0, 30), '2026-11-11', 'Yesterday'],
  [undefined, undefined, local(10, 23, 30), '2026-11-10', 'Tue 10 Nov'],
])('in zone %s a closure with business day %s opened at %s is listed under %s', async (storeZone, businessDay, opened, day, label) => {
  await show(list([closure(opened, opened, businessDay ? { business_day: businessDay } : {})], '2026-11-12'), storeZone);
  expect(text(`closure-day-label-${day}`)).toBe(label);
});

// Rows 6 and 11: opened, movement, correction, closed and printed.
const storeTimes = ['2026-11-10T16:30Z', '2026-11-10T16:50Z', '2026-11-10T17:00Z', '2026-11-10T17:45Z', '2026-11-10T18:00Z'];
const deviceTimes = [local(11, 1, 30), local(11, 1, 50), local(11, 2), local(11, 2, 45), local(11, 3)];
const early = { date: 'Nov 11, 2026', day: 'Wed 11 Nov', times: ['01:30', '01:50', '02:00', '02:45', '03:00'] };
test.each<[Zone, string[], typeof early]>([
  [tokyo, storeTimes, early],
  [losAngeles, storeTimes, { date: 'Nov 10, 2026', day: 'Tue 10 Nov', times: ['08:30', '08:50', '09:00', '09:45', '10:00'] }],
  [unknown, deviceTimes, early],
  [undefined, deviceTimes, early],
])('the closure panel, the Z report and the X report read in zone %s', async (storeZone, at, { date, day, times }) => {
  setNow(at[4]!);
  const closed = closure(at[0]!, at[3]!, { breakdowns: { register_name: 'Front till', opened_by: 'u1', opened_by_name: 'Paul',
    movements: [{ id: 'm1', type: 'paid_in', amountMinor: 1000, reason: 'Change', created_at_gmt: at[1]! }] } });
  await show(<>
    <ClosurePrint {...common} storeName="Store" closure={closed} />
    <ClosurePrint {...common} storeName="Store" kind="x" closure={session(at[0]!)} expected={{ cash: 10000 }} preview />
    <ClosurePanel {...common} storeName="Store" closure={closed} blind={false} onReprint={vi.fn()} onClose={vi.fn()}
      corrections={[{ id: 7, type: 'recount', created_at: at[2]!, actor: { id: 'u2', name: 'Sam' }, approver: null,
        reason: 'Found a note', figures: { counted: { cash: 10000 } } }]} />
    <PortalHost />
  </>, storeZone);
  for (const line of [`Opened: ${date}, ${times[0]} Paul`, `• ${date}, ${times[1]} — Paid in`, `Closed: ${date}, ${times[3]} Paul`, `Printed: ${date}, ${times[4]}`]) {
    expect(text('closure-print-document')).toContain(line);
  }
  expect(text('closure-preview-document')).toContain(`Opened: ${date}, ${times[0]} Paul`);
  expect(text('closure-preview-document')).toContain(`Printed: ${date}, ${times[4]}`);
  expect(text('closure-panel-description')).toBe(`Store · Front till · ${day} ${times[0]}–${times[3]} · Paul`);
  expect(text('closure-term-float')).toBe(`Float opened ${times[0]} by Paul`);
  expect(text('closure-correction-7')).toContain(`${date}, ${times[2]}`);
});

/** The cashier's sheet over two sales, $5.00 and $7.00, read by the query the sheet makes. */
function sheet(signedIn: string, first: string, second: string) {
  const sales = [{ at: first, totalMinor: 500 }, { at: second, totalMinor: 700 }].map(({ at, totalMinor }) => ({ id: at,
    createdAt: new Date(at).toISOString(), totalMinor, currency: 'USD', cashierRef: '2', syncStatus: 'applied' }));
  const orders = { find: ({ selector: { createdAt: { $gte, $lt } } }: { selector: { createdAt: { $gte: string; $lt: string } } }) => ({ $: {
    subscribe(next: (docs: { toMutableJSON(): unknown }[]) => void) {
      next(sales.filter(sale => $gte <= sale.createdAt && sale.createdAt < $lt).map(sale => ({ toMutableJSON: () => sale })));
      return { unsubscribe() {} };
    },
  } }) };
  return <><CashierSheet name="Paul" cashiers={[]} onSwitch={vi.fn()} onAddAnother={vi.fn()} onSignOut={vi.fn()} storeName="Shop"
    signedInAt={Date.parse(signedIn)} sales={{ orders: orders as never, cashierRef: '2', currency: 'USD' }} /><PortalHost /></>;
}

// Rows 7, 9 and 11.
test.each<[Zone, [string, string, string, string], string, string]>([
  [tokyo, ['2026-11-10T16:00Z', '2026-11-10T14:30Z', '2026-11-10T14:59Z', '2026-11-10T15:01Z'], '$7.00', '23:30'],
  [losAngeles, ['2026-11-10T16:00Z', '2026-11-10T14:30Z', '2026-11-10T14:59Z', '2026-11-10T15:01Z'], '$12.00', '06:30'],
  [unknown, [local(11, 1), local(10, 23, 30), local(10, 23, 59), local(11, 0, 1)], '$7.00', '23:30'],
  [undefined, [local(11, 1), local(10, 23, 30), local(10, 23, 59), local(11, 0, 1)], '$7.00', '23:30'],
])("the cashier's sheet counts today's sales and reads \"since\" in zone %s", async (storeZone, [now, signedIn, first, second], total, since) => {
  setNow(now);
  await show(sheet(signedIn, first, second), storeZone);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(text('user-sheet-sales-today')).toBe(`Your sales today${total}`);
  expect(text('user-sheet-description')).toBe(`Shop · since ${since} · 1 h 30 m`);
});

// Row 8. The two sales are on either side of the device's midnight. The zone that arrives is more than two hours from the
// device's, so its midnight is not between them: both sales are then on the store's today, wherever the tests run.
test("the open cashier's sheet follows the store's zone when it arrives", async () => {
  const signedIn = local(10, 23, 30);
  const deviceHours = -new Date(signedIn).getTimezoneOffset() / 60;
  const [arriving, hours] = Math.abs(deviceHours - 9) <= 2 ? [losAngeles, -8] as const : [tokyo, 9] as const;
  setNow(local(11, 1));
  loading = true;
  await show(sheet(signedIn, local(10, 23, 59), local(11, 0, 1)), arriving);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect(text('user-sheet-sales-today')).toBe('Your sales today$7.00');
  expect(text('user-sheet-description')).toBe('Shop · since 23:30 · 1 h 30 m');
  loading = false;
  act(() => finishLoading());
  await zoneRead();
  const since = new Date(Date.parse(signedIn) + hours * 3_600_000).toISOString().slice(11, 16);
  expect(since).not.toBe('23:30');
  expect(text('user-sheet-sales-today')).toBe('Your sales today$12.00');
  expect(text('user-sheet-description')).toBe(`Shop · since ${since} · 1 h 30 m`);
});

// The sale screen reads these verbs while it draws, so one bad stamp must not stop the till.
test.each([
  ['open', { opened_at_gmt: 'not a time' }, /^Pay in · Pay out · Close register$/],
  ['counting', { opened_at_gmt: '2026-11-10T14:30Z', counting_started_at_gmt: 'not a time' }, /^Counting since .+ · back to the count$/],
])('the drawer of an %s session keeps its verbs when its stamp is no time', (status, stamps, verbs) => {
  expect(drawerVerbs({ session: { status, ...stamps } }, undefined, tokyo).verbs).toMatch(verbs);
});

/** The real register and order store around a screen, with the store's zone read. `catalogue`: one for the register to list from. */
async function start(node: ReactNode, storeZone: Zone, catalogue?: object) {
  let till!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { till = useRegister(); outbox = useOutbox(); return null; }
  const tree = <OutboxProvider storage={getRxStorageMemory()} transportFor={() => ({ send: async () => ({ kind: 'results', results: [] }) })}>
    <RegisterProvider><Probe />{node}<PortalHost /></RegisterProvider>
  </OutboxProvider>;
  await show(catalogue ? <CatalogueContext.Provider value={{ catalogue: catalogue as never, products: [], productsLoaded: true, status: 'ready' }}>{tree}</CatalogueContext.Provider> : tree, storeZone);
  await waitFor(() => expect(till.boundRegisterId).not.toBeNull());
  if (!outbox.enabled || !outbox.orders) throw new Error('Order store not ready');
  return { get register() { return till; }, closures: outbox.orders.database.collections.closures! };
}

// Rows 9, 10 and 11.
test.each<[Zone, string, string, string, string, string]>([
  [tokyo, '2026-11-10T15:30Z', '2026-11-11', '00:30', '2026-11-10T15:50Z', '00:50'],
  [losAngeles, '2026-11-10T15:30Z', '2026-11-10', '07:30', '2026-11-10T15:50Z', '07:50'],
  [unknown, local(11, 0, 30), '2026-11-11', '00:30', local(11, 0, 50), '00:50'],
  [undefined, local(11, 0, 30), '2026-11-11', '00:30', local(11, 0, 50), '00:50'],
])('a register opened in zone %s stores the business day, and the drawer line its times', async (storeZone, now, businessDay, time, later, countingTime) => {
  setNow(now);
  const till = await start(<SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency="USD" products={products}
    storeName="Shop" cashierName="Paul" cashierRef="2" status="ready" onSignOut={vi.fn()} onSwitchCashier={async () => null} cashiers={[]} />, storeZone);
  act(() => till.register.setSetting(true));
  await act(async () => { await till.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(till.register.session?.status).toBe('open'));
  expect(till.register.session!.business_day).toBe(businessDay);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  expect((await screen.findByTestId('user-sheet-drawer-opener')).textContent).toBe(`opened ${time} by`);
  setNow(later);
  await act(async () => { await till.register.actions.startCounting(); });
  await waitFor(() => expect(text('user-sheet-drawer-verbs-text')).toBe(`Counting since ${countingTime} · back to the count`));
}, 20_000);

const deviceClock = (iso: string) => {
  const at = new Date(iso);
  return [at.getHours(), at.getMinutes()].map(part => String(part).padStart(2, '0')).join(':');
};
test("the count says since when the register is open on the store's clock", async () => {
  const opened = '2026-11-10T15:30Z';
  const [storeZone, since] = deviceClock(opened) === '00:30' ? [losAngeles, '07:30'] as const : [tokyo, '00:30'] as const;
  expect(deviceClock(opened)).not.toBe(since);
  setNow(opened);
  const till = await start(<SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency="USD" products={products}
    storeName="Shop" cashierName="Paul" cashierRef="2" status="ready" onSignOut={vi.fn()} onSwitchCashier={async () => null} cashiers={[]} />, storeZone);
  act(() => till.register.setSetting(true));
  await act(async () => { await till.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(till.register.session?.status).toBe('open'));
  await act(async () => { await till.register.actions.startCounting(); });
  expect((await screen.findByTestId('count-description')).textContent).toBe(`Shop · open since ${since} · Paul`);
}, 20_000);

test.each<[Zone, string, string, string]>([
  [tokyo, '17:00', '2026-11-10T07:30Z', '2026-11-10T08:00Z'],
  [tokyo, '17:00', '2026-11-10T08:30Z', '2026-11-11T08:00Z'],
  [tokyo, '17:00', '2026-11-10T08:00:30Z', '2026-11-10T08:00Z'],
  [losAngeles, '08:05', '2026-11-10T15:30Z', '2026-11-10T16:05Z'],
  ['Asia/Kolkata', '21:15', '2026-11-10T15:30Z', '2026-11-10T15:45Z'],
  // The clocks go back that night.
  ['Europe/Berlin', '17:00', '2026-10-24T22:30Z', '2026-10-25T16:00Z'],
  // The clocks went forward since the store last showed that time.
  ['America/New_York', '01:00', '2026-03-08T15:00Z', '2026-03-09T05:00Z'],
  [unknown, '17:00', local(10, 9), local(10, 17)],
  [undefined, '17:00', local(10, 9), local(10, 17)],
])('in zone %s the store clock next shows %s after %s at %s, told on the device clock', (storeZone, time, now, at) => {
  expect(deviceTime(time, storeZone, new Date(now))).toBe(deviceClock(at));
});

test.each<[Zone, string, string, string, string]>([
  [tokyo, '17:00', '2026-11-10T07:30Z', '2026-11-10T07:50Z', '2026-11-10T08:05Z'],
  [losAngeles, '16:00', '2026-11-10T15:30Z', '2026-11-10T16:30Z', '2026-11-11T00:05Z'],
])('in zone %s a register that closes at %s, opened at %s, is not overdue at %s and is at %s', async (storeZone, expectedCloseTime, opened, before, after) => {
  setNow(opened);
  const listRegisters = vi.fn(async (): Promise<RegisterInfo[]> => [{ id: 'front', name: 'Front Counter', expectedCloseTime }]);
  const connector = { ...createWooCommerceConnector(), listRegisters, storeClock: async () => undefined };
  const till = await start(<SaleScreen storeSettings={noTaxSettings} connector={connector} currency="USD" products={products}
    storeName="Shop" cashierName="Paul" cashierRef="2" status="ready" onSignOut={vi.fn()} onSwitchCashier={async () => null} cashiers={[]} />,
  storeZone, { connector, capabilities: { orderCreate: 1, register: 1 } });
  act(() => till.register.setSetting(true));
  await waitFor(() => expect([till.register.registerList, till.register.boundRegisterId]).toEqual(['ready', 'front']));
  await act(async () => { await till.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(till.register.session?.status).toBe('open'));
  for (const [now, overdue] of [[before, false], [after, true]] as const) {
    setNow(now);
    // A new list draws the provider again, at the new time.
    const { registers } = till.register;
    await act(async () => { till.register.refreshRegisters(); });
    await waitFor(() => expect(till.register.registers).not.toBe(registers));
    expect(till.register.overdue).toBe(overdue);
    expect(screen.queryByTestId('register-column-overdue') !== null).toBe(overdue);
  }
  expect(listRegisters).toHaveBeenCalledTimes(3);
}, 20_000);

// The store's own receipt template: its printed stamp, beside the tax display the same context carries.
test.each<[Zone, string, string]>([
  [tokyo, '2026-11-11T20:30:00Z', 'Nov 12, 2026, 5:30 AM'],
  [losAngeles, '2026-11-11T20:30:00Z', 'Nov 11, 2026, 12:30 PM'],
  [unknown, local(11, 20, 30), 'Nov 11, 2026, 8:30 PM'],
  [undefined, local(11, 20, 30), 'Nov 11, 2026, 8:30 PM'],
])("the store's receipt template prints its stamp in zone %s", async (storeZone, now, printed) => {
  setNow(now);
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const connector = { ...createWooCommerceConnector(), receiptTemplates: async () => [{ id: 'stamp', kind: 'receipt' as const,
    title: 'Stamp', engine: 'html' as const, dataModel: 'wcpos' as const, body: '<p>{{order.printed.datetime}} TAX:{{tax.display}}</p>' }] };
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  await show(<OutboxProvider storage={getRxStorageMemory()} transportFor={() => ({ send: async () => ({ kind: 'retry', reason: 'network' }) })}>
    <OrderStoreReady />
    <SaleScreen storeSettings={{ ...noTaxSettings, taxBasedOn: 'base' }} storeTax={{ taxDisplayCart: 'incl', calcTaxes: true }}
      connector={connector} currency="USD" products={products} storeName="Shop" cashierName="Paul" cashierRef="2" status="ready" onSignOut={vi.fn()} />
    <PortalHost />
  </OutboxProvider>, storeZone);
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  const frame = await screen.findByTestId('store-receipt-frame');
  expect(frame.getAttribute('srcdoc')).toContain(`<p>${printed} TAX:incl</p>`);
}, 20_000);

const reports = () => {
  const connector = Object.assign(createWooCommerceConnector(), { listRefunds: undefined, listOrders: async () => ({ orders: [] as PosOrder[], hasMore: false, total: 0 }) });
  return <CatalogueContext.Provider value={{ catalogue: { connector } as never, products: [], productsLoaded: true, status: 'ready' }}>
    <ReportsScreen storeName="Store" currency="USD" onBack={vi.fn()} />
  </CatalogueContext.Provider>;
};

// Rows 5 and 11. Los Angeles is on the 11th at this instant too, so only the row's own day differs.
test.each<[Zone, string, string, boolean]>([
  [tokyo, '2026-11-11T10:00Z', '2026-11-10T15:30Z', true],
  [losAngeles, '2026-11-11T10:00Z', '2026-11-10T15:30Z', false],
  [unknown, local(11, 10), local(11, 0, 30), true],
  [undefined, local(11, 10), local(10, 23, 30), false],
])('in zone %s at %s a closure opened at %s without a business day is one of today\'s: %s', async (storeZone, now, opened, listed) => {
  setNow(now);
  const { closures } = await start(reports(), storeZone);
  fireEvent.click(screen.getByTestId('till-closures'));
  const stamped = closure(opened, opened, { id: 'stamped', business_day: '2026-11-11' });
  await act(async () => { await closures.bulkInsert([closure(opened, opened), stamped]); });
  await screen.findByTestId('closure-row-stamped');
  expect(screen.queryByTestId('closure-row-c1') !== null).toBe(listed);
}, 20_000);

test.each([[tokyo, 'Wed 11 Nov', 11], [losAngeles, 'Tue 10 Nov', 10]] as const)(
  "the Closures room's Today, its list and its calendar are the day in %s", async (storeZone, label, day) => {
    setNow('2026-11-10T16:40Z');
    const { closures } = await start(reports(), storeZone);
    fireEvent.click(screen.getByTestId('till-closures'));
    await act(async () => { await closures.insert(closure('2026-11-10T16:00Z', '2026-11-10T16:20Z', { business_day: `2026-11-${day}` })); });
    expect(text('reports-period-label')).toBe(`Today · ${label}`);
    expect((await screen.findByTestId(`closure-day-label-2026-11-${day}`)).textContent).toBe('Today');
    fireEvent.click(screen.getByTestId('reports-period'));
    expect(screen.getByTestId(`reports-period-calendar-day-2026-11-${day}`).getAttribute('aria-disabled')).not.toBe('true');
    expect(screen.getByTestId(`reports-period-calendar-day-2026-11-${day + 1}`).getAttribute('aria-disabled')).toBe('true');
  }, 20_000);

// Row 12: a calendar day has no zone, so the printed date must not move with one.
test.each([['Pacific/Kiritimati', 'Nov 11, 2026'], ['Pacific/Pago_Pago', 'Nov 10, 2026']])(
  'the summary printed in %s names the day asked for', async (storeZone, date) => {
    setNow('2026-11-10T16:40Z');
    await start(reports(), storeZone);
    fireEvent.click(screen.getByTestId('reports-print-summary'));
    expect(within(await screen.findByTestId('sales-summary-print')).getByText(date)).not.toBeNull();
  }, 20_000);
