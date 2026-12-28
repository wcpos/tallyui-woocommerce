import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { CartConditionsNotice, StockWaitingNotice } from '../components/cart-conditions-notice';
import type { UnmetStock } from '../lib/stock/conditions';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';

addRxPlugin(RxDBMigrationSchemaPlugin);
const props: SaleScreenProps = {
  storeSettings: { ...noTaxSettings, preventOverselling: true },
  connector: createWooCommerceConnector(), currency: stores[0].currency,
  products: [{ ...products[0], stock_quantity: 3 }],
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

async function renderTill(preventOverselling = true) {
  const send = vi.fn(async () => ({ kind: 'results' as const, results: [] }));
  const storage = getRxStorageMemory();
  const till = (docs: SaleScreenProps['products'], productsLoaded?: boolean, status: SaleScreenProps['status'] = 'ready', notice?: SaleScreenProps['notice'], productsDownloaded?: boolean) => <SessionProvider>
    <OutboxProvider transportFor={() => ({ send })} storage={storage}>
      <OrderStoreReady />
      <SaleScreen {...props} products={docs} productsLoaded={productsLoaded} productsDownloaded={productsDownloaded} status={status} notice={notice} storeSettings={{ ...noTaxSettings, preventOverselling }} />
      <PortalHost />
    </OutboxProvider>
  </SessionProvider>;
  const view = render(till(props.products));
  await screen.findByText('Order store ready');
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId('product-tile-80'));
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe('3');
  act(() => dismissToast());
  return { send, drop: (doc: SaleScreenProps['products'][number] = { ...products[0], stock_quantity: 1 }) => view.rerender(till([doc])),
    rerender: (...args: Parameters<typeof till>) => view.rerender(till(...args)) };
}

const checkoutButton = () => screen.getByTestId('cart-checkout');

test('before the catalogue loads, no notice shows and Checkout stays on the cart', async () => {
  const app = await renderTill();
  app.rerender([], false);
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe('3');
  fireEvent.click(checkoutButton());
  expect(checkoutButton()).not.toBeNull();
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  app.rerender(props.products, true);
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
}, 20_000);

test('a row whose stock is all taken by other lines offers Remove', () => {
  const entry: UnmetStock = { lineId: 'a', name: 'Espresso', available: 2, fit: 0, fix: 'reduce' };
  const onReduce = vi.fn();
  const onRemove = vi.fn();
  render(<CartConditionsNotice unmet={[entry]} onReduce={onReduce} onRemove={onRemove} />);
  const row = screen.getByTestId('cart-condition-row-a');
  expect(within(row).getByText('Only 2 available for Espresso')).not.toBeNull();
  expect(within(row).getByText('Remove')).not.toBeNull();
  fireEvent.click(row);
  expect(onRemove).toHaveBeenCalledWith(entry);
  expect(onReduce).not.toHaveBeenCalled();
});

test('stock dropping under a cart line shows the notice, and Checkout stays on the cart', async () => {
  const app = await renderTill();
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
  app.drop();
  const row = within(screen.getByTestId('cart-conditions-notice')).getByRole('button');
  expect(within(row).getByText('Only 1 available for Espresso')).not.toBeNull();
  expect(within(row).getByText('Reduce')).not.toBeNull();
  fireEvent.click(checkoutButton());
  expect(checkoutButton()).not.toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe('3');
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  expect(app.send).not.toHaveBeenCalled();
  expect(getToasts()).toEqual([]);
}, 20_000);

test('Reduce sets the line to what fits and clears the notice, and Checkout then opens the tender', async () => {
  const app = await renderTill();
  app.drop();
  fireEvent.click(within(screen.getByTestId('cart-conditions-notice')).getByRole('button'));
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe('1');
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  expect(screen.getByTestId('checkout-method-pos_cash').getAttribute('aria-selected')).toBe('true');
}, 20_000);

