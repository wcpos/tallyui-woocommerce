import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import type { OrderCreateEnvelope, OrderEdit, StoreOrder } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OnlineStatusContext } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import stores from './fixtures/stores.json';

const order: StoreOrder = {
  id: '901', reference: '901', status: 'completed', placedAt: '2026-10-15T10:00:00Z', currency: 'USD',
  pricesIncludeTax: false, customer: null,
  lines: [{ id: '1', name: 'Espresso', quantity: 2, subtotalMinor: 600, subtotalTaxMinor: 0, totalMinor: 600, taxMinor: 0 }],
  fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 600 }],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600,
};
const context = { connectorId: 'woo', baseUrl: 'https://shop.example', headers: {} };
const read = vi.fn<OrderEdit['read']>();
const update = vi.fn<OrderEdit['update']>();
const change = { field: 'customerNote', from: 'Front door', to: 'Side door' };

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  read.mockReset().mockResolvedValue({
    customerNote: 'Front door', status: { value: 'completed', label: 'Completed', options: [] },
    customer: { id: null, label: 'Guest' }, billingAddress: {}, shippingAddress: {},
  });
  update.mockReset().mockResolvedValue({ status: 'saved', snapshot: { customerNote: 'Side door' } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let shown: ReturnType<typeof useOutbox>;
function OrderStoreReady() {
  const outbox = useOutbox();
  shown = outbox;
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

async function openOrder(allowed = true) {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>();
  const storage = getRxStorageMemory();
  const history = { list: async () => ({ orders: [order], hasMore: false }) };
  const connector = {
    getOrders: async () => [order],
    orderEdit: { fields: ['customerNote', 'status', 'customer', 'billingAddress', 'shippingAddress'] as const, read, update },
  };
  const orderEdit = { connector, context, storageDegraded: false };
  const tree = (lock?: 'offline' | 'storage') => (
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={storage}>
        <OrderStoreReady />
        <OnlineStatusContext.Provider value={{ status: lock === 'offline' ? 'offline' : 'online-website-available' }}>
          <OrdersScreen onBack={() => {}} history={history} storeName={stores[0].name} cashierName="Paul"
            orderEdit={!allowed ? undefined : lock === 'storage' ? { ...orderEdit, storageDegraded: true } : orderEdit} />
          <PortalHost />
        </OnlineStatusContext.Provider>
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(tree());
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  fireEvent.click(await screen.findByTestId('history-open-901'));
  if (allowed) fireEvent.click(screen.getByTestId('order-modal-tabs-tab-edit'));
  return (lock?: 'offline' | 'storage') => rerender(tree(lock));
}

const note = () => screen.getByTestId('order-edit-form-note-input') as HTMLTextAreaElement;
const save = () => screen.getByTestId('order-edit-form-note-save');
const pressSave = () => act(async () => { fireEvent.click(save()); });

async function typeNote() {
  await screen.findByTestId('order-edit-form-note-input');
  expect(note().value).toBe('Front door');
  fireEvent.change(note(), { target: { value: 'Side door' } });
  expect(save().getAttribute('aria-disabled')).not.toBe('true');
}

test('a note is saved to the store and the totals stay', async () => {
  await openOrder();
  const amounts = () => ['order-modal-total-total', 'order-modal-payment'].map(id => screen.getByTestId(id).textContent);
  expect(amounts()).toEqual(['Total$6.00', 'Cash$6.00']);
  await typeNote();
  for (const row of ['status', 'customer', 'billing', 'shipping']) {
    expect(screen.queryByTestId(`order-edit-form-${row}`)).toBeNull();
  }
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change]]);
  expect(note().value).toBe('Side door');
  expect(save().getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('order-modal-tabs-tab-view'));
  expect(amounts()).toEqual(['Total$6.00', 'Cash$6.00']);
});

test('a note changed on the store is not overwritten unseen', async () => {
  update.mockResolvedValueOnce({ status: 'conflict', snapshot: { customerNote: 'Back door' } });
  await openOrder();
  await typeNote();
  await pressSave();
  const conflict = screen.getByTestId('order-edit-form-note-conflict');
  expect(conflict.textContent).toContain('Changed in the store since you opened it');
  expect(conflict.textContent).toContain('Back door');
  expect(note().value).toBe('Side door');
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change], [context, '901', { ...change, from: 'Back door' }]]);
  expect(screen.queryByTestId('order-edit-form-note-conflict')).toBeNull();
});

test('a refused note and a failed save both say so', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'forbidden', message: 'Not allowed' })
    .mockRejectedValueOnce(new Error('Disconnected'));
  await openOrder();
  await typeNote();
  for (const message of ['Not allowed', 'Could not save. Check the connection and try again.']) {
    await pressSave();
    expect(screen.getByTestId('order-edit-form-note-error').textContent).toBe(message);
    expect(note().value).toBe('Side door');
  }
  expect(update.mock.calls).toEqual([[context, '901', change], [context, '901', change]]);
});

