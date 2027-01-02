import { noTaxSettings } from './fixtures/store-settings';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import type { RxCollection, RxDatabase, RxJsonSchema } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorUnauthorizedError, CustomerServiceError } from '@tallyui/core';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { addPosOrderCollection } from '@tallyui/pos';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { ReceiptEmail } from '../components/receipt-email';
import { SaleScreen as SaleScreenWithoutHost } from '../components/sale-screen';
import { PortalHost } from '@tallyui/primitives';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { queueReceiptEmail, receiptEmailSchema, receiptEmailMigrationStrategies, SEND_SPACING_MS, useReceiptEmailSender } from '../lib/receipts/receipt-emails';
import type { ReceiptEmail as ReceiptEmailRow, ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import type { ReceiptMailer } from '../lib/receipts/receipt-mailer';
import { dismissToast, getToasts } from '../lib/toast/toast';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';

function SaleScreen(props: ComponentProps<typeof SaleScreenWithoutHost>) {
  return <><SaleScreenWithoutHost {...props} /><PortalHost /></>;
}

const email = 'gee@example.invalid';
const queuedText = 'Receipt email queued';
const toastTitles = () => getToasts().map(item => item.title);
let db: RxDatabase;
// The orders are in a database of their own, as in the app.
let ordersDb: RxDatabase;
let collection: ReceiptEmailCollection;
let orders: RxCollection<PosOrder>;
let send: ReturnType<typeof vi.fn<ReceiptMailer['send']>>;
let mailer: ReceiptMailer;
let clock: number;
const now = () => clock;
let sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;

addRxPlugin(RxDBMigrationSchemaPlugin);

beforeEach(async () => {
  clock = Date.parse('2026-11-10T10:00:00.000Z');
  sleep = vi.fn(async (_ms: number) => {});
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  db = await createRxDatabase({ name: `emails_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  ({ receipt_emails: collection } = await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
  }));
  ordersDb = await createRxDatabase({ name: `orders_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  orders = await addPosOrderCollection(ordersDb);
  send = vi.fn<ReceiptMailer['send']>(async () => {});
  mailer = { send };
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => {
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
});

afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  await db.close();
  await ordersDb.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function order(id = 'sale', synced = false) {
  const now = new Date().toISOString();
  return orders.insert({ id, createdAt: now, updatedAt: now, currency: 'USD', pricesIncludeTax: false,
    lines: [], payments: [], customer: null, subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
    syncStatus: synced ? 'applied' : 'pending', ...(synced ? { serverRefs: { orderId: '115', totalMinor: 300 } } : {}) });
}
const request = () => collection.findOne('sale').exec();
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
const start = () => renderHook(() => useReceiptEmailSender({ collection, mailer, orders, now, sleep }));
async function sendFromDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Email Receipt' }));
  await vi.waitFor(() => screen.getByLabelText('Email Address'));
  fireEvent.click(screen.getByTestId('receipt-email-send'));
}

test('waits for sync, then the orders change sends once using the server order id', async () => {
  const sale = await order();
  await queueReceiptEmail(collection, 'sale', email);
  const readOrder = vi.spyOn(orders, 'findOne');
  start();
  await vi.waitFor(() => expect(readOrder).toHaveBeenCalledWith('sale'));
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect((await request())?.status).toBe('queued');
  await act(async () => { await sale.incrementalPatch({ syncStatus: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } }); });
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, undefined);
  expect((await request())?.sentAt).toEqual(expect.any(String));
  await tick();
  expect(send).toHaveBeenCalledTimes(1);
});

test('waits offline and sends once on the online event', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await settle();
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect((await request())?.status).toBe('queued');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  expect((await request())?.attempts).toBe(0);
  act(() => window.dispatchEvent(new Event('online')));
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, undefined);
});

test('a failed send is not retried by ticks; Send again queues exactly one more attempt', async () => {
  await order('sale', true);
  send.mockRejectedValueOnce(new CustomerServiceError('invalid', 'Invalid order ID'));
  start();
  render(<><ReceiptEmail collection={collection} orderId="sale" defaultEmail={email} /><PortalHost /></>);
  await sendFromDialog();
  await vi.waitFor(() => expect(screen.getByText('The store refused the email: Invalid order ID')).not.toBeNull());
  expect((await request())?.status).toBe('failed');
  await tick();
  await tick();
  act(() => window.dispatchEvent(new Event('online')));
  await settle();
  expect(send).toHaveBeenCalledTimes(1);
  // The refusal kept the dialog open.
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  await vi.waitFor(() => expect(toastTitles()).toContain('Email sent'));
  expect(send).toHaveBeenNthCalledWith(2, '115', email, undefined);
  expect(send).toHaveBeenCalledTimes(2);
  expect((await request())?.error).toBe('');
  expect((await request())?.attempts).toBe(1);
  await tick();
  expect(send).toHaveBeenCalledTimes(2);
});

test('a refused address is corrected in the open dialog and posted once more', async () => {
  await order('sale', true);
  send.mockRejectedValueOnce(new CustomerServiceError('invalid', 'Invalid address'));
  start();
  render(<><ReceiptEmail collection={collection} orderId="sale" defaultEmail={email} /><PortalHost /></>);
  await sendFromDialog();
  await vi.waitFor(() => expect(screen.getByTestId('receipt-email-error').textContent).toBe('The store refused the email: Invalid address'));
  expect(toastTitles()).toEqual([]);
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'right@example.invalid' } });
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  await vi.waitFor(() => expect(toastTitles()).toEqual(['Email sent']));
  await vi.waitFor(() => expect(screen.queryByLabelText('Email Address')).toBeNull());
  await settle();
  expect(toastTitles()).toEqual(['Email sent']);
  expect(send.mock.calls).toEqual([['115', email, undefined], ['115', 'right@example.invalid', undefined]]);
  expect(await collection.find().exec()).toHaveLength(1);
});

