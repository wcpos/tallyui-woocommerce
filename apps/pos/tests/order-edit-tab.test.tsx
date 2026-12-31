import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { ConnectorUnauthorizedError } from '@tallyui/core';
import type { Customer, OrderCreateEnvelope, OrderEdit, OrderEditResult, OrderEditSnapshot, StoreOrder, StoreOrderPage } from '@tallyui/core';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OnlineStatusContext } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { dismissToast, getToasts } from '../lib/toast/toast';
import stores from './fixtures/stores.json';

const saleRead = vi.hoisted(() => ({ fail: false }));
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  const { throwError } = await import('rxjs');
  const watchFresh: typeof pos.watchFresh = (collection, query) => {
    const { selector } = query;
    if (saleRead.fail && selector && 'id' in selector && selector.id === 'sale-901' && Object.keys(selector).length === 1) {
      return throwError(() => new Error('storage fault'));
    }
    return pos.watchFresh(collection, query);
  };
  return { ...pos, watchFresh };
});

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
const getOrders = vi.fn<() => Promise<StoreOrder[]>>();
const sync = vi.fn<() => Promise<StoreOrder>>();
const change = { field: 'customerNote', from: 'Front door', to: 'Side door' };

beforeEach(() => {
  getOrders.mockReset().mockResolvedValue([order]);
  sync.mockReset();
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
    ...customerSnapshot,
  });
  update.mockReset().mockResolvedValue({ status: 'saved', snapshot: { customerNote: 'Side door' } });
});

afterEach(() => {
  cleanup();
  saleRead.fail = false;
  dismissToast();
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

const onePage = (...orders: StoreOrder[]) => async (_page: number): Promise<StoreOrderPage> => ({ orders, hasMore: false });
async function openOrder(allowed = true, listed = order, list = onePage(listed), canEditOrderStatus = true, sales: PosOrder[] = [],
  choices: Customer[] | Error | null = [lovelace, grace]) {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(() => new Promise(() => {}));
  const storage = getRxStorageMemory();
  const history = { list, get: sync };
  const connector = {
    getOrders,
    orderEdit: { fields: ['customerNote', 'status', 'customer', 'billingAddress', 'shippingAddress'] as const, read, update },
  };
  const search = async () => {
    if (choices instanceof Error) throw choices;
    return choices ?? [];
  };
  const customers = choices && { search, create: vi.fn() };
  const orderEdit = { connector, context, customers, storageDegraded: false, canEditOrderStatus };
  // 'denied': the cashier may no longer reopen sales, so the app passes no `orderEdit`.
  const tree = (lock?: 'offline' | 'storage' | 'denied', source = history) => (
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={storage}>
        <OrderStoreReady />
        <OnlineStatusContext.Provider value={{ status: lock === 'offline' ? 'offline' : 'online-website-available' }}>
          <OrdersScreen onBack={() => {}} history={source} storeName={stores[0].name} cashierName="Paul"
            orderEdit={!allowed || lock === 'denied' ? undefined : lock === 'storage' ? { ...orderEdit, storageDegraded: true } : orderEdit} />
          <PortalHost />
        </OnlineStatusContext.Provider>
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(tree());
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  fireEvent.click(await screen.findByTestId('history-open-901'));
  if (sales.length) {
    if (!shown.enabled || !shown.orders) throw new Error('The order store is not open.');
    const { error } = await shown.orders.bulkInsert(sales);
    expect(error).toEqual([]);
    await vi.waitFor(() => expect(shown.enabled && shown.recent).toHaveLength(Math.min(50, sales.length)));
  }
  if (allowed) fireEvent.click(screen.getByTestId('order-modal-tabs-tab-edit'));
  return (lock?: 'offline' | 'storage' | 'denied', source?: typeof history) => rerender(tree(lock, source));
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
  getOrders.mockResolvedValue([{ ...order, totalMinor: 900 }]);
  await openOrder();
  const amounts = () => ['order-modal-total-total', 'order-modal-payment'].map(id => screen.getByTestId(id).textContent);
  expect(amounts()).toEqual(['Total$6.00', 'Cash$6.00']);
  await typeNote();
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change]]);
  expect(note().value).toBe('Side door');
  expect(save().getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('order-modal-tabs-tab-view'));
  expect(amounts()).toEqual(['Total$6.00', 'Cash$6.00']);
  expect(getOrders).not.toHaveBeenCalled();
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

const billing = { firstName: 'Ada', lastName: 'Byron', city: 'London', country: 'GB', email: 'ada@example.com' };
const shipping = { firstName: 'Ada', lastName: 'Byron', city: 'Leeds' };
const snapshot: OrderEditSnapshot = { customerNote: 'Front door', billingAddress: billing, shippingAddress: shipping };
const paris = { ...billing, city: 'Paris' };
const ada: StoreOrder = { ...order, customer: { name: 'Ada Byron', email: billing.email } };
const NOT_READ = 'Saved, but this order could not be read again. What you see may be out of date. Press Sync.';

type AddressRow = 'billing' | 'shipping';
const field = (row: AddressRow, part: string) => screen.getByTestId(`order-edit-form-${row}-fields-${part}`) as HTMLInputElement;
const type = (row: AddressRow, part: string, value: string) => fireEvent.change(field(row, part), { target: { value } });
function pick(row: AddressRow, part: 'country' | 'state', value: string) {
  fireEvent.click(field(row, part));
  fireEvent.click(screen.getByTestId(`order-edit-form-${row}-fields-${part}-${value}`));
}
const saveOf = (row: AddressRow) => screen.getByTestId(`order-edit-form-${row}-save`);
const pressSaveOf = (row: AddressRow) => act(async () => { fireEvent.click(saveOf(row)); });
const text = (id: string) => screen.getByTestId(id).textContent;
const toasts = () => getToasts().map(({ type, title }) => ({ type, title }));
const updates = () => update.mock.calls.map(call => call[2]);

async function openAddresses(listed = ada, list = onePage(listed)) {
  read.mockResolvedValue(snapshot);
  const redraw = await openOrder(true, listed, list);
  await screen.findByTestId('order-edit-form-billing-fields-city');
  return redraw;
}
const willSave = (values: OrderEditSnapshot) => update.mockResolvedValueOnce({ status: 'saved', snapshot: { ...snapshot, ...values } });

test('a billing address is saved and the order read again is shown', async () => {
  const to = { ...paris, firstName: 'Grace' };
  willSave({ billingAddress: to });
  getOrders.mockResolvedValue([{ ...ada, customer: { name: 'Grace Byron', email: billing.email } }]);
  await openAddresses();
  expect(text('order-modal-customer')).toContain('Ada Byron');
  type('billing', 'city', 'Paris');
  type('billing', 'firstName', 'Grace');
  await pressSaveOf('billing');
  expect(update.mock.calls).toEqual([[context, '901', { field: 'billingAddress', from: billing, to }]]);
  // The order read again carries no addresses here, so the View tab draws its customer's name and email alone.
  expect(text('order-modal-customer')).toContain('Grace Byron');
  expect(text('history-901-customer')).toContain('Grace Byron');
  expect(text('order-modal-total-total')).toBe('Total$6.00');
  expect(toasts()).toEqual([]);
});

test('a pending order the store calculated again shows its new total in the sheet and the list', async () => {
  const pending: StoreOrder = { ...ada, status: 'pending', payments: [] };
  willSave({ billingAddress: { ...billing, country: 'FR' } });
  getOrders.mockResolvedValue([{ ...pending, taxMinor: 120, totalMinor: 720 }]);
  await openAddresses(pending);
  expect(text('history-901-total')).toContain('$6.00');
  pick('billing', 'country', 'FR');
  await pressSaveOf('billing');
  expect(text('order-modal-total-tax')).toBe('Tax$1.20');
  expect(text('order-modal-total-total')).toBe('Total$7.20');
  expect(text('history-901-total')).toContain('$7.20');
});

type Address = NonNullable<OrderEditSnapshot['billingAddress']>;
const { country: _country, ...noCountry } = billing;
test.each<[string, AddressRow, Address, ['country' | 'state', string][], Address]>([
  ['another country is picked', 'billing', billing, [['country', 'FR']], { ...billing, country: 'FR' }],
  ['another country drops the state it does not have', 'billing', { ...billing, country: 'US', state: 'CA' },
    [['country', 'CA']], { ...billing, country: 'CA' }],
  ['a country and then its state are picked', 'shipping', shipping, [['country', 'US'], ['state', 'CA']],
    { ...shipping, country: 'US', state: 'CA' }],
  ['No country empties the country', 'billing', billing, [['country', '']], noCountry],
])('157p %s', async (_, row, from, picks, to) => {
  const name = row === 'billing' ? 'billingAddress' : 'shippingAddress';
  read.mockResolvedValue({ ...snapshot, [name]: from });
  willSave({ [name]: to });
  await openOrder(true, ada);
  await screen.findByTestId('order-edit-form-billing-fields-city');
  for (const [part, value] of picks) pick(row, part, value);
  await pressSaveOf(row);
  // Strict: a key left as undefined is not a key left out.
  expect(updates()).toStrictEqual([{ field: name, from, to }]);
});

test('157p codes the list does not have are shown and kept', async () => {
  const from = { ...billing, country: 'ZZ', state: 'Q1' };
  read.mockResolvedValue({ ...snapshot, billingAddress: from });
  willSave({ billingAddress: { ...from, city: 'Paris' } });
  await openOrder(true, ada);
  await screen.findByTestId('order-edit-form-billing-fields-city');
  expect(field('billing', 'country').textContent).toBe('ZZ');
  expect(field('billing', 'state').value).toBe('Q1');
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(updates()).toStrictEqual([{ field: 'billingAddress', from, to: { ...from, city: 'Paris' } }]);
});

test("157p a state its country's list does not have is shown in the picker and kept", async () => {
  const from = { ...billing, country: 'US', state: 'Q1' };
  read.mockResolvedValue({ ...snapshot, billingAddress: from });
  willSave({ billingAddress: { ...from, city: 'Paris' } });
  await openOrder(true, ada);
  await screen.findByTestId('order-edit-form-billing-fields-city');
  expect(field('billing', 'country').textContent).toBe('United States (US)');
  expect(field('billing', 'state').textContent).toBe('Q1');
  // The picker, not a text input: it opens a list, and Q1 is not in it.
  expect(field('billing', 'state').tagName).not.toBe('INPUT');
  fireEvent.click(field('billing', 'state'));
  expect(screen.getByTestId('order-edit-form-billing-fields-state-CA')).toBeTruthy();
  expect(screen.queryByTestId('order-edit-form-billing-fields-state-Q1')).toBeNull();
  fireEvent.click(field('billing', 'state'));
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(updates()).toStrictEqual([{ field: 'billingAddress', from, to: { ...from, city: 'Paris' } }]);
});

test('157p offline the country list does not open', async () => {
  const redraw = await openAddresses();
  redraw('offline');
  expect(field('billing', 'country').textContent).toBe('United Kingdom (UK)');
  expect(field('billing', 'country').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(field('billing', 'country'));
  expect(screen.queryByTestId('order-edit-form-billing-fields-country-FR')).toBeNull();
  redraw();
  fireEvent.click(field('billing', 'country'));
  expect(screen.getByTestId('order-edit-form-billing-fields-country-FR')).toBeTruthy();
});

test('a shipping address is saved without an email', async () => {
  const to = { ...shipping, city: 'York' };
  willSave({ shippingAddress: to });
  await openAddresses();
  expect(screen.queryByTestId('order-edit-form-shipping-fields-email')).toBeNull();
  type('shipping', 'city', 'York');
  await pressSaveOf('shipping');
  expect(updates()).toEqual([{ field: 'shippingAddress', from: shipping, to }]);
  expect(updates()[0].to).not.toHaveProperty('email');
});

test('a saved address whose order cannot be read again says so once', async () => {
  willSave({ billingAddress: paris });
  getOrders.mockRejectedValue(new Error('Disconnected'));
  const redraw = await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  redraw();
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
  expect(text('order-modal-customer')).toContain('Ada Byron');
  expect(text('order-modal-total-total')).toBe('Total$6.00');
  expect(text('history-901-total')).toContain('$6.00');
  expect(field('billing', 'city').value).toBe('Paris');
  expect(saveOf('billing').getAttribute('aria-disabled')).toBe('true');
  expect(screen.queryByTestId('order-edit-form-billing-error')).toBeNull();
});

test('an address that was not saved never reads as saved when the order cannot be read either', async () => {
  update.mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce({ status: 'conflict', snapshot });
  getOrders.mockRejectedValue(new Error('Disconnected'));
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-edit-form-billing-error')).toBe('Could not save. Check the connection and try again.');
  await pressSaveOf('billing');
  expect(getOrders).toHaveBeenCalledTimes(2);
  expect(toasts()).toEqual([]);
});

test('a refused address says why and keeps what was typed', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'order_state', message: 'This order is closed' });
  getOrders.mockResolvedValue([{ ...ada, totalMinor: 900 }]);
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-edit-form-billing-error')).toBe('This order is closed');
  expect(field('billing', 'city').value).toBe('Paris');
  expect(getOrders).not.toHaveBeenCalled();
  expect(text('order-modal-total-total')).toBe('Total$6.00');
});

