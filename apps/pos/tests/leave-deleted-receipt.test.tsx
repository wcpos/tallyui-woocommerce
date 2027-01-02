import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, type RxCollection } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { watchFresh, type CommandTransport, type PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { openOrderStore } from '../lib/sale/order-store';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { useLeaveDeletedReceipt } from '../lib/sale/use-leave-deleted-receipt';
import { EMPTY_CART_TEXT } from './cart-line-helpers';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { takeLeg } from './tender-helpers';

addRxPlugin(RxDBMigrationSchemaPlugin);

let store: Awaited<ReturnType<typeof openOrderStore>>;
let orders: RxCollection<PosOrder>;
beforeEach(async () => { store = await openOrderStore(`leave_${crypto.randomUUID()}`, getRxStorageMemory()); orders = store.orders; });
afterEach(async () => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); await store.close(); });

const AT = '2026-12-01T10:00:00.000Z';
const put = (id: string, syncStatus: PosOrder['syncStatus']) => act(async () => { await orders.insert({
  id, createdAt: AT, updatedAt: AT, currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
  subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 0, taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
  commandId: crypto.randomUUID(), syncStatus }); });
const stored = async (id: string) => (await orders.findOne(id).exec())!;
const remove = (id: string) => act(async () => { await (await stored(id)).remove(); });

/** The hook on `id`, and a second watch of that order: it subscribes after the hook, so what it saw the hook has seen. */
function watch(id: string, held = false) {
  const leave = vi.fn();
  const hook = renderHook(props => useLeaveDeletedReceipt(orders, props.orderId, props.held, leave), { initialProps: { orderId: id, held } });
  const sees = async (state: PosOrder['syncStatus'] | 'gone') => {
    let last: string | undefined;
    const control = watchFresh(orders, { selector: { id } }).subscribe(([order]) => { last = order?.syncStatus ?? 'gone'; });
    await waitFor(() => expect(last).toBe(state));
    control.unsubscribe();
  };
  return { ...hook, leave, sees };
}
/** A whole later deletion that another hook answers: a `leave` that has not come by then does not come. */
async function laterDeletionIsAnswered() {
  await put('later', 'rejected');
  const { leave, sees } = watch('later');
  await sees('rejected');
  await remove('later');
  await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
}

test('LD-1: the receipt of a refused order that is deleted is left once', async () => {
  await put('a', 'rejected');
  const { leave, sees, rerender } = watch('a');
  await sees('rejected');
  expect(leave).not.toHaveBeenCalled();
  await remove('a');
  await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
  rerender({ orderId: 'a', held: true });
  rerender({ orderId: 'a', held: false });
  await laterDeletionIsAnswered();
  expect(leave).toHaveBeenCalledTimes(1);
});

test.each([['LD-2', 'pending'], ['LD-3', 'applied']] as const)('%s: an order last seen %s and then gone keeps its receipt', async (_, state) => {
  await put('a', state);
  const { leave, sees } = watch('a');
  await sees(state);
  await remove('a');
  await sees('gone');
  await laterDeletionIsAnswered();
  expect(leave).not.toHaveBeenCalled();
});

test('LD-4: an order that was never stored keeps its receipt', async () => {
  const { leave, sees } = watch('a');
  await sees('gone');
  await laterDeletionIsAnswered();
  expect(leave).not.toHaveBeenCalled();
});

test('LD-5: a held receipt is left once its hold ends', async () => {
  await put('a', 'rejected');
  const { leave, sees, rerender } = watch('a', true);
  await sees('rejected');
  await remove('a');
  await sees('gone');
  await laterDeletionIsAnswered();
  expect(leave).not.toHaveBeenCalled();
  rerender({ orderId: 'a', held: false });
  await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
});

test('LD-6: a refused order that was sent again and is then gone keeps its receipt', async () => {
  await put('a', 'rejected');
  const { leave, sees } = watch('a');
  await sees('rejected');
  await act(async () => { await (await stored('a')).incrementalPatch({ syncStatus: 'pending' }); });
  await sees('pending');
  await remove('a');
  await sees('gone');
  await laterDeletionIsAnswered();
  expect(leave).not.toHaveBeenCalled();
});

test('LD-7: the order of an earlier receipt leaves nothing, the order of the new one does', async () => {
  await put('a', 'rejected');
  await put('b', 'rejected');
  const { leave, sees, rerender } = watch('a');
  await sees('rejected');
  rerender({ orderId: 'b', held: false });
  await sees('rejected');
  await remove('a');
  await sees('gone');
  await laterDeletionIsAnswered();
  expect(leave).not.toHaveBeenCalled();
  await remove('b');
  await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
});

test('LD-8: a refused sale deleted while its receipt is open leaves an empty till', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const send: CommandTransport<OrderCreateEnvelope>['send'] = async batch => ({ kind: 'results', results: batch.map(envelope => ({
    id: envelope.id, status: 'rejected', error: { code: 'invalid_payload', message: 'Line 1 has no product' } })) });
  let outbox: Extract<ReturnType<typeof useOutbox>, { enabled: true }> | undefined;
  function Probe() { const value = useOutbox(); outbox = value.enabled ? value : undefined; return null; }
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <Probe />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(outbox?.orders).toBeTruthy());
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeLeg(300);
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(outbox!.recent[0]?.syncStatus).toBe('rejected'));
  expect(screen.getByTestId('receipt-order')).not.toBeNull();
  // The outbox's own discard(), which the panel calls; which sales the panel offers it for is the panel's rule.
  await act(async () => { expect(await outbox!.discard(outbox!.recent[0].id)).toBe(true); });
  expect(await screen.findByText(EMPTY_CART_TEXT)).not.toBeNull();
  expect(screen.queryByTestId('receipt-order')).toBeNull();
}, 20_000);
