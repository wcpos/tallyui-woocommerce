import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { TallyConnector } from '@tallyui/core';
import { presetRange, type PosOrder, type StoreSettingsState } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { ReportsPeriod } from '../components/reports-period';
import { ReportsScreen } from '../components/reports-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { RegisterProvider } from '../lib/register/register-context';
import { categoryFigures } from '../lib/reports/category-figures';
import { productFigures } from '../lib/reports/product-figures';
import { periodNow, salesPeriod } from '../lib/reports/report-scope';
import { rangeBounds, salesRoom } from '../lib/reports/sales-room';
import { ordersTable } from '../lib/reports/sales-tables';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { StoreSettingsProvider } from '../lib/sale/store-settings-context';
import { sessionsOff } from './cart-head-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import { memoryStorage } from './memory-storage';

const now = new Date('2026-11-10T16:40Z');
const tokyo = 'Asia/Tokyo';
const day = (from: string) => ({ from, to: from });
const today = { now, currency: 'USD', zone: tokyo, range: day('2026-11-11'), comparison: day('2026-11-10') };
const santiago = {
  now: new Date('2026-09-07T12:00Z'), currency: 'USD', zone: 'America/Santiago',
  range: day('2026-09-06'), comparison: day('2026-09-05'),
};
function sale(id: string, createdAt: string, totalMinor: number): PosOrder {
  return {
    id, createdAt, updatedAt: createdAt, currency: 'USD', pricesIncludeTax: false, customer: null,
    subtotalMinor: totalMinor, totalMinor, discountMinor: 0, taxMinor: 0, syncStatus: 'applied', commandId: id,
    lines: [{ id, productId: id, name: id, sku: id, quantity: 1, unitPriceMinor: totalMinor, discountMinor: 0, netMinor: totalMinor, taxLines: [] }],
    payments: [{ id, method: 'cash', amountMinor: totalMinor }], taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
  };
}
const late = sale('late', '2026-11-10T14:30:00.000Z', 500);
const early = sale('early', '2026-11-10T16:30:00.000Z', 700);
const prior = sale('prior', '2026-11-09T15:30:00.000Z', 300);
const evening = sale('evening', '2026-09-06T03:30:00.000Z', 900);
const invalid = sale('invalid', '2026-11-11T00:99:00.000Z', 100);
const zero = { count: 0, totalMinor: 0 };
const seven = { count: 1, totalMinor: 700 };

test('Tokyo 23:30 belongs to yesterday but is later than 01:40', () => {
  const room = salesRoom([late], today);
  expect(room).toMatchObject({ today: zero, yesterday: { count: 1, totalMinor: 500 }, yesterdaySoFar: zero, delta: zero });
  expect(room.hours.filter(bar => bar.yesterday.count)).toMatchObject([{ minute: 1410, yesterday: { totalMinor: 500 } }]);
});

test('Tokyo 00:30 counts in the comparison so far', () => {
  expect(salesRoom([late, early, prior], today)).toMatchObject({
    today: seven, yesterday: { count: 2, totalMinor: 800 }, yesterdaySoFar: { count: 1, totalMinor: 300 },
    delta: { count: 0, totalMinor: 400 },
  });
});

test('the comparison stops strictly before the same store time, down to milliseconds, only when live', () => {
  const orders = [sale('before', '2026-11-09T16:40:01.499Z', 100), sale('same', '2026-11-09T16:40:01.500Z', 200),
    sale('previous second', '2026-11-09T16:40:00.900Z', 300)];
  expect(salesRoom(orders, { ...today, now: new Date('2026-11-10T16:40:01.500Z') }).yesterdaySoFar)
    .toMatchObject({ count: 2, totalMinor: 400 });
  expect(salesRoom(orders, { ...today, now: new Date('2026-11-11T16:40Z') }).yesterdaySoFar)
    .toMatchObject({ count: 3, totalMinor: 600 });
});

const newYork = { ...today, zone: 'America/New_York', now: new Date('2026-11-01T20:00Z'),
  range: day('2026-11-01'), comparison: day('2026-10-31') };
const repeated = sale('repeated', '2026-11-01T06:30Z', 700);
test.each([[today, early], [newYork, repeated]] as const)('a lone sale at 01:30 in $0.zone', (options, order) => {
  const room = salesRoom([order], options);
  expect(room).toMatchObject({ today: seven, yesterday: zero, yesterdaySoFar: zero, delta: seven });
  expect(room.hours.filter(bar => bar.today.count)).toMatchObject([{ minute: 90, hour: 1, today: seven }]);
});

