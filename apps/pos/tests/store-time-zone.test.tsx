import { useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import type { StoreOrder } from '@tallyui/core';
import type { PosOrder, StoreSettingsState } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CouponsScreen } from '../components/coupons-screen';
import { CustomersScreen } from '../components/customers-screen';
import { OrdersScreen } from '../components/orders-screen';
import { ReceiptCopyLine } from '../components/receipt-identity';
import { areaColumnsKey } from '../lib/area-columns';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { dateTimeLabel, dayHeading, dayKey, dayLabel, orderRowCells, orderTableItems } from '../lib/orders/order-days';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { StoreSettingsProvider, useStoreZone } from '../lib/sale/store-settings-context';
import { noTaxSettings } from './fixtures/store-settings';
import { memoryStorage } from './memory-storage';

const tokyo = 'Asia/Tokyo';
const now = new Date('2026-11-10T16:40Z');
const placedAt = '2026-11-10T16:30Z';
const earlier = '2026-11-10T14:30Z';
const order: StoreOrder = {
  id: '901', reference: '901', status: 'completed', placedAt, currency: 'USD', pricesIncludeTax: false, customer: null,
  lines: [], fees: [], shipping: [], coupons: [], taxLines: [], refunds: [], payments: [],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 0,
};
const sale: PosOrder = {
  id: 'local-1', createdAt: earlier, updatedAt: earlier, currency: 'USD', pricesIncludeTax: false, lines: [],
  subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 0, customer: null, payments: [],
  syncStatus: 'applied', cashierRef: '2', commandId: 'command', taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
};

test.each([
  [tokyo, placedAt, now.toISOString(), '2026-11-11', 'Today', '01:30', 'Today'],
  [tokyo, earlier, now.toISOString(), '2026-11-10', 'Yesterday', '23:30', 'Yesterday'],
  ['America/New_York', '2026-11-08T04:30Z', '2026-11-10T12:00Z', '2026-11-07', 'Sat 7 Nov', '23:30', 'Saturday, 7 Nov 2026'],
  ['America/New_York', '2026-11-01T06:30Z', '2026-11-02T12:00Z', '2026-11-01', 'Yesterday', '01:30', 'Yesterday'],
  // At 23:30 on the 25-hour day, 24 hours ago was still today.
  ['America/New_York', '2026-11-01T03:30Z', '2026-11-02T04:30Z', '2026-10-31', 'Yesterday', '23:30', 'Yesterday'],
  ['Asia/Kolkata', '2026-11-10T18:30Z', '2026-11-10T19:00Z', '2026-11-11', 'Today', '00:00', 'Today'],
  ['+05:45', '2026-11-10T18:15Z', '2026-11-10T19:00Z', '2026-11-11', 'Today', '00:00', 'Today'],
])('%s at %s', (zone, iso, current, key, day, time, heading) => {
  const at = new Date(current);
  expect(dayKey(new Date(iso), zone)).toBe(key);
  expect(dateTimeLabel(iso, at, zone)).toBe(`${day} · ${time}`);
  expect(dayLabel(iso, at, zone)).toBe(day);
  expect(dayHeading(key, at, zone)).toBe(heading);
});

test.each([undefined, 'Not/AZone'])('device dates for zone %s', zone => {
  const key = dayKey(new Date(earlier));
  expect(dateTimeLabel(earlier, now, zone)).toBe(dateTimeLabel(earlier, now));
  expect(dayLabel(earlier, now, zone)).toBe(dayLabel(earlier, now));
  expect(dayHeading(key, now, zone)).toBe(dayHeading(key, now));
});

test('unreadable dates are blank', () => {
  expect(dateTimeLabel('bad', now, tokyo)).toBe('');
  expect(dayLabel('bad', now, tokyo)).toBe('');
  expect(dayHeading('bad', now, tokyo)).toBe('');
});

test('orders straddling Tokyo midnight have separate headings, newest first', () => {
  expect(orderTableItems([sale], [order], now, tokyo).filter(item => item.type === 'day')).toMatchObject([
    { day: '2026-11-11', label: 'Today' }, { day: '2026-11-10', label: 'Yesterday' },
  ]);
});

test('store and till cells read Tokyo time, including the store paid date', () => {
  expect(orderRowCells({ kind: 'store', order: { ...order, placedAt: earlier, paidAt: placedAt } }, now, undefined, tokyo))
    .toMatchObject({ day: 'Yesterday', date: 'Yesterday · 23:30', datePaid: 'Today · 01:30' });
  expect(orderRowCells({ kind: 'local', order: sale }, now, undefined, tokyo))
    .toMatchObject({ day: 'Yesterday', date: 'Yesterday · 23:30', datePaid: '' });
});

