import { act, cleanup, renderHook } from '@testing-library/react';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { defaultPaymentMethods, wireMethodOf, type PaymentMethodDescriptor } from '@tallyui/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { APP_PAYMENT_METHODS, forgetPaymentMethods, recordedMethods, sendsMethodIds, tillPaymentMethods, useSinglePaymentMethods, useTillPaymentMethods } from '../lib/sale/till-payment-methods';
import forkList from './fixtures/fork-payment-methods.json';
import { memoryStorage } from './memory-storage';

const key = 'tallywoo.payment_methods.v1';
const baseUrl = 'https://shop.example/wp-json/wcpos/v2';
const context = () => ({ connectorId: 'woo', baseUrl, headers: {} });
const cashOnly = [APP_PAYMENT_METHODS[0]];
const stored = () => JSON.parse(localStorage.getItem(key) ?? '{}');
const seed = () => localStorage.setItem(key, JSON.stringify({ [baseUrl]: cashOnly }));
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => { cleanup(); forgetPaymentMethods(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('undefined and core defaults select the app cash and card descriptors', () => {
  for (const input of [undefined, defaultPaymentMethods()]) {
    expect(tillPaymentMethods(input)).toBe(APP_PAYMENT_METHODS);
  }
  expect(tillPaymentMethods([])).toEqual([]);
  expect(APP_PAYMENT_METHODS.map(method => method.id)).toEqual(['pos_cash', 'pos_card']);
  expect(APP_PAYMENT_METHODS.map(method => method.kind)).toEqual(['cash', 'card']);
  expect(APP_PAYMENT_METHODS.map(wireMethodOf)).toEqual(['cash', 'external']);
});

test('a fork list is returned unchanged with its cash rounding intact', () => {
  const [cash, card] = APP_PAYMENT_METHODS;
  const methods: PaymentMethodDescriptor[] = [
    { ...cash, defaults: { ...cash.defaults, rounding: { incrementMinor: 5, mode: 'nearest' } } }, card,
  ];
  const result = tillPaymentMethods(methods);
  expect(result).toBe(methods);
  expect(result[0].defaults.rounding).toEqual({ incrementMinor: 5, mode: 'nearest' });
});

const readers = APP_PAYMENT_METHODS.map(method => ({ ...method, capture: { ...method.capture, mode: 'reader' } }));
test('reader-only methods leave no tiles', () => {
  expect(tillPaymentMethods(readers)).toEqual([]);
});

test('the app descriptors never round', () => {
  for (const method of APP_PAYMENT_METHODS) expect(method.defaults.rounding).toBeNull();
});

test('L4: a rejected first read warns once, offers retry and stops retrying on unmount', async () => {
  const error = new Error('Unavailable');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const connector = { paymentMethods: vi.fn().mockRejectedValue(error) };
  const { result, unmount } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.ready).toBe(false);
  expect(result.current.methods).toEqual([]);
  await advance();
  expect(result.current).toMatchObject({ ready: false, methods: [], problem: 'unread' });
  expect(localStorage.getItem(key)).toBeNull();
  expect(connector.paymentMethods).toHaveBeenCalledTimes(1);
  await advance(60_000);
  expect(connector.paymentMethods).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith('till payment methods:', error);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('a connector without paymentMethods is ready at once with the app descriptors', () => {
  const connector = {};
  const context = vi.fn();
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.ready).toBe(true);
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  expect(context).not.toHaveBeenCalled();
});

test.each([true, false])('L1: the answered list keeps its cash rounding and is stored (older list %s)', async older => {
  if (older) seed();
  const [cash, card] = APP_PAYMENT_METHODS;
  const methods: PaymentMethodDescriptor[] = [
    { ...cash, defaults: { ...cash.defaults, rounding: { incrementMinor: 5, mode: 'nearest' } } }, card,
  ];
  const connector = { paymentMethods: vi.fn().mockResolvedValue(methods) };
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.ready).toBe(false);
  expect(result.current.methods).toEqual([]);
  await advance();
  expect(result.current.ready).toBe(true);
  expect(stored()).toEqual({ [baseUrl]: methods });
  expect(result.current.methods).toBe(methods);
  expect(result.current.methods[0].defaults.rounding).toEqual({ incrementMinor: 5, mode: 'nearest' });
  expect(connector.paymentMethods).toHaveBeenCalledTimes(1);
});

const [cashRow, cardRow] = forkList.methods;
const unreadable = [{ ...cashRow, schema: 2 }, { ...cardRow, capture: null }];
const badLimit = (row: typeof cashRow | typeof cardRow) => ({
  ...row, capabilities: { ...row.capabilities, amount: { ...row.capabilities.amount, max: 'lots' } },
});
// JSON leaves an undefined field out.
const noSwitch = { ...cashRow, pos_enabled: undefined };
const textSwitch = { ...cashRow, pos_enabled: 'true' };
const notFound = () => new Response(null, { status: 404 });
const rows = (methods: unknown[]) => () => Response.json({ ...forkList, methods });
const cardList = [expect.objectContaining({ id: 'pos_card', title: 'Card' })];
/** The real connector with one HTTP answer per read of the list; the last one repeats. */
function mountHttp(...answers: (() => Response)[]) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let reads = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/stores')) return Response.json([{ currency: 'EUR' }]);
    return answers[Math.min(reads++, answers.length - 1)]();
  });
  const connector = createWooCommerceConnector();
  const { result, rerender, unmount } = renderHook(({ saleId, hold }: { saleId?: string; hold?: boolean }) =>
    useTillPaymentMethods(connector, context, hold, saleId), { initialProps: {} });
  // The connector warns about unreadable rows itself.
  const warnings = () => warn.mock.calls.filter(([text]) => text === 'till payment methods:').length;
  return { result, rerender, unmount, reads: () => reads, warn, warnings };
}