test('cancelling after a refusal keeps the failed address when the next dialog sends another', async () => {
  const error = 'The store refused the email: Invalid address';
  render(<><ReceiptEmail collection={collection} orderId="sale" defaultEmail={email} /><PortalHost /></>);
  await sendFromDialog();
  const first = await vi.waitFor(() => collection.findOne('sale').exec(true));
  await act(async () => { await first.incrementalPatch({ status: 'failed', attempts: 1, error }); });
  await vi.waitFor(() => expect(screen.getByTestId('receipt-email-error').textContent).toBe(error));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Email Receipt' }));
  fireEvent.change(await vi.waitFor(() => screen.getByLabelText('Email Address')), { target: { value: second } });
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  const other = await vi.waitFor(() => collection.findOne({ selector: { email: second, status: 'queued' } }).exec(true));
  expect(await collection.find().exec()).toMatchObject([{ id: 'sale', email, status: 'failed', error }, { email: second }]);
  await act(async () => { await other.incrementalPatch({ status: 'sent', attempts: 1 }); });
  await vi.waitFor(() => expect(screen.queryByLabelText('Email Address')).toBeNull());
  expect(await collection.find().exec()).toMatchObject([{ id: 'sale', email, status: 'failed', error }, { email: second, status: 'sent' }]);
});

test('order 90 shows its own failed address and no refusal from order 901', async () => {
  await collection.insert({ id: '90', email, status: 'sent', attempts: 1, queuedAt: new Date(0).toISOString() });
  await collection.insert({ id: '901', email: second, status: 'failed', error: 'Invalid address', attempts: 1, queuedAt: new Date(1).toISOString() });
  render(<ReceiptEmail collection={collection} orderId="90" defaultEmail={email} />);
  await settle();
  expect(screen.queryByTestId('receipt-email-failed-address')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  await collection.insert({ id: '90~1234abcd', email, status: 'failed', error: 'Invalid order', attempts: 1, queuedAt: new Date(2).toISOString() });
  await vi.waitFor(() => expect(screen.getByTestId('receipt-email-failed-address').textContent).toBe(`Not sent to ${email}.`));
});

test('a store that cannot be reached closes the dialog with the queued toast after one post', async () => {
  await order('sale', true);
  let fail!: (cause: Error) => void;
  const delivered = new Promise<void>((_resolve, reject) => { fail = reject; });
  send.mockImplementationOnce(() => delivered);
  start();
  render(<><ReceiptEmail collection={collection} orderId="sale" defaultEmail={email} /><PortalHost /></>);
  await sendFromDialog();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  await settle();
  expect(toastTitles()).toEqual([]);
  expect(screen.getByTestId('receipt-email-send').textContent).toBe('Sending…');
  await act(async () => { fail(new CustomerServiceError('network', 'Failed to fetch')); });
  await vi.waitFor(() => expect(toastTitles()).toEqual([queuedText]));
  expect(screen.queryByLabelText('Email Address')).toBeNull();
  await settle();
  expect(toastTitles()).toEqual([queuedText]);
  expect(send).toHaveBeenCalledTimes(1);
});

test('recovers an interrupted send as queued and posts it once', async () => {
  await order('sale', true);
  await collection.insert({ id: 'sale', email, status: 'sending', queuedAt: new Date().toISOString(), attempts: 0 });
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, undefined);
  expect((await request())?.attempts).toBe(1);
});

test('validates addresses and shows the refusal without queuing', async () => {
  await expect(queueReceiptEmail(collection, 'sale', 'nobody')).rejects.toThrow('Invalid email address');
  render(<><ReceiptEmail collection={collection} orderId="sale" defaultEmail="nobody" /><PortalHost /></>);
  await sendFromDialog();
  await vi.waitFor(() => expect(screen.getByText('Invalid email address')).not.toBeNull());
  expect(await request()).toBeNull();
});

test.each(['nobody', 'gee@example', 'gee@exa mple.com', 'gee@example.c'])('queueReceiptEmail refuses %j with v2\'s copy and writes no row', async value => {
  await expect(queueReceiptEmail(collection, 'sale', value)).rejects.toThrow('Invalid email address');
  expect(await request()).toBeNull();
});

const second = 'new@example.invalid';

test('two addresses queued offline both receive the receipt when online', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  await queueReceiptEmail(collection, 'sale', second);
  start();
  await settle();
  expect(send).not.toHaveBeenCalled();
  expect(await collection.find().exec()).toMatchObject([
    { id: 'sale', email, status: 'queued' }, { id: expect.stringMatching(/^sale~[0-9a-f]{8}$/), email: second, status: 'queued' },
  ]);
  online.mockReturnValue(true);
  act(() => window.dispatchEvent(new Event('online')));
  await vi.waitFor(async () => expect(await collection.find().exec()).toMatchObject([{ status: 'sent' }, { status: 'sent' }]));
  expect(send.mock.calls).toEqual([['115', email, undefined], ['115', second, undefined]]);
});

test('a second address queued during a send leaves the first result on the sending row', async () => {
  let finish!: () => void;
  send.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  send.mockRejectedValueOnce(new CustomerServiceError('invalid', 'Invalid address'));
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect((await request())?.status).toBe('sending');
  await queueReceiptEmail(collection, 'sale', second);
  const waiting = await collection.find().exec();
  finish();
  expect(waiting).toMatchObject([{ email, status: 'sending' }, { email: second, status: 'queued' }]);
  await vi.waitFor(async () => expect(await collection.find().exec()).toMatchObject([
    { id: 'sale', email, status: 'sent' }, { email: second, status: 'failed' },
  ]));
});

