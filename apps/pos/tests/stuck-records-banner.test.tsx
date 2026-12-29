import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { addPosOrderCollection, type OutboxState, type PosOrder } from '@tallyui/pos';
import { StuckRecordsBanner } from '../components/stuck-records-banner';

const mocks = vi.hoisted(() => ({ outbox: { enabled: false } as any, push: vi.fn() }));
vi.mock('../lib/sale/outbox-context', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/sale/outbox-context')>(), useOutbox: () => mocks.outbox }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push }) }));

let db: RxDatabase;
let orders: RxCollection<PosOrder>;
beforeEach(async () => {
  mocks.push.mockReset();
  mocks.outbox = { enabled: false };
  db = await createRxDatabase({ name: `stuck_banner_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  orders = await addPosOrderCollection(db);
});
afterEach(async () => { cleanup(); vi.useRealTimers(); await db.close(); });

function insertOrder(id: string, commandId: string, extra: Partial<PosOrder> = {}) {
  return orders.insert({ id, createdAt: '2026-10-07T09:00:00.000Z', updatedAt: '2026-10-07T09:00:00.000Z',
    currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
    subtotalMinor: 100, discountMinor: 0, taxMinor: 0, totalMinor: 100,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId, syncStatus: 'pending', ...extra });
}

// The outbox with these stuck orders, given in any order (outboxSyncStats sorts them oldest first).
function openOutbox(stuck: { commandId: string; since: number; reason: string }[], extra: Partial<OutboxState> = {}) {
  const state: OutboxState = { pending: stuck.length, sending: false, ...extra, ...(stuck.length ? { stuck: {
    commandIds: stuck.map(order => order.commandId), since: Math.min(...stuck.map(order => order.since)),
    reason: stuck[stuck.length - 1].reason, orders: stuck } } : {}) };
  mocks.outbox = { enabled: true, orders, state, flush: vi.fn(async () => {}) };
}

test('hidden when nothing is stuck', () => {
  openOutbox([]);
  render(<StuckRecordsBanner />);
  expect(screen.queryByTestId('db-attention-panel')).toBeNull();
});

test('hidden without an open outbox', () => {
  render(<StuckRecordsBanner />);
  expect(screen.queryByTestId('db-attention-panel')).toBeNull();
});

test('one sale waiting for store settings has a reason, Retry and View log', () => {
  openOutbox([], { pending: 1 });
  mocks.outbox.storeUnread = true;
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('1 record needs attention');
  expect(screen.getByTestId('db-attention-reason').textContent).toBe("This till could not read the store's settings, so its sales wait here.");
  fireEvent.click(screen.getByTestId('db-attention-retry'));
  expect(mocks.outbox.flush).toHaveBeenCalledOnce();
  expect(screen.getByTestId('db-attention-view-log')).not.toBeNull();
});

test('a store that stays unread says what to do in WordPress', () => {
  openOutbox([], { pending: 1 });
  mocks.outbox.storeUnread = true;
  mocks.outbox.storeStuck = true;
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-reason').textContent).toBe(
    "This till still cannot read the store's settings, so its sales wait here. In WordPress, open Plugins and check that WCPOS is active "
    + 'and up to date. If a security plugin runs there, let it allow addresses that contain /wcpos/v2/. The sales go out by themselves '
    + 'once the store answers.');
});

test('waiting for store settings counts a stuck sale once and includes refused sales', () => {
  openOutbox([{ commandId: 'cmd-1', since: 1000, reason: 'Timed out' }], { pending: 2, rejected: 1 });
  mocks.outbox.storeUnread = true;
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('3 records need attention');
  expect(screen.getByTestId('db-attention-reason').textContent).toBe("This till could not read the store's settings, so its sales wait here.");
  expect(screen.getByTestId('db-attention-panel').textContent).not.toContain('Timed out');
});

const next = () => screen.getByTestId('db-attention-next').textContent;
function waitFor(state: Partial<OutboxState>) {
  openOutbox([], { pending: 1, ...state });
  mocks.outbox.storeUnread = true;
}

test('a wait for the store counts down to the next read, says when it runs, and ends with the panel', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  waitFor({ nextAttemptAt: Date.now() + 5_000 });
  const view = render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('1 record needs attention');
  expect(next()).toBe('Retrying in 5 s.');
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(next()).toBe('Retrying in 4 s.');
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(next()).toBe('Retrying in 3 s.');
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(next()).toBe('Retrying in 0 s.');
  expect(vi.getTimerCount()).toBe(1);
  waitFor({ sending: true });
  view.rerender(<StuckRecordsBanner />);
  expect(next()).toBe('Sending…');
  expect(vi.getTimerCount()).toBe(0);
  waitFor({ nextAttemptAt: Date.now() + 10_000 });
  view.rerender(<StuckRecordsBanner />);
  expect(next()).toBe('Retrying in 10 s.');
  expect(vi.getTimerCount()).toBe(1);
  openOutbox([]);
  view.rerender(<StuckRecordsBanner />);
  expect(screen.queryByTestId('db-attention-panel')).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

test('a clock set back during a read does not hold the next countdown at 0', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  waitFor({ sending: true });
  const view = render(<StuckRecordsBanner />);
  expect(next()).toBe('Sending…');
  vi.setSystemTime(Date.now() - 60_000);
  waitFor({ nextAttemptAt: Date.now() + 5_000 });
  view.rerender(<StuckRecordsBanner />);
  expect(next()).toBe('Retrying in 5 s.');
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(next()).toBe('Retrying in 4 s.');
});

test('after a slow read the first drawn number is the whole pause, not more', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const drawn: (string | null)[] = [];
  // A layout effect sees the text of its own commit, before an effect of the banner can correct it.
  function Watched() {
    useLayoutEffect(() => { drawn.push(next()); });
    return <StuckRecordsBanner />;
  }
  waitFor({ sending: true });
  const view = render(<Watched />);
  act(() => { vi.advanceTimersByTime(8_000); });
  waitFor({ nextAttemptAt: Date.now() + 10_000 });
  view.rerender(<Watched />);
  expect(drawn).toEqual(['Sending…', 'Retrying in 10 s.']);
});

test('offline, a sale that waits for the store is no alarm', () => {
  openOutbox([], { pending: 1 });
  Object.assign(mocks.outbox, { storeUnread: true, offline: true });
  render(<StuckRecordsBanner />);
  expect(screen.queryByTestId('db-attention-panel')).toBeNull();
});

test('offline, only the refused sale counts, with no reason, countdown or Retry', () => {
  openOutbox([], { pending: 1, rejected: 1 });
  Object.assign(mocks.outbox, { storeUnread: true, offline: true });
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('1 record needs attention');
  for (const part of ['reason', 'next', 'retry']) expect(screen.queryByTestId(`db-attention-${part}`)).toBeNull();
});

test('offline, a failing sale keeps its own reason and Retry', () => {
  openOutbox([{ commandId: 'cmd-1', since: 1000, reason: 'Timed out' }], { pending: 2 });
  Object.assign(mocks.outbox, { storeUnread: true, offline: true });
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('1 record needs attention');
  expect(screen.getByTestId('db-attention-reason').textContent).toBe('"A sale" can\'t upload — Timed out');
  expect(screen.queryByTestId('db-attention-next')).toBeNull();
  expect(screen.getByTestId('db-attention-retry')).not.toBeNull();
});

const stays = ' If this stays, open Plugins in WordPress and check that WCPOS is active and up to date. '
  + 'If a security plugin runs there, let it allow addresses that contain /wcpos/v2/.';
const tail = ` The till tries again by itself.${stays}`;
const pressTail = ` Press Retry to try the waiting sales again.${stays}`;
const reasonText = () => screen.getByTestId('db-attention-reason').textContent;
test.each([
  ['status_500', `the store answered with an error (500).${tail}`],
  ['status_503', `the store answered with an error (503).${tail}`],
  ['store_status_unknown', `the till could not read the store's status.${tail}`],
  ['status_403', 'status_403'],
])('a sale failing with %s reads in words where there are some', (reason, words) => {
  openOutbox([{ commandId: 'cmd-1', since: 1000, reason }], { nextAttemptAt: 5000 });
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-reason').textContent).toBe(`"A sale" can't upload — ${words}`);
});

test.each([
  ['status_503', 'the store answered with an error (503).'],
  ['store_status_unknown', "the till could not read the store's status."],
])('a sale failing with %s: a running send is a retry, a refused batch leaves it to the Retry button', (reason, words) => {
  const stuck = [{ commandId: 'cmd-1', since: 1000, reason }];
  openOutbox(stuck, { sending: true });
  const view = render(<StuckRecordsBanner />);
  expect(reasonText()).toBe(`"A sale" can't upload — ${words}${tail}`);
  openOutbox(stuck, { sending: false, nextAttemptAt: undefined, lastRetryReason: 'refused' });
  view.rerender(<StuckRecordsBanner />);
  expect(reasonText()).toBe(`"A sale" can't upload — ${words}${pressTail}`);
});

test('unread settings alone show nothing when no sale waits', () => {
  openOutbox([]);
  mocks.outbox.storeUnread = true;
  render(<StuckRecordsBanner />);
  expect(screen.queryByTestId('db-attention-panel')).toBeNull();
});

test('unread settings show no reason or Retry when the only sale was refused', () => {
  openOutbox([], { pending: 0, rejected: 1 });
  mocks.outbox.storeUnread = true;
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('1 record needs attention');
  expect(screen.queryByTestId('db-attention-reason')).toBeNull();
  expect(screen.queryByTestId('db-attention-retry')).toBeNull();
});

test('one stuck record reads singular, with its reason and "A sale" when the outbox has no such order', () => {
  openOutbox([{ commandId: 'cmd-missing', since: 1000, reason: 'Server error 500' }]);
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-panel')).not.toBeNull();
  expect(screen.getByTestId('db-attention-title').textContent).toBe('1 record needs attention');
  expect(screen.getByTestId('db-attention-reason').textContent).toBe('"A sale" can\'t upload — Server error 500');
  expect(screen.getByTestId('db-attention-panel').textContent).not.toContain('cmd-missing');
  expect(screen.queryByTestId('db-attention-fix')).toBeNull();
});

test('several read plural, and the description names the oldest failing sale by its order reference', async () => {
  await insertOrder('0190aaaa-0000-7000-8000-00000000old1', 'cmd-old', { serverRefs: { orderId: '99', displayId: '1234', totalMinor: 100 } });
  await insertOrder('0190aaaa-0000-7000-8000-00000000new2', 'cmd-new');
  openOutbox([
    { commandId: 'cmd-new', since: 5000, reason: 'Newest reason' },
    { commandId: 'cmd-old', since: 1000, reason: 'Oldest reason' },
  ]);
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('2 records need attention');
  // orderReference: the local reference, then the store's number once it has one (as Orders and the receipt show it).
  expect(await screen.findByText('"0000old1 · #1234" can\'t upload — Oldest reason')).not.toBeNull();
  expect(screen.getByTestId('db-attention-panel').textContent).not.toContain('cmd-old');
});

test('a local sale with no server number is named by its local reference', async () => {
  await insertOrder('0190aaaa-0000-7000-8000-0000abcd1234', 'cmd-local');
  openOutbox([{ commandId: 'cmd-local', since: 1000, reason: 'Timed out' }]);
  render(<StuckRecordsBanner />);
  expect(await screen.findByText('"abcd1234" can\'t upload — Timed out')).not.toBeNull();
});

test('View log goes to /health/logs', () => {
  openOutbox([{ commandId: 'cmd-1', since: 1000, reason: 'Server error 500' }]);
  render(<StuckRecordsBanner />);
  fireEvent.click(screen.getByTestId('db-attention-view-log'));
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/health/logs');
});

test("Retry calls the outbox's flush", () => {
  openOutbox([{ commandId: 'cmd-1', since: 1000, reason: 'Server error 500' }]);
  render(<StuckRecordsBanner />);
  fireEvent.click(screen.getByTestId('db-attention-retry'));
  expect(mocks.outbox.flush).toHaveBeenCalledOnce();
});

test('refused orders alone count, with no description and no Retry (the refused panel sends those again)', () => {
  openOutbox([], { rejected: 2 });
  render(<StuckRecordsBanner />);
  expect(screen.getByTestId('db-attention-title').textContent).toBe('2 records need attention');
  expect(screen.queryByTestId('db-attention-reason')).toBeNull();
  expect(screen.queryByTestId('db-attention-retry')).toBeNull();
  expect(screen.getByTestId('db-attention-view-log')).not.toBeNull();
});