test.each([null, JSON.stringify({ 'https://other.example': cashOnly })])(
  'L6: without a stored list a 404 gives the app descriptors and stores nothing (%#)', async raw => {
    if (raw) localStorage.setItem(key, raw);
    const { result, reads, warn } = mountHttp(notFound);
    await advance();
    expect(result.current.ready).toBe(true);
    expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
    await advance(60_000);
    expect(reads()).toBe(1);
    expect(localStorage.getItem(key)).toBe(raw);
    expect(warn).not.toHaveBeenCalled();
  });

test.each([
  { row: 'a 404', answer: notFound }, { row: 'only unreadable rows', answer: rows(unreadable) },
  { row: 'only unreadable limits', answer: rows([badLimit(cashRow), badLimit(cardRow)]) },
  { row: 'an unreadable row beside a row switched off', answer: rows([unreadable[0], { ...cardRow, pos_enabled: false }]) },
  { row: 'only a row without a switch', answer: rows([noSwitch]) },
  { row: 'only a row with a text switch', answer: rows([textSwitch]) },
])('L12: $row keeps the stored list and asks again after 60 seconds', async ({ answer }) => {
  seed();
  const { result, reads, warnings } = mountHttp(answer, rows([cardRow]));
  await advance();
  expect(result.current).toMatchObject({ ready: true, problem: undefined });
  expect(result.current.methods).toEqual(cashOnly);
  expect(result.current.methods.map(m => m.id)).not.toContain('pos_card');
  expect(stored()).toEqual({ [baseUrl]: cashOnly });
  await advance(59_999);
  expect(reads()).toBe(1);
  await advance(1);
  expect(reads()).toBe(2);
  expect(result.current.methods).toEqual(cardList);
  expect(stored()).toEqual({ [baseUrl]: cardList });
  expect(warnings()).toBe(1);
});

test.each([
  { row: 'rows', sent: unreadable }, { row: 'limits', sent: [badLimit(cashRow), badLimit(cardRow)] },
  { row: 'switches (missing)', sent: [noSwitch] }, { row: 'switches (text)', sent: [textSwitch] },
])('L13: only unreadable $row without a stored list leave no tiles and ask again', async ({ sent }) => {
  const { result, reads } = mountHttp(rows(sent));
  await advance();
  expect(result.current).toMatchObject({ ready: false, problem: 'unread', methods: [] });
  await advance(60_000);
  expect(reads()).toBe(2);
  expect(localStorage.getItem(key)).toBeNull();
});

test('L14: a stored entry that cannot be used and a 404 give the app descriptors and stay as they are', async () => {
  const raw = JSON.stringify({ [baseUrl]: [{ ...cashOnly[0], defaults: null }] });
  localStorage.setItem(key, raw);
  const { result, reads } = mountHttp(notFound);
  await advance(60_000);
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  expect(reads()).toBe(1);
  expect(localStorage.getItem(key)).toBe(raw);
});

const cashAlone = { ready: true, problem: undefined, methods: cashOnly };
const noTiles = { ready: false, problem: 'none', methods: [] };
test.each([
  { row: 'no rows', sent: [], shown: cashAlone, kept: cashOnly },
  { row: 'every row switched off', sent: [cashRow, cardRow].map(row => ({ ...row, pos_enabled: false })), shown: noTiles, kept: [] },
])('L15: $row gives the right tiles and the right stored list', async ({ sent, shown, kept }) => {
  seed();
  const { result, reads } = mountHttp(rows(sent));
  await advance(60_000);
  expect(result.current).toMatchObject(shown);
  expect(reads()).toBe(2);
  expect(stored()).toEqual({ [baseUrl]: kept });
});

test.each([
  { row: 'an unreadable limit', beside: badLimit(cashRow) }, { row: 'no switch', beside: noSwitch },
])('L17: a row with $row does not hold back the usable one', async ({ beside }) => {
  seed();
  const { result, reads } = mountHttp(rows([beside, cardRow]));
  await advance(60_000);
  expect(result.current).toMatchObject({ ready: true, problem: undefined, methods: cardList });
  expect(stored()).toEqual({ [baseUrl]: cardList });
  expect(reads()).toBe(1);
});

test('L18: rows only for readers are an answer, not a failed read', async () => {
  seed();
  const { result, reads } = mountHttp(rows([{ ...cardRow, capture: { ...cardRow.capture, mode: 'reader' } }]));
  await advance(60_000);
  expect(result.current).toMatchObject({ ready: false, problem: 'none', methods: [] });
  expect(stored()).toEqual({ [baseUrl]: cardList });
  expect(stored()[baseUrl][0].capture.mode).toBe('reader');
  expect(reads()).toBe(2);
});

test('L19: a stored empty list and a 404 leave no tiles and ask again after 60 seconds', async () => {
  localStorage.setItem(key, JSON.stringify({ [baseUrl]: [] }));
  const { result, reads } = mountHttp(notFound, rows([cardRow]));
  await advance();
  expect(result.current).toMatchObject({ ready: false, problem: 'none', methods: [] });
  expect(stored()).toEqual({ [baseUrl]: [] });
  await advance(59_999);
  expect(reads()).toBe(1);
  await advance(1);
  expect(reads()).toBe(2);
  expect(result.current).toMatchObject({ ready: true, problem: undefined, methods: cardList });
  expect(stored()).toEqual({ [baseUrl]: cardList });
});

test('L16: Try again restarts the 60 seconds instead of adding a second timer', async () => {
  const { result, reads } = mountHttp(() => new Response(null, { status: 500 }));
  await advance(30_000);
  expect(reads()).toBe(1);
  act(() => { result.current.retry(); });
  await advance();
  expect(reads()).toBe(2);
  await advance(30_000);
  expect(reads()).toBe(2);
  await advance(30_000);
  expect(reads()).toBe(3);
});

test.each(['network', '500'])('L2: %s failure keeps exactly the stored methods', async failure => {
  seed();
  vi.stubGlobal('fetch', async () => {
    if (failure === 'network') throw new TypeError('offline');
    return new Response(null, { status: 500 });
  });
  const connector = createWooCommerceConnector();
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.methods).toEqual([]);
  await advance();
  expect(result.current.ready).toBe(true);
  expect(result.current.methods).toEqual(cashOnly);
  expect(result.current.methods.map(m => m.id)).not.toContain('pos_card');
  expect(stored()).toEqual({ [baseUrl]: cashOnly });
});