test('a sent plain row is reused for a different address', async () => {
  await (await queueReceiptEmail(collection, 'sale', email)).incrementalPatch({ status: 'sent' });
  await queueReceiptEmail(collection, 'sale', second);
  expect(await collection.find().exec()).toMatchObject([{ id: 'sale', email: second, status: 'queued' }]);
});

test('a failed plain row stays unchanged when another address is queued', async () => {
  const first = await queueReceiptEmail(collection, 'sale', email);
  const before = (await first.incrementalPatch({ status: 'failed', attempts: 1, error: 'Invalid address' })).toJSON();
  await queueReceiptEmail(collection, 'sale', second);
  expect((await request())?.toJSON()).toEqual(before);
  expect(await collection.find().exec()).toMatchObject([
    { id: 'sale' }, { id: expect.stringMatching(/^sale~[0-9a-f]{8}$/), email: second, status: 'queued' },
  ]);
});

test('a correction leaves a request that was retried meanwhile alone', async () => {
  const first = await queueReceiptEmail(collection, 'sale', email);
  await first.incrementalPatch({ status: 'failed', error: 'Invalid address' });
  const retried = await queueReceiptEmail(collection, 'sale', email);
  await queueReceiptEmail(collection, 'sale', second, undefined, { replaces: first.id });
  expect((await request())?.toJSON()).toEqual(retried.toJSON());
  expect(await collection.find().exec()).toMatchObject([
    { id: 'sale' }, { id: expect.stringMatching(/^sale~[0-9a-f]{8}$/), email: second, status: 'queued' },
  ]);
});

test('a correction replaces the failed copy even when the plain row was sent', async () => {
  const first = await queueReceiptEmail(collection, 'sale', email);
  const copy = await queueReceiptEmail(collection, 'sale', second);
  const before = (await first.incrementalPatch({ status: 'sent' })).toJSON();
  await copy.incrementalPatch({ status: 'failed', attempts: 1, error: 'Invalid address' });
  await queueReceiptEmail(collection, 'sale', 'right@example.invalid', undefined, { replaces: copy.id });
  expect((await request())?.toJSON()).toEqual(before);
  expect(copy.getLatest()).toMatchObject({ email: 'right@example.invalid', status: 'queued', attempts: 0 });
});

test('a correction to an address that already waits leaves the failed copy and sends one email', async () => {
  await queueReceiptEmail(collection, 'sale', email);
  const copy = await queueReceiptEmail(collection, 'sale', second);
  await copy.incrementalPatch({ status: 'failed', attempts: 1, error: 'Invalid address' });
  await queueReceiptEmail(collection, 'sale', email, undefined, { replaces: copy.id });
  expect(await collection.find().exec()).toMatchObject([
    { id: 'sale', email, status: 'queued' }, { id: copy.id, email: second, status: 'failed' },
  ]);
});

test('a correction for order 90 cannot replace a failed row of order 901', async () => {
  const longer = await queueReceiptEmail(collection, '901', email);
  const before = (await longer.incrementalPatch({ status: 'failed', error: 'Invalid address' })).toJSON();
  await (await queueReceiptEmail(collection, '90', email)).incrementalPatch({ status: 'failed', error: 'Invalid order' });
  const queued = await queueReceiptEmail(collection, '90', second, undefined, { replaces: '901' });
  expect((await collection.findOne('901').exec())?.toJSON()).toEqual(before);
  expect(queued.id).toMatch(/^90~[0-9a-f]{8}$/);
});

test('a failed read writes nothing and the next request for the same order reads again', async () => {
  const query = vi.spyOn(collection.storageInstance, 'query').mockRejectedValueOnce(new Error('disk'));
  await expect(queueReceiptEmail(collection, 'sale', email)).rejects.toThrow('disk');
  expect(query).toHaveBeenCalledTimes(1);
  expect(await request()).toBeNull();
  await expect(queueReceiptEmail(collection, 'sale', email)).resolves.toMatchObject({ id: 'sale', email });
  expect((await request())?.toJSON()).toMatchObject({ email, status: 'queued', attempts: 0 });
});

test('requeueing either waiting address updates its own row and billing switch', async () => {
  const a = await queueReceiptEmail(collection, 'sale', email, new Date(0));
  const b = await queueReceiptEmail(collection, 'sale', second, new Date(0));
  for (const [row, time] of [[a, 1], [b, 2]] as const) {
    const when = new Date(time);
    await queueReceiptEmail(collection, 'sale', ` ${row.email} `, when, { saveToBilling: true });
    expect(await collection.find().exec()).toHaveLength(2);
    expect(row.getLatest()).toMatchObject({ email: row.email, queuedAt: when.toISOString(), saveToBilling: true });
  }
});

test('concurrent requests survive a failed write and preserve both addresses on an empty order', async () => {
  const now = new Date('2027-01-01T12:00:00.000Z');
  await Promise.all([queueReceiptEmail(collection, 'sale', email, now), queueReceiptEmail(collection, 'sale', second, now)]);
  expect(await collection.find().exec()).toMatchObject([{ id: 'sale', email }, { email: second }]);
  vi.spyOn(collection, 'upsert').mockRejectedValueOnce(new Error('disk'));
  await Promise.all([expect(queueReceiptEmail(collection, 'other', email, now)).rejects.toThrow('disk'),
    expect(queueReceiptEmail(collection, 'other', second, now)).resolves.toMatchObject({ email: second })]);
  expect(await collection.find().exec()).toMatchObject([{ id: 'other', email: second }, { id: 'sale', email }, { email: second }]);
});