test('a save that fails while the store is down keeps the note', async () => {
  update.mockRejectedValueOnce(new Error('Disconnected'));
  const redraw = await openOrder();
  await typeNote();
  read.mockRejectedValueOnce(new Error('Disconnected'));
  await pressSave();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('order-edit-form-note-error').textContent)
    .toBe('Could not save. Check the connection and try again.');
  expect(note().value).toBe('Side door');
  expect(screen.queryByTestId('order-edit-read-failed')).toBeNull();
  redraw('offline');
  expect(screen.getByTestId('order-edit-form-locked').textContent).toContain('Editing needs a connection to the store.');
  expect(note().value).toBe('Side door');
  redraw();
  expect(screen.queryByTestId('order-edit-form-locked')).toBeNull();
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change], [context, '901', change]]);
  expect(screen.queryByTestId('order-edit-form-note-error')).toBeNull();
  expect(note().value).toBe('Side door');
});

test('an order that is gone after a failed save says so', async () => {
  update.mockRejectedValueOnce(new Error('Disconnected'));
  await openOrder();
  await typeNote();
  read.mockResolvedValueOnce(null);
  await pressSave();
  expect(screen.getByTestId('order-edit-not-found').textContent).toBe('The store no longer has this order.');
  expect(screen.queryByTestId('order-edit-form-note-input')).toBeNull();
});

test('offline and failing storage lock the form', async () => {
  const redraw = await openOrder();
  await typeNote();
  for (const [lock, message] of [
    ['offline', 'Editing needs a connection to the store.'],
    ['storage', 'Editing is paused while local storage has a problem.'],
  ] as const) {
    redraw(lock);
    expect(screen.getByTestId('order-edit-form-locked').textContent).toContain(message);
    expect(note().value).toBe('Side door');
    expect(save().getAttribute('aria-disabled')).toBe('true');
    await pressSave();
    expect(update).not.toHaveBeenCalled();
  }
});

// Refused and able to be sent again: it waits until a person sends it, so the outbox never moves it during the test.
async function insertWaitingSale(storeOrderId: string) {
  if (!shown.enabled || !shown.orders) throw new Error('The order store is not open.');
  await shown.orders.insert({ id: `sale-${storeOrderId}`, storeOrderId, createdAt: '2026-10-15T11:00:00.000Z',
    updatedAt: '2026-10-15T11:00:00.000Z', currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
    subtotalMinor: 600, discountMinor: 0, taxMinor: 0, totalMinor: 600,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
    syncStatus: 'rejected', error: { code: 'store_configuration', message: 'Not set up' } });
  await vi.waitFor(() => expect(shown.enabled && shown.recent.map(row => row.storeOrderId)).toContain(storeOrderId));
}

test('a sale of this order waiting in the outbox locks the form', async () => {
  await openOrder();
  await typeNote();
  await insertWaitingSale('902');
  expect(screen.queryByTestId('order-edit-form-locked')).toBeNull();
  expect(save().getAttribute('aria-disabled')).not.toBe('true');
  await insertWaitingSale('901');
  expect((await screen.findByTestId('order-edit-form-locked')).textContent)
    .toContain('Editing waits until the reopened sale has been sent.');
  expect(note().value).toBe('Side door');
  expect(save().getAttribute('aria-disabled')).toBe('true');
  await pressSave();
  expect(update).not.toHaveBeenCalled();
});

test('without the permission there is no Edit tab', async () => {
  await openOrder(false);
  expect(screen.getByTestId('order-modal-tabs-tab-view').textContent).toBe('View');
  expect(screen.getByTestId('order-modal-tabs-tab-json').textContent).toBe('JSON');
  expect(screen.queryByTestId('order-modal-tabs-tab-edit')).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test('a store that cannot save shows why', async () => {
  read.mockResolvedValueOnce({ readOnly: { customerNote: { value: 'Front door', reason: 'Update the plugin' } } });
  await openOrder();
  expect((await screen.findByTestId('order-edit-form-note-value')).textContent).toBe('Front door');
  expect(screen.getByTestId('order-edit-form-note-reason').textContent).toBe('Update the plugin');
  expect(screen.queryByTestId('order-edit-form-note-save')).toBeNull();
});

test('the read that failed can be tried again', async () => {
  read.mockRejectedValueOnce(new Error('Disconnected'));
  await openOrder();
  expect((await screen.findByTestId('order-edit-read-failed')).textContent)
    .toBe("This order couldn't be read from the store. Check your connection and try again.");
  fireEvent.click(screen.getByTestId('order-edit-retry'));
  await screen.findByTestId('order-edit-form-note-input');
  expect(note().value).toBe('Front door');
  expect(read).toHaveBeenCalledTimes(2);
});

test('redrawing the screen does not read the order again', async () => {
  const redraw = await openOrder();
  await typeNote();
  redraw();
  expect(note().value).toBe('Side door');
  expect(read.mock.calls).toEqual([[context, '901']]);
});