test('L3: reopening offline uses the list saved by the previous mount', async () => {
  const connector = { paymentMethods: vi.fn().mockResolvedValueOnce(cashOnly).mockRejectedValue(new Error('offline')) };
  const first = renderHook(() => useTillPaymentMethods(connector, context));
  await advance();
  first.unmount();
  forgetPaymentMethods();
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  await advance();
  expect(connector.paymentMethods).toHaveBeenCalledTimes(2);
  expect(result.current.ready).toBe(true);
  expect(result.current.methods).toEqual(cashOnly);
  expect(result.current.methods.map(m => m.id)).not.toContain('pos_card');
  expect(stored()).toEqual({ [baseUrl]: cashOnly });
});

test.each([true, false])('L5: a silent store times out at 30 seconds (stored list %s)', async saved => {
  if (saved) seed();
  vi.stubGlobal('fetch', (_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
  const connector = createWooCommerceConnector();
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  await advance(29_999);
  expect(result.current).toMatchObject({ ready: false, methods: [], reading: true });
  await advance(1);
  expect(result.current).toMatchObject({ ready: saved, methods: saved ? cashOnly : [], reading: false });
  expect(result.current.problem).toBe(saved ? undefined : 'unread');
  expect(stored()).toEqual(saved ? { [baseUrl]: cashOnly } : {});
});

test.each([
  { methods: [], hold: false }, { methods: readers, hold: false },
  { methods: [], hold: true }, { methods: readers, hold: true },
])('L7: an unusable list is stored and can be retried ($methods, hold $hold)', async ({ methods, hold }) => {
  seed();
  const connector = { paymentMethods: vi.fn().mockResolvedValueOnce(methods).mockResolvedValueOnce(methods).mockResolvedValue(cashOnly) };
  const { result } = renderHook(() => useTillPaymentMethods(connector, context, hold));
  await advance(60_000);
  expect(connector.paymentMethods).toHaveBeenCalledTimes(2);
  expect(result.current).toMatchObject({ ready: false, problem: 'none', methods: [] });
  expect(stored()).toEqual({ [baseUrl]: methods });
  act(() => { result.current.retry(); result.current.retry(); });
  expect(result.current.reading).toBe(true);
  await advance();
  expect(connector.paymentMethods).toHaveBeenCalledTimes(3);
  expect(result.current.methods).toEqual(cashOnly);
  expect(result.current.problem).toBeUndefined();
});

test.each([
  { row: 'L8', saved: true, hold: false },
  { row: 'L9', saved: true, hold: true },
  { row: 'L10', saved: false, hold: true },
])('$row: quiet recovery (saved $saved, hold $hold)', async ({ saved, hold }) => {
  if (saved) seed();
  const next = [APP_PAYMENT_METHODS[1]];
  const connector = { paymentMethods: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(next) };
  const { result, rerender } = renderHook(open => useTillPaymentMethods(connector, context, open), { initialProps: false });
  await advance();
  rerender(hold);
  await advance(59_999);
  expect(connector.paymentMethods).toHaveBeenCalledTimes(1);
  expect(result.current.methods).toEqual(saved ? cashOnly : []);
  expect(result.current.problem).toBe(saved ? undefined : 'unread');
  await advance(1);
  expect(stored()).toEqual({ [baseUrl]: next });
  expect(result.current.ready).toBe(true);
  expect(result.current.methods).toEqual(saved && hold ? cashOnly : next);
  rerender(false);
  expect(result.current.methods).toEqual(next);
  await advance(60_000);
  expect(connector.paymentMethods).toHaveBeenCalledTimes(2);
  rerender(true);
  expect(result.current.methods).toEqual(next);
});

test.each([
  JSON.stringify({ 'https://other.example': cashOnly }), '{',
  JSON.stringify({ [baseUrl]: [...cashOnly, { ...cashOnly[0], defaults: null }] }),
])('L11: an unrelated or invalid stored list is ignored and left intact (%#)', async raw => {
  localStorage.setItem(key, raw);
  const connector = { paymentMethods: vi.fn().mockRejectedValue(new Error('offline')) };
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  await advance();
  expect(result.current).toMatchObject({ ready: false, problem: 'unread', methods: [] });
  expect(localStorage.getItem(key)).toBe(raw);
});

// #739: the list is read again for each sale.
const switchedOff = <T extends object>(row: T) => ({ ...row, pos_enabled: false });
const both = rows([cashRow, cardRow]);
const cashSwitchedOn = rows([cashRow, switchedOff(cardRow)]);
const allOff = rows([switchedOff(cashRow), switchedOff(cardRow)]);
const cardReader = { ...cardRow, capture: { ...cardRow.capture, mode: 'reader' } };
const readersOnly = rows([cardReader]);
const offline = (): Response => { throw new TypeError('offline'); };
const serverError = () => new Response(null, { status: 500 });
const CASH = ['pos_cash'];
const BOTH = ['pos_cash', 'pos_card'];

test.each([
  { row: 'Card switched off', first: both, then: cashSwitchedOn, before: BOTH, after: CASH },
  { row: 'Card switched on', first: cashSwitchedOn, then: both, before: CASH, after: BOTH },
  { row: 'a usable list after a failed read', first: serverError, then: both, before: [], after: BOTH },
  { row: 'a usable list after an empty one', first: rows([]), then: both, before: CASH, after: BOTH },
  { row: 'a usable list after all switched off', first: allOff, then: both, before: [], after: BOTH },
])('S1: a new sale reads $row', async ({ first, then, before, after }) => {
  const { result, rerender, reads } = mountHttp(first, then);
  await advance();
  expect(result.current.methods.map(m => m.id)).toEqual(before);
  rerender({ saleId: 'sale-1' });
  await advance();
  expect(reads()).toBe(2);
  expect(result.current).toMatchObject({ ready: true, problem: undefined });
  expect(result.current.methods.map(m => m.id)).toEqual(after);
  await advance(120_000);
  expect(reads()).toBe(2);
});

test.each([
  { row: 'offline', then: offline }, { row: 'a 500', then: serverError }, { row: 'unreadable rows', then: rows(unreadable) },
  { row: 'a 404 with a stored list', then: notFound },
])('S2: a new sale and $row keep the list the till has', async ({ then }) => {
  const { result, rerender, reads } = mountHttp(both, then);
  await advance();
  const kept = stored();
  rerender({ saleId: 'sale-1' });
  await advance();
  expect(reads()).toBe(2);
  expect(result.current).toMatchObject({ ready: true, problem: undefined });
  expect(result.current.methods.map(m => m.id)).toEqual(BOTH);
  expect(stored()).toEqual(kept);
  await advance(59_999);
  expect(reads()).toBe(2);
  await advance(1);
  expect(reads()).toBe(3);
});

test.each([
  { row: 'offline', then: offline }, { row: 'a 500', then: serverError }, { row: 'unreadable rows', then: rows(unreadable) },
])('S3: a new sale and $row keep the till\'s own Cash and Card', async ({ then }) => {
  const { result, rerender, reads } = mountHttp(notFound, then);
  await advance();
  rerender({ saleId: 'sale-1' });
  await advance();
  expect(result.current).toMatchObject({ ready: true, problem: undefined });
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  expect(localStorage.getItem(key)).toBeNull();
  await advance(60_000);
  expect(reads()).toBe(3);
});

test('S4: a new sale offline after everything was switched off still has no tiles', async () => {
  seed();
  const { result, rerender, reads } = mountHttp(allOff, offline);
  await advance();
  rerender({ saleId: 'sale-1' });
  await advance();
  expect(reads()).toBe(2);
  expect(result.current).toMatchObject({ ready: false, problem: 'none', methods: [] });
});

test.each([
  { row: 'an empty list', first: rows([]), shown: cashAlone }, { row: 'every method switched off', first: allOff, shown: noTiles },
  { row: 'only readers', first: readersOnly, shown: noTiles },
])('S5: $row is asked again after 60 seconds, and a usable list ends it', async ({ first, shown }) => {
  seed();
  const { result, reads, warnings } = mountHttp(first, both);
  await advance(59_999);
  expect(result.current).toMatchObject(shown);
  expect(reads()).toBe(1);
  await advance(1);
  expect(reads()).toBe(2);
  expect(result.current.methods.map(m => m.id)).toEqual(BOTH);
  await advance(120_000);
  expect(reads()).toBe(2);
  expect(warnings()).toBe(0);
});

test.each([
  { row: 'Try again', first: rows([]), again: 'retry' }, { row: 'a new sale', first: rows([]), again: 'sale' },
  { row: 'a new sale after a failure', first: serverError, again: 'sale' },
])('S6: $row during the wait restarts the 60 seconds', async ({ first, again }) => {
  const { result, rerender, reads } = mountHttp(first);
  await advance(30_000);
  if (again === 'sale') rerender({ saleId: 'sale-1' });
  else act(() => { result.current.retry(); });
  await advance(59_999);
  expect(reads()).toBe(2);
  await advance(1);
  expect(reads()).toBe(3);
});

test('S7: an unmount during the wait after an empty list reads nothing more', async () => {
  const { unmount, reads } = mountHttp(rows([]));
  await advance(30_000);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  await advance(60_000);
  expect(reads()).toBe(1);
});

test('S8: only a new sale reads again, never the same one or none', async () => {
  const { rerender, reads } = mountHttp(both);
  await advance();
  for (const [saleId, expected] of [['sale-1', 2], ['sale-1', 2], [undefined, 2], [undefined, 2], ['sale-2', 3]] as const) {
    rerender({ saleId });
    await advance();
    expect(reads()).toBe(expected);
  }
});

test('S9: a sale already there on mount does not double the first read', async () => {
  const connector = { paymentMethods: vi.fn().mockResolvedValue(cashOnly) };
  renderHook(() => useTillPaymentMethods(connector, context, false, 'sale-1'));
  await advance();
  expect(connector.paymentMethods).toHaveBeenCalledTimes(1);
});

test('S10: without a connector a sale reads nothing', async () => {
  const request = vi.fn(context);
  const { result } = renderHook(() => useTillPaymentMethods(undefined, request, false, 'sale-1'));
  await advance(60_000);
  expect(request).not.toHaveBeenCalled();
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
});

/** A till with Cash and Card and a sale begun, whose read the test answers itself. */
async function mountPending() {
  let answer!: (methods: readonly PaymentMethodDescriptor[]) => void;
  let fail!: (error: Error) => void;
  const connector = { paymentMethods: vi.fn().mockResolvedValueOnce(APP_PAYMENT_METHODS)
    .mockReturnValueOnce(new Promise((resolve, reject) => { answer = resolve; fail = reject; })) };
  const hook = renderHook(({ saleId, hold }: { saleId?: string; hold?: boolean }) =>
    useTillPaymentMethods(connector, context, hold, saleId), { initialProps: {} });
  await advance();
  hook.rerender({ saleId: 'sale-1' });
  await advance();
  expect(connector.paymentMethods).toHaveBeenCalledTimes(2);
  return { ...hook, connector, answer, fail };
}

test('S11: the list stays up while the read runs, and a second sale adds no request', async () => {
  const { result, rerender, connector, answer } = await mountPending();
  expect(result.current).toMatchObject({ ready: true, reading: true, methods: APP_PAYMENT_METHODS });
  rerender({ saleId: 'sale-2' });
  await advance();
  expect(connector.paymentMethods).toHaveBeenCalledTimes(2);
  answer(cashOnly);
  await advance();
  expect(result.current).toMatchObject({ ready: true, reading: false, methods: cashOnly });
});

test('S12: an answer during an open payment waits until it closes', async () => {
  const { result, rerender, answer } = await mountPending();
  rerender({ saleId: 'sale-1', hold: true });
  answer(cashOnly);
  await advance();
  expect(result.current.methods).toEqual(APP_PAYMENT_METHODS);
  rerender({ saleId: 'sale-1', hold: false });
  expect(result.current.methods).toEqual(cashOnly);
});

test.each(['answer', 'failure'])('S13: an unmount during the read ignores its %s', async kind => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { unmount, answer, fail } = await mountPending();
  const kept = stored();
  unmount();
  if (kind === 'answer') answer(cashOnly); else fail(new Error('offline'));
  await advance();
  expect(stored()).toEqual(kept);
  expect(warn).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

// PARITY 95: what the single payment pane offers.
const kontant = { ...cashRow, title: 'Kontant' };
const cod = { ...cardRow, id: 'cod', title: 'Cash on delivery', kind: 'other' };
/** The pane's tiles for one answer of the store, before and after it came. */
async function singleTiles(answer: () => Response, from: () => ReturnType<typeof context> = context) {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input).endsWith('/stores') ? Response.json([{ currency: 'EUR' }]) : answer());
  const connector = createWooCommerceConnector();
  const { result } = renderHook(() => useSinglePaymentMethods(useTillPaymentMethods(connector, from), false));
  const loading = result.current;
  await advance();
  return { loading, tiles: result.current };
}

test.each([
  { row: 'both on', answer: rows([kontant, cardRow]), titles: ['Kontant', 'Card'] },
  { row: 'Card before Cash', answer: rows([{ ...cardRow, order: 0 }, { ...cashRow, order: 1 }]), titles: ['Cash', 'Card'] },
  { row: 'only pos_cash', answer: rows([cashRow, switchedOff(cardRow), cod]), titles: ['Cash'] },
  { row: 'only pos_card', answer: rows([switchedOff(cashRow), cardRow]), titles: ['Card'] },
  { row: 'only cod', answer: rows([switchedOff(cashRow), switchedOff(cardRow), cod]), titles: [] },
  { row: 'only readers', answer: readersOnly, titles: [] },
  { row: 'a Card reader beside cod', answer: rows([switchedOff(cashRow), cardReader, cod]), titles: [] },
  { row: 'a Card reader beside Cash', answer: rows([cashRow, cardReader]), titles: ['Cash'] },
  { row: 'everything off', answer: allOff, titles: [] },
  { row: 'a 404', answer: notFound, titles: ['Cash', 'Card'] },
  { row: 'offline', answer: offline, titles: ['Cash'] },
  { row: 'a 500', answer: serverError, titles: ['Cash'] },
  { row: 'unreadable rows', answer: rows(unreadable), titles: ['Cash'] },
])('P1: $row gives the single pane $titles, and Cash alone while it loads', async ({ answer, titles }) => {
  const { loading, tiles } = await singleTiles(answer);
  expect(loading).toEqual(cashOnly);
  expect(tiles.map(method => method.title)).toEqual(titles);
});

test.each([
  { row: 'a 404', answer: notFound }, { row: 'offline', answer: offline },
  { row: 'a 500', answer: serverError }, { row: 'unreadable rows', answer: rows(unreadable) },
])('P2: $row with a stored list without Card gives the single pane Cash, while it loads too', async ({ answer }) => {
  seed();
  const { loading, tiles } = await singleTiles(answer);
  expect(loading).toEqual(cashOnly);
  expect(tiles).toEqual(cashOnly);
});

const [appCash, appCard] = APP_PAYMENT_METHODS;
const readerCard = { ...appCard, capture: { ...appCard.capture, mode: 'reader' } };
const appCod = { ...appCard, id: 'cod', title: 'Cash on delivery' };
const keepList = (url: string, ...methods: object[]) => localStorage.setItem(key, JSON.stringify({ [url]: methods }));

test.each([
  { row: 'only Card', url: baseUrl, kept: [appCard], titles: ['Card'] },
  { row: 'both', url: baseUrl, kept: [appCash, appCard], titles: ['Cash', 'Card'] },
  { row: 'a Card reader beside cod', url: baseUrl, kept: [readerCard, appCod], titles: [] },
  { row: "another store's Card", url: 'https://other.example', kept: [appCard], titles: ['Cash'] },
])('P6: a kept list with $row gives the single pane $titles while the read runs and after it fails', async ({ url, kept, titles }) => {
  keepList(url, ...kept);
  const { loading, tiles } = await singleTiles(offline);
  expect(loading.map(method => method.title)).toEqual(titles);
  expect(tiles.map(method => method.title)).toEqual(titles);
});

test.each([
  { row: 'both on', answer: both, titles: ['Cash', 'Card'] },
  { row: 'only pos_cash', answer: cashSwitchedOn, titles: ['Cash'] },
  { row: 'everything off', answer: allOff, titles: [] },
])('P7: $row takes the place of a kept list with only Card', async ({ answer, titles }) => {
  keepList(baseUrl, appCard);
  const { loading, tiles } = await singleTiles(answer);
  expect(loading).toEqual([appCard]);
  expect(tiles.map(method => method.title)).toEqual(titles);
});

test('P8: with no connector to read from the single pane has both at once, and asks for no address', () => {
  const connector = {};
  const context = vi.fn();
  const { result } = renderHook(() => useSinglePaymentMethods(useTillPaymentMethods(connector, context), false));
  expect(result.current).toEqual(APP_PAYMENT_METHODS);
  expect(context).not.toHaveBeenCalled();
});

test('P9: a store address that cannot be read leaves the single pane Cash', async () => {
  const { loading, tiles } = await singleTiles(both, () => { throw new Error('No session'); });
  expect([loading, tiles]).toEqual([cashOnly, cashOnly]);
});

type List = Parameters<typeof useSinglePaymentMethods>[0];
type SplitList = Parameters<typeof recordedMethods>[0];
const splitList = (...methods: PaymentMethodDescriptor[]): SplitList => ({ methods, ready: true, problem: undefined });
const noList: SplitList = { methods: [], ready: false, problem: undefined };
test.each([
  { row: 'Cash and cod', list: splitList(appCash, appCod), left: splitList(appCash) },
  { row: 'a reader beside Cash and cod', list: splitList(appCash, readerCard, appCod), left: splitList(appCash, readerCard) },
  { row: 'only cod', list: splitList(appCod), left: { ...noList, problem: 'none' } },
  { row: 'a reader and cod', list: splitList(readerCard, appCod), left: { ...noList, problem: 'none' } },
  { row: 'a list not read', list: { ...noList, problem: 'unread' } as SplitList, left: { ...noList, problem: 'unread' } },
  { row: 'loading', list: noList, left: noList },
])('the split pane with $row: unchanged when the store gets the method ids, else without cod', ({ list, left }) => {
  expect(recordedMethods(list, true)).toBe(list);
  expect(recordedMethods(list, false)).toEqual(left);
});

const coupon = { code: 'save10', couponId: '1', discountMinor: 100, discountTaxMinor: 0 };
test.each([
  { row: 'order.create 9', orderCreate: 9, coupons: undefined, sent: false },
  { row: 'order.create 10', orderCreate: 10, coupons: undefined, sent: true },
  { row: 'a code-only coupon', orderCreate: 14, coupons: [coupon], sent: false },
  { row: 'a coupon with its lines', orderCreate: 14, coupons: [{ ...coupon, lines: [] }], sent: true },
  { row: 'a coupon with its lines beside a code-only one', orderCreate: 14, coupons: [{ ...coupon, lines: [] }, coupon], sent: false },
  { row: 'a carried coupon', orderCreate: 14, coupons: [{ ...coupon, carried: true as const, lines: [{ lineId: 'line-1', discountMinor: 100, discountTaxMinor: 0, amountMinor: 100 }] }], sent: true },
])('the store gets the method ids with $row: $sent, and the split pane offers cod only then', ({ orderCreate, coupons, sent }) => {
  expect(sendsMethodIds(orderCreate, { coupons })).toBe(sent);
  expect(recordedMethods(splitList(appCash, appCod), sendsMethodIds(orderCreate, { coupons })).methods).toEqual(sent ? [appCash, appCod] : [appCash]);
});

const answered = (...methods: PaymentMethodDescriptor[]): List => ({ methods, ready: true, problem: undefined, stored: null });
const loadingList: List = { methods: [], ready: false, problem: undefined, stored: null };
const nothing: List = { ...loadingList, problem: 'none' };
const mountSingle = (list: List, entered: boolean) =>
  renderHook(props => useSinglePaymentMethods(props.list, props.entered), { initialProps: { list, entered } });

test('P3: the single pane has Cash first and leaves out a method the store cannot use now', () => {
  const { result, rerender } = mountSingle(answered(appCard, appCash), false);
  expect(result.current).toEqual([appCash, appCard]);
  rerender({ list: answered(appCash, { ...appCard, unavailable: { message: 'Not set up' } }), entered: false });
  expect(result.current).toEqual([appCash]);
});

test.each([
  { row: 'both answered', first: answered(appCash, appCard), tiles: [appCash, appCard], next: answered(appCash) },
  { row: 'still loading', first: loadingList, tiles: [appCash], next: answered(appCard) },
])('P4: a payment on the sale ($row) keeps the tiles it was taken with until it is gone', ({ first, tiles, next }) => {
  const { result, rerender } = mountSingle(first, true);
  for (const list of [next, nothing]) {
    rerender({ list, entered: true });
    expect(result.current).toEqual(tiles);
  }
  rerender({ list: next, entered: false });
  expect(result.current).toEqual(next.methods);
  rerender({ list: answered(appCard), entered: true });
  expect(result.current).toEqual([appCard]);
});

test('P5: with a payment on the sale, no tiles take the first ones that come, and keep those', () => {
  const { result, rerender } = mountSingle(nothing, true);
  expect(result.current).toEqual([]);
  rerender({ list: answered(appCash), entered: true });
  expect(result.current).toEqual([appCash]);
  rerender({ list: answered(appCash, appCard), entered: true });
  expect(result.current).toEqual([appCash]);
});

test('P10: with no payment on the sale the tiles follow every answer', () => {
  const { result, rerender } = mountSingle(loadingList, false);
  expect(result.current).toEqual([appCash]);
  for (const methods of [[appCash, appCard], [appCash], [appCard], [appCash, appCard]]) {
    rerender({ list: answered(...methods), entered: false });
    expect(result.current).toEqual(methods);
  }
  rerender({ list: nothing, entered: false });
  expect(result.current).toEqual([]);
});

// An answer with no rows is Cash alone, and nothing older comes back (front desk, 27 Dec 2026).
/** The tiles of the split pane and of the single pane over the same read. */
const paneTiles = (list: List) =>
  [list.methods, renderHook(() => useSinglePaymentMethods(list, false)).result.current].map(tiles => tiles.map(method => method.id));

/** No rows, then Try again into a failure: Cash alone in both panes before and after it, and asked again after 60 seconds. */
async function cashStays(failure: () => Response) {
  const { result, reads } = mountHttp(rows([]), failure);
  await advance();
  for (const read of [1, 2]) {
    expect(reads()).toBe(read);
    expect(result.current).toMatchObject(cashAlone);
    expect(paneTiles(result.current)).toEqual([CASH, CASH]);
    if (read === 1) act(() => { result.current.retry(); });
    await advance();
  }
  await advance(59_999);
  expect(reads()).toBe(2);
  await advance(1);
  expect(reads()).toBe(3);
}

test('E1: after no rows a failed Try again does not bring the kept Card back', async () => {
  keepList(baseUrl, appCash, appCard);
  await cashStays(serverError);
  expect(stored()).toEqual({ [baseUrl]: cashOnly });
});

test.each([
  { row: 'offline', kept: [appCash, appCard], failure: offline }, { row: 'a 404', kept: [appCash, appCard], failure: notFound },
  { row: 'a 500 over a kept Card', kept: [appCard], failure: serverError }, { row: 'a 500 with no kept list', kept: null, failure: serverError },
])('E2: no rows, then $row, is Cash alone', async ({ kept, failure }) => {
  if (kept) keepList(baseUrl, ...kept);
  await cashStays(failure);
  expect(stored()).toEqual({ [baseUrl]: cashOnly });
});

test('E3: no rows is still Cash alone after a reload, while the read runs and after it fails', async () => {
  keepList(baseUrl, appCash, appCard);
  const first = mountHttp(rows([]));
  await advance();
  expect(paneTiles(first.result.current)).toEqual([CASH, CASH]);
  first.unmount();
  forgetPaymentMethods();
  const { result, reads } = mountHttp(serverError);
  expect(result.current).toMatchObject({ ready: false, problem: undefined });
  expect(paneTiles(result.current)).toEqual([[], CASH]);
  await advance();
  expect(paneTiles(result.current)).toEqual([CASH, CASH]);
  await advance(60_000);
  expect(reads()).toBe(2);
});

test.each([
  { row: 'Cash and Card', then: both, after: BOTH }, { row: 'only Card', then: rows([cardRow]), after: ['pos_card'] },
])('E4: no rows, then $row, gives what the store sent', async ({ then, after }) => {
  keepList(baseUrl, appCash, appCard);
  const { result, reads } = mountHttp(rows([]), then);
  await advance();
  expect(paneTiles(result.current)).toEqual([CASH, CASH]);
  await advance(60_000);
  expect(paneTiles(result.current)).toEqual([after, after]);
  expect(stored()[baseUrl].map((method: { id: string }) => method.id)).toEqual(after);
  await advance(120_000);
  expect(reads()).toBe(2);
});

test('E5: no rows outranks a kept list that storage does not let go', async () => {
  keepList(baseUrl, appCash, appCard);
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Full'); });
  await cashStays(serverError);
  expect(stored()[baseUrl]).toHaveLength(2);
});

test.each([
  { row: 'no rows', newer: rows([]) }, { row: 'Card switched off', newer: cashSwitchedOn },
])('E6: Orders read $row while the till was open, and a failed read of the till does not bring its own older Card back', async ({ newer }) => {
  const till = mountHttp(both);
  await advance();
  expect(paneTiles(till.result.current)).toEqual([BOTH, BOTH]);
  const orders = mountHttp(newer, serverError);
  await advance();
  expect(paneTiles(orders.result.current)).toEqual([CASH, CASH]);
  orders.unmount();
  act(() => { till.result.current.retry(); });
  await advance();
  expect(paneTiles(till.result.current)).toEqual([CASH, CASH]);
});

// #766: the till and Orders are open together and show one record, the store's newest answer.
type Reply = () => Response | Promise<Response>;
/** One fetch for every reader on the page. Reads of the list are answered in the order they are asked; the last reply repeats. */
function stubPage(replies: Reply[], stores: Reply = () => Response.json([{ currency: 'EUR' }])) {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let reads = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
    String(input).endsWith('/stores') ? stores() : replies[Math.min(reads++, replies.length - 1)]());
  return () => reads;
}
/** A till or an Orders screen of its own, with its tiles in both panes. */
function mountReader(url = baseUrl) {
  const from = () => ({ ...context(), baseUrl: url });
  let props = { connector: createWooCommerceConnector(), hold: false, idsSent: true };
  const hook = renderHook(({ connector, hold, idsSent }) => useTillPaymentMethods(connector, from, hold, undefined, idsSent), { initialProps: props });
  return {
    unmount: hook.unmount,
    list: () => ({ ready: hook.result.current.ready, ids: hook.result.current.methods.map(method => method.id) }),
    tiles: () => paneTiles(hook.result.current),
    show: (next: Partial<typeof props>) => { props = { ...props, ...next }; hook.rerender(props); },
    retry: () => { act(() => { hook.result.current.retry(); }); return advance(); },
  };
}
/** A reply the test lets go itself. */
function heldBack(reply: () => Response) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return { reply: () => gate.then(reply), release };
}
const refuseWrite = () => vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('Full'); });
const storedIds = () => stored()[baseUrl].map((method: { id: string }) => method.id);

