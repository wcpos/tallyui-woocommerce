import { act, renderHook, waitFor } from '@testing-library/react';
import { addRxPlugin, createRxDatabase, type RxCollection } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addPosOrderCollection, saleLogger, stampDiscarded, type PosOrder } from '@tallyui/pos';
import { LOST_SALES_LIMIT_MS, useRefusedOrdersRead } from '../lib/orders/use-refused-orders';
import { openOrderStore } from '../lib/sale/order-store';

addRxPlugin(RxDBMigrationSchemaPlugin);

const open = () => openOrderStore(`lost_${crypto.randomUUID()}`, getRxStorageMemory());
let store: Awaited<ReturnType<typeof openOrderStore>>;
let orders: RxCollection<PosOrder>;
let drafts: RxCollection;
beforeEach(async () => { store = await open(); orders = store.orders; drafts = orders.database.collections.drafts; });
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await store.close(); });

/** A refused sale of `hour` o'clock on one day. */
const refuse = (id: string, hour: string, extra: Partial<PosOrder> = {}, into = orders) => into.insert({
  id, createdAt: `2026-12-01T${hour}:00:00.000Z`, updatedAt: `2026-12-01T${hour}:00:00.000Z`, currency: 'USD', pricesIncludeTax: false,
  lines: [], payments: [], customer: null, subtotalMinor: 100, discountMinor: 0, taxMinor: 0, totalMinor: 100,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: crypto.randomUUID(), syncStatus: 'rejected', ...extra });
const STAMPED: Partial<PosOrder> = { error: { code: 'coupon_invalid', message: 'Expired' }, reopenedAt: '2026-12-01T10:30:00.000Z' };
const replace = (extra: Partial<PosOrder> = {}) => refuse('next', '12', { saleId: 'lost', syncStatus: 'pending', ...extra });
const hold = (data = '{}') => drafts.insert({ id: 'lost', data });

/** The hook, with every list it ever showed: a row that flashes by is a fault too. */
function read(from = orders) {
  const shown: string[][] = [];
  const hook = renderHook(({ source }) => {
    const answer = useRefusedOrdersRead(source);
    const ids = answer.rows.map(row => row.id);
    if (JSON.stringify(shown.at(-1)) !== JSON.stringify(ids)) shown.push(ids);
    return answer;
  }, { initialProps: { source: from } });
  return { ...hook, shown, lists: (ids: string[]) => waitFor(() =>
    expect(hook.result.current).toMatchObject({ rows: ids.map(id => expect.objectContaining({ id })), readError: false })) };
}

test('LR-1: a reopened sale whose draft is there is not listed', async () => {
  await refuse('lost', '10', STAMPED);
  await refuse('plain', '11');
  await hold();
  const { lists, shown } = read();
  await lists(['plain']);
  expect(shown).toEqual([[], ['plain']]);
});

test('LR-2: a reopened sale with no draft and no successor is listed among the others, newest first and all at once', async () => {
  await refuse('old', '09');
  await refuse('lost', '10', STAMPED);
  await refuse('new', '11');
  const { lists, shown } = read();
  await lists(['new', 'lost', 'old']);
  expect(shown).toEqual([[], ['new', 'lost', 'old']]);
});

test.each<[string, Partial<PosOrder>, string[]]>([
  ['waits', {}, ['plain']],
  ['is itself refused', { syncStatus: 'rejected' }, ['next', 'plain']],
])('LR-3: a reopened sale replaced by an order that %s is not listed', async (_name, extra, want) => {
  await refuse('lost', '10', STAMPED);
  await refuse('plain', '11');
  await replace(extra);
  const { lists, shown } = read();
  await lists(want);
  expect(shown).toEqual([[], want]);
});

test('LR-4: a reopened sale that the library would not reopen is not listed, and nothing more is read for it', async () => {
  await refuse('payload', '08', { ...STAMPED, error: { code: 'invalid_payload', message: '' } });
  await refuse('silent', '09', { ...STAMPED, error: undefined });
  await refuse('stored', '10', { ...STAMPED, storeOrderId: '12' });
  await refuse('plain', '11');
  const query = vi.spyOn(drafts.storageInstance, 'query');
  const { lists, shown } = read();
  await lists(['plain']);
  expect(shown).toEqual([[], ['plain']]);
  expect(query).not.toHaveBeenCalled();
});

test('LR-5: the list follows the draft and the successor', async () => {
  await refuse('lost', '10', STAMPED);
  await refuse('plain', '09');
  await hold();
  const remove = () => act(async () => { await (await drafts.findOne('lost').exec())!.remove(); });
  const { lists } = read();
  await lists(['plain']);
  await remove();
  await lists(['lost', 'plain']);
  await act(async () => { await drafts.upsert({ id: 'lost', data: '{}' }); });
  await lists(['plain']);
  await remove();
  await lists(['lost', 'plain']);
  await act(async () => { await replace(); });
  await lists(['plain']);
});

test('LR-6: a reopened sale that was discarded with approval is not listed', async () => {
  await refuse('lost', '10', STAMPED);
  await refuse('plain', '11');
  await hold(stampDiscarded('{"payments":[]}', { sessionId: 's1', approvedBy: '7', at: '2026-12-01T11:00:00.000Z' }));
  const { lists, shown } = read();
  await lists(['plain']);
  expect(shown).toEqual([[], ['plain']]);
});