test('New York keeps both 01:30s and the end of the 25-hour day', () => {
  const room = salesRoom([sale('first', '2026-11-01T05:30Z', 100), repeated, sale('last', '2026-11-02T04:59Z', 200)], newYork);
  expect(room.today).toMatchObject({ count: 3, totalMinor: 1000 });
});

test('the evening before Santiago skips midnight counts in the 5 September bucket and total', () => {
  const room = salesRoom([evening], { ...santiago, range: { from: '2026-09-05', to: '2026-09-06' },
    comparison: { from: '2026-09-03', to: '2026-09-04' } });
  expect(room.today).toMatchObject({ count: 1, totalMinor: 900 });
  expect(room.hours).toMatchObject([{ day: '2026-09-05', today: { count: 1, totalMinor: 900 } }, { day: '2026-09-06', today: zero }]);
  expect(room.hours.reduce((sum, bar) => sum + bar.today.totalMinor, 0)).toBe(room.today.totalMinor);
});

test('Santiago 23:30 is outside 6 September even though the query starts early', () => {
  const room = salesRoom([evening], santiago);
  expect(room.today).toMatchObject(zero);
  expect(room.hours.filter(bar => bar.today.count)).toEqual([]);
});

test('an invalid date contributes nothing to either period', () => {
  expect(salesRoom([invalid], today)).toEqual(salesRoom([], today));
});

test('all three tables include only the Tokyo sale at 01:30', () => {
  const orders = [late, early, invalid];
  const table = ordersTable(orders, { ...today, money: String });
  expect(table.rows.map(row => [row.key, row.cells[1], row.cells[4]])).toEqual([['early', '01:30', '700']]);
  expect(productFigures(orders, today)).toMatchObject([{ key: 'early', quantity: 1, amountMinor: 700 }]);
  expect(categoryFigures(orders, [], today).parts).toMatchObject([{ quantity: 1, amountMinor: 700 }]);
});

test.each([[santiago, evening], [today, invalid]] as const)('all three tables exclude $1.id', (options, order) => {
  expect(ordersTable([order], { ...options, money: String }).rows).toEqual([]);
  expect(productFigures([order], options)).toEqual([]);
  expect(categoryFigures([order], [], options).parts).toEqual([]);
});

const since = '2026-11-09T15:00:00.000Z';
const bounds = { startIso: '2026-11-10T15:00:00.000Z', endIso: '2026-11-11T15:00:00.000Z' };

test('the Tokyo preset, comparison, query and clock use the same calendar', () => {
  const period = salesPeriod('today', 'yesterday', now, 'en-US', tokyo);
  expect(period).toMatchObject({ range: today.range, comparison: today.comparison, bounds, since });
  expect(periodNow(period.range, period.multiDay, now, tokyo)).toEqual({ live: true, nowKey: 100 });
  expect(salesPeriod('today', 'lastweek', now, 'en-US', tokyo).comparisonName).toBe('last Wednesday');
  const custom = { from: '2026-11-10', to: '2026-11-11' };
  expect(salesPeriod(custom, 'yesterday', now, 'en-US', tokyo)).toMatchObject({ range: custom, weekday: 'Tuesday' });
  expect(periodNow(custom, true, now, tokyo)).toEqual({ live: true, nowKey: 1 });
});

test('a live comparison includes earlier days in full', () => {
  const room = salesRoom([sale('first day', '2026-11-08T14:30Z', 500), sale('last day', '2026-11-09T14:30Z', 300)],
    { ...today, range: { from: '2026-11-10', to: '2026-11-11' }, comparison: { from: '2026-11-08', to: '2026-11-09' } });
  expect(room.yesterdaySoFar).toMatchObject({ count: 1, totalMinor: 500 });
});

test.each([undefined, 'Not/AZone'])('zone %s uses device days and times', zone => {
  const period = salesPeriod('today', 'yesterday', now, 'en-US');
  const options = { ...period, now, currency: 'USD', money: String };
  const orders = [late, early, prior, invalid];
  expect(salesPeriod('today', 'yesterday', now, 'en-US', zone)).toEqual(period);
  expect(rangeBounds(period.range, zone)).toEqual(period.bounds);
  expect(periodNow(period.range, false, now, zone)).toEqual(periodNow(period.range, false, now));
  expect(salesRoom(orders, { ...options, zone })).toEqual(salesRoom(orders, options));
  expect(ordersTable(orders, { ...options, zone })).toEqual(ordersTable(orders, options));
});

