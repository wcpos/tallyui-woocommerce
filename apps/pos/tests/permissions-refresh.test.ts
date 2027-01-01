// The table of #687: when the till reads the cashier's permissions again, and what an answer changes.
import { expect, test, vi } from 'vitest';
import { fetchCashierCapabilities, type CashierCapabilities } from '../lib/auth/capabilities';
import { watchPermissions } from '../lib/auth/permissions-refresh';
import type { Session } from '../lib/auth/session';

const F1 = '0123456789abcdef', F2 = 'fedcba9876543210';
const list = (...granted: string[]): CashierCapabilities => ({ known: true, granted });
const A = list('a', 'both'), B = list('b', 'both'), C = list('c');
const FAILED: CashierCapabilities = { known: false, reason: 'HTTP 500' };
/** What the till holds of a plugin with the registry, which has the reports permission too, or of an older one with neither. */
const now = (cashier: CashierCapabilities, registry = true): CashierCapabilities => ({ ...cashier, registry, ...(registry && { reports: true }) });
const tick = () => new Promise(resolve => setTimeout(resolve));
const session: Session = {
  site: { name: 'Store', home: 'https://shop.example', wpApiUrl: 'https://shop.example/wp-json',
    wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2', authUrl: 'https://shop.example/wcpos-auth/' },
  tokens: { accessToken: 't1', refreshToken: 'refresh', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
};
/** The app's own read, with `response` as the store's answer to it. */
const readOf = (response: () => Response) => () => fetchCashierCapabilities(session, {}, async () => response());

/** A watched store. `answer` sends one request and lets the read it starts end; `reads` answers the reads in turn. */
function watched(cashier: CashierCapabilities, ...reads: (CashierCapabilities | Promise<CashierCapabilities>)[]) {
  let clock = 1_000;
  const read = vi.fn(async () => { const next = reads.shift(); if (!next) throw new Error('an unexpected read'); return next; });
  const readRights = vi.fn(async (): Promise<{ registry: boolean; reports?: true }> => { throw new Error('an unexpected read of the rights'); });
  const watcher = watchPermissions({ cashier, read, readRights, now: () => clock });
  const seen: CashierCapabilities[] = [];
  watcher.cashier$.subscribe(value => seen.push(value));
  async function answer(status: number, fingerprint?: string) {
    // A 304 has no body.
    const response = new Response(status === 304 ? null : 'the answer', { status, headers: fingerprint === undefined ? {} : { 'X-WCPOS-Permissions': fingerprint } });
    expect(await watcher.watch(async () => response)('https://shop.example')).toBe(response);
    expect(response.bodyUsed).toBe(false);
    await tick();
    return response;
  }
  return { answer, read, readRights, seen, stop: watcher.stop, refresh: watcher.refresh, reading$: watcher.reading$, later: (ms: number) => { clock += ms; } };
}

test('rows 1 to 3: a new fingerprint reads the list once, and the next one reads it again at once', async () => {
  const { answer, read, seen } = watched(now(A), B, C);
  await answer(200, F1);
  expect(seen).toEqual([now(A), now(B)]);
  for (let i = 0; i < 3; i++) await answer(200, F1);
  expect(read).toHaveBeenCalledTimes(1);
  await answer(200, F2);
  expect(seen).toEqual([now(A), now(B), now(C)]);
  expect(read).toHaveBeenCalledTimes(2);
});

test('the caller reads the body of an answer that started a read', async () => {
  const { answer, read } = watched(now(A), B, C);
  expect(await (await answer(403)).text()).toBe('the answer');
  expect(await (await answer(200, F1)).text()).toBe('the answer');
  expect(read).toHaveBeenCalledTimes(2);
});

test('row 4: a 304 carries the fingerprint too', async () => {
  const { answer, seen } = watched(now(A), B);
  await answer(304, F1);
  expect(seen).toEqual([now(A), now(B)]);
});

test('row 5, W-10: anything else is no signal, and a request that throws stays as it is', async () => {
  const { answer, read, readRights, seen } = watched(now(A), B);
  for (const header of ['', 'no fingerprint', F1.toUpperCase(), F1 + '0']) await answer(200, header);
  await answer(200);
  await answer(304);
  await answer(500, F1);
  const lost = new TypeError('offline');
  await expect(watchPermissions({ cashier: A, read, readRights }).watch(async () => { throw lost; })('https://shop.example')).rejects.toBe(lost);
  // An answer the watcher cannot look at still reaches the caller.
  const odd = { ok: true, status: 200 } as Response;
  expect(await watchPermissions({ cashier: A, read, readRights }).watch(async () => odd)('https://shop.example')).toBe(odd);
  expect(read).not.toHaveBeenCalled();
  expect(seen).toEqual([now(A)]);
});

test.each<[string, () => Promise<CashierCapabilities>]>([
  ['says no', async () => FAILED],
  ['throws', async () => { throw new Error('network'); }],
  ['the store answers with HTTP 500', readOf(() => Response.json({ id: 2, capabilities: ['b', 'both'] }, { status: 500 }))],
  ['the store answers with HTTP 403', readOf(() => Response.json({ id: 2, capabilities: ['b', 'both'] }, { status: 403 }))],
  ['the store answers without a list', readOf(() => Response.json({ id: 2 }))],
])('row 6: a read that %s keeps the list, and the next one waits 60 seconds', async (_, first) => {
  const { answer, read, seen, later } = watched(now(A), first(), B);
  await answer(200, F1);
  later(59_999);
  await answer(200, F1);
  await answer(200, F2);
  await answer(403);
  expect(read).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([now(A)]);
  later(1);
  await answer(200, F1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(seen).toEqual([now(A), now(B)]);
});

test('row 7: a 403 reads the list, at most once in 60 seconds, and leaves the registry as it was', async () => {
  const { answer, read, seen, later } = watched(now(A, false), B, B);
  await answer(403);
  later(59_999);
  await answer(403);
  expect(read).toHaveBeenCalledTimes(1);
  later(1);
  await answer(403);
  expect(read).toHaveBeenCalledTimes(2);
  expect(seen).toEqual([now(A, false), now(B, false)]);
});

test('row 8: a signal during a read is dropped', async () => {
  let end!: (cashier: CashierCapabilities) => void;
  const { answer, read, seen } = watched(now(A), new Promise(resolve => { end = resolve; }), C);
  await answer(200, F1);
  await answer(200, F1);
  await answer(200, F2);
  expect(read).toHaveBeenCalledTimes(1);
  end(B);
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  await answer(200, F2);
  expect(read).toHaveBeenCalledTimes(2);
  expect(seen).toEqual([now(A), now(B), now(C)]);
});

test.each<[string, CashierCapabilities, CashierCapabilities, CashierCapabilities[]]>([
  ['row 9: the same permissions in another order give no new value', now(A), list('both', 'a'), []],
  ['row 10: a list that could not be read at the start is read now', now(FAILED), B, [now(B)]],
  ['row 11: a fingerprint proves the registry', now(A, false), B, [now(B)]],
  ['row 11: also when the permissions are the same', now(A, false), A, [now(A)]],
])('%s', async (_, start, read, after) => {
  const { answer, seen } = watched(start, read);
  await answer(200, F1);
  expect(seen).toEqual([start, ...after]);
});

test('row 12: after stop() a read that was open changes nothing and none starts', async () => {
  let end!: (cashier: CashierCapabilities) => void;
  const { answer, read, seen, stop } = watched(now(A), new Promise(resolve => { end = resolve; }), C);
  await answer(200, F1);
  stop();
  end(B);
  await tick();
  await answer(200, F2);
  expect(read).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([now(A)]);
});

test.each<[string, CashierCapabilities, CashierCapabilities[], number]>([
  ['row 17: another list after a 403 is not the held fingerprint\'s, so the same one is read again', B, [now(A), now(B), now(A)], 3],
  ['row 18: the same list after a 403 leaves the fingerprint held', A, [now(A)], 2],
])('%s', async (_, refused, after, reads) => {
  const { answer, read, seen, later } = watched(now(C), A, refused, A);
  await answer(200, F1);
  later(60_000);
  await answer(403);
  await answer(200, F1);
  expect(seen).toEqual([now(C), ...after]);
  expect(read).toHaveBeenCalledTimes(reads);
});

test('row 19: a failed read keeps the held fingerprint, so only the new one is read again', async () => {
  const { answer, read, seen, later } = watched(now(C), A, FAILED, B);
  await answer(200, F1);
  await answer(200, F2);
  expect(read).toHaveBeenCalledTimes(2);
  later(60_000);
  await answer(200, F1);
  expect(read).toHaveBeenCalledTimes(2);
  await answer(200, F2);
  expect(read).toHaveBeenCalledTimes(3);
  expect(seen).toEqual([now(C), now(A), now(B)]);
});

test('P-1: a 403 keeps reports as it was: true stays true, and an absent key stays absent', async () => {
  // A released 2.0.x: the reports permission without the registry, and never a fingerprint.
  const held = watched({ ...A, registry: false, reports: true }, B);
  await held.answer(403);
  expect(held.seen[1]).toStrictEqual({ ...B, registry: false, reports: true });
  const absent = watched({ ...A, registry: false }, B);
  await absent.answer(403);
  expect(absent.seen[1]).toStrictEqual({ ...B, registry: false });
});

test.each<[string, CashierCapabilities, CashierCapabilities]>([
  ['another list', { ...A, registry: false }, B],
  ['the same list and registry', { ...A, registry: true }, A],
])('P-2: a fingerprint proves the reports permission, with %s', async (_, start, read) => {
  const { answer, seen } = watched(start, read);
  await answer(200, F1);
  expect(seen).toStrictEqual([start, { ...read, registry: true, reports: true }]);
});

// A 403 is not among them: it starts a read whatever the list (permissions-refresh.ts, watch).
test('P-1b: after a failed list, an active, idle watcher past the 60 s wait ignores 500 and 404 and reads on the next good answer', async () => {
  const { answer, read, seen } = watched(now(FAILED), B);
  await answer(500);
  await answer(404);
  expect(read).not.toHaveBeenCalled();
  await answer(200);
  expect(read).toHaveBeenCalledTimes(1);
  expect(seen).toStrictEqual([now(FAILED), now(B)]);
});

// #1016: the read by hand.
const D = list('d', 'c', 'both', 'a');
test.each<[string, CashierCapabilities, CashierCapabilities, unknown, CashierCapabilities[]]>([
  ['R-1: one right for another', now(A), B, { kind: 'updated', granted: 1, removed: 1 }, [now(B)]],
  ['R-2: two rights more', now(A), D, { kind: 'updated', granted: 2, removed: 0 }, [now(D)]],
  ['R-3: the same rights in another order', now(A), list('both', 'a'), { kind: 'unchanged' }, []],
  ['R-4: a first list', now(FAILED), B, { kind: 'updated', granted: 2, removed: 0 }, [now(B)]],
  ['P-2b: a first list that is empty', now(FAILED), list(), { kind: 'updated', granted: 0, removed: 0 }, [now(list())]],
])('%s, read by hand', async (_, start, read, result, after) => {
  const { refresh, seen } = watched(start, read);
  expect(await refresh()).toEqual(result);
  expect(seen).toStrictEqual([start, ...after]);
});

const lists: [boolean, CashierCapabilities][] = [[true, now(A)], [false, now(FAILED)]];
test.each(lists.flatMap(([kept, start]) => ([
  ['expired', () => new Response(null, { status: 401 })],
  ['refused', () => new Response(null, { status: 403 })],
  ['failed', () => new Response(null, { status: 500 })],
  ['offline', () => { throw new TypeError('Failed to fetch'); }],
  // A failed list is replaced by this answer: the test below.
  ...(kept ? [['failed', () => Response.json({})]] : []),
] as [string, () => Response][]).map(([kind, response]) => ({ kind, response, kept, start }))))(
  'R-5: a read by hand that ends $kind keeps the last list, known: $kept', async ({ kind, response, kept, start }) => {
    const { refresh, seen } = watched(start, readOf(response)());
    expect(await refresh()).toEqual({ kind, kept });
    expect(seen).toEqual([start]);
  });

test('R-5b: a read by hand answered without permissions replaces a list that failed', async () => {
  const { refresh, seen } = watched(now(FAILED), readOf(() => Response.json({}))());
  expect(await refresh()).toEqual({ kind: 'failed', kept: false });
  expect(seen).toStrictEqual([now(FAILED), now({ known: false, unreported: true,
    reason: "This store's WCPOS plugin does not report your permissions. Update the plugin to unlock this." })]);
});

test('R-5: a read that throws is failed', async () => {
  expect(await watched(now(A)).refresh()).toEqual({ kind: 'failed', kept: true });
});

test('R-6: by hand it reads at once after a failed read, and the next 403 waits 60 seconds from there', async () => {
  const { answer, read, refresh, later } = watched(now(A), FAILED, B, C);
  await answer(200, F1);
  later(1_000);
  expect(await refresh()).toEqual({ kind: 'updated', granted: 1, removed: 1 });
  later(59_999);
  await answer(403);
  expect(read).toHaveBeenCalledTimes(2);
  later(1);
  await answer(403);
  expect(read).toHaveBeenCalledTimes(3);
});

test.each(['by hand', 'automatic'])('R-7: while a read runs (%s) a press reads nothing', async first => {
  let end!: (cashier: CashierCapabilities) => void;
  const { answer, read, refresh, reading$, seen } = watched(now(A), new Promise(resolve => { end = resolve; }), C);
  const reading: boolean[] = [];
  reading$.subscribe(value => reading.push(value));
  const running = first === 'by hand' ? refresh() : answer(200, F1);
  await tick();
  expect(await refresh()).toBeUndefined();
  expect(reading).toEqual([false, true]);
  end(B);
  await running;
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(reading).toEqual([false, true, false]);
  expect(seen).toEqual([now(A), now(B)]);
});

test.each([['a list', B], ['a failure', FAILED]])('R-8: stopped during a read by hand that ends with %s', async (_, answer) => {
  let end!: (cashier: CashierCapabilities) => void;
  const { read, refresh, seen, stop } = watched(now(A), new Promise(resolve => { end = resolve; }), C);
  const running = refresh();
  stop();
  end(answer);
  expect(await running).toBeUndefined();
  expect(await refresh()).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([now(A)]);
});

// #1008: what could not be read at the start is read again on the store's next good answer. UNREAD: /site failed.
const UNREAD = { registry: true };

test('W-1: a list that failed at the start is read on the next good answer, the rights that were read are not', async () => {
  const { answer, read, readRights, seen } = watched(now(FAILED), B);
  await answer(200);
  expect(seen).toStrictEqual([now(FAILED), now(B)]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(readRights).not.toHaveBeenCalled();
});

test('W-2: a list that fails again waits 60 seconds', async () => {
  const { answer, read, seen, later } = watched(now(FAILED), FAILED, B);
  await answer(200);
  await answer(200);
  later(59_999);
  await answer(200);
  expect(read).toHaveBeenCalledTimes(1);
  later(1);
  await answer(200);
  expect(read).toHaveBeenCalledTimes(2);
  expect(seen).toStrictEqual([now(FAILED), now(B)]);
});

test('W-3: a plugin that reports no permissions is not asked again', async () => {
  const { answer, read, readRights } = watched({ known: false, reason: 'no permissions', unreported: true, registry: false }, B);
  await answer(200);
  expect(read).not.toHaveBeenCalled();
  expect(readRights).not.toHaveBeenCalled();
});

test.each<{ row: string; rights: { registry: boolean; reports?: true } }>([
  { row: 'W-4', rights: { registry: false, reports: true } },
  { row: 'W-5', rights: { registry: false } },
])('$row: unread rights are read beside the list and taken as $rights, once', async ({ rights }) => {
  const { answer, read, readRights, seen, later } = watched({ ...A, ...UNREAD }, A);
  readRights.mockResolvedValueOnce(rights);
  await answer(200);
  later(60_000);
  await answer(200);
  expect(seen).toStrictEqual([{ ...A, ...UNREAD }, { ...A, ...rights }]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(readRights).toHaveBeenCalledTimes(1);
});

test('W-6: a fingerprint proves the rights, so they are not read', async () => {
  const { answer, readRights, seen } = watched({ ...A, ...UNREAD }, A);
  await answer(200, F1);
  expect(seen).toStrictEqual([{ ...A, ...UNREAD }, now(A)]);
  expect(readRights).not.toHaveBeenCalled();
});

test('W-7: rights that come without the list are taken, and only the list is read again after 60 seconds', async () => {
  const { answer, read, readRights, seen, later } = watched({ ...FAILED, ...UNREAD }, FAILED, B);
  readRights.mockResolvedValue({ registry: false, reports: true });
  await answer(200);
  later(59_999);
  await answer(200);
  expect([read, readRights].map(({ mock }) => mock.calls.length)).toEqual([1, 1]);
  expect(seen).toStrictEqual([{ ...FAILED, ...UNREAD }, { ...FAILED, registry: false, reports: true }]);
  later(1);
  await answer(200);
  expect([read, readRights].map(({ mock }) => mock.calls.length)).toEqual([2, 1]);
  expect(seen.slice(2)).toStrictEqual([{ ...B, registry: false, reports: true }]);
});

test('W-8: a list that comes without the rights is taken, and the rights are asked again after 60 seconds', async () => {
  const { answer, read, readRights, seen, later } = watched({ ...FAILED, ...UNREAD }, B, B);
  await answer(200);
  expect(seen).toStrictEqual([{ ...FAILED, ...UNREAD }, { ...B, ...UNREAD }]);
  later(60_000);
  await answer(200);
  expect([read, readRights].map(({ mock }) => mock.calls.length)).toEqual([2, 2]);
});

test('W-9: by hand the rights are read too, and the same list is unchanged', async () => {
  const { refresh, readRights, seen } = watched({ ...A, ...UNREAD }, A);
  readRights.mockResolvedValueOnce({ registry: false, reports: true });
  expect(await refresh()).toEqual({ kind: 'unchanged' });
  expect(seen).toStrictEqual([{ ...A, ...UNREAD }, { ...A, registry: false, reports: true }]);
});

// What one half of a read brought is kept when the other half failed.
const UNREPORTED: CashierCapabilities = { known: false, reason: 'no permissions', unreported: true };
const OFFLINE: CashierCapabilities = { known: false, reason: 'offline', failure: 'offline' };
const OLDER = { registry: false }, NEWER = { registry: true, reports: true } as const;
test.each<{ row: string; start: CashierCapabilities; list: CashierCapabilities; rights?: { registry: boolean; reports?: true };
  after: CashierCapabilities[]; byHand?: unknown; reads: [number, number] }>([
  { row: 'W-11: the rights beside a list the plugin does not report', start: { ...UNREPORTED, ...UNREAD }, list: UNREPORTED, rights: OLDER,
    after: [{ ...UNREPORTED, ...OLDER }], reads: [1, 1] },
  { row: 'W-12: "reports no permissions" after a failed list', start: { ...FAILED, ...OLDER }, list: UNREPORTED,
    after: [{ ...UNREPORTED, ...OLDER }], reads: [1, 0] },
  { row: 'W-13: the rights beside a list that fails again', start: { ...OFFLINE, ...UNREAD }, list: FAILED, rights: NEWER,
    after: [{ ...OFFLINE, ...NEWER }], reads: [2, 1] },
  { row: 'W-14: the rights, and never "reports no permissions" over a known list', start: { ...A, ...UNREAD }, list: UNREPORTED, rights: OLDER,
    after: [{ ...A, ...OLDER }], reads: [1, 1] },
  { row: 'W-15: the rights of a read by hand that ends offline', start: { ...A, ...UNREAD }, list: OFFLINE, rights: NEWER,
    after: [{ ...A, ...NEWER }], byHand: { kind: 'offline', kept: true }, reads: [1, 1] },
  { row: 'W-16: nothing, when neither half could be read', start: { ...FAILED, ...UNREAD }, list: FAILED, rights: UNREAD, after: [], reads: [2, 2] },
])('$row', async ({ start, list: first, rights, after, byHand, reads }) => {
  // A second read fails as the first did, so it emits nothing.
  const { answer, read, readRights, refresh, seen, later } = watched(start, first, first);
  if (rights) readRights.mockResolvedValue(rights);
  if (byHand) expect(await refresh()).toEqual(byHand);
  else await answer(200);
  expect(seen).toStrictEqual([start, ...after]);
  later(60_000);
  await answer(200);
  expect([read, readRights].map(({ mock }) => mock.calls.length)).toEqual(reads);
  expect(seen).toHaveLength(1 + after.length);
});