test('an address changed on the store is not overwritten unseen', async () => {
  const theirs = { ...billing, city: 'Bath' };
  update.mockResolvedValueOnce({ status: 'conflict', snapshot: { ...snapshot, billingAddress: theirs } });
  willSave({ billingAddress: paris });
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-edit-form-billing-conflict')).toContain('Changed in the store since you opened it');
  expect(text('order-edit-form-billing-conflict')).toContain('Bath');
  await pressSaveOf('billing');
  expect(updates()).toEqual([{ field: 'billingAddress', from: billing, to: paris }, { field: 'billingAddress', from: theirs, to: paris }]);
});

test('a typed note outlives the save of an address', async () => {
  willSave({ billingAddress: paris });
  getOrders.mockResolvedValue([{ ...ada, totalMinor: 900 }]);
  await openAddresses();
  await typeNote();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-modal-total-total')).toBe('Total$9.00');
  expect(note().value).toBe('Side door');
  expect(save().getAttribute('aria-disabled')).not.toBe('true');
});

test('a Sync after the save keeps its newer order', async () => {
  willSave({ billingAddress: paris });
  getOrders.mockResolvedValue([{ ...ada, totalMinor: 700 }]);
  sync.mockResolvedValue({ ...ada, totalMinor: 900 });
  const redraw = await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-modal-total-total')).toBe('Total$7.00');
  await act(async () => { fireEvent.click(screen.getByTestId('order-modal-sync')); });
  redraw();
  expect(text('order-modal-total-total')).toBe('Total$9.00');
  expect(text('history-901-total')).toContain('$9.00');
});

test('offline locks both addresses', async () => {
  const redraw = await openAddresses();
  for (const row of ['billing', 'shipping'] as const) type(row, 'city', 'Paris');
  redraw('offline');
  for (const row of ['billing', 'shipping'] as const) {
    expect(field(row, 'city').readOnly).toBe(true);
    expect(saveOf(row).getAttribute('aria-disabled')).toBe('true');
    await pressSaveOf(row);
  }
  expect(update).not.toHaveBeenCalled();
});

const disabled = (id: string) => screen.getByTestId(id).getAttribute('aria-disabled') === 'true';
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)); });
const totals = () => [text('order-modal-total-total'), text('history-901-total')];
/** The next call of `mock` waits until the test answers it. */
function hold<T>(mock: { mockImplementationOnce(run: () => Promise<T>): unknown }) {
  let answer!: (value: T) => void;
  mock.mockImplementationOnce(() => new Promise<T>(resolve => { answer = resolve; }));
  return (value: T) => act(async () => { answer(value); });
}

/** The order as the store held it at `time`; every call makes a new copy, as every read does. */
const dated = (time: string, totalMinor: number, more: Partial<StoreOrder> = {}): StoreOrder =>
  ({ ...ada, modifiedAt: `2026-10-15T${time}:00.000Z`, totalMinor, ...more });
const both = (total: string) => [`Total${total}`, expect.stringContaining(total)];
const saveCity = async (city: string) => { type('billing', 'city', city); await pressSaveOf('billing'); };

test.each(['dialog-footer-close', 'order-modal-close', 'Escape', 'order-modal-receipt'])(
  '%s asks before leaving a typed note', async action => {
    await openOrder();
    await typeNote();
    if (action === 'Escape') fireEvent.keyDown(note(), { key: 'Escape' });
    else await press(action);
    expect(screen.getByTestId('order-modal')).not.toBeNull();
    expect(screen.queryByTestId('receipt-print-area')).toBeNull();
    const question = screen.getByTestId('order-unsaved');
    expect(question.contains(screen.getByText('Leave without saving?'))).toBe(true);
    expect(question.contains(screen.getByText('Not saved yet: note.'))).toBe(true);
    expect(text('order-unsaved-keep')).toBe('Keep editing');
    expect(text('order-unsaved-leave')).toBe('Leave without saving');
    expect(update).not.toHaveBeenCalled();
  });

test.each(['Keep editing', 'Escape'])('%s dismisses the question and keeps the note ready to save', async action => {
  await openOrder();
  await typeNote();
  await press('dialog-footer-close');
  const question = screen.getByTestId('order-unsaved');
  if (action === 'Escape') fireEvent.keyDown(question, { key: 'Escape' });
  else await press('order-unsaved-keep');
  expect(screen.queryByTestId('order-unsaved')).toBeNull();
  expect(note().value).toBe('Side door');
  expect(update).not.toHaveBeenCalled();
  await pressSave();
  expect(updates()).toEqual([change]);
  expect(save().getAttribute('aria-disabled')).toBe('true');
});

test.each(['dialog-footer-close', 'order-modal-receipt'])('Leave without saving follows %s', async action => {
  await openOrder();
  await typeNote();
  await press(action);
  await press('order-unsaved-leave');
  expect(screen.queryByTestId('order-unsaved')).toBeNull();
  expect(screen.queryByTestId('order-modal')).toBeNull();
  if (action === 'order-modal-receipt') expect(text('receipt-print-area')).toContain('$6.00');
  else expect(screen.queryByTestId('receipt-print-area')).toBeNull();
  expect(update).not.toHaveBeenCalled();
});

test('the question lists the note and billing address in form order', async () => {
  await openAddresses();
  type('billing', 'city', 'Paris');
  await typeNote();
  await press('dialog-footer-close');
  expect(text('order-unsaved')).toContain('Not saved yet: note, billing address.');
});

test.each(['untouched', 'typed back', 'saved'])('Close leaves an order with a note %s without asking', async state => {
  await openOrder();
  await screen.findByTestId('order-edit-form-note-input');
  if (state !== 'untouched') await typeNote();
  if (state === 'typed back') fireEvent.change(note(), { target: { value: 'Front door' } });
  if (state === 'saved') await pressSave();
  await press('dialog-footer-close');
  expect(screen.queryByTestId('order-unsaved')).toBeNull();
  expect(screen.queryByTestId('order-modal')).toBeNull();
  expect(updates()).toEqual(state === 'saved' ? [change] : []);
});

test.each(['refused', 'conflict', 'rejected', 'saved'])('Close during a note save, then %s', async outcome => {
  const answer = Promise.withResolvers<OrderEditResult>();
  update.mockReturnValueOnce(answer.promise);
  await openOrder();
  await typeNote();
  await pressSave();
  expect(updates()).toEqual([change]);
  await press('dialog-footer-close');
  expect(screen.queryByTestId('order-unsaved')).toBeNull();
  expect(screen.queryByTestId('order-modal')).toBeNull();
  expect(getToasts()).toEqual([]);
  await act(async () => {
    if (outcome === 'rejected') answer.reject(new Error('Disconnected'));
    else if (outcome === 'refused') answer.resolve({ status: 'refused', code: 'forbidden', message: 'Not allowed' });
    else if (outcome === 'conflict') answer.resolve({ status: 'conflict', snapshot: { customerNote: 'Back door' } });
    else answer.resolve({ status: 'saved', snapshot: { customerNote: 'Side door' } });
  });
  expect(getToasts()).toEqual(outcome === 'saved' ? [] : [expect.objectContaining({
    type: 'error', title: 'Order #901: the note was not saved.', description: 'Open the order again to check it.',
  })]);
});

test('while the note saves the question names only the unsaved billing address', async () => {
  const answerSave = hold(update);
  await openAddresses();
  type('billing', 'city', 'Paris');
  await typeNote();
  await pressSave();
  expect(updates()).toEqual([change]);
  await press('dialog-footer-close');
  expect(text('order-unsaved')).toContain('Not saved yet: billing address.');
  await answerSave({ status: 'saved', snapshot: { ...snapshot, customerNote: 'Side door' } });
});