vi.mock('uniwind', () => ({ Uniwind: { setTheme: vi.fn() }, useCSSVariable: (names: string[]) => names.map(() => '#000000') }));
let finishLoading: (() => void) | undefined;
vi.mock('../lib/sale/use-till-store-settings', () => ({
  useTillStoreSettings() {
    const [store, setStore] = useState<StoreSettingsState>({ state: 'loading' });
    finishLoading = () => setStore({ state: 'ready', settings: { ...noTaxSettings, timezone: tokyo }, refresh: vi.fn() });
    return store;
  },
}));

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('Today and Done both recognise the Tokyo day', () => {
  const onPreset = vi.fn(), onCustom = vi.fn();
  const picker = (preset: 'yesterday' | 'today') => <><ReportsPeriod preset={preset} zone={tokyo} now={now}
    range={preset === 'today' ? today.range : today.comparison} onPreset={onPreset} onCustom={onCustom} /><PortalHost /></>;
  const view = render(picker('yesterday'));
  fireEvent.click(screen.getByTestId('reports-period'));
  fireEvent.click(screen.getByTestId('reports-period-today'));
  expect(onPreset).toHaveBeenCalledExactlyOnceWith('today');
  view.rerender(picker('today'));
  fireEvent.click(screen.getByTestId('reports-period'));
  expect(screen.getByTestId('reports-period-calendar-day-2026-11-11').getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.getByTestId('reports-period-calendar-day-2026-11-12').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  expect(onPreset).toHaveBeenCalledTimes(1);
  expect(onCustom).not.toHaveBeenCalled();
});

// 23:30 on the device, when the arriving zone is already on the next day. Tokyo is, except on a device within half an hour
// of it or east of it, where Kiritimati stands in. No zone is a day ahead of a device on Kiritimati's (or Chatham's) own time.
function openAsZoneArrives() {
  const at = new Date(2026, 10, 11, 23, 30);
  const zone = -at.getTimezoneOffset() / 60 < 8.5 ? tokyo : 'Pacific/Kiritimati';
  const onPreset = vi.fn(), onCustom = vi.fn();
  const picker = (storeZone?: string) => <><ReportsPeriod preset="today" zone={storeZone} now={at}
    range={presetRange('today', at, storeZone ?? 'device')} onPreset={onPreset} onCustom={onCustom} /><PortalHost /></>;
  const view = render(picker());
  fireEvent.click(screen.getByTestId('reports-period'));
  const chosen = (date: string) => screen.getByTestId(`reports-period-calendar-day-${date}`).getAttribute('aria-selected');
  expect(chosen('2026-11-11')).toBe('true');
  view.rerender(picker(zone));
  return { onPreset, onCustom, chosen };
}

test('Done on a calendar nobody touched changes nothing when the zone arrived while it was open', () => {
  const { onPreset, onCustom, chosen } = openAsZoneArrives();
  expect.soft([chosen('2026-11-11'), chosen('2026-11-12')]).toEqual(['false', 'true']);
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  expect(onPreset).not.toHaveBeenCalled();
  expect(onCustom).not.toHaveBeenCalled();
  expect(screen.queryByTestId('reports-period-menu')).toBeNull();
});

test("a day pressed after the zone arrived is read against the store's presets", () => {
  const { onPreset, onCustom } = openAsZoneArrives();
  fireEvent.click(screen.getByTestId('reports-period-calendar-day-2026-11-11'));
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  expect(onPreset).toHaveBeenCalledExactlyOnceWith('yesterday');
  expect(onCustom).not.toHaveBeenCalled();
  expect(screen.queryByTestId('reports-period-menu')).toBeNull();
});

async function openReports() {
  finishLoading = undefined;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  sessionsOff();
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const listOrders = vi.fn<NonNullable<TallyConnector['listOrders']>>(async () => ({ orders: [], hasMore: false, total: 0 }));
  const connector = Object.assign(createWooCommerceConnector(), { listOrders, listRefunds: undefined });
  let local: { insert(order: PosOrder): Promise<unknown> } | undefined;
  function Probe() {
    const outbox = useOutbox();
    if (outbox.enabled) local = outbox.orders ?? undefined;
    return null;
  }
  render(<SessionProvider><StoreSettingsProvider>
    <OutboxProvider storage={getRxStorageMemory()} transportFor={() => ({ send: async () => ({ kind: 'results', results: [] }) })}>
      <RegisterProvider>
        <Probe />
        <CatalogueContext.Provider value={{ catalogue: { connector } as never, products: [], productsLoaded: true, status: 'ready' }}>
          <ReportsScreen storeName="Store" currency="USD" onBack={vi.fn()} />
        </CatalogueContext.Provider>
        <PortalHost />
      </RegisterProvider>
    </OutboxProvider>
  </StoreSettingsProvider></SessionProvider>);
  await waitFor(() => {
    expect(local).toBeDefined();
    expect(finishLoading).toBeDefined();
    expect(listOrders).toHaveBeenCalled();
  });
  await act(async () => { await local!.insert(late); await local!.insert(early); });
  await waitFor(() => expect(screen.getByTestId('hero-total').textContent).not.toBe('$0.00'));
  return listOrders;
}

test('the open screen changes its figures, tables and store read when the Tokyo settings arrive', async () => {
  const listOrders = await openReports();
  act(() => finishLoading!());
  await waitFor(() => expect(screen.getByTestId('hero-total').textContent).toBe('$7.00'));
  expect(screen.getByTestId('reports-period-label').textContent).toBe('Today · Wed 11 Nov');
  await waitFor(() => expect(listOrders.mock.calls.at(-1)?.[1]).toMatchObject({
    dateRange: { after: since, before: bounds.endIso },
  }));
  expect(screen.getByTestId('sales-hour-02-future')).not.toBeNull();
  expect(screen.getByTestId('card-products-row-0').textContent).toContain('early');
  expect(screen.queryByTestId('card-products-row-1')).toBeNull();
  expect(screen.getByTestId('card-categories-unknown').textContent).toBe('1 of 1 lines have no local product');
  fireEvent.click(screen.getByTestId('reports-period'));
  expect(screen.getByTestId('reports-period-calendar-day-2026-11-11').getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  expect(screen.getByTestId('reports-period-label').textContent).toBe('Today · Wed 11 Nov');
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  const table = within(await screen.findByTestId('sales-table'));
  expect(table.getAllByTestId(/^sales-table-row-/)).toHaveLength(1);
  expect(table.getByTestId('sales-table-row-early').textContent).toContain('01:30');
}, 20_000);

test('a hand-picked range keeps both dates when Tokyo settings arrive', async () => {
  const listOrders = await openReports();
  fireEvent.click(screen.getByTestId('reports-period'));
  for (const date of ['03', '05']) fireEvent.click(screen.getByTestId(`reports-period-calendar-day-2026-11-${date}`));
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  act(() => finishLoading!());
  await waitFor(() => expect(listOrders.mock.calls.at(-1)?.[1]).toMatchObject({
    dateRange: { after: '2026-10-26T15:00:00.000Z', before: '2026-11-05T15:00:00.000Z' },
  }));
  expect(screen.getByTestId('reports-period-label').textContent).toBe('3–5 Nov');
}, 20_000);

test('both prints stamp the Tokyo date and time', async () => {
  await openReports();
  act(() => finishLoading!());
  await waitFor(() => expect(screen.getByTestId('hero-total').textContent).toBe('$7.00'));
  const stamp = /^Printed: (Nov 11|11 Nov).*01:40/;
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  fireEvent.click(within(await screen.findByTestId('sales-table')).getByTestId('detail-panel-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(within(screen.getByTestId('sales-table-print')).getByText(stamp)).not.toBeNull();
  fireEvent.click(screen.getByTestId('sales-table-close'));
  await waitFor(() => expect(screen.queryByTestId('sales-table')).toBeNull());
  fireEvent.click(screen.getByTestId('reports-print-summary'));
  expect(within(await screen.findByTestId('sales-summary-print')).getByText(stamp)).not.toBeNull();
}, 20_000);

/** The screen on 11 November in Tokyo, and its clock: `tick` sets the time and lets the screen's minute pass. */
async function openOvernight() {
  const minutes: (() => void)[] = [];
  const realSetInterval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 60_000) return realSetInterval(run, ms, ...rest);
    minutes.push(run);
    return 0;
  }) as unknown as typeof setInterval);
  const listOrders = await openReports();
  act(() => finishLoading!());
  await waitFor(() => expect(screen.getByTestId('hero-total').textContent).toBe('$7.00'));
  await waitFor(() => expect(listOrders.mock.calls.at(-1)?.[1]).toMatchObject({ dateRange: { after: since, before: bounds.endIso } }));
  expect(periodText()).toBe('Today · Wed 11 Nov');
  expect(minutes.length).toBeGreaterThan(0);
  const tick = (at: string) => act(async () => { vi.setSystemTime(new Date(at)); for (const run of minutes) run(); });
  return { listOrders, tick };
}
const periodText = () => screen.getByTestId('reports-period-label').textContent;
const beforeMidnight = '2026-11-11T14:59Z';
const afterMidnight = '2026-11-11T15:01Z';

