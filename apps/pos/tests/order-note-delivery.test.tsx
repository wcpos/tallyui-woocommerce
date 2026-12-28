import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import * as CatalogueContext from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusProvider } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

async function takeCash(minor: number): Promise<void> {
  await screen.findByTestId('checkout-keypad');
  fireEvent.click(screen.getByTestId('checkout-keypad-key-clear'));
  for (const digit of String(minor)) fireEvent.click(screen.getByTestId(`checkout-keypad-key-${digit}`));
  fireEvent.click(screen.getByTestId('checkout-commit'));
}

test.each([
  { name: 'the note is sent', orderCreate: 8, note: 'Leave at the door' },
  { name: 'no capability, no note', orderCreate: undefined, note: 'Leave at the door' },
  { name: 'no note, no key', orderCreate: 8, note: undefined },
])('$name', async ({ orderCreate, note }) => {
  vi.spyOn(CatalogueContext, 'useCatalogue').mockReturnValue({
    catalogue: orderCreate === undefined ? null : { capabilities: { orderCreate } } as Catalogue,
    products, status: 'ready',
  });
  const fetchStub = vi.fn<typeof fetch>(async input => String(input).endsWith('/stores') ? Response.json(stores)
    : String(input).endsWith('/status') ? Response.json({ capabilities: [] })
    : String(input).endsWith('/site') ? Response.json({ wcpos_version: orderCreate === undefined ? '1.10.19' : '1.10.20' }) : Response.json({
    document: { id: 115, status: 'completed', total: '3.000000' }, currentRevision: 'r1',
  }, { status: 201 }));
  vi.stubGlobal('fetch', fetchStub);
  const posts = () => fetchStub.mock.calls.filter(([, init]) => init?.method === 'POST');
  render(
    <SessionProvider>
      <OutboxProvider storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  if (note) {
    fireEvent.click(screen.getByTestId('cart-foot-more'));
    fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
    fireEvent.change(screen.getByLabelText('Customer note'), { target: { value: note } });
    fireEvent.click(screen.getByTestId('order-details-close'));
  }
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(screen.queryByTestId('sync-status')).toBeNull());
  expect(posts()).toHaveLength(1);
  const { payload } = JSON.parse(posts()[0][1]!.body as string);
  if (orderCreate === 8 && note) {
    expect(payload.customer_note).toBe('Leave at the door');
    expect(screen.queryByText("The customer note couldn't be sent to the store.")).toBeNull();
  } else {
    if (note) expect(await screen.findByText("The customer note couldn't be sent to the store.")).toBeTruthy();
    else expect(screen.queryByText("The customer note couldn't be sent to the store.")).toBeNull();
    expect(payload).not.toHaveProperty('customer_note');
  }
}, 20_000);

test('a cash sale shows why it waits and retries when the till comes online', async () => {
  vi.spyOn(CatalogueContext, 'useCatalogue').mockReturnValue({ catalogue: null, products, status: 'ready' });
  let available = false;
  let releasePush!: () => void;
  const pushResponse = new Promise<void>(resolve => { releasePush = resolve; });
  const fetchStub = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.endsWith('/stores')) return Response.json(stores);
    if (url.endsWith('/status')) return available ? Response.json({ capabilities: [] }) : Response.json({}, { status: 500 });
    if (url.endsWith('/site')) return Response.json({ wcpos_version: '2.0.11' });
    if (url.endsWith('/push/orders')) {
      await pushResponse;
      return Response.json({
        document: { id: 115, status: 'pending', total: '3.000000' }, currentRevision: 'r1',
      }, { status: 201 });
    }
    if (url.endsWith('/payments')) return Response.json({ revision: 'r2' });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStub);
  const posts = () => fetchStub.mock.calls.filter(([, init]) => init?.method === 'POST');
  render(
    <SessionProvider>
      <OnlineStatusProvider wpApiUrl={null}>
        <OutboxProvider storage={getRxStorageMemory()}>
          <OrderStoreReady />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
          <PortalHost />
        </OutboxProvider>
      </OnlineStatusProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  const line = within(await screen.findByTestId('sync-status'));
  expect((await line.findByTestId('sync-status-store-unread')).textContent).toBe(
    "This till could not read the store's settings, so new sales wait here. It keeps trying and sends them once the store answers.");
  expect(line.getByText('1 sale waiting to sync')).not.toBeNull();
  expect(line.getByText(/^Retrying in/)).not.toBeNull();
  expect(posts()).toHaveLength(0);
  available = true;
  act(() => { window.dispatchEvent(new Event('offline')); });
  act(() => { window.dispatchEvent(new Event('online')); });
  await waitFor(() => expect(posts().filter(([url]) => String(url).endsWith('/push/orders'))).toHaveLength(1));
  await waitFor(() => expect(screen.queryByTestId('sync-status-store-unread')).toBeNull());
  expect(within(screen.getByTestId('sync-status')).getByText('1 sale waiting to sync')).not.toBeNull();
  releasePush();
  await waitFor(() => expect(screen.queryByTestId('sync-status')).toBeNull());
  expect(posts().filter(([url]) => String(url).endsWith('/push/orders'))).toHaveLength(1);
}, 20_000);

test('a store that stays unread tells the cashier what to do in WordPress after the fourth failure', async () => {
  vi.spyOn(CatalogueContext, 'useCatalogue').mockReturnValue({ catalogue: null, products, status: 'ready' });
  const fetchStub = vi.fn<typeof fetch>(async input => String(input).endsWith('/stores') ? Response.json(stores)
    : String(input).endsWith('/status') ? Response.json({ capabilities: [] }) : Response.json({}, { status: 500 }));
  vi.stubGlobal('fetch', fetchStub);
  const calls = (suffix: string) => fetchStub.mock.calls.filter(([url]) => String(url).endsWith(suffix)).length;
  render(
    <SessionProvider>
      <OnlineStatusProvider wpApiUrl={null}>
        <OutboxProvider storage={getRxStorageMemory()}>
          <OrderStoreReady />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
          <PortalHost />
        </OutboxProvider>
      </OnlineStatusProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  await screen.findByTestId('sync-status-store-unread');
  const text = () => screen.getByTestId('sync-status-store-unread').textContent;
  // Coming online again ends a pause at once, so the test does not wait 35 seconds.
  for (const read of [2, 3, 4]) {
    expect(text()).toBe(
      "This till could not read the store's settings, so new sales wait here. It keeps trying and sends them once the store answers.");
    act(() => { window.dispatchEvent(new Event('offline')); });
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(calls('/site')).toBe(read));
  }
  await waitFor(() => expect(text()).toBe(
    "This till still cannot read the store's settings, so new sales wait here. In WordPress, open Plugins and check that WCPOS is active "
    + 'and up to date. If a security plugin runs there, let it allow addresses that contain /wcpos/v2/. The sales go out by themselves '
    + 'once the store answers.'));
  expect(calls('/push/orders')).toBe(0);
}, 20_000);
