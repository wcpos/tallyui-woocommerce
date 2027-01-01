import { useState, type ComponentProps, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import type { StoreOrder } from '@tallyui/core';
import type { PosOrder, SentOrder, StoreSettingsState } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CouponsScreen, expiresLabel, gmtDayText } from '../components/coupons-screen';
import { CustomersScreen } from '../components/customers-screen';
import { LedgerPane } from '../components/ledger-pane';
import { OpenSaleReceipt } from '../components/open-sale-receipt';
import { OrderDetailView } from '../components/order-detail';
import { OrdersScreen } from '../components/orders-screen';
import { ReceiptCopyLine } from '../components/receipt-identity';
import { SaleScreen } from '../components/sale-screen';
import { areaColumnsKey } from '../lib/area-columns';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { dateTimeLabel, dayHeading, dayKey, dayLabel, orderRowCells, orderTableItems } from '../lib/orders/order-days';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { StoreSettingsProvider, useStoreZone } from '../lib/sale/store-settings-context';
import { textPropsOf } from './classes-of';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';
import { takeCash } from './tender-helpers';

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

test("N-10: the checkout ledger reads the store's zone", async () => {
  const ledgerOrder = {
    currency: 'USD', totalMinor: 350, paidMinor: 350, balanceDueMinor: 0, changeDueMinor: 0,
    payments: [{ id: 'k1', method: 'card', amountMinor: 350, status: 'captured', takenAt: '2027-01-01T12:00:00Z' }],
  } as unknown as ComponentProps<typeof LedgerPane>['order'];
  render(<LedgerPane order={ledgerOrder} />, { wrapper: Providers });
  await waitFor(() => {
    expect(screen.getByTestId('checkout-time-leg-k1').textContent).toBe('21:00');
    expect(screen.getByTestId('checkout-ledger-paid-in-full').textContent).toBe('Paid in full · 21:00');
  });
});