test("Today moves on at the store's midnight: figures, store read and picker", async () => {
  const { listOrders, tick } = await openOvernight();
  await tick(afterMidnight);
  expect(periodText()).toBe('Today · Thu 12 Nov');
  await waitFor(() => expect(screen.getByTestId('hero-total').textContent).toBe('$0.00'));
  await waitFor(() => expect(listOrders.mock.calls.at(-1)?.[1]).toMatchObject({
    dateRange: { after: '2026-11-10T15:00:00.000Z', before: '2026-11-12T15:00:00.000Z' },
  }));
  fireEvent.click(screen.getByTestId('reports-period'));
  expect(screen.getByTestId('reports-period-calendar-day-2026-11-12').getAttribute('aria-disabled')).not.toBe('true');
}, 20_000);

test('a minute of the same day keeps Today and does not read the store again', async () => {
  const { listOrders, tick } = await openOvernight();
  const reads = listOrders.mock.calls.length;
  await tick(beforeMidnight);
  expect(periodText()).toBe('Today · Wed 11 Nov');
  expect(screen.getByTestId('hero-total').textContent).toBe('$7.00');
  expect(listOrders).toHaveBeenCalledTimes(reads);
}, 20_000);

test('an open print sheet keeps its day over midnight; closing it moves Today on', async () => {
  const { tick } = await openOvernight();
  fireEvent.click(screen.getByTestId('reports-print-summary'));
  await screen.findByTestId('print-sheet-close');
  await tick(afterMidnight);
  expect(periodText()).toBe('Today · Wed 11 Nov');
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  expect(periodText()).toBe('Today · Thu 12 Nov');
}, 20_000);

