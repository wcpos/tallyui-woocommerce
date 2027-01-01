import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import type { RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { PortalHost } from '@tallyui/primitives';
import { ReceiptEmail } from '../components/receipt-email';
import { receiptEmailSchema, receiptEmailMigrationStrategies } from '../lib/receipts/receipt-emails';
import type { ReceiptEmail as ReceiptEmailRow, ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { dismissToast, getToasts } from '../lib/toast/toast';

addRxPlugin(RxDBMigrationSchemaPlugin);

const email = 'gee@example.invalid';
const notice = 'This device can’t reach your store right now. The receipt will be emailed automatically when the connection returns.';
const replaces = 'Replaces gee@example.invalid on this order’s billing address.';
let db: RxDatabase;
let collection: ReceiptEmailCollection;

beforeEach(async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  db = await createRxDatabase({ name: `receipt_email_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  ({ receipt_emails: collection } = await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
  }));
});

afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  await db.close();
  // First the mocks: a spied fake setTimeout would otherwise come back after the real one.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const request = () => collection.findOne('sale').exec();
const receipt = (props: Partial<ComponentProps<typeof ReceiptEmail>> = {}) =>
  <><ReceiptEmail collection={collection} orderId="sale" defaultEmail={email} {...props} /><PortalHost /></>;
const show = (props: Partial<ComponentProps<typeof ReceiptEmail>> = {}) => render(receipt(props));
async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Email Receipt' }));
  return vi.waitFor(() => screen.getByLabelText('Email Address') as HTMLInputElement);
}
const saveSwitch = () => screen.getByRole('switch', { name: 'Save email to the customer' });
const insert = (row: Partial<ReceiptEmailRow>) =>
  collection.insert({ id: 'sale', queuedAt: '2026-11-10T10:00:00.000Z', attempts: 1, ...row } as ReceiptEmailRow);
const sendLabel = () => screen.getByTestId('receipt-email-send').textContent;
const queuedToast = { type: 'success', title: 'Receipt email queued', description: 'It will send as soon as this device can reach your store.' };
const toasts = () => getToasts().map(({ type, title, description }) => ({ type, title, description }));
const waitForQueuedToast = () => vi.waitFor(() => expect(toasts()).toEqual([queuedToast]));
const sentToast = { type: 'success', title: 'Email sent', description: undefined };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
/** No sender is mounted: this writes to the row what the sender would. */
async function answer(change: Partial<ReceiptEmailRow>) {
  await act(async () => { await (await request())!.incrementalPatch(change); });
  await settle();
}
/** Presses Send online and waits until the request to `address` is queued. */
async function pressSend(address = email) {
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  await vi.waitFor(async () => expect((await request())?.toJSON()).toMatchObject({ email: address, status: 'queued', attempts: 0 }));
  await settle();
}
const unreachable = { status: 'queued', attempts: 1, error: 'Could not reach the store' } as const;
const sendButton = () => screen.getByTestId('receipt-email-send') as HTMLButtonElement;
function expectWaiting() {
  expect(sendLabel()).toBe('Sending…');
  expect(sendButton().disabled).toBe(true);
  expect(sendButton().getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByTestId('receipt-email-error')).toBeNull();
  expect(toasts()).toEqual([]);
}
const expectClosed = () => expect(screen.queryByTestId('receipt-email-send')).toBeNull();

test('opens the Email Receipt dialog with the sale\'s address, save to billing off, and Send', async () => {
  show();
  expect(screen.queryByLabelText('Email Address')).toBeNull();
  const field = await openDialog();
  expect(field.value).toBe(email);
  expect(saveSwitch().getAttribute('aria-checked')).toBe('false');
  expect(sendLabel()).toBe('Send');
  expect(screen.queryByTestId('receipt-email-offline-notice')).toBeNull();
});

test('Send queues the trimmed address, closes the dialog and shows the queued toast', async () => {
  show();
  fireEvent.change(await openDialog(), { target: { value: ' other@example.invalid ' } });
  await pressSend('other@example.invalid');
  await answer(unreachable);
  await waitForQueuedToast();
  expect(screen.queryByText('Receipt email queued')).toBeNull();
  expect(screen.queryByText('It will send as soon as this device can reach your store.')).toBeNull();
  expect(screen.queryByLabelText('Email Address')).toBeNull();
  screen.getByRole('button', { name: 'Email Receipt' });
  expect((await request())?.toJSON()).toMatchObject({ email: 'other@example.invalid', status: 'queued' });
});

test.each(['nobody', 'gee@example', 'gee@exa mple.com'])('an invalid address %j keeps the dialog open with the refusal and queues nothing', async value => {
  show({ defaultEmail: value });
  await openDialog();
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  await vi.waitFor(() => expect(screen.getByTestId('receipt-email-error').textContent).toBe('Invalid email address'));
  expect((screen.getByLabelText('Email Address') as HTMLInputElement).value).toBe(value);
  expect(await request()).toBeNull();
});

test('correcting an invalid address sends, closes the dialog and queues the corrected address', async () => {
  show();
  const field = await openDialog();
  fireEvent.change(field, { target: { value: 'gee@example' } });
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  await vi.waitFor(() => expect(screen.getByTestId('receipt-email-error').textContent).toBe('Invalid email address'));
  fireEvent.change(field, { target: { value: 'gee@example.com' } });
  await pressSend('gee@example.com');
  await answer(unreachable);
  await waitForQueuedToast();
  expect(screen.queryByLabelText('Email Address')).toBeNull();
  expect((await request())?.toJSON()).toMatchObject({ email: 'gee@example.com', status: 'queued' });
});

test('with Save to Billing on, a different address shows the billing email it replaces', async () => {
  show();
  fireEvent.change(await openDialog(), { target: { value: 'other@example.invalid' } });
  expect(screen.queryByTestId('receipt-email-billing-replaces')).toBeNull();
  fireEvent.click(saveSwitch());
  expect(screen.getByTestId('receipt-email-billing-replaces').textContent).toBe(replaces);
  fireEvent.click(saveSwitch());
  expect(screen.queryByTestId('receipt-email-billing-replaces')).toBeNull();
});

test('no replace notice while the address matches the billing email, spaces aside', async () => {
  show();
  const field = await openDialog();
  fireEvent.click(saveSwitch());
  expect(screen.queryByTestId('receipt-email-billing-replaces')).toBeNull();
  fireEvent.change(field, { target: { value: ' gee@example.invalid ' } });
  expect(screen.queryByTestId('receipt-email-billing-replaces')).toBeNull();
});

test('no replace notice when the order has no billing email', async () => {
  show({ defaultEmail: '' });
  fireEvent.change(await openDialog(), { target: { value: 'other@example.invalid' } });
  fireEvent.click(saveSwitch());
  expect(screen.queryByTestId('receipt-email-billing-replaces')).toBeNull();
});

test.each([
  ['the store has not confirmed the sale', true, true],
  ['the device is offline', false, false],
] as const)('%s: Send when online and the offline notice', async (_, localOnly, online) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  show({ localOnly });
  await openDialog();
  expect(sendLabel()).toBe('Send when online');
  expect(screen.getByTestId('receipt-email-offline-notice').textContent).toBe(notice);
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  await waitForQueuedToast();
  expect((await request())?.status).toBe('queued');
});

test('the button label follows the online and offline events', async () => {
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  show();
  await openDialog();
  expect(sendLabel()).toBe('Send when online');
  onLine.mockReturnValue(true);
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(sendLabel()).toBe('Send');
  onLine.mockReturnValue(false);
  act(() => { window.dispatchEvent(new Event('offline')); });
  expect(sendLabel()).toBe('Send when online');
});

test('the save to billing switch toggles; Cancel closes without queuing and the next open starts off', async () => {
  show();
  await openDialog();
  fireEvent.click(saveSwitch());
  expect(saveSwitch().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByLabelText('Email Address')).toBeNull();
  expect(await request()).toBeNull();
  await openDialog();
  expect(saveSwitch().getAttribute('aria-checked')).toBe('false');
});

const failedRow = { status: 'failed', email: 'old@example.invalid', error: 'The store refused the email: Invalid order ID' } as const;

test.each([
  ['failed', failedRow, 'The store refused the email: Invalid order ID', true],
  ['queued with a deferred reason', { status: 'queued', email, error: 'Could not reach the store' }, 'Could not reach the store', true],
  ['sending', { status: 'sending', email }, 'Sending the receipt…', false],
] as const)('a %s row shows its state', async (_, row, text, button) => {
  await insert(row);
  show();
  await vi.waitFor(() => screen.getByText(text));
  expect(screen.queryByTestId('receipt-email-failed-address') !== null).toBe(row.status === 'failed');
  expect(screen.queryByRole('button', { name: 'Email Receipt' }) !== null).toBe(button);
});

test('an already-sent request shows no toast on mount, then Email sent once when a resend is sent', async () => {
  const row = await insert({ status: 'sent', email, sentAt: '2026-11-10T10:01:00.000Z', error: '' });
  show();
  await act(async () => { await row.getLatest().incrementalPatch({ status: 'queued' }); });
  await vi.waitFor(async () => expect((await request())?.status).toBe('queued'));
  screen.getByRole('button', { name: 'Email Receipt' });
  expect(screen.queryByText('Email sent')).toBeNull();
  expect(toasts()).toEqual([]);
  await act(async () => { await row.getLatest().incrementalPatch({ status: 'sent', sentAt: '2026-11-10T10:05:00.000Z' }); });
  await vi.waitFor(() => screen.getByRole('button', { name: 'Email Receipt' }));
  expect(toasts()).toEqual([{ type: 'success', title: 'Email sent', description: undefined }]);
  await act(async () => { await row.getLatest().incrementalPatch({ sentAt: '2026-11-10T10:06:00.000Z' }); });
  await vi.waitFor(async () => expect((await request())?.sentAt).toBe('2026-11-10T10:06:00.000Z'));
  expect(toasts()).toEqual([{ type: 'success', title: 'Email sent', description: undefined }]);
});

test('a queued row keeps Email Receipt; sending again queues the new address and toasts again', async () => {
  await insert({ status: 'queued', email, error: '' });
  show();
  const field = await openDialog();
  expect(field.value).toBe(email);
  fireEvent.change(field, { target: { value: 'other@example.invalid' } });
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  const other = await vi.waitFor(() => collection.findOne({ selector: { email: 'other@example.invalid' } }).exec(true));
  expect(other.toJSON()).toMatchObject({ status: 'queued', attempts: 0 });
  await act(async () => { await other.incrementalPatch(unreachable); });
  await waitForQueuedToast();
  expect(await collection.find().exec()).toMatchObject([{ email, status: 'queued' }, { email: 'other@example.invalid', status: 'queued' }]);
  expect(screen.queryByLabelText('Email Address')).toBeNull();
  screen.getByRole('button', { name: 'Email Receipt' });
});

test('a failed email shows the attempted address on the receipt and reopens the dialog with the order address', async () => {
  await insert(failedRow);
  show();
  await vi.waitFor(() => screen.getByText(failedRow.error));
  expect(screen.getByTestId('receipt-email-failed-address').textContent).toBe('Not sent to old@example.invalid.');
  expect((await openDialog()).value).toBe(email);
});

test('the save switch reads v2\'s "Save email to the customer"', async () => {
  show();
  await openDialog();
  expect(saveSwitch().getAttribute('data-testid')).toBe('receipt-email-save-to-billing');
  expect(screen.getByText('Save email to the customer')).not.toBeNull();
  expect(screen.queryByText('Save email to Billing Address')).toBeNull();
  expect(screen.queryByLabelText('Save email to Billing Address')).toBeNull();
});

test('switching Save to Billing on stores it on the queued row', async () => {
  show();
  await openDialog();
  fireEvent.click(saveSwitch());
  await pressSend();
  await answer(unreachable);
  await waitForQueuedToast();
  expect((await collection.findOne('sale').exec())?.saveToBilling).toBe(true);
});

const refusal = 'The store refused the email: Invalid address';

test('only the second address can answer its dialog, even with matching timestamps', async () => {
  await insert({ email, status: 'queued', attempts: 0 });
  show();
  fireEvent.change(await openDialog(), { target: { value: next } });
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  const other = await vi.waitFor(() => collection.findOne({ selector: { email: next } }).exec(true));
  await settle();
  expectWaiting();
  await answer({ status: 'failed', error: failedRow.error, queuedAt: other.queuedAt });
  expectWaiting();
  await act(async () => { await other.incrementalPatch({ status: 'failed', error: refusal }); });
  await vi.waitFor(() => expect(screen.getByTestId('receipt-email-error').textContent).toBe(refusal));
});

test('a sent suffix row stays quiet on mount and each subsequent send toasts once', async () => {
  await insert({ id: 'sale~1234abcd', email: 'past@example.invalid', status: 'sent' });
  await insert({ email, status: 'queued' });
  show();
  await settle();
  expect(toasts()).toEqual([]);
  const other = await insert({ id: 'sale~abcd1234', email: next, status: 'queued' });
  await answer({ status: 'sent' });
  expect(toasts()).toEqual([sentToast]);
  await act(async () => { await other.incrementalPatch({ status: 'sent' }); });
  await vi.waitFor(() => expect(toasts()).toEqual([sentToast, sentToast]));
});

test('the receipt shows only the newest address’s failure', async () => {
  await insert(failedRow);
  show();
  await vi.waitFor(() => screen.getByText(failedRow.error));
  const other = await insert({ id: 'sale~1234abcd', email: next, status: 'queued', queuedAt: '2026-11-11T10:00:00.000Z' });
  await vi.waitFor(() => expect(screen.queryByTestId('receipt-email-failed-address')).toBeNull());
  expect(screen.queryByText(failedRow.error)).toBeNull();
  await answer({ status: 'queued', error: '' });
  await act(async () => { await other.incrementalPatch({ status: 'failed', error: refusal }); });
  await vi.waitFor(() => screen.getByText(`Not sent to ${next}.`));
  expect(screen.getByText(refusal)).not.toBeNull();
});

test('the dialog waits while the request is queued and sending, then sent closes it with Email sent alone', async () => {
  show();
  await openDialog();
  await pressSend();
  expectWaiting();
  await answer({ status: 'sending' });
  expectWaiting();
  expect(screen.queryByText('Sending the receipt…')).toBeNull();
  await answer({ status: 'sent', attempts: 1, error: '' });
  expectClosed();
  expect(toasts()).toEqual([sentToast]);
});

test('a refusal keeps the dialog with the typed address and the reason once; the corrected address is sent', async () => {
  show();
  const field = await openDialog();
  fireEvent.change(field, { target: { value: 'typo@example.invalid' } });
  await pressSend('typo@example.invalid');
  const first = (await request())!.queuedAt;
  await answer({ status: 'sending' });
  await answer({ status: 'failed', attempts: 1, error: refusal });
  expect(screen.getByTestId('receipt-email-error').textContent).toBe(refusal);
  expect(screen.getAllByText(refusal)).toHaveLength(1);
  expect(screen.queryByTestId('receipt-email-failed-address')).toBeNull();
  expect((screen.getByLabelText('Email Address') as HTMLInputElement).value).toBe('typo@example.invalid');
  expect(toasts()).toEqual([]);
  expect(sendLabel()).toBe('Send');
  expect(sendButton().disabled).toBe(false);
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'right@example.invalid' } });
  await pressSend('right@example.invalid');
  expect((await request())!.queuedAt).not.toBe(first);
  expectWaiting();
  await answer({ status: 'sent', attempts: 1, error: '' });
  expectClosed();
  expect(toasts()).toEqual([sentToast]);
});

test('Cancel after a refusal closes without a toast and the receipt shows the refusal', async () => {
  show();
  await openDialog();
  await pressSend();
  await answer({ status: 'failed', attempts: 1, error: refusal });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expectClosed();
  expect(toasts()).toEqual([]);
  screen.getByText(refusal);
  expect(screen.getByTestId('receipt-email-failed-address').textContent).toBe(`Not sent to ${email}.`);
});

test('a store that cannot be reached closes the waiting dialog with the queued toast', async () => {
  show();
  await openDialog();
  await pressSend();
  await answer({ status: 'sending' });
  expectWaiting();
  await answer(unreachable);
  expect(toasts()).toEqual([queuedToast]);
  expectClosed();
});

test.each(['offline event', 'localOnly'] as const)('%s while waiting closes the dialog with the queued toast', async how => {
  const { rerender } = show();
  await openDialog();
  await pressSend();
  expectWaiting();
  if (how === 'localOnly') rerender(receipt({ localOnly: true }));
  else {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
  }
  expect(toasts()).toEqual([queuedToast]);
  expectClosed();
});

/** The fake clock also runs with the real one, so RxDB's own timers fire. */
const fakeTimeouts = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

test('with no answer for 15 seconds the dialog closes with the queued toast; a later send still says Email sent', async () => {
  fakeTimeouts();
  const clock = () => vi.getMockedSystemTime()!.getTime();
  const start = globalThis.setTimeout;
  let armedAt = NaN;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
    if (ms === 15_000) armedAt = clock();
    return start(run, ms);
  }) as typeof setTimeout);
  show();
  await openDialog();
  await pressSend();
  // The clock stands still here, so the limit is met to the millisecond.
  vi.setTimerTickMode('manual');
  await pass(armedAt + 14_999 - clock());
  expectWaiting();
  await pass(1);
  vi.setTimerTickMode('interval', 20);
  expect(toasts()).toEqual([queuedToast]);
  expectClosed();
  await answer({ status: 'sent', attempts: 1, error: '' });
  expect(toasts()).toEqual([sentToast, queuedToast]);
});

test.each([
  ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
  ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
] as const)('%s while waiting closes with the queued toast once and leaves the request', async (_, close) => {
  show();
  await openDialog();
  await pressSend();
  await answer({ status: 'sending' });
  const before = (await request())!.toJSON();
  expectWaiting();
  close();
  await settle();
  expect(toasts()).toEqual([queuedToast]);
  expectClosed();
  screen.getByText('Sending the receipt…');
  expect((await request())!.toJSON()).toEqual(before);
});

test('Cancel before the request is stored says queued only once it is', async () => {
  show();
  await openDialog();
  let store!: () => void;
  const held = new Promise<void>(resolve => { store = resolve; });
  const upsert = collection.upsert.bind(collection);
  vi.spyOn(collection, 'upsert').mockImplementationOnce((async (row: ReceiptEmailRow) => { await held; return upsert(row); }) as never);
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await settle();
  expectClosed();
  expect(toasts()).toEqual([]);
  await act(async () => { store(); });
  await waitForQueuedToast();
  expect((await request())?.status).toBe('queued');
});

const next = 'next@example.invalid';
const cancel = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
/** Presses Send with the write held; the returned functions let it land, or fail. */
function sendHeld() {
  let store!: () => void, fail!: (cause: Error) => void;
  const held = new Promise<void>((resolve, reject) => { store = resolve; fail = reject; });
  const upsert = collection.upsert.bind(collection);
  vi.spyOn(collection, 'upsert').mockImplementationOnce((async (row: ReceiptEmailRow) => { await held; return upsert(row); }) as never);
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  const end = async (run: () => void) => { await act(async () => { run(); }); await settle(); };
  return { store: () => end(store), fail: (message: string) => end(() => fail(new Error(message))) };
}
/** Closes the dialog, opens it again and types the next address. */
async function reopen(close: () => void) {
  close();
  expectClosed();
  fireEvent.change(await openDialog(), { target: { value: next } });
}
function expectNextDialog(label = 'Send') {
  expect((screen.getByLabelText('Email Address') as HTMLInputElement).value).toBe(next);
  expect(screen.queryByTestId('receipt-email-error')).toBeNull();
  expect(sendLabel()).toBe(label);
  expect(sendButton().disabled).toBe(false);
}

test.each([
  ['Cancel', 'refused', cancel, () => answer({ status: 'failed', attempts: 1, error: refusal }), []],
  ['Cancel', 'sent', cancel, () => answer({ status: 'sent', attempts: 1, error: '' }), [sentToast]],
  ['Cancel', 'not answered for 15 seconds', cancel, () => pass(15_000), []],
  ['Escape', 'refused', escape, () => answer({ status: 'failed', attempts: 1, error: refusal }), []],
] as const)('after %s before the write landed, a request that is %s leaves the next dialog alone', async (_, outcome, close, end, said) => {
  if (outcome.startsWith('not')) fakeTimeouts();
  show();
  await openDialog();
  const write = sendHeld();
  await reopen(close);
  expect(sendLabel()).toBe('Sending…');
  expect(sendButton().disabled).toBe(true);
  expect(toasts()).toEqual([]);
  await write.store();
  expect(toasts()).toEqual([queuedToast]);
  expectNextDialog();
  act(() => dismissToast());
  await end();
  expect(toasts()).toEqual(said);
  expectNextDialog();
});

test('after a cancelled request was refused, the next address is sent and its own answer closes the dialog', async () => {
  show();
  await openDialog();
  const write = sendHeld();
  await reopen(cancel);
  await write.store();
  await answer({ status: 'failed', attempts: 1, error: refusal });
  expectNextDialog();
  act(() => dismissToast());
  fireEvent.click(screen.getByTestId('receipt-email-send'));
  const other = await vi.waitFor(() => collection.findOne({ selector: { email: next, status: 'queued', attempts: 0 } }).exec(true));
  await settle();
  expectWaiting();
  await act(async () => { await other.incrementalPatch({ status: 'sent', attempts: 1, error: '' }); });
  await settle();
  expectClosed();
  expect(toasts()).toEqual([sentToast]);
  expect((await request())?.toJSON()).toMatchObject({ status: 'failed', error: refusal });
});

test('offline, a request cancelled before its write landed says queued once and leaves the next dialog open', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  show();
  await openDialog();
  const write = sendHeld();
  await reopen(cancel);
  await write.store();
  expect(toasts()).toEqual([queuedToast]);
  expectNextDialog('Send when online');
});

test('a write that fails after Cancel says so in a toast, not in the next dialog', async () => {
  show();
  await openDialog();
  const write = sendHeld();
  await reopen(cancel);
  await write.fail('The disk is full');
  expect(toasts()).toEqual([{ type: 'error', title: 'Receipt email not saved', description: 'The disk is full' }]);
  expectNextDialog();
});

test('a write that fails with the dialog open says so in the dialog alone', async () => {
  show();
  await openDialog();
  await sendHeld().fail('The disk is full');
  expect(screen.getByTestId('receipt-email-error').textContent).toBe('The disk is full');
  expect(toasts()).toEqual([]);
  expect(sendButton().disabled).toBe(false);
});

test.each(['failed', 'sent', 'queued'] as const)('another request for the order that is %s never ends the wait', async status => {
  await insert({ ...failedRow, email });
  show();
  await vi.waitFor(() => screen.getByText(failedRow.error));
  await openDialog();
  await pressSend();
  expectWaiting();
  const { queuedAt } = (await request())!;
  await answer({ queuedAt: '2026-11-10T10:00:00.000Z', status, attempts: 1, error: failedRow.error });
  expect(sendLabel()).toBe('Sending…');
  expect(screen.queryByTestId('receipt-email-error')).toBeNull();
  expect(toasts()).toEqual(status === 'sent' ? [sentToast] : []);
  await answer({ queuedAt, status: 'failed', error: refusal });
  expect(screen.getByTestId('receipt-email-error').textContent).toBe(refusal);
});

test('an earlier request that turns sending leaves the opened dialog and its typed address', async () => {
  await insert({ status: 'queued', email, attempts: 0 });
  show();
  fireEvent.change(await openDialog(), { target: { value: 'typed@example.invalid' } });
  await answer({ status: 'sending' });
  expect((screen.getByLabelText('Email Address') as HTMLInputElement).value).toBe('typed@example.invalid');
  expect(sendLabel()).toBe('Send');
  expect(screen.queryByText('Sending the receipt…')).toBeNull();
  expect((await request())?.toJSON()).toMatchObject({ email, status: 'sending', queuedAt: '2026-11-10T10:00:00.000Z' });
});

test('leaving the screen while waiting clears the timer, shows no toast and leaves the request', async () => {
  fakeTimeouts();
  const armed = vi.spyOn(globalThis, 'setTimeout');
  const cleared = vi.spyOn(globalThis, 'clearTimeout');
  const { unmount } = show();
  await openDialog();
  await pressSend();
  const before = (await request())!.toJSON();
  const timer = armed.mock.results[armed.mock.calls.findIndex(([, ms]) => ms === 15_000)]?.value;
  expect(timer).toBeDefined();
  unmount();
  expect(cleared).toHaveBeenCalledWith(timer);
  await pass(15_000);
  expect(toasts()).toEqual([]);
  expect((await request())!.toJSON()).toEqual(before);
});