async function showOrders() {
  const list = vi.fn<OrderHistorySource['list']>().mockResolvedValue({ orders: [order], hasMore: false });
  let local: { insert(order: PosOrder): Promise<unknown> } | undefined;
  function OrderStoreReady() {
    const outbox = useOutbox();
    if (outbox.enabled) local = outbox.orders ?? undefined;
    return <span data-testid="zone">{useStoreZone()}</span>;
  }
  render(<OutboxProvider storage={wrappedValidateAjvStorage({ storage: getRxStorageMemory() })} transportFor={() => ({ send: async () => ({ kind: 'results', results: [] }) })}>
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

test('coupon expiry dates and the Today label use the store day', () => {
  const expiry = '2026-11-11T23:00:00';
  expect.soft(gmtDayText(expiry, 'en-GB', 'Europe/Berlin')).toBe('12 Nov 2026');
  expect.soft(gmtDayText(expiry, 'en-GB', 'America/New_York')).toBe('11 Nov 2026');
  expect(expiresLabel({ from: '2026-11-11', to: '2026-11-11' }, now, 'en-GB', tokyo)).toBe('Today');
});

test.each([900, 390])('the coupon expiry reads the Tokyo day at width %i', async width => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  const db = await createTallyDatabase({ connector: createWooCommerceConnector(), name: `coupons_zone_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  try {
    await db.coupons.bulkInsert([{ uuid: 'c-1', id: 1, code: 'fresh', discount_type: 'percent', amount: '5',
      date_expires_gmt: '2026-11-10T16:00:00', used_by: [], status: 'publish' }]);
    render(<CouponsScreen coupons={db.coupons} currency="USD" locale="en-GB" onBack={vi.fn()} />, { wrapper: Providers });
    if (width === 900) {
      await waitFor(() => expect(screen.getByTestId('coupon-expiry-fresh').textContent).toBe('11 Nov 2026'));
    } else {
      await waitFor(() => expect(screen.getByTestId('coupon-row-meta-fresh').textContent).toContain('Expires Today'));
    }
  } finally {
    cleanup();
    await db.close();
  }
});

test('Expires Today and Yesterday separate coupons at Tokyo midnight', async () => {
  const db = await createTallyDatabase({ connector: createWooCommerceConnector(), name: `coupons_zone_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  try {
    const base = { discount_type: 'percent', amount: '5', used_by: [], status: 'publish' };
    await db.coupons.bulkInsert([
      { ...base, uuid: 'c-1', id: 1, code: 'before', date_expires_gmt: '2026-11-10T14:59:00' },
      { ...base, uuid: 'c-2', id: 2, code: 'midnight', date_expires_gmt: '2026-11-10T15:00:00' },
    ]);
    render(<CouponsScreen coupons={db.coupons} currency="USD" onBack={vi.fn()} />, { wrapper: Providers });
    await screen.findByTestId('coupons-row-midnight');
    const pill = screen.getByTestId('filter-pill-date_expires_gmt');
    fireEvent.click(pill);
    fireEvent.click(screen.getByTestId('coupon-filter-expires-today'));
    fireEvent.click(screen.getByTestId('coupons-expires-done'));
    expect(pill.textContent).toBe('Today');
    expect(screen.getByTestId('coupons-row-midnight')).not.toBeNull();
    expect(screen.queryByTestId('coupons-row-before')).toBeNull();
    fireEvent.click(pill);
    fireEvent.click(screen.getByTestId('coupon-filter-expires-yesterday'));
    fireEvent.click(screen.getByTestId('coupons-expires-done'));
    expect(pill.textContent).toBe('Yesterday');
    expect(screen.getByTestId('coupons-row-before')).not.toBeNull();
    expect(screen.queryByTestId('coupons-row-midnight')).toBeNull();
  } finally {
    cleanup();
    await db.close();
  }
});

test('the open sale receipt shows the sale time in Tokyo', async () => {
  const draft: SentOrder = {
    id: 'open-sale-12345678', status: 'draft', createdAt: earlier, updatedAt: earlier,
    currency: 'USD', pricesIncludeTax: false, customer: null, note: '', discounts: [], payments: [],
    lineItems: [{ id: 'l1', productId: '80', name: 'Espresso', sku: 'ESP', quantity: 1, unitPriceMinor: 300,
      discountMinor: 0, orderDiscountMinor: 0, netMinor: 300, taxMicros: '0', taxInclusive: false, taxLines: [], discounts: [] }],
    subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300, paidMinor: 0, balanceDueMinor: 300, changeDueMinor: 0,
    display: { taxInclusive: false, subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300, orderDiscountMinor: 0,
      lines: [{ lineId: 'l1', amountMinor: 300, discounts: [] }] },
  };
  const config = { storeName: 'Test Store', cashier: 'Paul', registerName: 'This till' };
  render(<OpenSaleReceipt open onClose={vi.fn()} side="left" order={draft} config={config} />, { wrapper: Providers });
  await waitFor(() => expect(screen.getByTestId('open-sale-receipt').textContent).toMatch(/Nov 10, 2026, 11:30\sPM/u));
});

test('settings arriving after choosing Today reload the selected day with Tokyo bounds', async () => {
  initial = { state: 'loading' };
  const { list } = await showOrders();
  fireEvent.click(screen.getByTestId('order-filter-date'));
  fireEvent.click(await screen.findByTestId('order-filter-date-today'));
  fireEvent.click(screen.getByTestId('order-filter-date-done'));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  act(() => finishLoading!());
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  const start = new Date(`${dayKey(now)}T00:00:00+09:00`);
  expect(list).toHaveBeenLastCalledWith(1, undefined, {
    dateRange: { after: start.toISOString(), before: new Date(start.getTime() + 86_400_000).toISOString() },
  });
});

test('the orders table shows the Tokyo day and time', async () => {
  await showOrders();
  const row = within(screen.getByTestId('history-row-901'));
  expect(row.getByTestId('history-901-date').textContent).toBe('Today · 01:30');
});

test('the phone order rows use the Tokyo day words', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 390, height: 800, scale: 1, fontScale: 1 });
  const { local } = await showOrders();
  await act(async () => { await local.insert(sale); });
  const storeCells = orderRowCells({ kind: 'store', order }, now, undefined, tokyo);
  const localCells = orderRowCells({ kind: 'local', order: sale }, now, undefined, tokyo);
  expect(screen.getByTestId('history-901-date').textContent).toBe(`· ${storeCells.day}`);
  expect((await screen.findByTestId('order-local-1-date')).textContent).toBe(`· ${localCells.day}`);
});

test('the order identity shows the Tokyo day and time', async () => {
  render(<OrderDetailView order={order} onReceipt={vi.fn()} onClose={vi.fn()} />, { wrapper: Providers });
  await waitFor(() => expect(screen.getByTestId('order-modal-identity').textContent).toContain('Today · 01:30'));
});

