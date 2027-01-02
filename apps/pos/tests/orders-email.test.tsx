import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import type { StoreOrder } from '@tallyui/core';
import type { PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { receiptEmailSchema, receiptEmailMigrationStrategies, type ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import type { ReceiptMailer } from '../lib/receipts/receipt-mailer';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { dismissToast } from '../lib/toast/toast';
import stores from './fixtures/stores.json';

addRxPlugin(RxDBMigrationSchemaPlugin);

const emailOf = (id: string) => `order-${id}@example.invalid`; // one each, so an address kept from the last order shows
let db: RxDatabase;
let collection: ReceiptEmailCollection;
let sales: RxCollection<PosOrder> | null;

beforeEach(async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  sales = null;
  db = await createRxDatabase({ name: `orders_email_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  ({ receipt_emails: collection } = await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
  }));
});

afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  await db.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The reference is not the id, as on a store with an order-number plugin: a row must carry the id.
const storeOrder: StoreOrder = {
  id: '901', reference: 'A-17', status: 'completed', placedAt: '2026-10-15T10:00:00Z',
  currency: 'USD', pricesIncludeTax: false, customer: { id: '7', name: 'Gee Four', email: emailOf('901') },
  lines: [{ id: '1', name: 'Espresso', quantity: 2, subtotalMinor: 600, subtotalTaxMinor: 0, totalMinor: 600, taxMinor: 0 }],
  fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 600 }],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600,
};

function Sales() {
  const outbox = useOutbox();
  sales = outbox.enabled ? outbox.orders : null;
  return null;
}

async function setup(orders: StoreOrder[] = [], mailer: ReceiptMailer | null = { send: async () => {} }, missing = false) {
  const list = async () => ({ orders, hasMore: false });
  render(
    <SessionProvider>
      {/* The store never answers, so an unsent sale stays unsent. */}
      <OutboxProvider transportFor={() => ({ send: () => new Promise<never>(() => {}) })} storage={getRxStorageMemory()}>
        <Sales />
        <OrdersScreen onBack={() => {}} history={{ list }} storeName={stores[0].name} cashierName="Paul"
          receiptEmails={missing ? undefined : collection} receiptEmailsMissing={missing} mailer={mailer} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(sales).not.toBeNull());
}

async function addSale(id: string, orderId?: string, refusal?: string) {
  const now = new Date().toISOString();
  await act(async () => {
    await sales!.insert({ id, createdAt: now, updatedAt: now, currency: 'USD', pricesIncludeTax: false,
      lines: [], payments: [], customer: { id: '7', name: 'Gee Four', email: emailOf(id) }, subtotalMinor: 300, discountMinor: 0, taxMinor: 0,
      totalMinor: 300, taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
      syncStatus: refusal ? 'rejected' : orderId ? 'applied' : 'pending', ...(refusal ? { error: { code: refusal, message: 'Refused' } } : {}),
      ...(orderId ? { serverRefs: { orderId, totalMinor: 300 } } : {}) });
  });
}

async function openStoreReceipt(id: string) {
  fireEvent.click(await screen.findByTestId(`history-open-${id}`));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
}
function closeReceipt() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Back' }).find(button => button.getAttribute('data-testid') !== 'orders-back')!);
}

/** Opens the dialog, checks its address and send label, and sends. Online the dialog waits for an answer: no sender is mounted, so this says the store was out of reach. */
async function sendEmail(email: string, label = 'Send') {
  fireEvent.click(await screen.findByTestId('receipt-email-button'));
  expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(email);
  expect(screen.getByTestId('receipt-email-send').textContent).toBe(label);
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  if (label === 'Send') {
    const row = await vi.waitFor(async () => (await collection.findOne({ selector: { email, status: 'queued', attempts: 0 } }).exec(true)));
    await act(async () => { await row.incrementalPatch({ attempts: 1 }); });
  }
  await vi.waitFor(() => expect(screen.queryByTestId('receipt-email-send')).toBeNull());
}
const rows = async () => (await collection.find().exec()).map(doc => {
  const { id, email, status, storeOrderId } = doc.toJSON();
  return { id, email, status, storeOrderId };
});

test('a receipt emailed from a store order goes to that order', async () => {
  await setup([storeOrder]);
  await openStoreReceipt('901');
  await sendEmail(emailOf('901'));
  expect(await rows()).toEqual([{ id: '901', email: emailOf('901'), status: 'queued', storeOrderId: '901' }]);
});

test.each([
  ['sent', emailOf('901')],
  ['failed', emailOf('901')],
  ['sent', ''],
] as const)('after a %s request to an earlier address, the dialog opens with the order email "%s"', async (status, email) => {
  await collection.insert({ id: '901', storeOrderId: '901', email: emailOf('earlier'), status,
    queuedAt: '2026-10-15T10:01:00Z', attempts: 1, ...(status === 'failed' ? { error: 'Previous error' } : {}) });
  await setup([{ ...storeOrder, customer: { id: '7', name: 'Gee Four', email } }]);
  await openStoreReceipt('901');
  const button = await screen.findByTestId('receipt-email-button');
  await act(async () => {});
  fireEvent.click(button);
  expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(email);
  if (status === 'failed') expect(screen.getByText('Previous error')).not.toBeNull();
});

test("a store order rung on this till shares the sale's row", async () => {
  await setup([{ ...storeOrder, clientOrderId: 'sale' }]);
  await addSale('sale', '901');
  await openStoreReceipt('901');
  await sendEmail(emailOf('901'));
  expect(await rows()).toEqual([{ id: 'sale', email: emailOf('901'), status: 'queued', storeOrderId: '901' }]);
});

test("a store order rung on another till keeps the store's id", async () => {
  await setup([{ ...storeOrder, clientOrderId: 'elsewhere' }]);
  await addSale('sale', '115');
  await openStoreReceipt('901');
  await sendEmail(emailOf('901'));
  expect(await rows()).toEqual([{ id: '901', email: emailOf('901'), status: 'queued', storeOrderId: '901' }]);
});

test('a till sale can be emailed from Orders', async () => {
  await setup();
  await addSale('sent', '115');
  fireEvent.click(await screen.findByTestId('order-open-sent'));
  await sendEmail(emailOf('sent'));
  expect(await rows()).toEqual([{ id: 'sent', email: emailOf('sent'), status: 'queued', storeOrderId: undefined }]);
  closeReceipt();
  // Not on the store yet: the dialog reads as offline and the row waits for the sale.
  await addSale('unsent');
  fireEvent.click(await screen.findByTestId('order-open-unsent'));
  await sendEmail(emailOf('unsent'), 'Send when online');
  expect((await rows()).find(row => row.id === 'unsent')).toEqual({ id: 'unsent', email: emailOf('unsent'), status: 'queued', storeOrderId: undefined });
});

test('no button until the local sale is looked up, and a late answer for a closed order is ignored', async () => {
  await setup([{ ...storeOrder, clientOrderId: 'sale' }, { ...storeOrder, id: '902', reference: 'A-18',
    customer: { id: '8', name: 'Ann Five', email: emailOf('902') } }]);
  await addSale('sale', '901');
  let answer!: (sale: unknown) => void;
  const findOne = vi.spyOn(sales!, 'findOne').mockReturnValueOnce({ exec: () => new Promise(resolve => { answer = resolve; }) } as never);
  await openStoreReceipt('901');
  expect(findOne).toHaveBeenCalledWith('sale');
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
  closeReceipt();
  fireEvent.click(screen.getByTestId('order-modal-close'));
  await openStoreReceipt('902');
  await screen.findByTestId('receipt-email-button');
  await act(async () => { answer({ id: 'sale' }); });
  await sendEmail(emailOf('902'));
  expect(await rows()).toEqual([{ id: '902', email: emailOf('902'), status: 'queued', storeOrderId: '902' }]);
});

test.each([
  ['rejects', () => ({ exec: () => Promise.reject(new Error('storage')) })],
  ['throws', () => { throw new Error('storage'); }],
])("a look-up of the local sale that %s leaves the store order's own email button", async (_name, read) => {
  await setup([{ ...storeOrder, clientOrderId: 'sale' }]);
  await addSale('sale', '901');
  const findOne = vi.spyOn(sales!, 'findOne').mockImplementationOnce(read as never);
  await openStoreReceipt('901');
  expect(findOne).toHaveBeenCalledWith('sale');
  await sendEmail(emailOf('901'));
  expect(await rows()).toEqual([{ id: '901', email: emailOf('901'), status: 'queued', storeOrderId: '901' }]);
});

test('without a mailer Orders offers no email', async () => {
  await setup([storeOrder], null);
  await addSale('sent', '115');
  await openStoreReceipt('901');
  await act(async () => {});
  expect(screen.getByTestId('receipt-order')).not.toBeNull();
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
  closeReceipt();
  fireEvent.click(screen.getByTestId('order-modal-close'));
  fireEvent.click(await screen.findByTestId('order-open-sent'));
  expect(screen.getByTestId('receipt-order')).not.toBeNull();
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
});

test('a refused sale that cannot be sent again offers no email; one that can keeps the button and waits', async () => {
  await setup();
  await addSale('stuck', undefined, 'total_mismatch');
  await addSale('again', undefined, 'store_configuration');
  fireEvent.click(await screen.findByTestId('order-open-again'));
  expect(screen.getByTestId('receipt-sync-order-button')).not.toBeNull();
  await sendEmail(emailOf('again'), 'Send when online');
  expect(await rows()).toEqual([{ id: 'again', email: emailOf('again'), status: 'queued', storeOrderId: undefined }]);
  closeReceipt();
  fireEvent.click(await screen.findByTestId('order-open-stuck'));
  expect(screen.getByTestId('receipt-order')).not.toBeNull();
  expect(screen.queryByTestId('receipt-sync-order-button')).toBeNull();
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
});

test.each([['a mailer', true], ['no mailer', false]])("#1076 E-2: without the waiting emails an order's receipt with %s has no Email Receipt, keeps print, and says why: %s", async (_name, available) => {
  await setup([storeOrder], available ? undefined : null, true);
  await openStoreReceipt('901');
  expect(await screen.findAllByRole('button', { name: 'Print receipt' })).not.toHaveLength(0);
  expect(screen.queryByTestId('receipt-email-off')?.textContent)
    .toBe(available ? 'Sending receipts by email is off: the waiting emails could not be opened.' : undefined);
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
});