test('the question goes when the order is gone at the store', async () => {
  const answer = hold(update);
  await openAddresses();
  type('billing', 'city', 'Paris');
  await typeNote();
  await pressSaveOf('billing');
  await press('dialog-footer-close');
  expect(text('order-unsaved')).toContain('Not saved yet: note.');
  await answer({ status: 'refused', code: 'not_found' });
  expect(screen.queryByTestId('order-unsaved')).toBeNull();
  expect(screen.getByTestId('order-modal')).not.toBeNull();
  expect(screen.getByTestId('order-edit-not-found')).not.toBeNull();
});

test('losing the Edit tab with a typed note asks nothing', async () => {
  const redraw = await openOrder();
  await typeNote();
  redraw('denied');
  expect(screen.queryByTestId('order-modal-tabs-tab-edit')).toBeNull();
  await press('dialog-footer-close');
  expect(screen.queryByTestId('order-unsaved')).toBeNull();
  expect(screen.queryByTestId('order-modal')).toBeNull();
});

test('a refused note still counts as not saved', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'forbidden', message: 'Not allowed' });
  await openOrder();
  await typeNote();
  await pressSave();
  expect(note().value).toBe('Side door');
  await press('dialog-footer-close');
  expect(text('order-unsaved')).toContain('Not saved yet: note.');
  expect(screen.getByTestId('order-modal')).not.toBeNull();
});

test('a refused note while editing shows the error in the form without a toast', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'forbidden', message: 'Not allowed' });
  await openOrder();
  await typeNote();
  await pressSave();
  expect(text('order-edit-form-note-error')).toBe('Not allowed');
  expect(toasts()).toEqual([]);
});

test('a saved note does not repeat the warning from a failed order read after an address save', async () => {
  willSave({ billingAddress: paris });
  willSave({ billingAddress: paris, customerNote: 'Side door' });
  getOrders.mockRejectedValue(new Error('Disconnected'));
  await openAddresses();
  await saveCity('Paris');
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
  dismissToast();
  await typeNote();
  await pressSave();
  expect(updates()[1]).toEqual(change);
  expect(save().getAttribute('aria-disabled')).toBe('true');
  expect(getOrders).toHaveBeenCalledTimes(1);
  expect(toasts()).toEqual([]);
});

test('a billing address without an email can get one', async () => {
  const { email: _none, ...bare } = billing;
  read.mockResolvedValue({ ...snapshot, billingAddress: bare });
  willSave({ billingAddress: billing });
  await openOrder();
  await screen.findByTestId('order-edit-form-billing-fields-city');
  expect(field('billing', 'email').value).toBe('');
  type('billing', 'email', 'ada@example.com');
  await pressSaveOf('billing');
  expect(updates()).toEqual([{ field: 'billingAddress', from: bare, to: billing }]);
});

test('an email the store removed is still seen after a conflict and can be cleared', async () => {
  const { email: _removed, ...theirs } = billing;
  update.mockResolvedValueOnce({ status: 'conflict', snapshot: { ...snapshot, billingAddress: theirs } });
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-edit-form-billing-conflict')).toContain('Email: (empty)');
  expect(field('billing', 'email').value).toBe('ada@example.com');
  type('billing', 'email', '');
  await pressSaveOf('billing');
  expect(updates()[1]).toEqual({ field: 'billingAddress', from: theirs, to: { ...theirs, city: 'Paris' } });
  expect(updates()[1].to).not.toHaveProperty('email');
});

test('a Sync asked for before a save never brings the older order back', async () => {
  const answerSync = hold(sync);
  willSave({ billingAddress: paris });
  getOrders.mockResolvedValue([dated('10:05', 900)]);
  await openAddresses(dated('10:00', 600));
  await press('order-modal-sync');
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(totals()).toEqual(['Total$9.00', expect.stringContaining('$9.00')]);
  await answerSync(dated('10:00', 600));
  expect(totals()).toEqual(['Total$9.00', expect.stringContaining('$9.00')]);
  expect(toasts()).toEqual([]);
  expect(disabled('order-modal-sync')).toBe(false);
});

test('a Sync asked for before a refused save is still shown', async () => {
  const answerSync = hold(sync);
  update.mockResolvedValueOnce({ status: 'refused', code: 'order_state', message: 'This order is closed' });
  await openAddresses();
  await press('order-modal-sync');
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(update).toHaveBeenCalledTimes(1);
  expect(text('order-edit-form-billing-error')).toBe('This order is closed');
  await answerSync({ ...ada, totalMinor: 700 });
  expect(totals()).toEqual(['Total$7.00', expect.stringContaining('$7.00')]);
});

test('Receipt and Sync wait for the address being saved, and the receipt has the new total', async () => {
  const answerSave = hold(update);
  getOrders.mockResolvedValue([{ ...ada, totalMinor: 900 }]);
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(['order-modal-receipt', 'order-modal-sync', 'dialog-footer-close', 'order-modal-close'].map(disabled)).toEqual([true, true, false, false]);
  await press('order-modal-receipt');
  expect(screen.queryByTestId('receipt-print-area')).toBeNull();
  await answerSave({ status: 'saved', snapshot: { ...snapshot, billingAddress: paris } });
  expect(['order-modal-receipt', 'order-modal-sync'].map(disabled)).toEqual([false, false]);
  await press('order-modal-receipt');
  expect(text('receipt-print-area')).toContain('$9.00');
});

test('a save that outlives its closed sheet neither frees nor blocks the next one', async () => {
  const [answerFirst, answerSecond] = [hold(update), hold(update)];
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  await press('dialog-footer-close');
  await press('history-open-901');
  await press('order-modal-tabs-tab-edit');
  await screen.findByTestId('order-edit-form-billing-fields-city');
  type('billing', 'city', 'Rome');
  await pressSaveOf('billing');
  await answerFirst({ status: 'saved', snapshot: { ...snapshot, billingAddress: paris } });
  expect(disabled('order-modal-receipt')).toBe(true);
  await answerSecond({ status: 'refused', code: 'order_state' });
  expect(disabled('order-modal-receipt')).toBe(false);
});

test('a save that throws gives Receipt and Sync back', async () => {
  update.mockRejectedValueOnce(new Error('Disconnected'));
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(text('order-edit-form-billing-error')).toBe('Could not save. Check the connection and try again.');
  expect(['order-modal-receipt', 'order-modal-sync'].map(disabled)).toEqual([false, false]);
});

test('an address the store already had also says once that the order could not be read', async () => {
  update.mockResolvedValueOnce({ status: 'already', snapshot: { ...snapshot, billingAddress: paris } });
  getOrders.mockRejectedValue(new Error('Disconnected'));
  await openAddresses();
  type('billing', 'city', 'Paris');
  await pressSaveOf('billing');
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
});

test('each save followed by a failed order read warns the cashier', async () => {
  willSave({ billingAddress: paris });
  willSave({ billingAddress: { ...billing, city: 'Rome' } });
  getOrders.mockRejectedValue(new Error('Disconnected'));
  await openAddresses();
  await saveCity('Paris');
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
  dismissToast();
  expect(toasts()).toEqual([]);
  await saveCity('Rome');
  expect(update).toHaveBeenCalledTimes(2);
  expect(getOrders).toHaveBeenCalledTimes(2);
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
});

test('a second save whose order cannot be read keeps the total of the first', async () => {
  willSave({ billingAddress: paris });
  willSave({ billingAddress: { ...billing, city: 'Rome' } });
  getOrders.mockResolvedValueOnce([{ ...ada, totalMinor: 900 }]).mockRejectedValueOnce(new Error('Disconnected'));
  await openAddresses();
  for (const city of ['Paris', 'Rome']) {
    type('billing', 'city', city);
    await pressSaveOf('billing');
  }
  expect(update).toHaveBeenCalledTimes(2);
  expect(totals()).toEqual(['Total$9.00', expect.stringContaining('$9.00')]);
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
});

for (const first of ['Sync', 'recovery read'] as const) {
  test(`a recovery read older than a Sync never wins when the ${first} answers first`, async () => {
    const [answerRead, answerSync] = [hold(getOrders), hold(sync)];
    update.mockRejectedValueOnce(new Error('Disconnected'));
    await openAddresses(dated('10:00', 600));
    await saveCity('Paris');
    expect(getOrders).toHaveBeenCalledTimes(1);
    await press('order-modal-sync');
    expect(sync).toHaveBeenCalledTimes(1);
    if (first === 'recovery read') await answerRead([dated('10:00', 600)]);
    await answerSync(dated('10:05', 900));
    expect(totals()).toEqual(both('$9.00'));
    if (first === 'Sync') await answerRead([dated('10:00', 600)]);
    expect(totals()).toEqual(both('$9.00'));
    expect(toasts()).toEqual([]);
  });
}

test('a Sync of one order is shown after an address of another was saved', async () => {
  const answerSync = hold(sync);
  const [first, second] = [dated('10:00', 600), dated('10:00', 600, { id: '902', reference: '902' })];
  willSave({ billingAddress: paris });
  getOrders.mockResolvedValue([{ ...second, modifiedAt: '2026-10-15T10:10:00.000Z', totalMinor: 700 }]);
  await openAddresses(first, onePage(first, second));
  await press('order-modal-sync');
  await press('dialog-footer-close');
  await press('history-open-902');
  await press('order-modal-tabs-tab-edit');
  await screen.findByTestId('order-edit-form-billing-fields-city');
  await saveCity('Paris');
  expect(text('order-modal-total-total')).toBe('Total$7.00');
  await answerSync(dated('10:05', 900));
  expect([text('order-modal-total-total'), text('history-902-total')]).toEqual(both('$7.00'));
  expect(text('history-901-total')).toContain('$9.00');
  await press('dialog-footer-close');
  await press('history-open-901');
  expect(totals()).toEqual(both('$9.00'));
});

const second: StoreOrder = { ...ada, id: '902', reference: '902' };
const busy = () => ['order-modal-receipt', 'order-modal-sync'].map(disabled);
/** Closes the open order and opens another one on its Edit tab. */
async function turnTo(id: string) {
  await press('dialog-footer-close');
  expect(screen.queryByTestId('order-modal')).toBeNull();
  await press(`history-open-${id}`);
  await press('order-modal-tabs-tab-edit');
  await screen.findByTestId('order-edit-form-billing-fields-city');
}

