import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { addPosOrderCollection, type PosOrder } from '@tallyui/pos';
import { RejectedOrdersPanel } from '../components/rejected-orders-panel';
import { dismissToast, getToasts } from '../lib/toast/toast';

const toasts = () => getToasts().map(({ type, title, description }) => ({ type, title, description }));
const FAILED = { type: 'error', title: 'Couldn’t queue that again.', description: 'Try again. If it keeps failing, reload the app.' };

let db: RxDatabase;
let orders: RxCollection<PosOrder>;
beforeEach(async () => {
  db = await createRxDatabase({ name: `rejected_orders_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  orders = await addPosOrderCollection(db);
});
afterEach(async () => { act(() => dismissToast()); cleanup(); await db.close(); });

function insertOrder(id: string, extra: Partial<PosOrder>) {
  return orders.insert({ id, createdAt: '2026-10-07T09:00:00.000Z', updatedAt: '2026-10-07T09:00:00.000Z',
    currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
    subtotalMinor: 100, discountMinor: 0, taxMinor: 0, totalMinor: 100,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
    syncStatus: 'pending', ...extra });
}

test('lists refused orders newest first with their reason', async () => {
  await insertOrder('r1', { syncStatus: 'rejected', updatedAt: '2026-10-07T09:55:00.000Z',
    error: { code: 'invalid_payload', message: 'Line 2 has no product' } });
  await insertOrder('r2', { syncStatus: 'rejected', createdAt: '2026-10-07T09:30:00.000Z', serverRefs: { orderId: '1234', totalMinor: 100 } });
  await insertOrder('p1', { syncStatus: 'pending' });
  await insertOrder('a1', { syncStatus: 'applied', serverRefs: { orderId: '1235', totalMinor: 100 } });
  await insertOrder('ro', { syncStatus: 'rejected', reopenedAt: '2026-10-07T09:40:00.000Z' });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByText('2 changes never reached your server')).not.toBeNull();
  expect(screen.getByText('Your server refused these and nothing will retry them on its own. Send again rebuilds each one from what is on this device.')).not.toBeNull();
  expect(screen.queryByText(/discard/i)).toBeNull();
  expect(screen.getAllByTestId(/^db-rejected-row-/).map(row => row.getAttribute('data-testid')))
    .toEqual(['db-rejected-row-r2', 'db-rejected-row-r1']);
  for (const id of ['p1', 'a1', 'ro']) expect(screen.queryByTestId(`db-rejected-row-${id}`)).toBeNull();
  for (const text of ['Orders · r2 · #1234 · $1.00', 'Orders · r1 · $1.00', 'invalid_payload · Line 2 has no product',
    'Your server refused it without saying why.', 'refused 5 minutes ago']) expect(screen.getByText(text)).not.toBeNull();
});

const firstLine = async (id: string) => (await screen.findByTestId(`db-rejected-row-${id}`)).firstElementChild!.textContent;

test('R-1: two refused sales of one day are told apart by the end of the id and the total', async () => {
  const [a, b] = ['019b7f3a-1c20-7000-8000-00000123456a', '019b7f3a-9d41-7000-8000-00000765432b'];
  await insertOrder(a, { syncStatus: 'rejected', totalMinor: 5600 });
  await insertOrder(b, { syncStatus: 'rejected', totalMinor: 1234 });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn()} />);
  expect(await firstLine(a)).toBe('Orders · 0123456a · $56.00');
  expect(await firstLine(b)).toBe('Orders · 0765432b · $12.34');
});

test('R-2: the number the store shows is named; without one, the order id is', async () => {
  await insertOrder('shown', { syncStatus: 'rejected', serverRefs: { orderId: '77', displayId: '1234', totalMinor: 100 } });
  await insertOrder('only-id', { syncStatus: 'rejected', serverRefs: { orderId: '77', totalMinor: 100 } });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn()} />);
  expect(await firstLine('shown')).toBe('Orders · shown · #1234 · $1.00');
  expect(await firstLine('only-id')).toBe('Orders · only-id · #77 · $1.00');
});

test('R-3: a total the format cannot write reads in plain major units', async () => {
  await insertOrder('r1', { syncStatus: 'rejected', currency: 'X1', totalMinor: 375 });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn()} />);
  expect(await firstLine('r1')).toBe('Orders · r1 · 3.75');
});

const message = 'WooCommerce order #85 totals 13.20 but the till charged 12.00; no payment was recorded on it.';
const totals = { orderId: '85', displayId: '85', storeCode: 'total_mismatch', tillMinor: 1200 };

test('a refusal over the total explains how to correct the order before Send again', async () => {
  await insertOrder('r1', { syncStatus: 'rejected', totalMinor: 1200,
    error: { code: 'invalid_payload', message, data: { ...totals, serverMinor: 1320 } } });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn()} />);
  const row = await screen.findByTestId('db-rejected-row-r1');
  expect(row.textContent).toContain('Order #85 comes to $13.20 in WooCommerce, but this till charged $12.00, so the store refused this sale. Correct the order in WooCommerce until it comes to $12.00, but do not mark it paid or change its status, then send this sale again.');
  expect(row.textContent).not.toContain('invalid_payload');
  expect(screen.getByTestId('db-rejected-requeue-r1').textContent).toBe('Send again');
});

test.each([totals, { ...totals, storeCode: 'other', serverMinor: 1320 }])('keeps the original refusal for %o', async data => {
  await insertOrder('r1', { syncStatus: 'rejected', totalMinor: 1200, error: { code: 'invalid_payload', message, data } });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn()} />);
  expect(await screen.findByText(`invalid_payload · ${message}`)).not.toBeNull();
});

test('names one refused change in the singular', async () => {
  await insertOrder('r1', { syncStatus: 'rejected' });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByText('1 change never reached your server')).not.toBeNull();
});

test('Send again toasts v2’s Queued to send again.', async () => {
  await insertOrder('r1', { syncStatus: 'rejected' });
  const onRequeue = vi.fn(async () => 1);
  render(<RejectedOrdersPanel orders={orders} onRequeue={onRequeue} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  fireEvent.click(await screen.findByTestId('db-rejected-requeue-r1'));
  expect(onRequeue).toHaveBeenCalledExactlyOnceWith(['r1']);
  await waitFor(() => expect(toasts()).toEqual([{ type: 'success', title: 'Queued to send again.', description: undefined }]));
  expect(screen.queryByTestId('db-rejected-message')).toBeNull();
});

test('Send again toasts v2’s error and hint when nothing was requeued or it throws', async () => {
  await insertOrder('r1', { syncStatus: 'rejected' });
  const onRequeue = vi.fn(async () => 0);
  render(<RejectedOrdersPanel orders={orders} onRequeue={onRequeue} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  const button = await screen.findByTestId('db-rejected-requeue-r1');
  fireEvent.click(button);
  await waitFor(() => expect(toasts()).toEqual([FAILED]));
  act(() => dismissToast());
  onRequeue.mockRejectedValueOnce(new Error('closed'));
  await waitFor(() => expect(button.getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(button);
  await waitFor(() => expect(toasts()).toEqual([FAILED]));
  expect(onRequeue).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('db-rejected-message')).toBeNull();
});

test('a second press while one requeue runs does nothing', async () => {
  await insertOrder('r1', { syncStatus: 'rejected' });
  let resolve!: (count: number) => void;
  const pending = new Promise<number>(done => { resolve = done; });
  const onRequeue = vi.fn(() => pending);
  render(<RejectedOrdersPanel orders={orders} onRequeue={onRequeue} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  const button = await screen.findByTestId('db-rejected-requeue-r1');
  act(() => { fireEvent.click(button); fireEvent.click(button); });
  expect(onRequeue).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(1); await pending; });
  await waitFor(() => expect(toasts()).toEqual([{ type: 'success', title: 'Queued to send again.', description: undefined }]));
});

test('S-3: a press while the local database is stopped does nothing, and the next press asks again', async () => {
  await insertOrder('r1', { syncStatus: 'rejected' });
  const onRequeue = vi.fn(() => new Promise<number>(() => {}));
  render(<RejectedOrdersPanel orders={orders} onRequeue={onRequeue} storageRefuses={vi.fn(() => false).mockReturnValueOnce(true)} />);
  const button = await screen.findByTestId('db-rejected-requeue-r1');
  fireEvent.click(button);
  expect(onRequeue).not.toHaveBeenCalled();
  expect(toasts()).toEqual([]);
  expect(button.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(button);
  expect(onRequeue).toHaveBeenCalledExactlyOnceWith(['r1']);
});

test('offers no Send again for a refusal kept for reconciliation', async () => {
  await insertOrder('x', { syncStatus: 'rejected', error: { code: 'idempotency_mismatch', message: 'Already created' } });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByTestId('db-rejected-row-x')).not.toBeNull();
  expect(screen.queryByTestId('db-rejected-requeue-x')).toBeNull();
});

// requeue() skips what isRequeueableOrder refuses (@tallyui/pos 6.19.0): an admin-rejected sale stays a person's decision.
test('offers no Send again for an admin-rejected sale, and still one for a store_configuration refusal', async () => {
  await insertOrder('ad', { syncStatus: 'rejected', error: { code: 'platform_error', message: 'Rejected', data: { platformCode: 'TALLY_ADMIN_REJECTED' } } });
  await insertOrder('sc', { syncStatus: 'rejected', error: { code: 'store_configuration', message: 'A store setting needs changing.' } });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByTestId('db-rejected-row-ad')).not.toBeNull();
  expect(screen.queryByTestId('db-rejected-requeue-ad')).toBeNull();
  expect(screen.getByTestId('db-rejected-requeue-sc')).not.toBeNull();
});

test('follows the orders: a requeued order leaves and a new refusal appears', async () => {
  await insertOrder('r1', { syncStatus: 'rejected' });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByTestId('db-rejected-row-r1')).not.toBeNull();
  await act(async () => { await (await orders.findOne('r1').exec())!.incrementalPatch({ syncStatus: 'pending' }); });
  await waitFor(() => expect(screen.queryByTestId('db-rejected')).toBeNull());
  await act(async () => { await insertOrder('r3', { syncStatus: 'rejected' }); });
  expect(await screen.findByTestId('db-rejected-row-r3')).not.toBeNull();
});

test('renders nothing without an orders collection or a refusal', async () => {
  render(<RejectedOrdersPanel orders={null} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(screen.queryByTestId('db-rejected')).toBeNull();
  cleanup();
  await insertOrder('p1', { syncStatus: 'pending' });
  render(<RejectedOrdersPanel orders={orders} onRequeue={vi.fn(async () => 1)} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  await waitFor(() => expect(screen.queryByTestId('db-rejected')).toBeNull());
});
