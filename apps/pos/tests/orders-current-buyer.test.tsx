import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import type { Customer, OrderEdit, OrderEditSnapshot, StoreOrder } from '@tallyui/core';
import type { PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OnlineStatusContext } from '../lib/online/online-status';
import { receiptEmailSchema, receiptEmailMigrationStrategies, type ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import stores from './fixtures/stores.json';

addRxPlugin(RxDBMigrationSchemaPlugin);

const unread = 'This till could not check this order in WooCommerce. The receipt names the customer this till last knew.';
const gone = 'This order is no longer in WooCommerce. It may be in the trash. The receipt names the customer this till last knew.';
const noAccount = "This till could not read this customer's account in WooCommerce. The receipt names the customer this till last knew.";
const vera = { id: '7', name: 'Vera Vat', email: 'vera@example.invalid', billing: { firstName: 'Vera', lastName: 'Vat' },
  taxIds: [{ type: 'eu_vat', value: 'GB123' }, { type: 'other', label: 'Member', value: 'M456' }] };
const tess = { id: '12', name: 'Tess Town', email: 'tess@example.invalid', billing: { firstName: 'Tess', lastName: 'Town' } };
const snapshot = { customer: { id: tess.id, label: '#12' }, billingAddress: { ...tess.billing, email: tess.email }, taxIds: [] };
const buyer = vi.fn<(id: string) => Promise<OrderEditSnapshot | null>>();
const now = '2026-12-28T10:00:00.000Z';
const sale: PosOrder = {
  id: 'sale', createdAt: now, updatedAt: now, currency: 'USD', pricesIncludeTax: false,
  lines: [{ id: 'line', productId: '1', name: 'Tea', sku: 'T', quantity: 1, unitPriceMinor: 300, netMinor: 300, discountMinor: 0, taxLines: [] }],
  payments: [{ id: 'cash', method: 'cash', amountMinor: 300, tenderedMinor: 500, changeMinor: 200 }],
  customer: vera, subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: 'command',
  syncStatus: 'applied', serverRefs: { orderId: '901', totalMinor: 300 },
};
// Vera's sale went out without a name; Olga was typed on the order and is what the till last stored.
const olgaSale: PosOrder = { ...sale, sentVersion: 4, customer: { id: vera.id, name: 'Olga Other', email: vera.email, taxIds: vera.taxIds } };
const unnamed: OrderEditSnapshot = { customer: { id: vera.id, label: vera.name }, billingAddress: { email: vera.email } };
const veraAccount: Customer = { id: vera.id, name: vera.name, email: 'account@example.invalid' };
const order: StoreOrder = {
  id: '901', reference: '901', clientOrderId: sale.id, status: 'completed', placedAt: now, currency: 'USD',
  pricesIncludeTax: false, customer: vera, lines: [], fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [], discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 300,
};
let db: RxDatabase, emails: ReceiptEmailCollection, sales: RxCollection<PosOrder> | null;
const stored = async () => (await sales!.findOne(sale.id).exec(true)).toJSON();

beforeEach(async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  sales = null;
  buyer.mockReset().mockResolvedValue(snapshot);
  db = await createRxDatabase({ name: `buyer_emails_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  ({ receipt_emails: emails } = await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
  }));
});

afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  await db.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Sales() {
  const outbox = useOutbox();
  sales = outbox.enabled ? outbox.orders : null;
  return null;
}

async function setup({ offline = false, row = sale, withoutBuyer = false, orders = [], orderEdit, account }: {
  account?(id: string): Promise<Customer | null>; offline?: boolean; row?: PosOrder; withoutBuyer?: boolean; orders?: StoreOrder[]; orderEdit?: ComponentProps<typeof OrdersScreen>['orderEdit'];
} = {}) {
  const history = { list: async () => ({ orders, hasMore: false }), buyer: withoutBuyer ? undefined : buyer, account };
  const storage = getRxStorageMemory();
  const tree = (off: boolean, source = history) => (
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: () => new Promise<never>(() => {}) })} storage={storage}>
        <Sales />
        <OnlineStatusContext.Provider value={{ status: off ? 'offline' : 'online-website-available' }}>
          <OrdersScreen onBack={() => {}} history={source} storeName={stores[0].name} cashierName="Paul"
            receiptEmails={emails} mailer={{ send: async () => {} }} orderEdit={orderEdit} />
          <PortalHost />
        </OnlineStatusContext.Provider>
      </OutboxProvider>
    </SessionProvider>
  );
  const { rerender } = render(tree(offline));
  await vi.waitFor(() => expect(sales).not.toBeNull());
  await act(async () => { await sales!.insert(row); });
  await screen.findByTestId(orders.length ? 'history-open-901' : 'order-open-sale');
  return (off: boolean, read?: typeof buyer) => rerender(tree(off, read ? { ...history, buyer: read } : history));
}

const open = () => fireEvent.click(screen.getByTestId('order-open-sale'));
const close = () => fireEvent.click(within(screen.getByTestId('receipt-print-area')).getByRole('button', { name: 'Back' }));
const note = () => screen.queryByTestId('receipt-buyer-note');

test('the reprint and email use Tess and the till keeps its own amounts and payments', async () => {
  await setup();
  open();
  const area = await screen.findByTestId('receipt-print-area');
  expect(buyer).toHaveBeenCalledExactlyOnceWith('901');
  expect(area.textContent).toContain('Customer: Tess Town');
  expect(area.textContent).not.toMatch(/Vera|GB123|M456/);
  expect(within(area).getByText('Tea')).not.toBeNull();
  for (const line of ['Total: $3.00', 'Cash: $3.00', 'Tendered: $5.00', 'Change: $2.00']) {
    expect(within(area).getByLabelText(line)).not.toBeNull();
  }
  expect(note()).toBeNull();
  expect((await stored()).customer).toEqual(tess);
  fireEvent.click(screen.getByTestId('receipt-email-button'));
  expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(tess.email);
});

test.each([
  { company: 'Vat Ltd', email: vera.email },
  { company: 'Town Ltd', email: tess.email },
])('the receipt for $company leaves off the cleared guest name', async billingAddress => {
  const customer = { name: vera.name, email: vera.email, taxIds: vera.taxIds, billing: { ...vera.billing, company: 'Vat Ltd' } };
  buyer.mockResolvedValueOnce({ customer: { id: null, label: 'Guest' }, billingAddress });
  await setup({ row: { ...sale, customer, sentVersion: 12 } });
  open();
  const area = await screen.findByTestId('receipt-print-area');
  expect(area.textContent?.replace(billingAddress.company, '')).not.toMatch(/Vera|Vat/);
  if (billingAddress.email === tess.email) {
    fireEvent.click(screen.getByTestId('receipt-email-button'));
    expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(tess.email);
  }
});

test('Back during the check closes it and the late answer cannot open a receipt', async () => {
  let answer!: (snapshot: OrderEditSnapshot) => void;
  buyer.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  await setup();
  open();
  expect(screen.getByTestId('receipt-checking').textContent).toBe('Checking this order in WooCommerce…');
  expect(screen.queryByTestId('receipt-print-area')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Print receipt' })).toBeNull();
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
  fireEvent.click(screen.getByTestId('receipt-checking-back'));
  await act(async () => { answer(snapshot); });
  await vi.waitFor(async () => expect((await stored()).customer).toEqual(tess));
  expect(screen.getByTestId('order-open-sale')).not.toBeNull();
  expect(screen.queryByTestId('receipt-order')).toBeNull();
});

test('a late answer for the first sale leaves the second sale checking its own buyer', async () => {
  let first!: (snapshot: OrderEditSnapshot) => void, second!: (snapshot: OrderEditSnapshot) => void;
  buyer.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { second = resolve; }));
  await setup();
  await act(async () => {
    await sales!.insert({ ...sale, id: 'second', commandId: 'second-command', serverRefs: { orderId: '902', totalMinor: 300 } });
  });
  await screen.findByTestId('order-open-second');
  open();
  fireEvent.click(screen.getByTestId('receipt-checking-back'));
  fireEvent.click(screen.getByTestId('order-open-second'));
  expect(buyer).toHaveBeenNthCalledWith(1, '901');
  expect(buyer).toHaveBeenNthCalledWith(2, '902');
  await act(async () => { first(snapshot); });
  await vi.waitFor(async () => expect((await stored()).customer).toEqual(tess));
  expect(screen.getByTestId('receipt-checking')).not.toBeNull();
  expect(screen.queryByTestId('receipt-print-area')).toBeNull();
  await act(async () => { second({ customer: { id: vera.id, label: vera.name }, billingAddress: vera.billing }); });
  expect(await screen.findByText('Customer: Vera Vat')).not.toBeNull();
  expect(screen.queryByText('Customer: Tess Town')).toBeNull();
});

test('an offline reprint is immediate and its warning is outside the print area', async () => {
  await setup({ offline: true });
  open();
  const area = screen.getByTestId('receipt-print-area');
  expect(area.textContent).toContain('Customer: Vera Vat');
  expect(note()?.textContent).toBe(unread);
  expect(area.contains(note())).toBe(false);
  expect(buyer).not.toHaveBeenCalled();
});

test('an offline reprint uses the buyer saved on the previous opening', async () => {
  const setOffline = await setup();
  open();
  await screen.findByText('Customer: Tess Town');
  close();
  await screen.findByText('Tess Town');
  setOffline(true);
  open();
  expect(screen.getByText('Customer: Tess Town')).not.toBeNull();
  expect(note()?.textContent).toBe(unread);
  expect(buyer).toHaveBeenCalledOnce();
});

test('reconnecting keeps the receipt and typed email open until the held answer arrives', async () => {
  let answer!: (snapshot: OrderEditSnapshot) => void;
  buyer.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const setOffline = await setup();
  open();
  expect(screen.getByTestId('receipt-checking')).not.toBeNull();
  setOffline(true);
  const area = screen.getByTestId('receipt-print-area');
  expect(area.textContent).toContain('Customer: Vera Vat');
  expect(note()?.textContent).toBe(unread);
  fireEvent.click(screen.getByTestId('receipt-email-button'));
  const typed = 'typed@example.invalid';
  fireEvent.change(await screen.findByTestId('receipt-email-address'), { target: { value: typed } });
  setOffline(false);
  expect(screen.getByTestId('receipt-print-area')).toBe(area);
  expect(screen.queryByTestId('receipt-checking')).toBeNull();
  expect(note()?.textContent).toBe(unread);
  expect((screen.getByTestId('receipt-email-address') as HTMLInputElement).value).toBe(typed);
  expect(buyer).toHaveBeenCalledOnce();
  await act(async () => { answer(snapshot); });
  expect(await screen.findByText('Customer: Tess Town')).not.toBeNull();
  expect(note()).toBeNull();
});

test('a failed read and then a missing order show distinct notes on the till copy', async () => {
  buyer.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null);
  await setup();
  for (const message of [unread, gone]) {
    open();
    expect(await screen.findByText('Customer: Vera Vat')).not.toBeNull();
    expect(note()?.textContent).toBe(message);
    expect(await stored()).toEqual(sale);
    close();
  }
  expect(buyer).toHaveBeenCalledTimes(2);
});

test('after five seconds the till copy can print and a late answer updates it', async () => {
  let answer!: (snapshot: OrderEditSnapshot) => void;
  buyer.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  open();
  act(() => { vi.advanceTimersByTime(4999); });
  expect(screen.getByTestId('receipt-checking')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.getByText('Customer: Vera Vat')).not.toBeNull();
  expect(note()?.textContent).toBe(unread);
  vi.useRealTimers();
  await act(async () => { answer(snapshot); });
  expect(await screen.findByText('Customer: Tess Town')).not.toBeNull();
  expect(note()).toBeNull();
});

test.each(['pending', 'rejected', 'applied'] as const)('a %s sale without a store id opens immediately', async syncStatus => {
  const { serverRefs, ...rest } = sale;
  await setup({ row: { ...rest, syncStatus } });
  open();
  expect(screen.getByText('Customer: Vera Vat')).not.toBeNull();
  expect(note()).toBeNull();
  expect(buyer).not.toHaveBeenCalled();
});

test.each(['pending', 'rejected'] as const)('a %s sale with a store id opens immediately', async syncStatus => {
  await setup({ row: { ...sale, syncStatus } });
  open();
  expect(screen.getByText('Customer: Vera Vat')).not.toBeNull();
  expect(note()).toBeNull();
  expect(buyer).not.toHaveBeenCalled();
});

test('a source without buyer opens the till receipt immediately', async () => {
  const rerender = await setup({ withoutBuyer: true });
  open();
  expect(screen.getByText('Customer: Vera Vat')).not.toBeNull();
  expect(note()).toBeNull();
  rerender(false, buyer);
  expect(screen.getByText('Customer: Vera Vat')).not.toBeNull();
  expect(screen.queryByTestId('receipt-checking')).toBeNull();
  expect(buyer).not.toHaveBeenCalled();
});

test('changing the customer in Edit refreshes the sale without opening a receipt', async () => {
  const update = vi.fn<OrderEdit['update']>().mockResolvedValue({ status: 'saved', snapshot });
  const connector = {
    getOrders: async () => [{ ...order, customer: tess }],
    orderEdit: { fields: ['customer', 'billingAddress', 'shippingAddress'] as const, update,
      read: async () => ({ customer: { id: vera.id, label: vera.name }, billingAddress: vera.billing, shippingAddress: {}, taxIds: vera.taxIds }) },
  };
  await setup({ orders: [order], orderEdit: { connector, context: { connectorId: 'woo', baseUrl: 'https://shop.example', headers: {} },
    customers: { search: async () => [tess], create: vi.fn() }, storageDegraded: false, canEditOrderStatus: false } });
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-tabs-tab-edit'));
  fireEvent.click(await screen.findByTestId('order-edit-customer-select'));
  fireEvent.click(await screen.findByLabelText('Tess Town, tess@example.invalid'));
  fireEvent.click(screen.getByTestId('order-edit-form-customer-save'));
  await vi.waitFor(async () => expect((await stored()).customer).toEqual(tess));
  expect(update).toHaveBeenCalledOnce();
  expect(buyer).toHaveBeenCalledWith('901');
  expect(screen.queryByTestId('receipt-order')).toBeNull();
});

test("a name typed and cleared gives way to the account's, also on an offline reprint", async () => {
  buyer.mockResolvedValue(unnamed);
  const account = vi.fn(async () => veraAccount);
  const setOffline = await setup({ row: olgaSale, account });
  open();
  const area = await screen.findByTestId('receipt-print-area');
  expect(area.textContent).toContain('Customer: Vera Vat');
  expect(area.textContent).not.toContain('Olga');
  expect(note()).toBeNull();
  expect(account).toHaveBeenCalledExactlyOnceWith(vera.id);
  close();
  await screen.findByText('Vera Vat');
  setOffline(true);
  open();
  expect(screen.getByText('Customer: Vera Vat')).not.toBeNull();
  expect((await stored()).customer).toEqual({ ...olgaSale.customer, name: vera.name });
  fireEvent.click(screen.getByTestId('receipt-email-button'));
  expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(vera.email);
  expect(account).toHaveBeenCalledOnce();
});

test('an account that cannot be read leaves the last known name with a note, and the receipt prints', async () => {
  buyer.mockResolvedValue(unnamed);
  await setup({ row: olgaSale, account: async () => { throw new Error('refused'); } });
  open();
  const area = await screen.findByTestId('receipt-print-area');
  expect(area.textContent).toContain('Customer: Olga Other');
  expect(note()?.textContent).toBe(noAccount);
  expect(area.contains(note())).toBe(false);
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  fireEvent.click(within(area).getByRole('button', { name: 'Print receipt' }));
  expect(print).toHaveBeenCalledOnce();
});

test('the five seconds cover the account read too, and its late answer names the customer', async () => {
  let answer!: (customer: Customer) => void;
  buyer.mockResolvedValue(unnamed);
  const account = vi.fn(() => new Promise<Customer>(resolve => { answer = resolve; }));
  await setup({ row: olgaSale, account });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  open();
  await act(async () => {}); // The order answers; the account is still on its way.
  expect(account).toHaveBeenCalledOnce();
  act(() => { vi.advanceTimersByTime(4999); });
  expect(screen.getByTestId('receipt-checking')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.getByText('Customer: Olga Other')).not.toBeNull();
  expect(note()?.textContent).toBe(unread);
  vi.useRealTimers();
  await act(async () => { answer(veraAccount); });
  expect(await screen.findByText('Customer: Vera Vat')).not.toBeNull();
  expect(note()).toBeNull();
});

test("clearing the typed name in Edit puts the account's name on the sale without opening a receipt", async () => {
  buyer.mockResolvedValue(unnamed);
  const account = vi.fn(async () => veraAccount);
  const update = vi.fn<OrderEdit['update']>().mockResolvedValue({ status: 'saved', snapshot: unnamed });
  const connector = {
    getOrders: async () => [{ ...order }],
    orderEdit: { fields: ['customer', 'billingAddress', 'shippingAddress'] as const, update,
      read: async () => ({ ...unnamed, billingAddress: { firstName: 'Olga', lastName: 'Other', email: vera.email } }) },
  };
  await setup({ row: olgaSale, account, orders: [order], orderEdit: { connector,
    context: { connectorId: 'woo', baseUrl: 'https://shop.example', headers: {} }, customers: null, storageDegraded: false, canEditOrderStatus: false } });
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-tabs-tab-edit'));
  for (const part of ['firstName', 'lastName']) {
    fireEvent.change(await screen.findByTestId(`order-edit-form-billing-fields-${part}`), { target: { value: '' } });
  }
  expect(buyer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('order-edit-form-billing-save'));
  await vi.waitFor(async () => expect((await stored()).customer).toEqual({ ...olgaSale.customer, name: vera.name }));
  expect(update).toHaveBeenCalledOnce();
  expect(account).toHaveBeenCalledExactlyOnceWith(vera.id);
  expect(screen.queryByTestId('receipt-order')).toBeNull();
});