test('851 a running save greys Receipt and Sync of its own order only', async () => {
  const answerSave = hold(update);
  await openAddresses(ada, onePage(ada, second));
  await saveCity('Paris');
  expect(busy()).toEqual([true, true]);
  await turnTo('902');
  expect(busy()).toEqual([false, false]);
  await turnTo('901');
  expect(busy()).toEqual([true, true]);
  await answerSave({ status: 'saved', snapshot: { ...snapshot, billingAddress: paris } });
  expect(busy()).toEqual([false, false]);
});

test('851 a running Sync greys its own order only, and its end does not free the Sync of another', async () => {
  const [answerFirst, answerSecond] = [hold(sync), hold(sync)];
  await openAddresses(ada, onePage(ada, second));
  await press('order-modal-sync');
  expect(busy()).toEqual([false, true]);
  await turnTo('902');
  expect(busy()).toEqual([false, false]);
  await press('order-modal-sync');
  expect(sync.mock.calls).toEqual([['901'], ['902']]);
  await answerFirst(ada);
  expect(busy()).toEqual([false, true]);
  await answerSecond(second);
  expect(busy()).toEqual([false, false]);
});

test('851 the end of one save frees its own order and leaves the other one waiting', async () => {
  const [answerFirst, answerSecond] = [hold(update), hold(update)];
  getOrders.mockResolvedValue([second]);
  await openAddresses(ada, onePage(ada, second));
  await saveCity('Paris');
  await turnTo('902');
  await saveCity('Rome');
  expect(busy()).toEqual([true, true]);
  await answerSecond({ status: 'saved', snapshot: { ...snapshot, billingAddress: { ...billing, city: 'Rome' } } });
  expect(busy()).toEqual([false, false]);
  await turnTo('901');
  expect(busy()).toEqual([true, true]);
  await answerFirst({ status: 'refused', code: 'order_state' });
  expect(busy()).toEqual([false, false]);
});

test('851 a press beside the sheet asks before leaving a typed note', async () => {
  await openOrder();
  await typeNote();
  // The scrim has no testID: it is the element before the one that centres the sheet, and its child takes the press.
  const scrim = screen.getByTestId('order-modal').parentElement!.previousElementSibling!.firstElementChild!;
  await act(async () => { fireEvent.click(scrim); });
  expect(text('order-unsaved')).toContain('Not saved yet: note.');
  expect(screen.getByTestId('order-modal')).not.toBeNull();
  expect(note().value).toBe('Side door');
});

// RNW attaches onLayout to the node and jsdom has no ResizeObserver: rows shorter than the list ask for the next page.
type Measured = Element & { __reactLayoutHandler(event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }): void };
const report = (node: Element | null, height: number) =>
  (node as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height } } });

test('a page asked for before a save never brings the older order back to the list or its receipt', async () => {
  const list = vi.fn<(page: number) => Promise<StoreOrderPage>>().mockResolvedValueOnce({ orders: [dated('10:00', 600)], hasMore: true });
  const answerPage = hold(list);
  willSave({ billingAddress: paris });
  getOrders.mockResolvedValue([dated('10:05', 900)]);
  await openAddresses(undefined, list);
  const scroll = screen.getByTestId('orders-scroll');
  await act(async () => { report(scroll.firstElementChild, 300); report(scroll, 600); });
  expect(list.mock.calls.map(([page]) => page)).toEqual([1, 2]);
  await saveCity('Paris');
  expect(totals()).toEqual(both('$9.00'));
  await answerPage({ orders: [dated('10:00', 600), dated('10:00', 500, { id: '902', reference: '902' })], hasMore: false });
  expect(text('history-902-total')).toContain('$5.00');
  expect(totals()).toEqual(both('$9.00'));
  await press('order-modal-receipt');
  expect(text('receipt-print-area')).toContain('$9.00');
});

for (const withSync of [true, false]) {
  test(`a newer page updates the sheet, row and receipt ${withSync ? 'even when an older Sync answers last' : 'without Sync'}`, async () => {
    const list = vi.fn<(page: number) => Promise<StoreOrderPage>>().mockResolvedValueOnce({ orders: [dated('10:00', 600)], hasMore: true });
    const answerPage = hold(list);
    await openAddresses(undefined, list);
    expect(totals()).toEqual(both('$6.00'));
    const scroll = screen.getByTestId('orders-scroll');
    await act(async () => { report(scroll.firstElementChild, 300); report(scroll, 600); });
    expect(list.mock.calls.map(([page]) => page)).toEqual([1, 2]);
    const answerSync = withSync ? hold(sync) : undefined;
    if (answerSync) await press('order-modal-sync');
    expect(sync).toHaveBeenCalledTimes(withSync ? 1 : 0);
    await answerPage({ orders: [dated('10:05', 900)], hasMore: false });
    if (answerSync) await answerSync(dated('10:03', 700));
    expect(totals()).toEqual(both('$9.00'));
    await press('order-modal-receipt');
    expect(text('receipt-print-area')).toContain('$9.00');
  });
}

test('a reload keeps the open sheet and puts its newer order back in the list', async () => {
  const redraw = await openAddresses(dated('10:05', 900));
  const list = vi.fn<(page: number) => Promise<StoreOrderPage>>();
  const answerPage = hold(list);
  redraw(undefined, { list, get: sync });
  expect(list.mock.calls.map(([page]) => page)).toEqual([1]);
  expect(screen.queryByTestId('history-901-total')).toBeNull();
  expect(text('order-modal-total-total')).toBe('Total$9.00');
  await answerPage({ orders: [dated('10:00', 600)], hasMore: false });
  expect(totals()).toEqual(both('$9.00'));
});

test('a page updates another order without changing the open sheet', async () => {
  const second = { id: '902', reference: '902' };
  const list = vi.fn<(page: number) => Promise<StoreOrderPage>>().mockResolvedValueOnce({
    orders: [dated('10:00', 600), dated('10:00', 500, second)], hasMore: true,
  });
  const answerPage = hold(list);
  await openAddresses(undefined, list);
  expect(text('history-902-total')).toContain('$5.00');
  const scroll = screen.getByTestId('orders-scroll');
  await act(async () => { report(scroll.firstElementChild, 300); report(scroll, 600); });
  expect(list.mock.calls.map(([page]) => page)).toEqual([1, 2]);
  await answerPage({ orders: [dated('10:05', 900, second)], hasMore: false });
  expect(text('history-902-total')).toContain('$9.00');
  expect(totals()).toEqual(both('$6.00'));
});

test('a Sync answer that is not known to be older is shown', async () => {
  const undated = (totalMinor: number): StoreOrder => ({ ...ada, totalMinor });
  await openAddresses(dated('10:00', 600));
  // An equal date, none on the incoming copy, none on the held one.
  for (const [answer, total] of [[dated('10:00', 700), '$7.00'], [undated(800), '$8.00'], [dated('09:00', 900), '$9.00']] as const) {
    sync.mockResolvedValueOnce(answer);
    await press('order-modal-sync');
    expect(totals()).toEqual(both(total));
  }
});

test('a refund made at the store is shown by a Sync', async () => {
  await openAddresses(dated('10:00', 600));
  sync.mockResolvedValueOnce(dated('10:05', 600, { status: 'refunded' }));
  await press('order-modal-sync');
  expect([text('order-modal-status'), text('history-901-status')]).toEqual(['Refunded', 'Refunded']);
});

const pending = { value: 'pending', label: 'Pending payment' };
const onHold = { value: 'on-hold', label: 'On hold' };
const cancelled = { value: 'cancelled', label: 'Cancelled' };
const options = [pending, onHold, cancelled];
const pendingOrder = { ...order, clientOrderId: 'sale-901', status: 'pending', payments: [] };
const posPending = { ...pendingOrder, createdVia: 'woocommerce-pos' };
const statusRow = 'order-edit-form-status';
const statuses = () => [text('order-modal-status'), text('history-901-status')];

async function openPending(canEditOrderStatus = true, sales: PosOrder[] = [], listed: StoreOrder = pendingOrder) {
  read.mockResolvedValue({ ...snapshot, status: { ...pending, options } });
  getOrders.mockResolvedValue([{ ...listed, status: 'on-hold' }]);
  const redraw = await openOrder(true, listed, undefined, canEditOrderStatus, sales);
  const picker = canEditOrderStatus && !sales.length && listed.createdVia !== 'woocommerce-pos';
  await screen.findByTestId(picker ? `${statusRow}-select` : statusRow);
  return redraw;
}

async function updateStatus(value: string) {
  await press(`${statusRow}-select`);
  fireEvent.click(await screen.findByTestId(`${statusRow}-select-${value}`));
  expect(text(`${statusRow}-save`)).toBe('Update status');
  await press(`${statusRow}-save`);
}

function expectReadOnly(label: string, reason: string) {
  expect(text(`${statusRow}-value`)).toBe(label);
  expect(text(`${statusRow}-reason`)).toBe(reason);
  expect(screen.queryByTestId(`${statusRow}-select`)).toBeNull();
  expect(screen.queryByTestId(`${statusRow}-save`)).toBeNull();
}

const unsent = 'This till has not finished sending this sale. Its status can be changed after that.';
const refused = 'The store refused this sale. Send it again from Health, Database first.';
const absent = "This till has no record of taking this sale. Its payment may still be waiting on another till or under another cashier, so check there first.";
const sale: PosOrder = {
  id: pendingOrder.clientOrderId, commandId: crypto.randomUUID(), syncStatus: 'pending',
  createdAt: '2026-10-15T10:00:00.000Z', updatedAt: '2026-10-15T10:00:00.000Z',
  currency: 'USD', pricesIncludeTax: false, lines: [], payments: [{ id: 'cash', method: 'cash', amountMinor: 600 }],
  customer: null, subtotalMinor: 600, discountMinor: 0, taxMinor: 0, totalMinor: 600,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
};

test.each([
  sale,
  { ...sale, syncStatus: 'rejected' as const, error: { code: 'store_configuration', message: 'Not set up' } },
])('a $syncStatus sale this till can send blocks status but not the note', async row => {
  await openPending(true, [row]);
  const reason = row.syncStatus === 'rejected' ? refused : unsent;
  await screen.findByText(reason, { selector: `[data-testid="${statusRow}-reason"]` });
  expectReadOnly('Pending payment', reason);
  await typeNote();
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change]]);
});