test('Remove takes an out-of-stock line out of the cart', async () => {
  const app = await renderTill();
  app.drop({ ...products[0], manage_stock: false, stock_status: 'outofstock' });
  const row = within(screen.getByTestId('cart-conditions-notice')).getByRole('button');
  expect(within(row).getByText('Espresso out of stock')).not.toBeNull();
  expect(within(row).getByText('Remove')).not.toBeNull();
  fireEvent.click(row);
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'success', title: 'Espresso removed from cart', action: expect.objectContaining({ label: 'Undo' }) })]);
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
}, 20_000);

test('with prevent overselling off, no notice and Checkout opens the tender', async () => {
  const app = await renderTill(false);
  app.drop();
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
  expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toBe('3');
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
}, 20_000);

test('E1: once the products download has ended, a missing product blocks Checkout, also while the coupons are held by a 401', async () => {
  const app = await renderTill();
  const notice = () => within(screen.getByTestId('cart-conditions-notice'));
  // Ready: a missing product is out of stock.
  app.rerender([], true);
  expect(notice().getByText('Espresso out of stock')).not.toBeNull();
  fireEvent.click(checkoutButton());
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  // Clearing the products, this one back and short of stock.
  app.rerender([{ ...products[0], stock_quantity: 1 }], true, 'syncing', undefined, false);
  expect(notice().getByText('Only 1 available for Espresso')).not.toBeNull();
  fireEvent.click(checkoutButton());
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  // The products have ended with none; the coupons were cleared and the store refuses their download.
  app.rerender([], true, 'syncing', { code: 'unauthorized' }, true);
  expect(notice().getByText('Espresso out of stock')).not.toBeNull();
  expect(notice().getByText('Remove')).not.toBeNull();
  expect(screen.queryByTestId('cart-stock-waiting')).toBeNull();
  fireEvent.click(checkoutButton());
  await act(async () => {});
  expect(checkoutButton()).not.toBeNull();
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
}, 20_000);

const waitingLine = () => screen.queryByTestId('cart-stock-waiting')?.textContent;

test('until the first products are stored a line says why Checkout waits; both end by themselves', async () => {
  const app = await renderTill();
  expect(waitingLine()).toBeUndefined();
  app.rerender([], false, 'syncing');
  expect(waitingLine()).toBe('Products are still loading, so stock cannot be checked yet. Checkout opens when they are here.');
  expect(screen.getByTestId('cart-stock-waiting').getAttribute('role')).toBe('status');
  fireEvent.click(checkoutButton());
  expect(checkoutButton()).not.toBeNull();
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  app.rerender([], false, 'syncing', { code: 'unauthorized' });
  expect(waitingLine()).toBe('The store did not accept this sign-in, so the products are not loaded. Log in again: checkout opens when they are here.');
  app.rerender([], false, 'syncing', { code: 'forbidden' });
  expect(waitingLine()).toBe('The store is not sending its products, so stock cannot be checked. Checkout opens when they are here.');
  app.rerender(props.products, true, 'syncing');
  expect(waitingLine()).toBeUndefined();
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
}, 20_000);

test('with prevent overselling off, Checkout does not wait for the products and no line shows', async () => {
  const app = await renderTill(false);
  app.rerender([], true, 'ready');
  expect(waitingLine()).toBeUndefined();
  app.rerender([], false, 'syncing');
  expect(waitingLine()).toBeUndefined();
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
}, 20_000);

test('an empty cart shows no line while the products load', async () => {
  const app = await renderTill();
  app.drop({ ...products[0], manage_stock: false, stock_status: 'outofstock' });
  fireEvent.click(within(screen.getByTestId('cart-conditions-notice')).getByRole('button'));
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  app.rerender([], false, 'syncing');
  expect(waitingLine()).toBeUndefined();
}, 20_000);