test.each([
  { row: "no rows, the till's write refused", refused: 'till', newer: rows([]), ids: CASH },
  { row: "no rows, Orders' write refused", refused: 'orders', newer: rows([]), ids: CASH },
  { row: 'Card switched off', refused: 'till', newer: cashSwitchedOn, ids: CASH },
  { row: 'every row switched off', refused: 'till', newer: allOff, ids: [] },
])('R1: $row, read by Orders, stays after a failed read of the till', async ({ refused, newer, ids }) => {
  keepList(baseUrl, appCash, appCard);
  stubPage([both, newer, serverError]);
  if (refused === 'till') refuseWrite();
  const till = mountReader();
  await advance();
  expect(till.tiles()).toEqual([BOTH, BOTH]);
  if (refused === 'orders') refuseWrite();
  mountReader();
  await advance();
  const atOnce = till.tiles();
  await till.retry();
  expect({ atOnce, afterFailure: till.tiles() }).toEqual({ atOnce: [ids, ids], afterFailure: [ids, ids] });
});

test('R2: no rows that storage refused is still Cash alone after a new sign-in, while the read runs and after it fails', async () => {
  keepList(baseUrl, appCash, appCard);
  stubPage([rows([]), serverError]);
  refuseWrite();
  const till = mountReader();
  await advance();
  till.show({ connector: createWooCommerceConnector() });
  expect(till.tiles()).toEqual([[], CASH]);
  await advance();
  expect(till.tiles()).toEqual([CASH, CASH]);
});

