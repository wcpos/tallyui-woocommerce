import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { addPosOrderCollection, type PosOrder } from '@tallyui/pos';
import { QueuedEmailsPanel, queuedAgo } from '../components/queued-emails-panel';
import { receiptEmailSchema, receiptEmailMigrationStrategies, type ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { classesOf } from './classes-of';

const toasts = () => getToasts().map(({ type, title, description }) => ({ type, title, description }));

function propOf(testID: string, name: string): unknown {
  type Fiber = { memoizedProps?: Record<string, unknown>; return?: Fiber; alternate?: Fiber };
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  const key = (prefix: string) => Object.keys(node).find(name => name.startsWith(prefix))!;
  const created = node[key('__reactFiber$')] as Fiber;
  let fiber: Fiber | undefined = created.memoizedProps === node[key('__reactProps$')] ? created : created.alternate;
  for (; fiber; fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (props?.testID === testID && props[name] !== undefined) return props[name];
  }
}

let db: RxDatabase;
let collection: ReceiptEmailCollection;
let orders: RxCollection<PosOrder>;

addRxPlugin(RxDBMigrationSchemaPlugin);

beforeEach(async () => {
  db = await createRxDatabase({ name: `queued_emails_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  ({ receipt_emails: collection } = await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies },
  }));
  orders = await addPosOrderCollection(db);
});

afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  await db.close();
});

test('lists waiting and failed emails with their order number and tries', async () => {
  await collection.insert({ attempts: 1, id: 'b', status: 'queued', email: 'b@example.invalid', queuedAt: '2026-10-07T09:55:00.000Z' });
  await collection.insert({ attempts: 2, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z',
    error: 'The store refused the email: bad address' });
  await collection.insert({ attempts: 0, id: 'c', status: 'sending', email: 'c@example.invalid', queuedAt: '2026-10-07T09:59:59.000Z' });
  await collection.insert({ attempts: 0, id: 'd', status: 'sent', email: 'd@example.invalid', queuedAt: '2026-10-07T09:00:00.000Z' });
  for (const id of ['a', 'b', 'c']) {
    await orders.insert({ id, createdAt: '2026-10-07T07:00:00.000Z', updatedAt: '2026-10-07T07:00:00.000Z',
      currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
      subtotalMinor: 100, discountMinor: 0, taxMinor: 0, totalMinor: 100,
      taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
      syncStatus: id === 'a' ? 'applied' : 'pending',
      ...(id === 'a' ? { serverRefs: { orderId: '1234', totalMinor: 100 } } : {}) });
  }
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByText('3 receipt emails waiting to go out')).not.toBeNull();
  expect(screen.getByText('1 of these could not be sent and has stopped trying. Review the reason below, then remove it or send it again.')).not.toBeNull();
  expect(screen.getAllByTestId(/^db-queued-email-row-/).map(row => row.getAttribute('data-testid')))
    .toEqual(['db-queued-email-row-a', 'db-queued-email-row-b', 'db-queued-email-row-c']);
  expect(screen.queryByTestId('db-queued-email-row-d')).toBeNull();
  expect(await screen.findByText('a@example.invalid · #1234')).not.toBeNull();
  expect(screen.getByText('b@example.invalid · order b')).not.toBeNull();
  expect(screen.getByTestId('db-queued-email-failed-a').textContent).toBe('failed');
  expect(screen.getByTestId('db-queued-email-pending-b').textContent).toBe('waiting');
  expect(screen.getByTestId('db-queued-email-pending-c').textContent).toBe('waiting');
  expect(screen.getByText('queued 3 hours ago · 2 tries')).not.toBeNull();
  expect(screen.getByText('queued 5 minutes ago · 1 try')).not.toBeNull();
  expect(screen.getByText('The store refused the email: bad address')).not.toBeNull();
  expect(screen.getByTestId('db-queued-email-retry-a')).not.toBeNull();
  expect(screen.queryByTestId('db-queued-email-retry-b')).toBeNull();
  expect(screen.queryByTestId('db-queued-email-retry-c')).toBeNull();
  await act(async () => {
    const order = await orders.findOne('b').exec();
    await order!.incrementalPatch({ serverRefs: { orderId: '1235', totalMinor: 100 } });
  });
  expect(await screen.findByText('b@example.invalid · #1235')).not.toBeNull();
});

test('lists failed emails first, then the rest oldest first', async () => {
  await collection.insert({ id: 'w1', status: 'queued', email: 'w1@example.invalid', queuedAt: '2026-10-07T08:00:00.000Z', attempts: 0 });
  await collection.insert({ id: 'f1', status: 'failed', email: 'f1@example.invalid', queuedAt: '2026-10-07T09:00:00.000Z', attempts: 0 });
  await collection.insert({ id: 'w2', status: 'sending', email: 'w2@example.invalid', queuedAt: '2026-10-07T08:30:00.000Z', attempts: 0 });
  await collection.insert({ id: 'f2', status: 'failed', email: 'f2@example.invalid', queuedAt: '2026-10-07T09:30:00.000Z', attempts: 0 });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect((await screen.findAllByTestId(/^db-queued-email-row-/)).map(row => row.getAttribute('data-testid')))
    .toEqual(['db-queued-email-row-f1', 'db-queued-email-row-f2', 'db-queued-email-row-w1', 'db-queued-email-row-w2']);
  expect(screen.getByTestId('db-queued-emails')).not.toBeNull();
});

test('shows the pending body when nothing has failed', async () => {
  await collection.insert({ attempts: 0, id: 'a', status: 'queued', email: 'a@example.invalid', queuedAt: '2026-10-07T09:55:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByText('1 receipt email waiting to go out')).not.toBeNull();
  expect(screen.getByText('These are waiting for another send attempt. They may be retried automatically while this device can reach your store, but delivery is not guaranteed.')).not.toBeNull();
});

test('a failed email makes the callout a bad band with the rows below it', async () => {
  await collection.insert({ attempts: 2, id: 'f', status: 'failed', email: 'f@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z', error: 'bounced' });
  await collection.insert({ attempts: 0, id: 'q', status: 'queued', email: 'q@example.invalid', queuedAt: '2026-10-07T09:55:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  await screen.findByTestId('db-queued-email-row-f');
  const callout = screen.getByTestId('db-queued-emails-callout');
  expect(classesOf('db-queued-emails-callout')).toEqual(expect.arrayContaining(['border-destructive/45', 'bg-destructive/10']));
  expect(classesOf('db-queued-emails-callout')).not.toContain('border-border');
  expect(callout.getAttribute('role')).toBe('alert');
  expect(screen.getByTestId('db-queued-emails-title').textContent).toBe('2 receipt emails waiting to go out');
  expect(within(callout).queryAllByTestId(/^db-queued-email-row-/)).toHaveLength(0);
  expect(within(screen.getByTestId('db-queued-emails-rows')).getAllByTestId(/^db-queued-email-row-/)).toHaveLength(2);
  expect(classesOf('db-queued-email-row-f')).toEqual(expect.arrayContaining(['border-b', 'border-border']));
  expect(classesOf('db-queued-email-when-f')).toEqual(expect.arrayContaining(['text-xs', 'text-muted-foreground']));
  expect(classesOf('db-queued-email-error-f')).toEqual(expect.arrayContaining(['text-xs', 'text-muted-foreground/80']));
  expect(propOf('db-queued-email-retry-f', 'variant')).toBe('outline');
  expect(propOf('db-queued-email-remove-f', 'variant')).toBe('ghost');
});

test('only waiting emails make the callout a warning band', async () => {
  await collection.insert({ attempts: 0, id: 'q', status: 'queued', email: 'q@example.invalid', queuedAt: '2026-10-07T09:55:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  const callout = await screen.findByTestId('db-queued-emails-callout');
  expect(classesOf('db-queued-emails-callout')).toEqual(expect.arrayContaining(['border-warning/45', 'bg-warning/15']));
  expect(classesOf('db-queued-emails-callout')).not.toContain('border-destructive/45');
  expect(callout.getAttribute('role')).toBe('status');
  expect(screen.getByTestId('db-queued-emails-description').textContent).toBe('These are waiting for another send attempt. They may be retried automatically while this device can reach your store, but delivery is not guaranteed.');
});

test('a suffix row shows its order and Send again requeues that row alone', async () => {
  const id = 'a~1a2b3c4d', queuedAt = '2026-10-07T07:00:00.000Z';
  await collection.insert({ id, attempts: 1, status: 'failed', email: 'a@example.invalid', queuedAt });
  render(<QueuedEmailsPanel collection={collection} orders={orders} />);
  expect(await screen.findByText('a@example.invalid · order a')).not.toBeNull();
  await orders.insert({ id: 'a', createdAt: queuedAt, updatedAt: queuedAt, currency: 'USD', pricesIncludeTax: false,
    lines: [], payments: [], customer: null, subtotalMinor: 100, discountMinor: 0, taxMinor: 0, totalMinor: 100,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(),
    syncStatus: 'applied', serverRefs: { orderId: '1234', totalMinor: 100 } });
  expect(await screen.findByText('a@example.invalid · #1234')).not.toBeNull();
  fireEvent.click(screen.getByTestId(`db-queued-email-retry-${id}`));
  await screen.findByTestId(`db-queued-email-pending-${id}`);
  expect(await collection.find().exec()).toMatchObject([{ id, status: 'queued' }]);
  expect(await collection.findOne('a').exec()).toBeNull();
});

test('Send again requeues a failed email', async () => {
  await collection.insert({ attempts: 0, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z', error: 'Bad address' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  fireEvent.click(await screen.findByTestId('db-queued-email-retry-a'));
  await waitFor(async () => {
    const row = await collection.findOne('a').exec();
    expect(row?.status).toBe('queued');
    expect(row?.error).toBeUndefined();
  });
  expect(await screen.findByTestId('db-queued-email-pending-a')).not.toBeNull();
});

test('Send again does nothing once the email is no longer failed', async () => {
  const row = await collection.insert({ attempts: 0, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  const retry = await screen.findByTestId('db-queued-email-retry-a');
  await row.incrementalPatch({ status: 'sending' });
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByTestId('db-queued-email-pending-a')).not.toBeNull());
  expect((await collection.findOne('a').exec())?.status).toBe('sending');
});

test('Remove deletes a waiting or failed email', async () => {
  await collection.insert({ attempts: 0, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z' });
  await collection.insert({ attempts: 0, id: 'b', status: 'queued', email: 'b@example.invalid', queuedAt: '2026-10-07T09:55:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  fireEvent.click(await screen.findByTestId('db-queued-email-remove-b'));
  await waitFor(async () => expect(await collection.findOne('b').exec()).toBeNull());
  expect(screen.getByTestId('db-queued-email-row-a')).not.toBeNull();
  await waitFor(() => expect(toasts()).toEqual([{ type: 'success', title: 'Removed from the queue.', description: undefined }]));
  expect(screen.queryByText('Removed from the queue.')).toBeNull();
  expect(screen.queryByTestId('db-queued-emails-message')).toBeNull();
});

test('Remove refuses an email that is already sending', async () => {
  await collection.insert({ attempts: 0, id: 'c', status: 'sending', email: 'c@example.invalid', queuedAt: '2026-10-07T09:59:59.000Z' });
  await collection.insert({ attempts: 0, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  fireEvent.click(await screen.findByTestId('db-queued-email-remove-c'));
  await waitFor(() => expect(toasts()).toEqual([{ type: 'warning',
    title: 'Delivery has already started and can’t be cancelled. The customer may still receive this email.', description: undefined }]));
  expect(screen.queryByTestId('db-queued-emails-message')).toBeNull();
  expect((await collection.findOne('c').exec())?.status).toBe('sending');
});

test.each([
  ['Send again', 'retry', 'Couldn’t send that email.'],
  ['Remove', 'remove', 'Couldn’t remove that email.'],
] as const)('a failed %s toasts the error', async (_, button, title) => {
  await collection.insert({ attempts: 0, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  const target = await screen.findByTestId(`db-queued-email-${button}-a`);
  vi.spyOn(collection, 'findOne').mockReturnValue({ exec: () => Promise.reject(new Error('disk full')) } as never);
  fireEvent.click(target);
  await waitFor(() => expect(toasts()).toEqual([{ type: 'error', title, description: undefined }]));
  expect(screen.queryByTestId('db-queued-emails-message')).toBeNull();
});

test('renders nothing when the queue is empty or only sent', async () => {
  await collection.insert({ attempts: 0, id: 'd', status: 'sent', email: 'd@example.invalid', queuedAt: '2026-10-07T09:00:00.000Z' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  await waitFor(() => expect(screen.queryByTestId('db-queued-emails-callout')).toBeNull());
  await act(async () => {
    await collection.insert({ attempts: 0, id: 'a', status: 'queued', email: 'a@example.invalid', queuedAt: '2026-10-07T09:55:00.000Z' });
  });
  expect(await screen.findByTestId('db-queued-emails-callout')).not.toBeNull();
});

test('queuedAgo uses whole relative units', () => {
  const now = new Date('2026-10-07T10:00:00.000Z');
  expect(queuedAgo('2026-10-07T09:55:00.000Z', now)).toBe('5 minutes ago');
  expect(queuedAgo('2026-10-07T10:00:00.000Z', now)).toBe('now');
  expect(queuedAgo('2026-10-07T07:00:00.000Z', now)).toBe('3 hours ago');
  expect(queuedAgo('2026-10-05T10:00:00.000Z', now)).toBe('2 days ago');
  expect(queuedAgo('2026-10-07T09:58:30.000Z', now)).toBe('1 minute ago');
});

test('Send again keeps Save to Billing on the row', async () => {
  await collection.insert({ attempts: 1, id: 'a', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z',
    error: 'Bad address', saveToBilling: true });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  fireEvent.click(await screen.findByTestId('db-queued-email-retry-a'));
  await waitFor(async () => expect((await collection.findOne('a').exec())?.status).toBe('queued'));
  expect((await collection.findOne('a').exec())?.saveToBilling).toBe(true);
});

test('a failed store order email shows the store id, and Send again keeps it', async () => {
  await collection.insert({ attempts: 1, id: '901', status: 'failed', email: 'a@example.invalid', queuedAt: '2026-10-07T07:00:00.000Z',
    error: 'Bad address', storeOrderId: '901' });
  render(<QueuedEmailsPanel collection={collection} orders={orders} now={() => new Date('2026-10-07T10:00:00.000Z')} />);
  expect(await screen.findByText('a@example.invalid · #901')).not.toBeNull();
  fireEvent.click(screen.getByTestId('db-queued-email-retry-901'));
  await waitFor(async () => expect((await collection.findOne('901').exec())?.status).toBe('queued'));
  expect((await collection.findOne('901').exec())?.storeOrderId).toBe('901');
});