const coldBrew = products[1];
const espressoWait = 'Not every product is here yet, so stock cannot be checked. Wait for the download to end, or remove: Espresso.';
/** Three Espresso and one Cold Brew in the cart; then the till holds the Cold Brew alone and its download has not ended. */
async function espressoMissing(preventOverselling = true) {
  const app = await renderTill(preventOverselling);
  app.rerender([...props.products, coldBrew], true);
  fireEvent.click(screen.getByTestId(`product-tile-${coldBrew.id}`));
  expect(screen.getByLabelText('Edit quantity of Cold Brew').textContent).toBe('1');
  act(() => dismissToast());
  app.rerender([coldBrew], true, 'syncing', undefined, false);
  return app;
}

test('E2: with other products stored, a line whose product is missing waits for the download; then it is out of stock, and Remove opens Checkout', async () => {
  const app = await espressoMissing();
  expect(waitingLine()).toBe(espressoWait);
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
  fireEvent.click(checkoutButton());
  await act(async () => {});
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  // The store refuses the sign-in: the line still names both ways forward.
  app.rerender([coldBrew], true, 'ready', { code: 'unauthorized' }, false);
  expect(waitingLine()).toBe(espressoWait);
  // The download ends without it.
  app.rerender([coldBrew], true, 'ready', undefined, true);
  expect(waitingLine()).toBeUndefined();
  const row = within(screen.getByTestId('cart-conditions-notice')).getByRole('button');
  expect(within(row).getByText('Espresso out of stock')).not.toBeNull();
  fireEvent.click(checkoutButton());
  await act(async () => {});
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  fireEvent.click(row);
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  expect(screen.queryByTestId('cart-conditions-notice')).toBeNull();
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
}, 20_000);

test('E2: removing the line that waits opens Checkout before the download ends', async () => {
  await espressoMissing();
  expect(waitingLine()).toBe(espressoWait);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Espresso' }));
  expect(waitingLine()).toBeUndefined();
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
}, 20_000);

test('E2: beside a line that waits, a stored one out of stock keeps its own row', async () => {
  const app = await espressoMissing();
  app.rerender([{ ...coldBrew, stock_quantity: 0 }], true, 'syncing', undefined, false);
  expect(waitingLine()).toBe(espressoWait);
  const rows = within(screen.getByTestId('cart-conditions-notice')).getAllByRole('button');
  expect(rows).toHaveLength(1);
  expect(within(rows[0]).getByText('Cold Brew out of stock')).not.toBeNull();
}, 20_000);

test('E6: with prevent overselling off, neither a missing product nor an unfinished download holds a sale', async () => {
  const app = await espressoMissing(false);
  const shown = () => [waitingLine(), screen.queryByTestId('cart-conditions-notice')];
  expect(shown()).toEqual([undefined, null]);
  app.rerender([], true, 'syncing', { code: 'unauthorized' }, true);
  expect(shown()).toEqual([undefined, null]);
  app.rerender([coldBrew], true, 'syncing', undefined, false);
  fireEvent.click(checkoutButton());
  expect(await screen.findByTestId('checkout-keypad')).not.toBeNull();
}, 20_000);

const unmetLine = (name: string, fix: UnmetStock['fix'] = 'wait'): UnmetStock => ({ lineId: name, name, available: 0, fit: 0, fix });

test('F1: when more than one line waits, the notice names the first and counts the others', () => {
  const lines = ['Espresso', 'Cold Brew', 'Flat White'].map(name => unmetLine(name));
  const view = render(<StockWaitingNotice unmet={lines.slice(0, 2)} />);
  expect(waitingLine()).toBe(espressoWait.replace('Espresso.', 'Espresso and 1 more.'));
  view.rerender(<StockWaitingNotice unmet={lines} />);
  expect(waitingLine()).toBe(espressoWait.replace('Espresso.', 'Espresso and 2 more.'));
});

test('F2: a stored line that is out of stock is neither named nor counted by the notice', () => {
  render(<StockWaitingNotice unmet={[unmetLine('Flat White', 'remove'), unmetLine('Espresso'), unmetLine('Cold Brew')]} />);
  expect(waitingLine()).toBe(espressoWait.replace('Espresso.', 'Espresso and 1 more.'));
});