test('order 90 never takes an address from order 901', async () => {
  const longer = await queueReceiptEmail(collection, '901', email);
  // Guard: the previous plain-id lookup also left 901 alone.
  expect((await queueReceiptEmail(collection, '90', second)).id).toBe('90');
  expect((await collection.findOne('901').exec())?.toJSON()).toEqual(longer.toJSON());
  expect((await queueReceiptEmail(collection, '90', email)).id).toMatch(/^90~[0-9a-f]{8}$/);
  expect((await collection.findOne('901').exec())?.toJSON()).toEqual(longer.toJSON());
  expect((await collection.findOne('90').exec())?.email).toBe(second);
});

test('a correction upserts a trimmed request on the named failed plain row and clears error and sentAt', async () => {
  await collection.insert({ id: 'sale', email, status: 'failed', queuedAt: '2026-01-01T00:00:00.000Z',
    attempts: 3, nextAttemptAt: '2026-01-01T00:02:00.000Z', lastAttemptAt: '2026-01-01T00:01:00.000Z',
    sentAt: '2026-01-01T00:01:00.000Z', error: 'Previous error' });
  const now = new Date('2026-02-01T00:00:00.000Z');
  await queueReceiptEmail(collection, 'sale', ' a@b.co ', now, { replaces: 'sale' });
  expect((await request())?.toJSON()).toEqual({ id: 'sale', email: 'a@b.co', status: 'queued', queuedAt: now.toISOString(), attempts: 0, saveToBilling: false });
  expect(await collection.find().exec()).toHaveLength(1);
});

test('unauthorized errors ask the cashier to sign in again', async () => {
  await order('sale', true);
  send.mockRejectedValueOnce(new ConnectorUnauthorizedError('Expired token', 401));
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await vi.waitFor(async () => expect((await request())?.error).toBe('Sign in again to send the receipt'));
  expect((await request())?.status).toBe('failed');
});

test.each([
  ['invalid', 'Invalid order ID', 'The store refused the email: Invalid order ID'],
  ['server', 'Mail service failed', 'The store could not send the email (Mail service failed). Send again to retry.'],
  ['server', 'HTTP 409', 'The store could not send the email (HTTP 409). Send again to retry.'],
  ['server', 'unexpected response', 'The server did not send the email.'],
] as const)('%s errors fail once with the receipt message', async (code, message, expected) => {
  await order('sale', true);
  send.mockRejectedValueOnce(new CustomerServiceError(code, message));
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('failed'));
  expect((await request())?.error).toBe(expected);
  await tick();
  act(() => window.dispatchEvent(new Event('online')));
  await settle();
  expect((await request())?.status).toBe('failed');
  expect((await request())?.error).toBe(expected);
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, undefined);
});

test('sends oldest first, persists sending before the call and stays single-flight', async () => {
  await order('sale', true);
  await order('other', true);
  await queueReceiptEmail(collection, 'sale', email, new Date('2026-02-01'));
  await queueReceiptEmail(collection, 'other', 'older@example.invalid', new Date('2026-01-01'));
  let finish!: () => void;
  const delivered = new Promise<void>(resolve => { finish = resolve; });
  send.mockImplementationOnce(async () => { await delivered; });
  start();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenNthCalledWith(1, '115', 'older@example.invalid', undefined);
  expect((await collection.findOne('other').exec())?.status).toBe('sending');
  expect((await request())?.status).toBe('queued');
  await tick();
  act(() => window.dispatchEvent(new Event('online')));
  await settle();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); });
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenNthCalledWith(2, '115', email, undefined);
  expect(send).toHaveBeenCalledTimes(2);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(SEND_SPACING_MS);
});

test('a network failure stays queued, then retries after its back-off', async () => {
  send.mockRejectedValueOnce(new CustomerServiceError('network', 'Failed to fetch'));
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await vi.waitFor(async () => expect((await request())?.attempts).toBe(1));
  expect((await request())?.toJSON()).toMatchObject({ status: 'queued', error: 'Could not reach the store',
    lastAttemptAt: new Date(clock).toISOString(), nextAttemptAt: new Date(clock + 30_000).toISOString() });
  await tick();
  expect(send).toHaveBeenCalledTimes(1);
  clock += 30_000;
  await tick();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect((await request())?.attempts).toBe(2);
  expect((await request())?.error).toBe('');
  expect(send).toHaveBeenCalledTimes(2);
});

test('gives up after six tries on v2\'s back-off', async () => {
  send.mockRejectedValue(new CustomerServiceError('server', 'HTTP 503'));
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  start();
  for (let i = 1; i <= 5; i++) {
    await vi.waitFor(async () => expect((await request())?.toJSON()).toMatchObject({ attempts: i, status: 'queued' }));
    const nextAttemptAt = (await request())!.nextAttemptAt!;
    expect(nextAttemptAt).toBe(new Date(clock + 30_000 * 2 ** (i - 1)).toISOString());
    clock = Date.parse(nextAttemptAt);
    await tick();
  }
  await vi.waitFor(async () => expect((await request())?.toJSON()).toMatchObject({ status: 'failed', attempts: 6,
    error: 'The store could not send the email (HTTP 503) (gave up after 6 tries)' }));
  expect(send).toHaveBeenCalledTimes(6);
  clock += 900_000;
  await tick();
  expect(send).toHaveBeenCalledTimes(6);
});