test('R3: with nothing kept and every write refused, no rows and then a 404 is Cash alone, asked again', async () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Full'); });
  await cashStays(notFound);
  expect(localStorage.getItem(key)).toBeNull();
});

test.each([
  { row: 'after', order: ['till', 'orders'], steps: [CASH, CASH] },
  { row: 'before', order: ['orders', 'till'], steps: [BOTH, CASH] },
])("R4: the read Orders began first answers $row the till's newer one", async ({ order, steps }) => {
  keepList(baseUrl, appCash, appCard);
  const older = heldBack(() => Response.json([{ currency: 'EUR' }]));
  const newer = heldBack(rows([]));
  const reads = stubPage([both, newer.reply, serverError], older.reply);
  const orders = mountReader();
  await advance();
  const till = mountReader();
  await advance();
  expect([till.tiles(), orders.tiles(), storedIds()]).toEqual([[[], BOTH], [[], BOTH], BOTH]);
  for (const [index, reader] of order.entries()) {
    (reader === 'till' ? newer : older).release();
    await advance();
    const ids = steps[index];
    expect([till.tiles(), orders.tiles(), storedIds()]).toEqual([[ids, ids], [ids, ids], ids]);
  }
  await till.retry();
  expect(reads()).toBe(3);
  expect([till.tiles(), storedIds()]).toEqual([[CASH, CASH], CASH]);
});