test('a sale this till cannot read blocks status but not the note', async () => {
  saleRead.fail = true;
  await openPending(true, [{ ...sale, syncStatus: 'applied' }], posPending);
  expectReadOnly('Pending payment', "This till can't check its own sales right now. Try again in a moment.");
  await typeNote();
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change]]);
});

test.each([
  { name: 'no payment', payments: [] },
  { name: 'a $2 payment of $6', payments: [{ ...order.payments[0], amountMinor: 200 }] },
])('a missing POS sale with $name blocks status but not the note', async ({ payments }) => {
  await openPending(true, [], { ...posPending, payments });
  await screen.findByText(absent, { selector: `[data-testid="${statusRow}-reason"]` });
  expectReadOnly('Pending payment', absent);
  await typeNote();
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change]]);
});

test("another cashier's POS sale is missing even when this queue has applied sales", async () => {
  const others = ['sale-902', 'sale-903'].map((id): PosOrder => ({
    ...sale, id, commandId: crypto.randomUUID(), syncStatus: 'applied',
  }));
  await openPending(true, others, { ...posPending, cashierId: '3' });
  await screen.findByText(absent, { selector: `[data-testid="${statusRow}-reason"]` });
  expectReadOnly('Pending payment', absent);
});

test('a missing Completed POS sale keeps the store reason', async () => {
  const value = { value: 'completed', label: 'Completed', options: [] };
  read.mockResolvedValueOnce({ readOnly: { status: { value, reason: 'Not editable from Completed' } } });
  await openOrder(true, { ...order, createdVia: 'woocommerce-pos', clientOrderId: sale.id });
  await screen.findByTestId(statusRow);
  expectReadOnly('Completed', 'Not editable from Completed');
});

test('the permission reason comes first for a missing POS sale', async () => {
  await openPending(false, [], posPending);
  expectReadOnly('Pending payment', "Your account can't change the status of an order.");
});

const underpaid = { ...sale, syncStatus: 'rejected' as const, error: { code: 'underpaid', message: 'Underpaid' } };
const applied = { ...sale, syncStatus: 'applied' as const };

const unsentAddress = 'This till has not finished sending this sale. Its addresses can be changed after that.';
const unsentCustomer = 'This till has not finished sending this sale. Its customer can be changed after that.';
const rejected = { ...sale, syncStatus: 'rejected' as const, error: { code: 'store_configuration', message: 'Not set up' } };
const apart: PosOrder = { ...rejected, subtotalMinor: 1200, totalMinor: 1200, payments: [{ id: 'cash', method: 'cash', amountMinor: 1200 }],
  error: { code: 'invalid_payload', message: 'WooCommerce order #85 totals 13.20 but the till charged 12.00; no payment was recorded on it.',
    data: { orderId: '85', displayId: '85', storeCode: 'total_mismatch', tillMinor: 1200, serverMinor: 1320 } } };
const apartReason = 'Order #85 comes to $13.20 in WooCommerce, but this till charged $12.00, so the store refused this sale. Correct the order in WooCommerce until it comes to $12.00, but do not mark it paid or change its status, then send this sale again. Send again is in Health, under Database.';
const completed = { value: 'completed', label: 'Completed' };
const posOpen = { value: 'pos-open', label: 'Open' };
const partPaid = { value: 'pos-partial', label: 'Partially paid' };
const unreadable = "This till can't check its own sales right now. Try again in a moment.";

test.each([
  { name: 'unsent', listed: pendingOrder, status: pending, rows: [sale], reason: unsentAddress, saveNote: true },
  { name: 'refused', listed: pendingOrder, status: pending, rows: [rejected], reason: refused },
  { name: 'POS sale refused over the total', listed: posPending, status: pending, rows: [apart], reason: apartReason, saveNote: true },
  { name: 'missing POS sale', listed: posPending, status: pending, rows: [], reason: absent },
  { name: 'unreadable POS sale', listed: posPending, status: pending, rows: [applied], fail: true,
    reason: "This till can't check its own sales right now. Try again in a moment." },
  { name: 'unsent on hold', listed: { ...pendingOrder, status: 'on-hold' }, status: onHold, rows: [sale], reason: unsentAddress },
  { name: 'unsent part payment', listed: { ...posPending, status: 'pos-partial' },
    status: { value: 'pos-partial', label: 'Partially paid' }, rows: [sale], reason: unsentAddress },
  { name: 'unsent pending order listed as completed', listed: { ...pendingOrder, status: 'completed' },
    status: pending, rows: [sale], reason: unsentAddress },
  { name: 'unsent open order', listed: { ...posPending, status: 'pos-open' }, status: posOpen, rows: [sale], reason: unsentAddress },
  { name: 'refused open order', listed: { ...posPending, status: 'pos-open' }, status: posOpen, rows: [rejected], reason: refused },
  { name: 'open order refused over the total', listed: { ...posPending, status: 'pos-open' }, status: posOpen, rows: [apart], reason: apartReason },
  { name: 'refused on hold', listed: { ...pendingOrder, status: 'on-hold' }, status: onHold, rows: [rejected], reason: refused },
  { name: 'refused part payment', listed: { ...posPending, status: 'pos-partial' }, status: partPaid, rows: [rejected], reason: refused },
  { name: 'missing POS sale on hold', listed: { ...posPending, status: 'on-hold' }, status: onHold, rows: [], reason: absent },
  { name: 'missing POS sale on a part payment', listed: { ...posPending, status: 'pos-partial' }, status: partPaid, rows: [], reason: absent },
  { name: 'unreadable POS sale on hold', listed: { ...posPending, status: 'on-hold' }, status: onHold, rows: [applied], fail: true, reason: unreadable },
  { name: 'unreadable POS sale on a part payment', listed: { ...posPending, status: 'pos-partial' }, status: partPaid, rows: [applied],
    fail: true, reason: unreadable },
  { name: 'online order refused over the total', listed: pendingOrder, status: pending, rows: [apart], reason: apartReason },
])('the customer and both addresses are read-only for $name', async ({ listed, status, rows, reason, fail, saveNote }) => {
  saleRead.fail = !!fail;
  read.mockResolvedValueOnce({ ...snapshot, customer: originalCustomer, status: { ...status, options } });
  await openOrder(true, listed, undefined, true, rows);
  await screen.findByText(reason, { selector: '[data-testid="order-edit-form-billing-reason"]' });
  expect(text(`${customerRow}-value`)).toBe(lovelace.name);
  expect(text(`${customerRow}-reason`)).toBe(reason === unsentAddress ? unsentCustomer : reason);
  expect(screen.queryByTestId(customerSelect)).toBeNull();
  expect(screen.queryByTestId(customerSave)).toBeNull();
  if (reason === apartReason) expectReadOnly(status.label, reason);
  for (const row of ['billing', 'shipping']) {
    const id = `order-edit-form-${row}`;
    expect(text(`${id}-value`)).toBe(row === 'billing' ? 'London, GB' : 'Leeds');
    expect(text(`${id}-reason`)).toBe(reason);
    expect(screen.queryAllByTestId(new RegExp(`^${id}-fields-`))).toHaveLength(0);
    expect(screen.queryByTestId(`${id}-save`)).toBeNull();
  }
  if (saveNote) {
    await typeNote();
    await pressSave();
    expect(update.mock.calls).toEqual([[context, '901', change]]);
  }
});

const permission = "Your account can't change the status of an order.";
test.each([
  { name: 'applied POS sale', listed: posPending, status: pending, rows: [applied] },
  { name: 'online order without a sale', listed: pendingOrder, status: pending, rows: [] },
  { name: 'online order with an unreadable queue', listed: pendingOrder, status: pending, rows: [applied], fail: true },
  { name: 'completed POS order without a sale', listed: posPending, status: completed, rows: [], reason: absent },
  { name: 'open POS order without a sale', listed: posPending, status: posOpen, rows: [], reason: absent },
  { name: 'open POS order with an unreadable queue', listed: posPending, status: posOpen, rows: [applied], fail: true, reason: unreadable },
  { name: 'open POS order whose sale was sent', listed: posPending, status: posOpen, rows: [applied] },
  { name: 'completed POS order with an unsent sale', listed: posPending, status: completed, rows: [sale], reason: unsent },
  { name: 'applied POS sale without status permission', listed: posPending, status: pending, rows: [applied],
    reason: permission, allowed: false },
])('both cities can be saved ($name)', async ({ listed, status, rows, fail, reason, allowed = true }) => {
  saleRead.fail = !!fail;
  const current = { ...listed, status: status.value };
  const value = { ...status, options };
  read.mockResolvedValueOnce({ ...snapshot, status: value });
  getOrders.mockResolvedValue([current]);
  await openOrder(true, current, undefined, allowed, rows);
  if (reason) await screen.findByText(reason, { selector: `[data-testid="${statusRow}-reason"]` });
  await screen.findByTestId('order-edit-form-billing-fields-city');
  if (!allowed) {
    expect(text('order-edit-form-billing')).not.toContain(permission);
    expect(text('order-edit-form-shipping')).not.toContain(permission);
  }
  const york = { ...shipping, city: 'York' };
  willSave({ status: value, billingAddress: paris });
  willSave({ status: value, billingAddress: paris, shippingAddress: york });
  await saveCity('Paris');
  type('shipping', 'city', 'York');
  await pressSaveOf('shipping');
  expect(updates()).toEqual([
    { field: 'billingAddress', from: billing, to: paris },
    { field: 'shippingAddress', from: shipping, to: york },
  ]);
});

function expectUnsentRows() {
  for (const row of ['billing', 'shipping']) {
    expect(text(`order-edit-form-${row}-reason`)).toBe(unsentAddress);
    expect(screen.queryAllByTestId(new RegExp(`^order-edit-form-${row}-fields-`))).toHaveLength(0);
  }
  expect(text(`${customerRow}-reason`)).toBe(unsentCustomer);
  expect(screen.queryByTestId(customerSelect)).toBeNull();
}

test('an answer without a status keeps the customer and both addresses read-only while the sale waits', async () => {
  read.mockResolvedValueOnce({ ...snapshot, customer: originalCustomer });
  await openOrder(true, pendingOrder, undefined, true, [sale]);
  await screen.findByText(unsentAddress, { selector: '[data-testid="order-edit-form-billing-reason"]' });
  expect(screen.queryByTestId(statusRow)).toBeNull();
  expectUnsentRows();
});