test('a connectivity failure stops the pass', async () => {
  await order('other', true);
  await order('sale', true);
  await queueReceiptEmail(collection, 'other', 'older@example.invalid', new Date('2026-01-01'));
  await queueReceiptEmail(collection, 'sale', email, new Date('2026-02-01'));
  send.mockRejectedValueOnce(new CustomerServiceError('network', 'Failed to fetch'));
  start();
  await vi.waitFor(async () => expect((await collection.findOne('other').exec())?.attempts).toBe(1));
  await settle();
  expect(send).toHaveBeenCalledTimes(1);
  expect((await request())?.toJSON()).toMatchObject({ status: 'queued', attempts: 0 });
  await tick();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenNthCalledWith(2, '115', email, undefined);
  expect((await collection.findOne('other').exec())?.toJSON()).toMatchObject({ status: 'queued', attempts: 1 });
});

test.each([
  ['two ticks', async () => { await tick(); await tick(); }],
  ['the online event', async () => { act(() => window.dispatchEvent(new Event('online'))); await settle(); }],
] as const)('a connectivity failure after %s during the send still stops the pass', async (_name, duringSend) => {
  await order('other', true);
  await order('sale', true);
  await queueReceiptEmail(collection, 'other', 'older@example.invalid', new Date('2026-01-01'));
  await queueReceiptEmail(collection, 'sale', email, new Date('2026-02-01'));
  let fail!: (cause: Error) => void;
  const delivered = new Promise<void>((_resolve, reject) => { fail = reject; });
  send.mockImplementationOnce(() => delivered);
  start();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  await duringSend();
  await act(async () => { fail(new CustomerServiceError('network', 'Failed to fetch')); });
  await settle();
  expect(send).toHaveBeenCalledExactlyOnceWith('115', 'older@example.invalid', undefined);
  expect((await collection.findOne('other').exec())?.toJSON()).toMatchObject({ status: 'queued', attempts: 1 });
  expect((await request())?.toJSON()).toMatchObject({ status: 'queued', attempts: 0 });
  await tick();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
});

test('a remounted sender leaves a send still in flight alone', async () => {
  let finish!: () => void;
  const delivered = new Promise<void>(resolve => { finish = resolve; });
  send.mockImplementationOnce(async () => { await delivered; });
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  const first = start();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect((await request())?.status).toBe('sending');
  first.unmount();
  start();
  await settle();
  await tick();
  expect((await request())?.status).toBe('sending');
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); });
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledTimes(1);
});

test('a send that finishes during mount recovery is not posted again', async () => {
  let finish!: () => void;
  const delivered = new Promise<void>(resolve => { finish = resolve; });
  send.mockImplementationOnce(async () => { await delivered; });
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  const first = start();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect((await request())?.status).toBe('sending');
  first.unmount();
  const realFind = collection.find.bind(collection);
  vi.spyOn(collection, 'find').mockImplementationOnce(((query: any) => {
    const q = realFind(query);
    const exec = q.exec.bind(q);
    return Object.assign(q, { exec: async () => {
      const rows = await exec();
      finish();
      await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
      return rows;
    } });
  }) as typeof collection.find);
  start();
  await settle();
  await tick();
  await settle();
  expect((await request())?.toJSON()).toMatchObject({ status: 'sent', attempts: 1 });
  expect(send).toHaveBeenCalledTimes(1);
});

test('an email queued again during its send keeps the new request, which goes out next', async () => {
  let finish!: () => void;
  const delivered = new Promise<void>(resolve => { finish = resolve; });
  send.mockImplementationOnce(async () => { await delivered; });
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  await queueReceiptEmail(collection, 'sale', email, undefined, { saveToBilling: true });
  await act(async () => { finish(); });
  await vi.waitFor(async () => expect((await request())?.toJSON()).toMatchObject({ status: 'sent', email, saveToBilling: true, attempts: 1 }));
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenNthCalledWith(2, '115', email, { saveToBilling: true });
});

/** Runs `change` between the sender's read of the row and the write that claims it. */
async function beforeClaim(change: () => Promise<unknown>) {
  const row = (await request())!;
  const modify = row.incrementalModify.bind(row);
  return vi.spyOn(row, 'incrementalModify').mockImplementation(modify).mockImplementationOnce(async claim => { await change(); return modify(claim); });
}

test('a second address queued just before the claim and the first each receive one email', async () => {
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  const claim = await beforeClaim(() => queueReceiptEmail(collection, 'sale', 'new@example.invalid'));
  start();
  await vi.waitFor(async () => expect(await collection.find().exec()).toMatchObject([{ status: 'sent' }, { status: 'sent' }]));
  await tick();
  expect(claim).toHaveBeenCalled();
  expect(send.mock.calls).toEqual([['115', email, undefined], ['115', second, undefined]]);
  expect(await collection.find().exec()).toMatchObject([{ email, attempts: 1 }, { email: second, attempts: 1 }]);
});

test.each([[false, true], [true, false]])('Save to Billing changed from %s to %s just before the claim is the one sent', async (before, after) => {
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email, undefined, { saveToBilling: before });
  await beforeClaim(() => queueReceiptEmail(collection, 'sale', email, undefined, { saveToBilling: after }));
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, after ? { saveToBilling: true } : undefined);
});

test('a new request written together with the claim goes out once', async () => {
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  const row = (await request())!;
  const modify = row.incrementalModify.bind(row);
  vi.spyOn(row, 'incrementalModify').mockImplementation(modify).mockImplementationOnce(claim => {
    // RxDB is busy with one write of the row, so the claim and the new request share the next one.
    void modify(latest => latest);
    const claimed = modify(claim);
    void modify(latest => ({ ...latest, saveToBilling: true, status: 'queued' }));
    return claimed;
  });
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, { saveToBilling: true });
});

