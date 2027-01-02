import { afterEach, expect, test, vi } from 'vitest';
import { ConnectorUnauthorizedError, type StoreClosure } from '@tallyui/core';
import type { Closure } from '@tallyui/pos';
import type { RegisterFacts } from '../lib/register/sale-register';
import { closuresContext, listedClosure, mergeClosures } from '../lib/reports/store-closures';

afterEach(() => { vi.unstubAllGlobals(); });

const facts: RegisterFacts = {
  sessions: [], closures: [], registers: [{ id: 'r1', name: 'Front' }], registerList: 'ready', boundRegisterId: 'r1', registerName: 'Front',
};

function storeClosure(over: Partial<StoreClosure> = {}): StoreClosure {
  return {
    id: 's1', number: 7, registerId: 'r1', sessionId: 'sess1', reason: 'close', openedAt: '2026-11-10T08:00:00.000Z', closedAt: '2026-11-10T16:00:00.000Z',
    closedBy: { id: '5', name: 'Ann' }, openingFloat: { counted: 5000, expected: 5100 },
    expected: { cash: 12000 }, counted: { cash: 12100 }, variance: { cash: 100 }, unsyncedCount: 0, printCount: 1, correctionsCount: 0, ...over,
  };
}
const row = (over: Partial<StoreClosure> = {}, day = '2026-11-10') => ({ closure: storeClosure(over), day, unsynced: false });
const listed = (over: Partial<StoreClosure> = {}, known: RegisterFacts | null = facts) => listedClosure(row(over), known);
const own = (id: string, day: string, closedAt: string, over: Partial<Closure> = {}) =>
  ({ id, business_day: day, opened_at: `${day}T07:00:00.000Z`, closed_at: closedAt, breakdowns: {}, ...over }) as Closure;

test('SC-1 the read context fails a 401 as a plain error, passes other answers on and always has the newest token', async () => {
  let token = 'old';
  const context = closuresContext({ connectorId: 'woocommerce', baseUrl: 'https://shop.example', get headers() { return { Authorization: token }; } });
  expect(context).toMatchObject({ connectorId: 'woocommerce', baseUrl: 'https://shop.example' });
  expect(context.headers).toEqual({ Authorization: 'old' });
  token = 'new';
  expect(context.headers).toEqual({ Authorization: 'new' });
  const fetched = vi.fn(async (url: string) => new Response('{}', { status: Number(url) }));
  vi.stubGlobal('fetch', fetched);
  const init = { method: 'GET' };
  const refused = await context.fetch!('401', init).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(Error);
  expect(refused).not.toBeInstanceOf(ConnectorUnauthorizedError);
  expect((await context.fetch!('403')).status).toBe(403);
  expect((await context.fetch!('200')).status).toBe(200);
  expect(fetched.mock.calls[0]).toEqual(['401', init]);
});

test('SC-2 a store closure takes the shape of our own, with its figures, closer, register and float', () => {
  const closure = listed();
  expect(closure).toMatchObject({
    id: 's1', number: 7, session_id: 'sess1', register_id: 'r1', business_day: '2026-11-10', closed_by: '5', corrections_count: 0,
    opened_at: '2026-11-10T08:00:00.000Z', closed_at: '2026-11-10T16:00:00.000Z',
    expected: { cash: 12000 }, counted: { cash: 12100 }, variance: { cash: 100 },
    breakdowns: { closed_by_name: 'Ann', register_name: 'Front', opening_float: { counted_minor: 5000, expected_minor: 5100 } },
  });
  expect(closure.store).toEqual(storeClosure());
  expect(closure).not.toHaveProperty('withheld');
  expect(listed({ closedBy: undefined }).closed_by).toBeNull();
  expect(listed({ openingFloat: undefined }).breakdowns).not.toHaveProperty('opening_float');
});

test('SC-2 a recount shows the settled figures, not the recorded ones', () => {
  const closure = listed({ correctionsCount: 1, corrections: [{
    id: 1, type: 'recount', created_at: '2026-11-10T17:00:00.000Z', actor: { id: '5', name: 'Ann' }, approver: null, reason: 'Found a note',
    figures: { counted: { cash: 11900 }, variance: { cash: -100 } },
  }] });
  expect([closure.expected, closure.counted, closure.variance]).toEqual([{ cash: 12000 }, { cash: 11900 }, { cash: -100 }]);
  expect(closure.corrections_count).toBe(1);
});

test.each<[string, Partial<StoreClosure>]>([
  ['expected withheld', { expected: undefined }],
  ['only the variance withheld', { variance: undefined }],
  ['another currency', { currencyMismatch: 'other' }],
])('SC-2 %s: no amounts at all, never 0 or Exact', (_, over) => {
  const closure = listed(over);
  expect(closure.withheld).toBe(true);
  expect([closure.expected, closure.counted, closure.variance]).toEqual([{}, {}, {}]);
});

test('SC-2 a register this till does not know, or before its facts are read, is Another register', () => {
  expect(listed({ registerId: 'r9' }).breakdowns.register_name).toBe('Another register');
  expect(listed({}, null).breakdowns.register_name).toBe('Another register');
});

test('SC-3 the store copy of a closure of this device is left out, also of one outside the period', () => {
  const shown = own('a', '2026-11-10', '2026-11-10T12:00:00.000Z', { server_closure_id: '41' });
  const outside = own('b', '2026-11-01', '2026-11-01T12:00:00.000Z', { server_closure_id: '42' });
  const unsent = own('43', '2026-11-01', '2026-11-01T13:00:00.000Z');
  const rows = mergeClosures([shown], [row({ id: '41' }), row({ id: '42' }), row({ id: '43' }), row({ id: '44' })], [shown, outside, unsent], facts, 'UTC', 'en-US');
  expect(rows.map(({ id }) => id)).toEqual(['44', 'a']);
});

test('SC-3 own and store rows interleave, newest day first, then the later closing time', () => {
  const mine = [own('own-late', '2026-11-10', '2026-11-10T18:00:00.000Z'), own('own-old', '2026-11-09', '2026-11-09T09:00:00.000Z')];
  // Closed after midnight: it stays with its own business day. Without a business day the opening day counts.
  const undated = own('own-undated', '2026-11-09', '2026-11-10T19:00:00.000Z', { business_day: undefined });
  const rows = mergeClosures([...mine, undated], [
    row({ id: 'store-noon', closedAt: '2026-11-10T12:00:00.000Z' }),
    row({ id: 'store-night', closedAt: '2026-11-10T00:30:00.000Z' }, '2026-11-09'),
  ], [...mine, undated], facts, 'UTC', 'en-US');
  expect(rows.map(({ id }) => id)).toEqual(['own-late', 'store-noon', 'own-undated', 'store-night', 'own-old']);
});

test('SC-3 without store rows to add, our own list comes back as it is', () => {
  const mine = [own('a', '2026-11-09', '2026-11-09T09:00:00.000Z', { server_closure_id: '41' }), own('b', '2026-11-10', '2026-11-10T09:00:00.000Z')];
  expect(mergeClosures(mine, [], mine, facts, 'UTC', 'en-US')).toBe(mine);
  expect(mergeClosures(mine, [row({ id: '41' })], mine, facts, 'UTC', 'en-US')).toBe(mine);
});