test('R5: a refused write is lost over a page load: the older stored list is back until the first answer', async () => {
  keepList(baseUrl, appCash, appCard);
  stubPage([rows([])]);
  refuseWrite();
  const before = mountReader();
  await advance();
  expect(before.tiles()).toEqual([CASH, CASH]);
  before.unmount();
  forgetPaymentMethods();
  const { tiles } = mountReader();
  expect(tiles()).toEqual([[], BOTH]);
  await advance();
  expect(tiles()).toEqual([CASH, CASH]);
});

test.each([
  { row: 'no rows', first: both, then: rows([]), before: BOTH, after: CASH, asked: 1 },
  { row: 'Cash and Card', first: rows([]), then: both, before: CASH, after: BOTH, asked: 0 },
])('R6: $row, read by Orders, is on the till at once', async ({ first, then, before, after, asked }) => {
  const reads = stubPage([first, then]);
  const till = mountReader();
  await advance();
  expect(till.tiles()).toEqual([before, before]);
  const orders = mountReader();
  await advance();
  expect(reads()).toBe(2);
  expect(till.tiles()).toEqual([after, after]);
  orders.unmount();
  await advance(59_999);
  expect(reads()).toBe(2);
  await advance(1);
  expect(reads()).toBe(2 + asked);
  await advance(59_999);
  expect(reads()).toBe(2 + asked);
});