test.each(['deleted', 'failed', 'sending'] as const)('a row that is %s by the time of the claim is not posted, and the next one goes out', async state => {
  await order('sale', true);
  await order('other', true);
  await queueReceiptEmail(collection, 'sale', email, new Date('2026-01-01'));
  await queueReceiptEmail(collection, 'other', 'other@example.invalid', new Date('2026-02-01'));
  await beforeClaim(async () => {
    const row = (await request())!;
    await (state === 'deleted' ? row.incrementalRemove() : row.incrementalPatch({ status: state }));
  });
  start();
  await vi.waitFor(async () => expect((await collection.findOne('other').exec())?.status).toBe('sent'));
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith('115', 'other@example.invalid', undefined);
  expect((await request())?.status).toBe(state === 'deleted' ? undefined : state);
  expect(sleep).not.toHaveBeenCalled();
});

test.each(['after', 'before'] as const)('a result whose write failed once is written by the next tick; a new request %s it goes out', async when => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  send.mockImplementationOnce(async () => {
    vi.spyOn(collection, 'findOne').mockImplementationOnce((() => ({ exec: async () => { throw new Error('disk'); } })) as any);
  });
  start();
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  expect((await request())?.status).toBe('sending');
  if (when === 'after') {
    await tick();
    await vi.waitFor(async () => expect((await request())?.toJSON()).toMatchObject({ status: 'sent', attempts: 1 }));
    expect(send).toHaveBeenCalledTimes(1);
  }
  await queueReceiptEmail(collection, 'sale', email, undefined, { saveToBilling: true });
  if (when === 'before') await tick();
  await vi.waitFor(async () => expect((await request())?.toJSON()).toMatchObject({ status: 'sent', email, saveToBilling: true }));
  await tick();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenNthCalledWith(2, '115', email, { saveToBilling: true });
  expect(warn).toHaveBeenCalledTimes(1);
});

test('a recovery that fails with the database open is logged, and queued emails still go out', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  const cause = new Error('disk');
  vi.spyOn(collection, 'find').mockImplementationOnce((() => ({ exec: async () => { throw cause; } })) as any);
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(error).toHaveBeenCalledWith(cause);
});

test.each(['recovery', 'queued rows', 'order', 'claim', 'send'] as const)('a database closed during the %s ends quietly, with no email after it', async step => {
  const unhandled = vi.fn();
  const logged = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
  process.on('unhandledRejection', unhandled);
  try {
    await order('sale', true);
    await queueReceiptEmail(collection, 'sale', email);
    if (step === 'recovery') await (await request())!.incrementalPatch({ status: 'sending' });
    let reached = false;
    const close = async () => { reached = true; await db.close(); await ordersDb.close(); };
    if (step === 'claim') await beforeClaim(close);
    else if (step === 'send') send.mockImplementationOnce(close);
    else {
      const target: RxCollection<any> = step === 'order' ? orders : collection;
      const method = step === 'order' ? 'findOne' : 'find';
      const real = target[method].bind(target) as (query: any) => any;
      vi.spyOn(target, method).mockImplementation(((query: any) => {
        const q = real(query);
        if (step === 'queued rows' && query.selector.status !== 'queued') return q;
        const exec = q.exec.bind(q);
        return Object.assign(q, { exec: async () => { await close(); return exec(); } });
      }) as any);
    }
    start();
    await vi.waitFor(() => expect(reached && db.closed).toBe(true));
    await settle();
    await tick();
    expect(unhandled).not.toHaveBeenCalled();
    for (const log of logged) expect(log).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(step === 'send' ? 1 : 0);
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});

test('a recovery that fails is logged when only the orders database is closed', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const cause = new Error('disk');
  vi.spyOn(collection, 'find').mockImplementationOnce((() => ({ exec: async () => { await ordersDb.close(); throw cause; } })) as any);
  start();
  await vi.waitFor(() => expect(error).toHaveBeenCalledWith(cause));
  expect(db.closed).toBe(false);
});

test.each([
  ['its own database is closed ends the pass quietly', () => ordersDb, false],
  ['only the queue database is closed stays an unhandled rejection', () => db, true],
] as const)('a read of the order that rejects when %s', async (_name, closing, visible) => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    await order('sale', true);
    await order('other', true);
    await queueReceiptEmail(collection, 'sale', email, new Date('2026-01-01'));
    await queueReceiptEmail(collection, 'other', email, new Date('2026-02-01'));
    let fail!: (cause: Error) => void;
    const held = new Promise<never>((_resolve, reject) => { fail = reject; });
    const read = vi.spyOn(orders, 'findOne').mockImplementationOnce((() => ({ exec: () => held })) as any);
    start();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await closing().close();
    expect([db.closed, ordersDb.closed]).toEqual([visible, !visible]);
    const cause = new Error('disk');
    fail(cause);
    await settle();
    expect(unhandled.mock.calls.map(([reason]) => reason)).toEqual(visible ? [cause] : []);
    expect(read).toHaveBeenCalledExactlyOnceWith('sale');
    expect(send).not.toHaveBeenCalled();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});