test.each(['drafts', 'successors'])('LR-7: when the %s can’t be read, the reopened sale is listed and no read error is shown', async failing => {
  await refuse('lost', '10', STAMPED);
  await refuse('plain', '11');
  // Both reads would hide the sale, so only the failure can list it.
  await hold();
  await replace();
  const storage = failing === 'drafts' ? drafts.storageInstance : orders.storageInstance;
  const query = storage.query.bind(storage);
  const failed = vi.fn();
  vi.spyOn(storage, 'query').mockImplementation(async (prepared: Parameters<typeof query>[0]) => {
    if (failing === 'successors' && !JSON.stringify(prepared.query.selector).includes('saleId')) return query(prepared);
    failed();
    throw new Error('storage fault');
  });
  const { lists } = read();
  await lists(['plain', 'lost']);
  expect(failed).toHaveBeenCalled();
});

test('LR-8: without a drafts collection a reopened sale is not listed', async () => {
  const db = await createRxDatabase({ name: `lost_bare_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  const bare = await addPosOrderCollection(db);
  await refuse('lost', '10', STAMPED, bare);
  await refuse('plain', '11', {}, bare);
  const { lists, shown, unmount } = read(bare);
  await lists(['plain']);
  expect(shown).toEqual([[], ['plain']]);
  unmount();
  await db.close();
});

test('LR-9: other orders start over, and nothing is read after the list is gone', async () => {
  await refuse('lost', '10', STAMPED);
  const other = await open();
  await refuse('elsewhere', '10', STAMPED, other.orders);
  const errors = vi.spyOn(console, 'error');
  const { lists, rerender, unmount, shown } = read();
  await lists(['lost']);
  rerender({ source: other.orders });
  await lists(['elsewhere']);
  const first = [vi.spyOn(orders.storageInstance, 'query'), vi.spyOn(drafts.storageInstance, 'query')];
  await act(async () => { await hold(); await refuse('late', '11'); });
  const otherDrafts = other.orders.database.collections.drafts;
  const second = [vi.spyOn(other.orders.storageInstance, 'query'), vi.spyOn(otherDrafts.storageInstance, 'query')];
  unmount();
  await otherDrafts.insert({ id: 'elsewhere', data: '{}' });
  await refuse('late', '11', {}, other.orders);
  for (const query of [...first, ...second]) expect(query).not.toHaveBeenCalled();
  expect(shown).toEqual([[], ['lost'], ['elsewhere']]);
  expect(errors).not.toHaveBeenCalled();
  await other.close();
});

/** RxJS counts the limit with these. Testing Library's `waitFor` needs the real ones back, and `vi.waitFor` moves these on by its `interval`. */
const stopClock = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

test.each(['drafts', 'successors'])('LR-10: when the %s never answer, every refused sale is listed at the limit, and a late answer still counts', async silent => {
  await refuse('lost', '10', STAMPED);
  await refuse('plain', '11');
  // Both reads would hide the sale, so only the limit can list it.
  await hold();
  await replace();
  const storage = silent === 'drafts' ? drafts.storageInstance : orders.storageInstance;
  const query = storage.query.bind(storage);
  const asked = vi.fn();
  let letGo = () => {};
  const held = new Promise<void>(resolve => { letGo = resolve; });
  vi.spyOn(storage, 'query').mockImplementation(async (prepared: Parameters<typeof query>[0]) => {
    if (silent === 'successors' && !JSON.stringify(prepared.query.selector).includes('saleId')) return query(prepared);
    asked();
    await held;
    return query(prepared);
  });
  const warn = vi.spyOn(saleLogger, 'warn');
  stopClock();
  const hooks = [read(), read()];
  await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2), { interval: 0 });
  await pass(LOST_SALES_LIMIT_MS - 1);
  for (const { shown } of hooks) expect(shown).toEqual([[]]);
  expect(warn).not.toHaveBeenCalled();
  await pass(1);
  vi.useRealTimers();
  for (const { lists } of hooks) await lists(['plain', 'lost']);
  expect(warn.mock.calls).toEqual([['The check for lost reopened sales is late, so all of them are listed', { limitMs: LOST_SALES_LIMIT_MS }]]);
  letGo();
  for (const { lists } of hooks) await lists(['plain']);
});

test('LR-11: several reopened sales are judged one by one, and a check that answers in time is not late', async () => {
  await refuse('old', '08', STAMPED);
  await refuse('next', '09', { saleId: 'old', syncStatus: 'pending' });
  await refuse('lost', '10', STAMPED);
  await refuse('held', '11', STAMPED);
  await drafts.insert({ id: 'held', data: '{}' });
  const warn = vi.spyOn(saleLogger, 'warn');
  stopClock();
  const { lists, shown } = read();
  await vi.waitFor(() => expect(shown).toEqual([[], ['lost']]), { interval: 0 });
  await pass(LOST_SALES_LIMIT_MS);
  vi.useRealTimers();
  await lists(['lost']);
  expect(shown).toEqual([[], ['lost']]);
  expect(warn).not.toHaveBeenCalled();
});