test('a phone coupon that expired a minute before Tokyo midnight reads Expires Yesterday', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 390, height: 800, scale: 1, fontScale: 1 });
  const db = await createTallyDatabase({ connector: createWooCommerceConnector(), name: `coupons_zone_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  try {
    await db.coupons.bulkInsert([{ uuid: 'c-1', id: 1, code: 'before', discount_type: 'percent', amount: '5',
      date_expires_gmt: '2026-11-10T14:59:00', used_by: [], status: 'publish' }]);
    render(<CouponsScreen coupons={db.coupons} currency="USD" locale="en-GB" onBack={vi.fn()} />, { wrapper: Providers });
    await waitFor(() => expect(screen.getByTestId('coupon-row-meta-before').textContent).toContain('Expires Yesterday'));
  } finally {
    cleanup();
    await db.close();
  }
});

test('the coupon expiry filter opens on the Tokyo today, and its calendar marks and takes that day', async () => {
  const db = await createTallyDatabase({ connector: createWooCommerceConnector(), name: `coupons_zone_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  try {
    const base = { discount_type: 'percent', amount: '5', used_by: [], status: 'publish' };
    await db.coupons.bulkInsert([
      { ...base, uuid: 'c-1', id: 1, code: 'before', date_expires_gmt: '2026-11-10T14:59:00' },
      { ...base, uuid: 'c-2', id: 2, code: 'midnight', date_expires_gmt: '2026-11-10T15:00:00' },
    ]);
    render(<CouponsScreen coupons={db.coupons} currency="USD" locale="en-GB" onBack={vi.fn()} />, { wrapper: Providers });
    // Midnight falls between these two in Tokyo and not on the test machines, so the store's zone has arrived.
    await waitFor(() => {
      expect(screen.getByTestId('coupon-expiry-before').textContent).toBe('10 Nov 2026');
      expect(screen.getByTestId('coupon-expiry-midnight').textContent).toBe('11 Nov 2026');
    });
    const pill = screen.getByTestId('filter-pill-date_expires_gmt');
    const doneShowsToday = () => {
      fireEvent.click(screen.getByTestId('coupons-expires-done'));
      expect(pill.textContent).toBe('Today');
      expect(screen.getByTestId('coupons-row-midnight')).not.toBeNull();
      expect(screen.queryByTestId('coupons-row-before')).toBeNull();
    };
    fireEvent.click(pill);
    doneShowsToday();
    // The chosen day is drawn as chosen, not as today: choose another day first.
    fireEvent.click(pill);
    fireEvent.click(screen.getByTestId('coupon-filter-expires-yesterday'));
    const dayNode = () => screen.getByTestId('coupons-expires-calendar-day-2026-11-11');
    const firstDrawn = dayNode();
    // textPropsOf reads a node's first drawing: leave the month and come back, so that the day is a new node.
    fireEvent.click(screen.getByTestId('coupons-expires-calendar-prev'));
    fireEvent.click(screen.getByTestId('coupons-expires-calendar-next'));
    const day = dayNode();
    expect(day).not.toBe(firstDrawn);
    expect(textPropsOf(within(day).getByText('11')).classes).toEqual(expect.arrayContaining(['font-medium', 'text-primary']));
    fireEvent.click(day);
    doneShowsToday();
  } finally {
    cleanup();
    await db.close();
  }
});

test('the receipt of a store order shows the Tokyo date and time', async () => {
  await showOrders();
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(await screen.findByTestId('order-modal-receipt'));
  const receipt = within(await screen.findByTestId('receipt-print-area'));
  expect(await receipt.findByText(/^Nov 11, 2026, 1:30\sAM$/u)).not.toBeNull();
});

test('the receipt of a finished sale shows the Tokyo date and time', async () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const OrderStoreReady = () => { const outbox = useOutbox(); return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null; };
  render(<OutboxProvider storage={wrappedValidateAjvStorage({ storage: getRxStorageMemory() })}
    transportFor={() => ({ send: async () => ({ kind: 'retry', reason: 'network' }) })}>
    <OrderStoreReady />
    <SaleScreen storeSettings={noTaxSettings} connector={{ ...createWooCommerceConnector(), receiptTemplates: async () => [] }}
      currency={stores[0].currency} products={products} storeName={stores[0].name} cashierName="Paul" cashierRef="2"
      status="ready" onSignOut={vi.fn()} />
  </OutboxProvider>, { wrapper: Providers });
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  const receipt = within(screen.getByTestId('receipt-print-area'));
  expect(await receipt.findByText(/^Nov 11, 2026, 1:40\sAM$/u)).not.toBeNull();
}, 20_000);