test('a v0 receipt email migrates with no attempts', async () => {
  const v0Schema: RxJsonSchema<Omit<ReceiptEmailRow, 'attempts' | 'nextAttemptAt' | 'lastAttemptAt' | 'saveToBilling' | 'storeOrderId'>> = {
    version: 0, primaryKey: 'id', type: 'object',
    properties: {
      id: { type: 'string', maxLength: 64 },
      email: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'sending', 'sent', 'failed'] },
      queuedAt: { type: 'string', maxLength: 32 },
      sentAt: { type: 'string' }, error: { type: 'string' },
    },
    required: ['id', 'email', 'status', 'queuedAt'],
    indexes: ['queuedAt'],
  };
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: `emails_migration_${crypto.randomUUID()}`, multiInstance: false, storage };
  const row = { id: 'sale', email, status: 'failed', queuedAt: '2026-01-01T00:00:00.000Z', error: 'Bad address' };
  const oldDb = await createRxDatabase(options);
  try {
    const { receipt_emails } = await oldDb.addCollections({ receipt_emails: { schema: v0Schema } });
    await receipt_emails.insert(row);
  } finally {
    await oldDb.close();
  }
  const migratedDb = await createRxDatabase(options);
  try {
    const { receipt_emails } = await migratedDb.addCollections({
      receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
    });
    expect((await receipt_emails.findOne('sale').exec())?.toJSON()).toEqual({ ...row, attempts: 0 });
  } finally {
    await migratedDb.remove();
  }
});

test('a waiting v1 row survives the move to v2', async () => {
  const v1Schema: RxJsonSchema<Omit<ReceiptEmailRow, 'storeOrderId'>> = {
    version: 1, primaryKey: 'id', type: 'object',
    properties: {
      id: { type: 'string', maxLength: 64 },
      email: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'sending', 'sent', 'failed'] },
      queuedAt: { type: 'string', maxLength: 32 },
      attempts: { type: 'integer', minimum: 0 },
      nextAttemptAt: { type: 'string' },
      lastAttemptAt: { type: 'string' },
      saveToBilling: { type: 'boolean' },
      sentAt: { type: 'string' }, error: { type: 'string' },
    },
    required: ['id', 'email', 'status', 'queuedAt', 'attempts'],
    indexes: ['queuedAt'],
  };
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: `emails_migration_${crypto.randomUUID()}`, multiInstance: false, storage };
  const row = { id: 'sale', email, status: 'queued' as const, queuedAt: '2026-11-10T09:58:00.000Z', attempts: 2,
    lastAttemptAt: '2026-11-10T09:59:00.000Z', nextAttemptAt: '2026-11-10T10:00:00.000Z', saveToBilling: true,
    error: 'Could not reach the store' };
  const oldDb = await createRxDatabase(options);
  try {
    const { receipt_emails } = await oldDb.addCollections({ receipt_emails: { schema: v1Schema } });
    await receipt_emails.insert(row);
  } finally {
    await oldDb.close();
  }
  const migratedDb = await createRxDatabase(options);
  try {
    const { receipt_emails } = await migratedDb.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
      receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
    });
    const migrated = () => receipt_emails.findOne('sale').exec();
    expect((await migrated())?.toJSON()).toEqual(row);
    // It still resolves through the local sale.
    await order('sale', true);
    const { unmount } = renderHook(() => useReceiptEmailSender({ collection: receipt_emails, mailer, orders, now, sleep }));
    await vi.waitFor(async () => expect((await migrated())?.toJSON()).toMatchObject({ status: 'sent', attempts: 3 }));
    expect(send).toHaveBeenCalledExactlyOnceWith('115', email, { saveToBilling: true });
    unmount();
  } finally {
    await migratedDb.remove();
  }
});

test('a row with a store order id is posted to it without a local sale', async () => {
  // The control: the same row without the id has no order to go to.
  await queueReceiptEmail(collection, 'control', email, new Date('2026-01-01'));
  await queueReceiptEmail(collection, '901', email, new Date('2026-01-02'), { storeOrderId: '901' });
  expect((await collection.findOne('control').exec())?.toJSON()).not.toHaveProperty('storeOrderId');
  start();
  await vi.waitFor(async () => expect((await collection.findOne('901').exec())?.status).toBe('sent'));
  await tick();
  expect(send).toHaveBeenCalledExactlyOnceWith('901', email, undefined);
  expect((await collection.findOne('control').exec())?.toJSON()).toMatchObject({ status: 'queued', attempts: 0 });
});

test.each(['collection', 'mailer', 'orders'] as const)('does nothing without %s', async missing => {
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  renderHook(() => useReceiptEmailSender({ collection, mailer, orders, [missing]: null }));
  await settle();
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect((await request())?.status).toBe('queued');
});