test('without status permission the addresses and the customer still give the waiting sale as the reason', async () => {
  read.mockResolvedValueOnce({ ...snapshot, customer: originalCustomer, status: { ...pending, options } });
  await openOrder(true, pendingOrder, undefined, false, [sale]);
  await screen.findByText(unsentAddress, { selector: '[data-testid="order-edit-form-billing-reason"]' });
  expectReadOnly('Pending payment', permission);
  expectUnsentRows();
});

test.each([pending, posOpen])('a city can be saved as soon as the sale is sent with Edit open ($label)', async status => {
  const current = { ...posPending, status: status.value };
  const value = { ...status, options };
  read.mockResolvedValueOnce({ ...snapshot, customer: originalCustomer, status: value });
  getOrders.mockResolvedValue([current]);
  await openOrder(true, current, undefined, true, [sale]);
  await screen.findByText(unsentAddress, { selector: '[data-testid="order-edit-form-billing-reason"]' });
  expectUnsentRows();
  if (!shown.enabled || !shown.orders) throw new Error('The order store is not open.');
  const row = await shown.orders.findOne(sale.id).exec();
  await row!.incrementalPatch({ syncStatus: 'applied' });
  await screen.findByTestId('order-edit-form-billing-fields-city');
  willSave({ status: value, billingAddress: paris });
  await saveCity('Paris');
  expect(updates()).toEqual([{ field: 'billingAddress', from: billing, to: paris }]);
});

test('the store reasons for both addresses come before the unsent sale reason', async () => {
  read.mockResolvedValueOnce({ status: { ...pending, options }, readOnly: {
    billingAddress: { value: billing, reason: 'Billing is read-only' },
    shippingAddress: { value: shipping, reason: 'Shipping is read-only' },
  } });
  await openPending(true, [sale]);
  await screen.findByText(unsent);
  expect(text('order-edit-form-billing-reason')).toBe('Billing is read-only');
  expect(text('order-edit-form-shipping-reason')).toBe('Shipping is read-only');
});

test.each([
  { name: 'rejected permanently', rows: [underpaid], listed: pendingOrder },
  { name: 'applied', rows: [applied], listed: pendingOrder },
  { name: 'absent', rows: [], listed: pendingOrder },
  { name: 'unreadable', rows: [], listed: pendingOrder, fail: true },
  { name: 'rejected permanently for a POS order', rows: [underpaid], listed: posPending },
  { name: 'applied for a POS order', rows: [applied], listed: posPending },
])('status can be changed when the local sale is $name', async ({ rows, listed, fail }) => {
  saleRead.fail = !!fail;
  await openPending(true, rows, listed);
  await screen.findByTestId(`${statusRow}-select`);
  await updateStatus('on-hold');
  expect(updates()).toEqual([{ field: 'status', from: 'pending', to: 'on-hold' }]);
});

test('a pending sale still blocks status behind 50 newer sales', async () => {
  const newer = Array.from({ length: 50 }, (_, i): PosOrder => ({
    ...sale, id: `newer-${i}`, commandId: crypto.randomUUID(), syncStatus: 'applied', createdAt: '2026-10-15T11:00:00.000Z',
  }));
  await openPending(true, [sale, ...newer]);
  expect(shown.enabled && shown.recent.map(row => row.id)).not.toContain(sale.id);
  await screen.findByText(unsent);
  expectReadOnly('Pending payment', unsent);
});

test('the status can be saved as soon as the sale is sent with Edit open', async () => {
  await openPending(true, [sale]);
  await screen.findByText(unsent);
  expectReadOnly('Pending payment', unsent);
  if (!shown.enabled || !shown.orders) throw new Error('The order store is not open.');
  const row = await shown.orders.findOne(sale.id).exec();
  await row!.incrementalPatch({ syncStatus: 'applied' });
  await screen.findByTestId(`${statusRow}-select`);
  await updateStatus('on-hold');
  expect(updates()).toEqual([{ field: 'status', from: 'pending', to: 'on-hold' }]);
});

test('the permission reason comes first while the sale is being sent', async () => {
  await openPending(false, [sale]);
  expectReadOnly('Pending payment', "Your account can't change the status of an order.");
});

test.each([false, true])('Update status refreshes View and the list with a draft note %s', async draft => {
  await openPending();
  willSave({ status: { ...onHold, options } });
  if (draft) await typeNote();
  await updateStatus('on-hold');
  expect(update.mock.calls).toEqual([[context, '901', { field: 'status', from: 'pending', to: 'on-hold' }]]);
  expect(statuses()).toEqual(['On hold', 'On hold']);
  if (draft) expect(note().value).toBe('Side door');
});

test('Receipt and Sync wait for the status being saved', async () => {
  const answerSave = hold(update);
  await openPending();
  getOrders.mockResolvedValueOnce([{ ...pendingOrder, status: 'on-hold', totalMinor: 900 }]);
  await updateStatus('on-hold');
  expect(['order-modal-receipt', 'order-modal-sync', 'dialog-footer-close', 'order-modal-close'].map(disabled)).toEqual([true, true, false, false]);
  await press('order-modal-receipt');
  expect(screen.queryByTestId('receipt-print-area')).toBeNull();
  await answerSave({ status: 'saved', snapshot: { ...snapshot, status: { ...onHold, options } } });
  expect(['order-modal-receipt', 'order-modal-sync'].map(disabled)).toEqual([false, false]);
  await press('order-modal-receipt');
  expect(text('receipt-print-area')).toContain('$9.00');
});

test('an unavailable status is explained and cannot be picked', async () => {
  const unavailable = [{ ...cancelled, reason: 'Refund the payment first' }];
  read.mockResolvedValueOnce({ status: { ...pending, options, unavailable } });
  await openPending();
  expect(text(`${statusRow}-unavailable-cancelled`)).toBe('Cancelled: Refund the payment first');
  await press(`${statusRow}-select`);
  await screen.findByTestId(`${statusRow}-select-on-hold`);
  expect(screen.queryByTestId(`${statusRow}-select-cancelled`)).toBeNull();
});

test.each([true, false])('Completed keeps the store reason with status permission %s', async allowed => {
  const value = { value: 'completed', label: 'Completed', options: [] };
  read.mockResolvedValueOnce({ readOnly: { status: { value, reason: 'Not editable from Completed' } } });
  await openOrder(true, order, undefined, allowed);
  await screen.findByTestId(statusRow);
  expectReadOnly('Completed', 'Not editable from Completed');
});

test('without status permission the note can still be saved', async () => {
  await openPending(false);
  expectReadOnly('Pending payment', "Your account can't change the status of an order.");
  await typeNote();
  await pressSave();
  expect(update.mock.calls).toEqual([[context, '901', change]]);
});

test('a refused status says why and leaves View and the list alone', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'order_state', message: 'Order is closed' });
  await openPending();
  await updateStatus('on-hold');
  expect(text(`${statusRow}-error`)).toBe('Order is closed');
  expect(statuses()).toEqual(['Pending payment', 'Pending payment']);
});

test('a disconnected status save keeps View and the list unchanged and can be tried again', async () => {
  update.mockRejectedValueOnce(new Error('Disconnected'));
  await openPending();
  getOrders.mockResolvedValueOnce([pendingOrder]);
  await updateStatus('on-hold');
  expect(text(`${statusRow}-error`)).toBe('Could not save. Check the connection and try again.');
  expect(statuses()).toEqual(['Pending payment', 'Pending payment']);
  willSave({ status: { ...onHold, options } });
  await press(`${statusRow}-save`);
  const statusChange = { field: 'status', from: 'pending', to: 'on-hold' };
  expect(updates()).toEqual([statusChange, statusChange]);
});

test('a conflict uses the store status for the next update', async () => {
  update.mockResolvedValue({ status: 'conflict', snapshot: { status: { ...onHold, options } } });
  await openPending();
  await updateStatus('cancelled');
  expect(text(`${statusRow}-conflict`)).toContain('Changed in the store since you opened it');
  expect(text(`${statusRow}-conflict`)).toContain('On hold');
  await updateStatus('cancelled');
  expect(updates()[1]).toEqual({ field: 'status', from: 'on-hold', to: 'cancelled' });
});

test('a saved status whose order cannot be read again warns once and keeps the old order', async () => {
  willSave({ status: { ...onHold, options } });
  getOrders.mockRejectedValueOnce(new Error('Disconnected'));
  const redraw = await openPending();
  await updateStatus('on-hold');
  redraw();
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
  expect(statuses()).toEqual(['Pending payment', 'Pending payment']);
});

test('offline disables the picker and blocks a picked status', async () => {
  const redraw = await openPending();
  await press(`${statusRow}-select`);
  fireEvent.click(await screen.findByTestId(`${statusRow}-select-on-hold`));
  redraw('offline');
  expect(disabled(`${statusRow}-select`)).toBe(true);
  await press(`${statusRow}-save`);
  expect(update).not.toHaveBeenCalled();
});

test('a saved cancellation turns the status read-only', async () => {
  const status = { value: { ...cancelled, options: [] }, reason: 'Not editable from Cancelled' };
  willSave({ readOnly: { status } });
  getOrders.mockResolvedValueOnce([{ ...pendingOrder, status: 'cancelled' }]);
  await openPending();
  await updateStatus('cancelled');
  expectReadOnly('Cancelled', 'Not editable from Cancelled');
});

const lovelace = { id: '7', name: 'Ada Lovelace' };
const originalCustomer = { id: '7', label: 'Ada Lovelace' };
const customerSnapshot = { customer: originalCustomer, billingAddress: billing, shippingAddress: shipping, taxIds: [] };
const contact = { firstName: 'Grace', lastName: 'Hopper', email: 'grace@example.com' };
const grace = { id: '8', name: 'Grace Hopper', ...contact, billing: { ...contact, city: 'New York' },
  shipping: { city: 'Arlington', country: 'US' }, taxIds: [{ type: 'eu_vat', value: 'DE123', country: 'DE' }] };
const nextCustomer = { id: '8', label: 'Grace Hopper' };
const customerRow = 'order-edit-form-customer';
const customerSelect = 'order-edit-customer-select';
const customerSave = 'order-edit-form-customer-save';

async function openCustomer(choices?: Customer[] | Error | null) {
  const redraw = await openOrder(true, { ...order, customer: lovelace }, undefined, true, [], choices);
  await screen.findByTestId(`${customerRow}-value`);
  return redraw;
}

const customerNotice = 'order-edit-customer-notice';
const noticeLines = () => Array.from(screen.getByTestId(customerNotice).children).map(line => line.textContent);