test('R7: an open split payment keeps its tiles until it closes', async () => {
  stubPage([both, rows([])]);
  const till = mountReader();
  await advance();
  till.show({ hold: true });
  mountReader();
  await advance();
  expect(till.tiles()).toEqual([BOTH, BOTH]);
  till.show({ hold: false });
  expect(till.tiles()).toEqual([CASH, CASH]);
});

const COD = { ready: true, ids: ['cod'] };
const COD_CARD = { ready: true, ids: ['cod', 'pos_card'] };
/** An open payment on a till whose store has only cod on. `readAgain`: another reader gets the store's next answer. */
async function openOnCod(idsSent: boolean) {
  stubPage([rows([cod]), rows([cod, cardRow]), rows([cod, cardRow, cashRow])]);
  const till = mountReader();
  till.show({ hold: true, idsSent });
  await advance();
  expect(till.list()).toEqual(COD);
  return { ...till, readAgain: () => { mountReader(); return advance(); } };
}

test('held list: when the store can no longer record it, the newest list takes its place and is held', async () => {
  const till = await openOnCod(true);
  await till.readAgain();
  expect(till.list()).toEqual(COD);
  till.show({ idsSent: false });
  expect(till.list()).toEqual(COD_CARD);
  await till.readAgain();
  expect(storedIds()).toEqual(['pos_cash', 'cod', 'pos_card']);
  expect(till.list()).toEqual(COD_CARD);
});