test('cleans up subscriptions, the online listener and interval on unmount', async () => {
  await order('sale', true);
  const remove = vi.spyOn(window, 'removeEventListener');
  const clear = vi.spyOn(globalThis, 'clearInterval');
  const { unmount } = start();
  await settle();
  unmount();
  expect(remove).toHaveBeenCalledWith('online', expect.any(Function));
  expect(clear).toHaveBeenCalled();
  await queueReceiptEmail(collection, 'sale', email);
  await tick();
  window.dispatchEvent(new Event('online'));
  await settle();
  expect(send).not.toHaveBeenCalled();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}
/** The app's sender sits above the screens (components/receipt-email-sender.tsx); this one posts with the test's mailer. */
function Sender({ mailer }: { mailer: ReceiptMailer | null }) {
  const outbox = useOutbox();
  useReceiptEmailSender({ collection, mailer, orders: outbox.enabled ? outbox.orders : null });
  return null;
}

test.each([true, false])('completed sale receipt UI, mailer available: %s', async available => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  let sync!: () => void, finish!: () => void;
  const synced = new Promise<void>(resolve => { sync = resolve; });
  const delivered = new Promise<void>(resolve => { finish = resolve; });
  send.mockImplementation(async () => { await delivered; });
  const transport: CommandTransport<OrderCreateEnvelope> = { send: vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => {
    await synced;
    return { kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied',
      serverRefs: { orderId: '115', totalMinor: 300 } })) };
  }) };
  const gee = { id: '7', name: 'Gee Four', email };
  const customers = { search: vi.fn(async () => [gee]), create: vi.fn(async () => gee) };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => transport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <Sender mailer={available ? mailer : null} />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          customers={customers} mailer={available ? mailer : null} receiptEmails={collection} />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  fireEvent.click(screen.getByTestId('cart-customer-name'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  fireEvent.click(await vi.waitFor(() => screen.getByLabelText('Gee Four, gee@example.invalid')));
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-order')).not.toBeNull());
  if (available) {
    fireEvent.click(screen.getByRole('button', { name: 'Email Receipt' }));
    expect((await vi.waitFor(() => screen.getByLabelText('Email Address')) as HTMLInputElement).value).toBe(email);
    expect(screen.getByTestId('receipt-email-send').textContent).toBe('Send when online');
    fireEvent.click(screen.getByTestId('receipt-email-send'));
    await vi.waitFor(() => expect(toastTitles()).toContain(queuedText));
    expect(screen.queryByLabelText('Email Address')).toBeNull();
    expect(send).not.toHaveBeenCalled();
    await act(async () => { sync(); });
    await vi.waitFor(() => expect(screen.getByText('Sending the receipt…')).not.toBeNull());
    expect(send).toHaveBeenCalledExactlyOnceWith('115', email, undefined);
    await act(async () => { finish(); });
    await vi.waitFor(() => expect(toastTitles()).toContain('Email sent'));
  } else {
    expect(screen.queryByRole('button', { name: 'Email Receipt' })).toBeNull();
    await act(async () => { sync(); finish(); });
    expect(await collection.find().exec()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  }
  await vi.waitFor(() => expect(screen.queryByTestId('sync-status')).toBeNull());
}, 20_000);

test('the last receipt and email offer follow a change to the stored buyer while open', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  let sales: RxCollection<PosOrder> | null = null;
  function Sales() {
    const outbox = useOutbox();
    sales = outbox.enabled ? outbox.orders : null;
    return null;
  }
  const transport: CommandTransport<OrderCreateEnvelope> = { send: async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })) }) };
  const buyer = { id: '7', name: 'Gee Four', email, billing: { firstName: 'Gee', lastName: 'Billing' },
    taxIds: [{ type: 'eu_vat', value: 'DE123', label: 'VAT' }] };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => transport} storage={getRxStorageMemory()}>
        <Sales />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          defaultCustomer={buyer} capabilities={{ orderCreate: 12 }} mailer={mailer} receiptEmails={collection} />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(sales).not.toBeNull());
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  expect(await screen.findByText('Customer: Gee Billing')).not.toBeNull();
  expect(screen.getByTestId('receipt-customer-tax-id').textContent).toBe('VAT: DE123');
  fireEvent.click(screen.getByTestId('receipt-email-button'));
  expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(email);
  fireEvent.click(screen.getByTestId('dialog-footer-close'));
  const row = await vi.waitFor(async () => sales!.findOne({ selector: { syncStatus: 'applied' } }).exec(true));
  const customer = { id: '12', name: 'Tess Town', email: 'tess@example.invalid' };
  await act(async () => { await row.incrementalPatch({ customer }); });
  expect(await screen.findByText('Customer: Tess Town')).not.toBeNull();
  expect(screen.queryByTestId('receipt-customer-tax-id')).toBeNull();
  fireEvent.click(screen.getByTestId('receipt-email-button'));
  expect((await screen.findByTestId('receipt-email-address') as HTMLInputElement).value).toBe(customer.email);
}, 20_000);

// total_mismatch is refused for good; store_configuration can be sent again with Save to store.
test.each([['total_mismatch', false], ['store_configuration', true]] as const)('the till receipt of a sale refused with %s, email offered: %s', async (code, offered) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const transport: CommandTransport<OrderCreateEnvelope> = { send: async batch => ({ kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'rejected', error: { code, message: 'No.' } })) }) };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => transport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} mailer={mailer} receiptEmails={collection} />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-store-line').textContent).toBe('Not saved to the store · no order number'));
  expect(screen.queryByTestId('receipt-email-button') !== null).toBe(offered);
}, 20_000);

test('a queued email keeps Save to Billing for the send', async () => {
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email, undefined, { saveToBilling: true });
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, { saveToBilling: true });
});

test('an email queued without the switch sends without Save to Billing', async () => {
  await order('sale', true);
  await queueReceiptEmail(collection, 'sale', email);
  start();
  await vi.waitFor(async () => expect((await request())?.status).toBe('sent'));
  expect(send).toHaveBeenCalledExactlyOnceWith('115', email, undefined);
});

test.each([['a mailer', true], ['no mailer', false]])('#1076 E-1: without the waiting emails the sale receipt with %s has no Email Receipt, keeps print, and says why: %s', async (_name, available) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: () => new Promise<never>(() => {}) })} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          mailer={available ? mailer : null} receiptEmailsMissing />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-order')).not.toBeNull());
  expect(screen.queryByTestId('receipt-email-off')?.textContent)
    .toBe(available ? 'Sending receipts by email is off: the waiting emails could not be opened.' : undefined);
  expect(screen.queryByTestId('receipt-email-button')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Print receipt' }).length).toBeGreaterThan(0);
}, 20_000);

test('#1076 E-1: a till that sends no sales to a store says nothing about the waiting emails', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(
    <SessionProvider>
      <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
        storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} mailer={mailer} receiptEmailsMissing />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await vi.waitFor(() => expect(screen.getByTestId('receipt-order')).not.toBeNull());
  expect(screen.queryByTestId('receipt-email-off')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Print receipt' }).length).toBeGreaterThan(0);
}, 20_000);