async function pickCustomer(customer: Customer | null = grace) {
  await press(customerSelect);
  if (!customer) return press('customer-option-guest');
  const label = customer.email ? `${customer.name}, ${customer.email}` : customer.name;
  fireEvent.click(await screen.findByLabelText(label));
}

test.each([
  { name: 'applied POS sale', listed: posPending, status: pending, rows: [applied] },
  { name: 'online order without a sale', listed: pendingOrder, status: pending, rows: [] },
  { name: 'online order with an unreadable queue', listed: pendingOrder, status: pending, rows: [applied], fail: true },
  { name: 'online order on hold without a sale', listed: pendingOrder, status: onHold, rows: [] },
  { name: 'online order on hold with an unreadable queue', listed: pendingOrder, status: onHold, rows: [applied], fail: true },
  { name: 'completed POS order with an unsent sale', listed: posPending, status: completed, rows: [sale] },
  { name: 'applied POS sale without status permission', listed: posPending, status: pending, rows: [applied], allowed: false },
])('the customer can be changed ($name)', async ({ listed, status, rows, fail, allowed = true }) => {
  saleRead.fail = !!fail;
  const current = { ...listed, status: status.value, customer: lovelace };
  const value = { ...status, options };
  read.mockResolvedValueOnce({ ...customerSnapshot, status: value });
  willSave({ status: value, customer: nextCustomer, billingAddress: grace.billing, shippingAddress: grace.shipping, taxIds: grace.taxIds });
  getOrders.mockResolvedValue([{ ...current, customer: grace }]);
  await openOrder(true, current, undefined, allowed, rows);
  await screen.findByTestId(customerSelect);
  if (!allowed) expect(text(customerRow)).not.toContain(permission);
  await pickCustomer();
  await press(customerSave);
  expect(updates()[0]).toMatchObject({ field: 'customer', from: originalCustomer, to: nextCustomer });
});

test('the store reason for the customer comes before the unsent sale reason', async () => {
  read.mockResolvedValueOnce({ status: { ...pending, options }, readOnly: {
    customer: { value: originalCustomer, reason: 'Customer is read-only' },
  } });
  await openPending(true, [sale]);
  await screen.findByText(unsent);
  expect(text(`${customerRow}-reason`)).toBe('Customer is read-only');
});

test('Change customer sends both addresses and tax IDs and refreshes View and the list', async () => {
  willSave({ customer: nextCustomer, billingAddress: grace.billing, shippingAddress: grace.shipping, taxIds: grace.taxIds });
  getOrders.mockResolvedValue([{ ...order, customer: { id: grace.id, name: grace.name } }]);
  await openCustomer();
  await pickCustomer();
  expect(text(customerSave)).toBe('Change customer');
  expect(screen.queryByTestId(customerNotice)).not.toBeNull();
  await press(customerSave);
  expect(screen.queryByTestId(customerNotice)).toBeNull();
  expect(update.mock.calls).toStrictEqual([[context, '901', {
    field: 'customer', from: originalCustomer, to: nextCustomer,
    billingAddress: { from: billing, to: grace.billing }, shippingAddress: { from: shipping, to: grace.shipping },
    taxIds: { from: [], to: grace.taxIds },
  }]]);
  expect(text(`${customerRow}-tax-ids`)).toContain('DE123');
  await press('order-modal-tabs-tab-view');
  expect(text('order-modal-customer')).toContain(grace.name);
  expect(text('history-901-customer')).toContain(grace.name);
});

test.each([
  { billing: { city: 'Paris', firstName: '', email: '' }, expected: { ...contact, city: 'Paris' } },
  { billing: { firstName: 'G', email: 'office@example.com' }, expected: { firstName: 'G', lastName: 'Hopper', email: 'office@example.com' } },
])('only missing billing names and email are filled for $billing', async ({ billing: address, expected }) => {
  await openCustomer([{ ...grace, billing: address }]);
  await pickCustomer();
  await press(customerSave);
  expect(updates()[0]).toMatchObject({ billingAddress: { from: billing, to: expected } });
});

test.each([
  { pick: { id: '8', name: 'Grace Hopper', ...contact }, to: nextCustomer, address: contact },
  { pick: { id: '9', name: 'Acme', email: '' }, to: { id: '9', label: 'Acme' }, address: {} },
  { pick: null, to: { id: null, label: 'Guest' }, address: {} },
])('$to.label replaces the previous addresses and clears the tax IDs', async ({ pick, to, address }) => {
  const taxIds = [{ type: 'eu_vat', value: 'GB789' }];
  read.mockResolvedValueOnce({ ...customerSnapshot, taxIds });
  await openCustomer(pick ? [pick] : []);
  await pickCustomer(pick);
  await press(customerSave);
  expect(updates()).toStrictEqual([{
    field: 'customer', from: originalCustomer, to, billingAddress: { from: billing, to: address },
    shippingAddress: { from: shipping, to: {} }, taxIds: { from: taxIds, to: [] },
  }]);
});

test("no pick and the order's own customer both leave Change customer disabled", async () => {
  await openCustomer();
  expect(disabled(customerSave)).toBe(true);
  await press(customerSave);
  await pickCustomer(lovelace);
  expect(disabled(customerSave)).toBe(true);
  await press(customerSave);
  expect(update).not.toHaveBeenCalled();
});

test('a conflict drops the pick and the next save uses the fresh customer', async () => {
  const fresh = { id: '10', label: 'Mary Jackson' };
  update.mockResolvedValueOnce({ status: 'conflict', snapshot: { ...customerSnapshot, customer: fresh } });
  await openCustomer();
  await pickCustomer();
  await press(customerSave);
  expect(text(`${customerRow}-conflict`)).toContain('Changed in the store since you opened it');
  expect(text(`${customerRow}-conflict`)).toContain(fresh.label);
  expect(text(customerSelect)).toBe(fresh.label);
  expect(disabled(customerSave)).toBe(true);
  await pickCustomer();
  await press(customerSave);
  expect(updates()[1]).toMatchObject({ field: 'customer', from: fresh, to: nextCustomer });
});

test('a refused customer change shows the message and keeps View and the list', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'forbidden', message: 'Not allowed' });
  await openCustomer();
  await pickCustomer();
  await press(customerSave);
  expect(text(`${customerRow}-error`)).toBe('Not allowed');
  await press('order-modal-tabs-tab-view');
  expect(text('order-modal-customer')).toContain(lovelace.name);
  expect(text('history-901-customer')).toContain(lovelace.name);
});

test('a saved customer followed by a failed read warns once', async () => {
  willSave({ customer: nextCustomer });
  getOrders.mockRejectedValueOnce(new Error('Disconnected'));
  const redraw = await openCustomer();
  await pickCustomer();
  await press(customerSave);
  redraw();
  expect(toasts()).toEqual([{ type: 'warning', title: NOT_READ }]);
});

test('going offline closes the customer panel and disables the trigger', async () => {
  const redraw = await openCustomer();
  await press(customerSelect);
  await screen.findByTestId('customer-select-list');
  redraw('offline');
  expect(disabled(customerSelect)).toBe(true);
  await press(customerSelect);
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(screen.queryByTestId('customer-option-guest')).toBeNull();
  expect(text(customerSelect)).toBe(lovelace.name);
  expect(update).not.toHaveBeenCalled();
});

test('without a source the customer is read-only and the note still saves', async () => {
  await openCustomer(null);
  expect(text(`${customerRow}-value`)).toBe(lovelace.name);
  expect(screen.queryByTestId(customerSelect)).toBeNull();
  expect(screen.queryByTestId(customerSave)).toBeNull();
  await typeNote();
  await pressSave();
  expect(updates()).toEqual([change]);
});

test('Escape closes the customer panel before the order dialog', async () => {
  await openCustomer();
  await press(customerSelect);
  await screen.findByTestId('customer-select-list');
  fireEvent.keyDown(screen.getByPlaceholderText('Search Customers'), { key: 'Escape' });
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(screen.getByTestId('order-modal')).not.toBeNull();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(screen.queryByTestId('order-modal')).toBeNull();
});

test('a snapshot without tax IDs leaves them out of the customer change', async () => {
  read.mockResolvedValueOnce({ ...snapshot, customer: originalCustomer });
  await openCustomer();
  await pickCustomer();
  expect(noticeLines()).toEqual(["Also replaced with this customer's: billing address, shipping address."]);
  await press(customerSave);
  expect(updates()[0]).toMatchObject({ field: 'customer', to: nextCustomer });
  expect(updates()[0]).not.toHaveProperty('taxIds');
});

const gbVat = [{ type: 'gb_vat', value: 'GB789' }];
test.each<{ name: string; pick: Customer | null; held?: OrderEditSnapshot; lines: string[] }>([
  { name: 'a customer with everything', pick: grace,
    lines: ["Also replaced with this customer's: billing address, shipping address, tax IDs."] },
  { name: 'contact names only', pick: { id: '8', name: 'Grace Hopper', ...contact }, held: { taxIds: gbVat },
    lines: ["Also replaced with this customer's: billing address.", 'Also cleared: shipping address, tax IDs.'] },
  { name: 'Guest', pick: null, held: { taxIds: gbVat }, lines: ['Also cleared: billing address, shipping address, tax IDs.'] },
  { name: 'Guest on an order without tax IDs', pick: null, lines: ['Also cleared: billing address, shipping address.'] },
  // The email of a customer's shipping address is not sent, so the order's address is only cleared.
  { name: 'a shipping address with only an email', pick: { ...grace, shipping: { email: 'grace@example.com' } },
    lines: ["Also replaced with this customer's: billing address, tax IDs.", 'Also cleared: shipping address.'] },
  { name: 'a shipping address the store will not take', pick: grace,
    held: { shippingAddress: undefined, readOnly: { shippingAddress: { value: shipping, reason: 'Not now' } } },
    lines: ["Also replaced with this customer's: billing address, tax IDs."] },
])('a staged customer says what else the change writes ($name)', async ({ pick, held, lines }) => {
  read.mockResolvedValueOnce({ ...customerSnapshot, ...held });
  await openCustomer(pick ? [pick] : []);
  await pickCustomer(pick);
  expect(noticeLines()).toEqual(lines);
  expect(update).not.toHaveBeenCalled();
});

test('a staged customer names the typed address that will be lost', async () => {
  await openCustomer();
  type('billing', 'city', 'Paris');
  expect(screen.queryByTestId(customerNotice)).toBeNull();
  await pickCustomer();
  expect(noticeLines()).toEqual(["Also replaced with this customer's: billing address, shipping address, tax IDs.",
    'What you typed but did not save is lost: billing address.']);
});