test('an open table keeps its rows over midnight; closing it moves Today on', async () => {
  const { tick } = await openOvernight();
  fireEvent.click(screen.getByTestId('sales-room-orders-open'));
  await screen.findByTestId('sales-table-row-early');
  await tick(afterMidnight);
  expect(screen.getByTestId('sales-table-row-early')).not.toBeNull();
  expect(periodText()).toBe('Today · Wed 11 Nov');
  fireEvent.click(screen.getByTestId('sales-table-close'));
  expect(periodText()).toBe('Today · Thu 12 Nov');
}, 20_000);

test('a hand-picked range stays as picked over midnight', async () => {
  const { tick } = await openOvernight();
  fireEvent.click(screen.getByTestId('reports-period'));
  for (const date of ['03', '05']) fireEvent.click(screen.getByTestId(`reports-period-calendar-day-2026-11-${date}`));
  fireEvent.click(screen.getByTestId('reports-period-apply'));
  expect(periodText()).toBe('3–5 Nov');
  await tick(afterMidnight);
  expect(periodText()).toBe('3–5 Nov');
}, 20_000);

test("the Closures room's Today moves on at the store's midnight, and its picker", async () => {
  const { tick } = await openOvernight();
  fireEvent.click(screen.getByTestId('till-closures'));
  await screen.findByTestId('closures-scope-row');
  expect(periodText()).toBe('Today · Wed 11 Nov');
  await tick(afterMidnight);
  expect(periodText()).toBe('Today · Thu 12 Nov');
  fireEvent.click(screen.getByTestId('reports-period'));
  const disabled = (date: string) => screen.getByTestId(`reports-period-calendar-day-2026-11-${date}`).getAttribute('aria-disabled');
  expect(disabled('12')).not.toBe('true');
  expect(disabled('13')).toBe('true');
}, 20_000);