test('held list: a list with only cod makes way for the next answer when the store gets no method ids', async () => {
  const till = await openOnCod(false);
  await till.readAgain();
  expect(till.list()).toEqual(COD_CARD);
});

test('held list: a list the store can record stays while the payment is open', async () => {
  const till = await openOnCod(true);
  await till.readAgain();
  expect(storedIds()).toEqual(['cod', 'pos_card']);
  expect(till.list()).toEqual(COD);
  await till.readAgain();
  expect(till.list()).toEqual(COD);
});

test('R8: the answer of one store never shows for another', async () => {
  const other = 'https://other.example';
  const reads = stubPage([both, rows([])]);
  const till = mountReader();
  await advance();
  const elsewhere = mountReader(other);
  await advance();
  expect(reads()).toBe(2);
  expect([till.tiles(), elsewhere.tiles()]).toEqual([[BOTH, BOTH], [CASH, CASH]]);
  expect(storedIds()).toEqual(BOTH);
  expect(stored()[other]).toEqual(cashOnly);
});

test('R9: a read that fails after another reader found no rows is asked again once', async () => {
  const failure = heldBack(serverError);
  const reads = stubPage([failure.reply, rows([])]);
  const till = mountReader();
  await advance();
  const orders = mountReader();
  await advance();
  expect(till.tiles()).toEqual([CASH, CASH]);
  orders.unmount();
  await advance(10_000);
  failure.release();
  await advance(59_999);
  expect(reads()).toBe(2);
  await advance(1);
  expect(reads()).toBe(3);
  expect(till.tiles()).toEqual([CASH, CASH]);
});

test.each([{ id: 'pos_card' }, { id: 'stripe_terminal' }])('a reader with the id $id stays a reader in the split pane\'s list, and is no tile of the single pane', ({ id }) => {
  const reader = { ...readerCard, id };
  // The split pane keeps it as the reader it is, also when the store gets no method ids.
  for (const idsSent of [true, false]) {
    expect(recordedMethods(splitList(appCash, reader), idsSent)).toEqual(splitList(appCash, reader));
  }
  expect(mountSingle(answered(appCash, reader), false).result.current).toEqual([appCash]);
  expect(mountSingle(answered(reader), false).result.current).toEqual([]);
});