const ready: StoreSettingsState = { state: 'ready', settings: { ...noTaxSettings, timezone: tokyo }, refresh: vi.fn() };
let initial: StoreSettingsState;
let finishLoading: (() => void) | undefined;
vi.mock('../lib/sale/use-till-store-settings', () => ({
  useTillStoreSettings() {
    const [store, setStore] = useState(initial);
    finishLoading = () => setStore(ready);
    return store;
  },
}));

beforeEach(() => {
  initial = ready;
  finishLoading = undefined;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Providers({ children }: { children: ReactNode }) {
  return <SessionProvider><StoreSettingsProvider>{children}<PortalHost /></StoreSettingsProvider></SessionProvider>;
}

test('the zone is optional outside the provider and while loading', async () => {
  expect(renderHook(() => useStoreZone()).result.current).toBeUndefined();
  initial = { state: 'loading' };
  const { result } = renderHook(() => useStoreZone(), { wrapper: Providers });
  await waitFor(() => expect(finishLoading).toBeDefined());
  expect(result.current).toBeUndefined();
  act(() => finishLoading!());
  expect(result.current).toBe(tokyo);
});

async function showOrders() {
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [order], hasMore: false });
  let local: { insert(order: PosOrder): Promise<unknown> } | undefined;
  function OrderStoreReady() {
    const outbox = useOutbox();
    if (outbox.enabled) local = outbox.orders ?? undefined;
    return <span data-testid="zone">{useStoreZone()}</span>;
  }
  render(<OutboxProvider storage={getRxStorageMemory()} transportFor={() => ({ send: async () => ({ kind: 'results', results: [] }) })}>
    <OrderStoreReady />
    <OrdersScreen history={{ fields: ['dateRange'], list }} storeName="Store" cashierName="Paul" onBack={vi.fn()} />
  </OutboxProvider>, { wrapper: Providers });
  await screen.findByTestId('history-row-901');
  await waitFor(() => expect(local).toBeDefined());
  return { list, local: local! };
}

test('Today requests the Tokyo day and excludes a till sale after its end', async () => {
  const { list, local } = await showOrders();
  expect(screen.getByTestId('orders-day-heading-2026-11-11').textContent).toBe('Today');
  const outside = '2026-11-11T16:30:00.000Z';
  await act(async () => { await local.insert({ ...sale, createdAt: outside, updatedAt: outside }); });
  await screen.findByTestId('order-row-local-1');
  fireEvent.click(screen.getByTestId('order-filter-date'));
  fireEvent.click(await screen.findByTestId('order-filter-date-today'));
  fireEvent.click(screen.getByTestId('order-filter-date-done'));
  await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, undefined, {
    dateRange: { after: '2026-11-10T15:00:00.000Z', before: '2026-11-11T15:00:00.000Z' },
  }));
  await screen.findByTestId('history-row-901');
  expect(screen.queryByTestId('order-row-local-1')).toBeNull();
});

test('settings arriving after page one do not reload an unfiltered list', async () => {
  initial = { state: 'loading' };
  const { list } = await showOrders();
  act(() => finishLoading!());
  expect(screen.getByTestId('zone').textContent).toBe(tokyo);
  expect(list).toHaveBeenCalledTimes(1);
});

test('the receipt copy line shows the print time in Tokyo', async () => {
  render(<ReceiptCopyLine count={2} />, { wrapper: Providers });
  await waitFor(() => expect(screen.getByTestId('receipt-copy').textContent).toMatch(/^COPY 2 · Nov 11, 2026, 1:40\sAM$/u));
});

test('the customer creation day reads Yesterday in Tokyo', async () => {
  const source = { search: async () => [{ id: '7', name: 'Gee Four', createdAt: earlier }], create: vi.fn() };
  render(<CustomersScreen source={source} onBack={vi.fn()} createBlockedReason={undefined} />, { wrapper: Providers });
  expect(await within(await screen.findByTestId('customers-row-7')).findByText('Yesterday')).not.toBeNull();
});

test('the coupon creation day reads Yesterday in Tokyo', async () => {
  localStorage.setItem(areaColumnsKey('coupons'), JSON.stringify([{ id: 'date_created_gmt', visible: true }]));
  const db = await createTallyDatabase({ connector: createWooCommerceConnector(), name: `coupons_zone_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  try {
    await db.coupons.bulkInsert([{ uuid: 'c-1', id: 1, code: 'fresh', discount_type: 'percent', amount: '5',
      date_created_gmt: '2026-11-10T14:30:00', used_by: [], status: 'publish' }]);
    render(<CouponsScreen coupons={db.coupons} currency="USD" onBack={vi.fn()} />, { wrapper: Providers });
    await waitFor(() => expect(screen.getByTestId('coupon-date_created_gmt-fresh').textContent).toBe('Yesterday'));
  } finally {
    cleanup();
    await db.close();
  }
});