test("no pick and the order's own customer say nothing about the addresses", async () => {
  await openCustomer();
  expect(screen.queryByTestId(customerNotice)).toBeNull();
  await pickCustomer();
  expect(screen.queryByTestId(customerNotice)).not.toBeNull();
  await pickCustomer(lovelace);
  expect(text(customerSelect)).toBe(lovelace.name);
  expect(screen.queryByTestId(customerNotice)).toBeNull();
});

test('going offline keeps a staged customer and sends nothing', async () => {
  const redraw = await openCustomer();
  await pickCustomer();
  redraw('offline');
  expect(text('order-edit-form-locked')).toContain('Editing needs a connection to the store.');
  expect(disabled(customerSelect)).toBe(true);
  await press(customerSelect);
  expect(screen.queryByTestId('customer-select-panel')).toBeNull();
  expect(text(customerSelect)).toBe(grace.name);
  expect(disabled(customerSave)).toBe(true);
  await press(customerSave);
  expect(update).not.toHaveBeenCalled();
});

test.each([
  { name: 'a save that throws', error: 'Could not save. Check the connection and try again.',
    fail: () => update.mockRejectedValueOnce(new Error('Disconnected')) },
  { name: 'a refusal with an empty message', error: 'The store refused this change.',
    fail: () => update.mockResolvedValueOnce({ status: 'refused', code: 'invalid', message: '' }) },
])('$name says so and keeps the staged customer', async ({ error, fail }) => {
  fail();
  await openCustomer();
  await pickCustomer();
  await press(customerSave);
  expect(updates()).toHaveLength(1);
  expect(text(`${customerRow}-error`)).toBe(error);
  expect(text(`${customerRow}-value`)).toBe(lovelace.name);
  expect(text(customerSelect)).toBe(grace.name);
  expect(disabled(customerSave)).toBe(false);
  expect(screen.queryByTestId(customerNotice)).not.toBeNull();
  expect(toasts()).toEqual([]);
});

test('a conflict in which only the billing address moved does not report the pick as saved', async () => {
  update.mockResolvedValueOnce({ status: 'conflict', snapshot: { ...customerSnapshot, billingAddress: { ...billing, city: 'Bath' } } });
  await openCustomer();
  await pickCustomer();
  await press(customerSave);
  expect(text(`${customerRow}-conflict`)).toContain('Changed in the store since you opened it; nothing was saved.');
  expect(text(`${customerRow}-value`)).toBe(lovelace.name);
  expect(text(customerSelect)).toBe(lovelace.name);
  expect(disabled(customerSave)).toBe(true);
  expect(screen.queryByTestId(customerNotice)).toBeNull();
  expect(field('billing', 'city').value).toBe('Bath');
  expect(toasts()).toEqual([]);
});

test.each([
  [401, 'Sign in again to search customers'],
  [403, "You don't have permission to search customers. An administrator can grant it in WP Admin > POS > Settings > Access."],
] as const)('a customer search refused with %i in the Edit tab says why', async (status, message) => {
  await openCustomer(new ConnectorUnauthorizedError('Private error detail', status));
  await press(customerSelect);
  expect(await screen.findByText(message)).not.toBeNull();
  expect(screen.queryByText(/Private error detail/)).toBeNull();
});

// An order's shipping address that follows its billing address. The copy is billing without the email.
const { email: _email, ...copy } = billing;
const parisCopy = { ...copy, city: 'Paris' };
const billingToParis = { field: 'billingAddress', from: billing, to: paris };
const shippingToParis = { field: 'shippingAddress', from: copy, to: parisCopy };
const shippingRow = 'order-edit-form-shipping';
const linkedText = () => screen.queryByTestId(`${shippingRow}-linked`)?.textContent;
const shippingFields = () => screen.queryAllByTestId(new RegExp(`^${shippingRow}-fields-`));

async function openWithShipping(shippingAddress: Address) {
  read.mockResolvedValue({ ...snapshot, shippingAddress });
  await openOrder(true, ada);
  await screen.findByTestId('order-edit-form-billing-fields-city');
}

test.each<[string, Address]>([['equal to billing', copy], ['empty', {}]])(
  '157r a billing change takes a shipping address that is %s with it', async (_, from) => {
    willSave({ billingAddress: paris, shippingAddress: from });
    willSave({ billingAddress: paris, shippingAddress: parisCopy });
    await openWithShipping(from);
    expect(linkedText()).toBe('Same as billing');
    expect(shippingFields()).toHaveLength(0);
    await saveCity('Paris');
    // Strict: the copy has no email key, not even an undefined one.
    expect(updates()).toStrictEqual([billingToParis, { field: 'shippingAddress', from, to: parisCopy }]);
    expect(linkedText()).toBe('Same as billing');
    expect(disabled('order-edit-form-billing-save')).toBe(true);
    expect(toasts()).toEqual([]);
  });

test('157r a billing change leaves a shipping address of its own alone', async () => {
  willSave({ billingAddress: paris });
  await openWithShipping(shipping);
  expect(linkedText()).toBeUndefined();
  await saveCity('Paris');
  expect(updates()).toStrictEqual([billingToParis]);
  expect(field('shipping', 'city').value).toBe('Leeds');
});

test('157r after Use a different address a billing change leaves shipping alone', async () => {
  willSave({ billingAddress: paris, shippingAddress: copy });
  await openWithShipping(copy);
  await press(`${shippingRow}-different`);
  await saveCity('Paris');
  expect(updates()).toStrictEqual([billingToParis]);
  expect(linkedText()).toBeUndefined();
  expect(['firstName', 'lastName', 'city'].map(part => field('shipping', part).value)).toEqual(['Ada', 'Byron', 'London']);
});

test('157r Same as billing saves the copy over a shipping address of its own', async () => {
  willSave({ shippingAddress: copy });
  await openWithShipping(shipping);
  await press(`${shippingRow}-same`);
  expect(update).not.toHaveBeenCalled();
  await pressSaveOf('shipping');
  expect(updates()).toStrictEqual([{ field: 'shippingAddress', from: shipping, to: copy }]);
  expect(linkedText()).toBe('Same as billing');
});

test('157r a refused copy says so at the shipping address and billing stays saved', async () => {
  willSave({ billingAddress: paris, shippingAddress: copy });
  update.mockResolvedValueOnce({ status: 'refused', code: 'order_state', message: 'Shipping is closed' });
  await openWithShipping(copy);
  await saveCity('Paris');
  expect(updates()).toStrictEqual([billingToParis, shippingToParis]);
  expect(field('billing', 'city').value).toBe('Paris');
  expect(disabled('order-edit-form-billing-save')).toBe(true);
  expect(screen.queryByTestId('order-edit-form-billing-error')).toBeNull();
  expect(text(`${shippingRow}-error`)).toBe('Shipping is closed');
  expect(linkedText()).toBeUndefined();
  expect(disabled(`${shippingRow}-save`)).toBe(false);
  await press('dialog-footer-close');
  expect(text('order-unsaved')).toContain('Not saved yet: shipping address.');
});

test('157r a refused billing change sends no copy and keeps what was typed', async () => {
  update.mockResolvedValueOnce({ status: 'refused', code: 'order_state', message: 'This order is closed' });
  await openWithShipping(copy);
  await saveCity('Paris');
  expect(updates()).toStrictEqual([billingToParis]);
  expect(text('order-edit-form-billing-error')).toBe('This order is closed');
  expect(field('billing', 'city').value).toBe('Paris');
  expect(screen.queryByTestId(`${shippingRow}-error`)).toBeNull();
});

test('157r a copy refused after the order was closed is told in a toast', async () => {
  const answerBilling = hold(update);
  update.mockResolvedValueOnce({ status: 'refused', code: 'order_state', message: 'Shipping is closed' });
  await openWithShipping(copy);
  await saveCity('Paris');
  await press('dialog-footer-close');
  expect(screen.queryByTestId('order-modal')).toBeNull();
  expect(updates()).toStrictEqual([billingToParis]);
  await answerBilling({ status: 'saved', snapshot: { ...snapshot, billingAddress: paris, shippingAddress: copy } });
  expect(updates()).toStrictEqual([billingToParis, shippingToParis]);
  expect(toasts()).toEqual([{ type: 'error', title: 'Order #901: the shipping address was not saved.' }]);
});

test('157r a picked customer without a shipping address still empties the one that followed billing', async () => {
  read.mockResolvedValueOnce({ ...customerSnapshot, shippingAddress: copy });
  await openCustomer([{ ...grace, shipping: undefined }]);
  await pickCustomer();
  await press(customerSave);
  expect(updates()).toStrictEqual([{
    field: 'customer', from: originalCustomer, to: nextCustomer, billingAddress: { from: billing, to: grace.billing },
    shippingAddress: { from: copy, to: {} }, taxIds: { from: [], to: grace.taxIds },
  }]);
});

test('157r addresses locked by an unsent sale are text without a choice for shipping', async () => {
  read.mockResolvedValueOnce({ ...customerSnapshot, shippingAddress: copy, status: { ...pending, options } });
  await openOrder(true, pendingOrder, undefined, true, [sale]);
  await screen.findByText(unsentAddress, { selector: '[data-testid="order-edit-form-billing-reason"]' });
  expectUnsentRows();
  for (const row of ['billing', 'shipping']) expect(text(`order-edit-form-${row}-value`)).toBe('London, GB');
  for (const choice of ['linked', 'different', 'same']) expect(screen.queryByTestId(`${shippingRow}-${choice}`)).toBeNull();
});

test('157r Receipt and Sync wait for the billing address and its copy', async () => {
  const [answerBilling, answerShipping] = [hold(update), hold(update)];
  const waiting = () => ['order-modal-receipt', 'order-modal-sync'].map(disabled);
  await openWithShipping(copy);
  await saveCity('Paris');
  expect(waiting()).toEqual([true, true]);
  await answerBilling({ status: 'saved', snapshot: { ...snapshot, billingAddress: paris, shippingAddress: copy } });
  expect(updates()).toStrictEqual([billingToParis, shippingToParis]);
  expect(waiting()).toEqual([true, true]);
  await answerShipping({ status: 'saved', snapshot: { ...snapshot, billingAddress: paris, shippingAddress: parisCopy } });
  expect(waiting()).toEqual([false, false]);
});
