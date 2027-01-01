import { act, renderHook } from '@testing-library/react';
import { AFTER_CLOSE_PAYMENTS_CHANGED, cashVoidRefusal, EARLIER_CASH_OTHER_REGISTER, SALE_FINISHED, type Order, type Payment, type TenderVoid, type useSale } from '@tallyui/pos';
import { expect, test, vi } from 'vitest';
import type { TenderVoidCollection } from '../lib/sale/tender-voids';
import { useTenderCancel, VOID_RECORDED_KEPT } from '../lib/sale/use-tender-cancel';

function takenCash(id: string, amountMinor: number): Payment {
  return { id, method: 'cash', amountMinor, status: 'captured', takenAt: '2026-11-28T10:00:00.000Z' };
}

function setup(payments: Payment[], fields: Pick<Order, 'cashRoundings' | 'afterClose'> = {}, kind: 'receipt' | 'tender' = 'tender', parts: ReturnType<ReturnType<typeof useSale>['cashRoundingParts']> = [],
  finished: { finishedElsewhere: string | null; heldElsewhere: string[] } = { finishedElsewhere: null, heldElsewhere: [] }, keep = false) {
  let order = { id: 'sale-1', currency: 'USD', payments, ...fields };
  const markVoided = (id: string) => {
    if (!order.payments.some(p => p.id === id && p.status !== 'voided')) return false;
    if (cashVoidRefusal(order, id, parts)) return false;
    order.payments = order.payments.map(leg => leg.id === id ? { ...leg, status: 'voided' } : leg);
    return true;
  };
  const voidTender = vi.fn(markVoided);
  const removeTender = vi.fn((id: string) => {
    if (!keep) order.payments = order.payments.filter(p => p.id !== id);
  });
  const tenderAmount = (id: string) => order.payments.find(p => p.id === id)?.amountMinor ?? null;
  const cancelTender = vi.fn(), complete = vi.fn(async () => {});
  const isEarlierCash = (id: string) => order.payments.some(p => p.id === id && p.sessionId === 'earlier' && p.method === 'cash');
  const voidEarlierCash = vi.fn(async (id: string) => markVoided(id));
  // Read live, as the library does: a cancel that already runs hears a later answer too.
  const refusals = new Map<string, string>();
  const sale = { ...finished, complete, isEarlierCash, voidEarlierCash, saving: false, stage: { kind }, voidRefusal: (id: string): string | undefined => refusals.get(id), voidTender, removeTender, tenderAmount, cancelTender, cashRoundingParts: () => parts };
  const bulkInsert = vi.fn(async (rows: TenderVoid[]) => ({ success: rows, error: [] as { status: number; documentId: string }[] }));
  const fake = { bulkInsert } as unknown as TenderVoidCollection;
  const context = { collection: () => fake, sessionId: 's-1', cashierRef: '2' };
  const { result, rerender } = renderHook(() => useTenderCancel({ ...sale, order } as unknown as ReturnType<typeof useSale>, context));
  const changeSale = (id: string) => {
    order = { ...order, id, payments };
    rerender();
    return order;
  };
  const showReceipt = () => { sale.stage = { kind: 'receipt' }; rerender(); };
  return { result, order, changeSale, showReceipt, startSaving: () => { sale.saving = true; rerender(); },
    refuse: (id: string, answer: string) => { refusals.set(id, answer); rerender(); },
    hold: (ids: string[]) => { sale.heldElsewhere = ids; rerender(); }, voidTender, voidEarlierCash, removeTender, cancelTender, complete, bulkInsert };
}

test('#649 Cancel payments voids rounded cash legs latest first and journals each once', async () => {
  const { result, voidTender, bulkInsert, cancelTender } = setup([takenCash('a', 1000), takenCash('b', 500)], {
    cashRoundings: [{ paymentId: 'a', minor: 2 }, { paymentId: 'b', minor: -1 }],
  });
  await act(async () => { result.current.requestCancel(); });
  await act(async () => { await result.current.confirmCancel(); });
  expect(voidTender.mock.calls).toEqual([['b'], ['a']]);
  expect(voidTender.mock.results.map(call => call.value)).toEqual([true, true]);
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  const [rows] = bulkInsert.mock.calls[0];
  expect(rows.map(row => row.paymentId).sort()).toEqual(['a', 'b']);
  expect(rows.map(row => row.reason)).toEqual(['cancelled', 'cancelled']);
  expect(cancelTender).toHaveBeenCalledTimes(1);
  expect(result.current.voidError).toBeUndefined();
});

const lockedReason = 'The store already holds this payment.';
test.each([
  { payment: { ...takenCash('a', 1000), locked: true as const }, reason: lockedReason },
  { payment: takenCash('a', 1000), reason: AFTER_CLOSE_PAYMENTS_CHANGED, afterClose: {
    sessionId: 'closed', createdAt: '2026-11-28T11:00:00.000Z', payments: [{ id: 'a', method: 'cash', amountMinor: 1000 }],
    taxMinor: 0, fees: [], shipping: [],
  } },
  { payment: takenCash('a', 1000), kind: 'receipt' as const, reason: SALE_FINISHED },
  { payment: { id: 'a', method: 'cash', amountMinor: 1000, locked: true as const }, reason: lockedReason },
])('removeLeg refuses before journalling', async ({ payment, reason, afterClose, kind }) => {
  const { result, bulkInsert, voidTender, removeTender } = setup([payment], { afterClose }, kind);
  await act(async () => { await result.current.removeLeg(payment.id); });
  expect(bulkInsert).not.toHaveBeenCalled();
  expect(voidTender).not.toHaveBeenCalled();
  expect(removeTender).not.toHaveBeenCalled();
  expect(result.current.voidError).toBe(`The payment was kept: ${reason}`);
});

test('confirmCancel refuses before journalling when any live leg is refused', async () => {
  const { result, bulkInsert, voidTender, cancelTender } = setup([takenCash('a', 1000), { ...takenCash('b', 500), locked: true }]);
  await act(async () => { result.current.requestCancel(); });
  await act(async () => { await result.current.confirmCancel(); });
  expect(bulkInsert).not.toHaveBeenCalled();
  expect(voidTender).not.toHaveBeenCalled();
  expect(cancelTender).not.toHaveBeenCalled();
  expect(result.current.voidError).toBe(`The payment was kept: ${lockedReason}`);
  expect(result.current.cancelling).toBe(true);
});

test('removeLeg reports a void the sale refused after the journal write', async () => {
  const { result, voidTender, bulkInsert } = setup([takenCash('a', 1000)]);
  voidTender.mockReturnValueOnce(false);
  await act(async () => { await result.current.removeLeg('a'); });
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  expect(bulkInsert.mock.calls[0][0]).toMatchObject([{ paymentId: 'a' }]);
  expect(voidTender.mock.calls).toEqual([['a']]);
  expect(result.current.voidError).toBe(VOID_RECORDED_KEPT);
});

test('confirmCancel reports a void the sale refused after the journal write', async () => {
  const { result, voidTender, bulkInsert, cancelTender } = setup([takenCash('a', 1000), takenCash('b', 500)]);
  voidTender.mockImplementation(id => id === 'b');
  await act(async () => { result.current.requestCancel(); });
  await act(async () => { await result.current.confirmCancel(); });
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  expect(bulkInsert.mock.calls[0][0].map(row => row.paymentId).sort()).toEqual(['a', 'b']);
  expect(voidTender.mock.calls).toEqual([['b'], ['a']]);
  expect(cancelTender).not.toHaveBeenCalled();
  expect(result.current.voidError).toBe(VOID_RECORDED_KEPT);
});

test('removeLeg journals and voids a leg nothing refuses', async () => {
  const { result, voidTender, bulkInsert } = setup([takenCash('a', 1000)]);
  await act(async () => { await result.current.removeLeg('a'); });
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  expect(bulkInsert.mock.calls[0][0]).toMatchObject([{ paymentId: 'a', reason: 'removed' }]);
  expect(voidTender.mock.calls).toEqual([['a']]);
  expect(result.current.voidError).toBeUndefined();
});

test('removeLeg sends an earlier rounded cash leg to the sale\'s refusal while a later cash leg carries an entry, without journalling', async () => {
  const { result, voidTender, bulkInsert } = setup([takenCash('a', 1000), takenCash('b', 500)], {
    cashRoundings: [{ paymentId: 'a', minor: 2 }, { paymentId: 'b', minor: -1 }],
  });
  await act(async () => { await result.current.removeLeg('a'); });
  expect(voidTender.mock.calls).toEqual([['a']]);
  expect(bulkInsert).not.toHaveBeenCalled();
});

test('removeLeg passes the sale\'s rounding parts, so a masked pick on a later cash leg refuses the earlier void without journalling', async () => {
  const { result, voidTender, bulkInsert } = setup([takenCash('a', 1000), takenCash('b', 500)], {
    cashRoundings: [{ paymentId: 'a', minor: -6 }],
  }, 'tender', [{ paymentId: 'b', kind: 'pick', minor: 3 }]);
  await act(async () => { await result.current.removeLeg('a'); });
  expect(voidTender.mock.calls).toEqual([['a']]);
  expect(bulkInsert).not.toHaveBeenCalled();
});

test('double tapping Cancel payments journals once and shows no error', async () => {
  const { result, voidTender, cancelTender, bulkInsert } = setup([takenCash('a', 1000), takenCash('b', 500)]);
  const voidOnce = voidTender.getMockImplementation()!;
  const voided = new Set<string>();
  voidTender.mockImplementation(id => voided.has(id) ? false : (voided.add(id), voidOnce(id)));
  await act(async () => { result.current.requestCancel(); });
  await act(async () => {
    const first = result.current.confirmCancel();
    const second = result.current.confirmCancel();
    await Promise.all([first, second]);
  });
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  expect(voidTender.mock.calls).toEqual([['b'], ['a']]);
  expect(cancelTender).toHaveBeenCalledTimes(1);
  expect(result.current.voidError).toBeUndefined();
});

test('Cancel payments can run again after a failed journal write', async () => {
  const { result, cancelTender, bulkInsert } = setup([takenCash('a', 1000)]);
  bulkInsert.mockRejectedValueOnce(new Error('disk full'));
  await act(async () => { result.current.requestCancel(); });
  await act(async () => { await result.current.confirmCancel(); });
  expect(result.current.voidError).toContain('disk full');
  expect(cancelTender).not.toHaveBeenCalled();
  await act(async () => { await result.current.confirmCancel(); });
  expect(bulkInsert).toHaveBeenCalledTimes(2);
  expect(cancelTender).toHaveBeenCalledTimes(1);
  expect(result.current.voidError).toBeUndefined();
});

const earlier = { ...takenCash('a', 400), sessionId: 'earlier' };
const today = [takenCash('b', 200), { ...takenCash('c', 100), method: 'external' }];
test.each([
  { row: '2', legs: [earlier], calls: ['return a', 'journal a', 'close'] },
  { row: '13', legs: [earlier, ...today], calls: ['journal c', 'void c', 'journal b', 'void b', 'return a', 'journal a', 'close'] },
  { row: '14', legs: [earlier, ...today], calls: ['journal c', 'void c', 'journal b', 'void b', 'return a'] },
  { row: 'no earlier cash', legs: today, calls: ['journal b,c', 'void c', 'void b', 'close'] },
])('confirm order $row', async ({ row, legs, calls }) => {
  const { result, voidTender, voidEarlierCash, bulkInsert, cancelTender } = setup(legs);
  const events: string[] = [];
  bulkInsert.mockImplementation(async rows => {
    events.push('journal ' + rows.map(r => r.paymentId).join());
    expect(rows.every(r => r.reason === 'cancelled')).toBe(true);
    return { success: rows, error: [] };
  });
  voidTender.mockImplementation(id => { events.push('void ' + id); return true; });
  voidEarlierCash.mockImplementation(async id => { await Promise.resolve(); events.push('return ' + id); return row !== '14'; });
  cancelTender.mockImplementation(() => { events.push('close'); });
  act(() => result.current.requestCancel());
  await act(async () => { await result.current.confirmCancel(); });
  expect(events).toEqual(calls);
  expect(result.current.cancelling).toBe(row === '14');
});

test('a refused return clears the old error and stops before the next payment', async () => {
  const { result, voidTender, voidEarlierCash, bulkInsert } = setup([today[0], earlier]);
  bulkInsert.mockRejectedValueOnce(new Error('disk full'));
  await act(async () => { await result.current.removeLeg('b'); });
  expect(result.current.voidError).toContain('disk full');
  voidEarlierCash.mockResolvedValueOnce(false);
  act(() => result.current.requestCancel());
  await act(async () => { await result.current.confirmCancel(); });
  expect(result.current.voidError).toBeUndefined();
  expect(result.current.cancelling).toBe(true);
  expect(voidTender).not.toHaveBeenCalled();
  expect(bulkInsert).toHaveBeenCalledTimes(1);
});

test('#817 row 9: while the sale saves, removeLeg, requestCancel and confirmCancel touch neither the sale nor the voids', async () => {
  const { result, startSaving, voidTender, voidEarlierCash, removeTender, cancelTender, bulkInsert } = setup([takenCash('a', 400)]);
  act(() => result.current.requestCancel());
  expect(result.current.cancelling).toBe(true);
  startSaving();
  await act(async () => { await result.current.removeLeg('a'); });
  await act(async () => { await result.current.confirmCancel(); });
  expect(result.current.cancelling).toBe(false);
  act(() => result.current.requestCancel());
  for (const call of [voidTender, voidEarlierCash, removeTender, cancelTender, bulkInsert]) expect(call).not.toHaveBeenCalled();
  expect(result.current.cancelling).toBe(false);
});

test('#817 row 9: a sale already saving at the first press opens no question and gives no payment back', async () => {
  const { result, startSaving, voidTender, voidEarlierCash, removeTender, cancelTender, bulkInsert } = setup([takenCash('a', 400)]);
  startSaving();
  act(() => result.current.requestCancel());
  expect(result.current.cancelling).toBe(false);
  await act(async () => { await result.current.removeLeg('a'); });
  for (const call of [voidTender, voidEarlierCash, removeTender, cancelTender, bulkInsert]) expect(call).not.toHaveBeenCalled();
});

// 817c: H is in the finished order too, R is not, U has no time. The row numbers are the money table of its spec.
const H = takenCash('h', 400), R = takenCash('r', 300);
const untimed = (amountMinor: number): Payment => ({ id: 'u', method: 'cash', amountMinor, status: 'captured' });
const setupFinished = (payments: Payment[], heldElsewhere: string[], finishedElsewhere: string | null = 'Order 115 finished this sale.') =>
  setup(payments, {}, 'tender', [], { finishedElsewhere, heldElsewhere });
const journalled = (bulkInsert: ReturnType<typeof setup>['bulkInsert']) => bulkInsert.mock.calls.map(([rows]) => rows.map(row => [row.paymentId, row.amountMinor]));

test.each<{
  row: number; payments: Payment[]; cancelFirst?: boolean; refused?: boolean;
  voids: string[]; removes?: string[]; payouts?: string[];
}>([
  { row: 1, payments: [H], voids: ['h'] },
  { row: 2, payments: [untimed(400)], voids: [], removes: ['u'] },
  { row: 3, payments: [earlier], voids: [], payouts: ['a'] },
  { row: 4, payments: [H], cancelFirst: true, voids: ['h'] },
  { row: 5, payments: [H, R], voids: ['h', 'r'] },
  { row: 6, payments: [H], refused: true, voids: ['h', 'h'] },
])('831a row $row: Remove and Cancel payments overlap during the journal write', async ({
  payments, cancelFirst, refused, voids, removes = [], payouts = [],
}) => {
  const { result, order, voidTender, removeTender, voidEarlierCash, cancelTender, bulkInsert } = setup(payments);
  // The handlers keep their original order while the live sale rejects a second void.
  const voided = new Set<string>();
  const voidOnce = (id: string) => {
    if (refused || voided.has(id)) return false;
    voided.add(id);
    return true;
  };
  voidTender.mockImplementation(voidOnce);
  voidEarlierCash.mockImplementation(async id => voidOnce(id));

  const writing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const stored: TenderVoid[] = [];
  bulkInsert.mockImplementation(async rows => {
    writing.resolve();
    await release.promise;
    const success: TenderVoid[] = [], error: { status: number; documentId: string }[] = [];
    for (const row of rows) {
      if (stored.some(p => p.paymentId === row.paymentId)) error.push({ status: 409, documentId: row.paymentId });
      else { stored.push(row); success.push(row); }
    }
    return { success, error };
  });

  act(() => result.current.requestCancel());
  expect(result.current.cancelling).toBe(true);
  await act(async () => {
    const remove = () => result.current.removeLeg(payments[0].id);
    const first = cancelFirst ? result.current.confirmCancel() : remove();
    await writing.promise;
    const second = cancelFirst ? remove() : result.current.confirmCancel();
    release.resolve();
    await Promise.all([first, second]);
  });
  expect(stored.map(p => [p.paymentId, p.amountMinor])).toEqual(payments.map(p => [p.id, p.amountMinor]));
  expect(voidTender.mock.calls.flat()).toEqual(voids);
  expect(removeTender.mock.calls.flat()).toEqual(removes);
  expect(voidEarlierCash.mock.calls.flat()).toEqual(payouts);
  expect(order.payments.filter(p => !voided.has(p.id))).toEqual(refused ? payments : []);
  expect(result.current.voidError).toBe(refused ? VOID_RECORDED_KEPT : undefined);
  expect(result.current.cancelling).toBe(false);
  expect(cancelTender).toHaveBeenCalledTimes(refused ? 0 : 1);
});

const timed = takenCash('r', 400);

test.each([
  { row: 1, payment: timed, method: 'voidTender' },
  { row: 2, payment: timed, method: 'voidTender' },
  { row: 3, payment: untimed(400), method: 'removeTender' },
  { row: 4, payment: earlier, method: 'voidEarlierCash' },
] as const)('831c row $row', async ({ row, payment, method }) => {
  const till = setup([payment]);
  const { result, changeSale, voidTender, removeTender, voidEarlierCash, cancelTender } = till;
  await act(async () => { await result.current.removeLeg(payment.id); });
  expect(till[method].mock.calls).toEqual([[payment.id]]);
  for (const call of [voidTender, removeTender, voidEarlierCash]) call.mockClear();

  const open = changeSale('sale-2');
  if (row === 2) {
    act(() => result.current.requestCancel());
    await act(async () => { await result.current.confirmCancel(); });
  } else {
    await act(async () => { await result.current.removeLeg(payment.id); });
  }
  expect(voidTender.mock.calls).toEqual(method === 'voidTender' ? [[payment.id]] : []);
  expect(removeTender.mock.calls).toEqual(method === 'removeTender' ? [[payment.id]] : []);
  expect(voidEarlierCash.mock.calls).toEqual(method === 'voidEarlierCash' ? [[payment.id]] : []);
  expect(open.payments.filter(p => p.status !== 'voided')).toEqual([]);
  expect(cancelTender).toHaveBeenCalledTimes(row === 2 ? 1 : 0);
  expect(result.current.cancelling).toBe(false);
  expect(result.current.voidError).toBeUndefined();
});

test.each([5, 8, 9])('831c row %i', async row => {
  const { result, changeSale, bulkInsert, voidTender, removeTender, voidEarlierCash, cancelTender, complete } = setup([timed]);
  const write = Promise.withResolvers<Awaited<ReturnType<typeof bulkInsert>>>();
  bulkInsert.mockReturnValueOnce(write.promise);
  if (row === 8) act(() => result.current.requestCancel());
  const pending = row === 8 ? result.current.confirmCancel() : result.current.removeLeg(timed.id);
  const [rows] = bulkInsert.mock.calls[0];
  expect(rows).toMatchObject([{ saleId: 'sale-1', paymentId: timed.id }]);
  const open = changeSale('sale-2');
  await act(async () => {
    if (row === 9) write.reject(new Error('disk full'));
    else write.resolve({ success: rows, error: [] });
    await pending;
  });
  expect(open.payments).toEqual([timed]);
  for (const call of [voidTender, removeTender, voidEarlierCash, cancelTender, complete]) expect(call).not.toHaveBeenCalled();
  expect(result.current.cancelling).toBe(row === 8);
  expect(result.current.voidError).toBeUndefined();
  if (row === 5) {
    await act(async () => { await result.current.removeLeg(timed.id); });
    expect(voidTender.mock.calls).toEqual([[timed.id]]);
    expect(open.payments[0].status).toBe('voided');
    expect(result.current.voidError).toBeUndefined();
  }
});

test('831c row 6', async () => {
  const { result, changeSale, voidTender } = setup([timed]);
  await act(async () => { await result.current.removeLeg(timed.id); });
  changeSale('sale-2');
  const reopened = changeSale('sale-1');
  await act(async () => { await result.current.removeLeg(timed.id); });
  expect(voidTender.mock.calls).toEqual([[timed.id], [timed.id]]);
  expect(reopened.payments[0].status).toBe('voided');
  expect(result.current.voidError).toBeUndefined();
});

test('831c row 7', async () => {
  const { result, changeSale, voidTender } = setup([timed]);
  await act(async () => { await result.current.removeLeg(timed.id); });
  const open = changeSale('sale-2');
  voidTender.mockReturnValueOnce(false);
  await act(async () => { await result.current.removeLeg(timed.id); });
  expect(voidTender.mock.calls).toEqual([[timed.id], [timed.id]]);
  expect(open.payments).toEqual([timed]);
  expect(result.current.voidError).toBe(VOID_RECORDED_KEPT);
});

test('831c row 10', async () => {
  const { result, changeSale, voidEarlierCash, bulkInsert, voidTender, removeTender, cancelTender, complete } = setup([earlier]);
  const payout = Promise.withResolvers<boolean>();
  voidEarlierCash.mockReturnValueOnce(payout.promise);
  const pending = result.current.removeLeg(earlier.id);
  expect(voidEarlierCash.mock.calls).toEqual([[earlier.id]]);
  const open = changeSale('sale-2');
  await act(async () => {
    payout.resolve(false);
    await pending;
  });
  expect(open.payments).toEqual([earlier]);
  expect(voidEarlierCash).toHaveBeenCalledTimes(1);
  for (const call of [bulkInsert, voidTender, removeTender, cancelTender, complete]) expect(call).not.toHaveBeenCalled();
  expect(result.current.voidError).toBeUndefined();
});

test('831c row 11', async () => {
  const { result, changeSale, voidEarlierCash, bulkInsert, voidTender, removeTender, cancelTender, complete } = setup([earlier]);
  const payout = Promise.withResolvers<boolean>();
  voidEarlierCash.mockReturnValueOnce(payout.promise);
  const pending = result.current.removeLeg(earlier.id);
  expect(voidEarlierCash.mock.calls).toEqual([[earlier.id]]);
  const open = changeSale('sale-2');
  await act(async () => {
    payout.resolve(true);
    await pending;
  });
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  expect(bulkInsert.mock.calls[0][0]).toMatchObject([{ saleId: 'sale-1', paymentId: earlier.id }]);
  expect(open.payments).toEqual([earlier]);
  expect(voidEarlierCash).toHaveBeenCalledTimes(1);
  for (const call of [voidTender, removeTender, cancelTender, complete]) expect(call).not.toHaveBeenCalled();
  expect(result.current.voidError).toBeUndefined();

  await act(async () => { await result.current.removeLeg(earlier.id); });
  expect(voidEarlierCash.mock.calls).toEqual([[earlier.id], [earlier.id]]);
});

test('831c row 12', async () => {
  const { result, showReceipt, bulkInsert, voidTender } = setup([timed]);
  const write = Promise.withResolvers<Awaited<ReturnType<typeof bulkInsert>>>();
  bulkInsert.mockReturnValueOnce(write.promise);
  const pending = result.current.removeLeg(timed.id);
  const [rows] = bulkInsert.mock.calls[0];
  showReceipt();
  expect(voidTender).not.toHaveBeenCalled();
  await act(async () => {
    write.resolve({ success: rows, error: [] });
    await pending;
  });
  expect(voidTender.mock.calls).toEqual([[timed.id]]);
});

test.each([{ payments: [earlier] }, { payments: [timed, earlier] }])('831c row 13: Cancel payments on $payments.length', async ({ payments }) => {
  const { result, changeSale, voidEarlierCash, bulkInsert, voidTender, removeTender, cancelTender, complete } = setup(payments);
  const payout = Promise.withResolvers<boolean>();
  voidEarlierCash.mockReturnValueOnce(payout.promise);
  act(() => result.current.requestCancel());
  const pending = result.current.confirmCancel();
  expect(voidEarlierCash.mock.calls).toEqual([[earlier.id]]);
  const open = changeSale('sale-2');
  await act(async () => {
    payout.resolve(true);
    await pending;
  });
  expect(voidEarlierCash).toHaveBeenCalledTimes(1);
  expect(bulkInsert).toHaveBeenCalledTimes(1);
  expect(bulkInsert.mock.calls[0][0]).toMatchObject([{ saleId: 'sale-1', paymentId: earlier.id, reason: 'cancelled' }]);
  for (const call of [voidTender, removeTender, cancelTender, complete]) expect(call).not.toHaveBeenCalled();
  expect(open.payments).toEqual(payments);
  expect(result.current.cancelling).toBe(true);
  expect(result.current.voidError).toBeUndefined();
});

test.each([
  { late: 'a journal write that succeeds', payment: timed },
  { late: 'a payout that answers false', payment: earlier },
])('831c row 14: $late', async ({ payment }) => {
  const locked: Payment = { ...takenCash('k', 300), locked: true };
  const { result, changeSale, voidEarlierCash, bulkInsert, voidTender } = setup([payment, locked]);
  const write = Promise.withResolvers<Awaited<ReturnType<typeof bulkInsert>>>(), payout = Promise.withResolvers<boolean>();
  bulkInsert.mockReturnValueOnce(write.promise);
  voidEarlierCash.mockReturnValueOnce(payout.promise);
  const pending = result.current.removeLeg(payment.id);
  expect(bulkInsert).toHaveBeenCalledTimes(payment === timed ? 1 : 0);
  expect(voidEarlierCash).toHaveBeenCalledTimes(payment === earlier ? 1 : 0);
  const open = changeSale('sale-2');
  await act(async () => { await result.current.removeLeg(locked.id); });
  const sentence = `The payment was kept: ${lockedReason}`;
  expect(result.current.voidError).toBe(sentence);
  await act(async () => {
    write.resolve({ success: [], error: [] });
    payout.resolve(false);
    await pending;
  });
  expect(result.current.voidError).toBe(sentence);
  expect(voidTender).not.toHaveBeenCalled();
  expect(open.payments).toEqual([payment, locked]);
});

const server: Payment = { ...untimed(400), method: 'external', captureMode: 'server' };
test.each<{
  row: number; payments: Payment[]; remove?: string; held?: string[]; journal: [string, number][][];
  removed: string[]; voided: string[]; ends: 'cancelTender' | 'complete' | 'checkout' | 'kept';
}>([
  { row: 4, payments: [untimed(400)], held: [], journal: [[['u', 400]]], removed: ['u'], voided: ['u'], ends: 'cancelTender' },
  { row: 5, payments: [H, untimed(300)], held: ['h'], journal: [[['u', 300]]], removed: ['u'], voided: ['u'], ends: 'complete' },
  { row: 6, payments: [timed], remove: 'r', journal: [[['r', 400]]], removed: [], voided: ['r'], ends: 'checkout' },
  { row: 6, payments: [timed], journal: [[['r', 400]]], removed: [], voided: ['r'], ends: 'cancelTender' },
  { row: 7, payments: [timed, untimed(300)], journal: [[['r', 400], ['u', 300]]], removed: ['u'], voided: ['u', 'r'], ends: 'cancelTender' },
  { row: 8, payments: [untimed(400)], remove: 'u', journal: [[['u', 400]]], removed: ['u'], voided: [], ends: 'checkout' },
  { row: 8, payments: [untimed(400)], journal: [[['u', 400]]], removed: ['u'], voided: [], ends: 'cancelTender' },
  { row: 9, payments: [untimed(400)], remove: 'u', journal: [[['u', 400]]], removed: ['u'], voided: ['u'], ends: 'kept' },
  { row: 10, payments: [untimed(400)], journal: [[['u', 400]]], removed: ['u'], voided: ['u'], ends: 'kept' },
  { row: 12, payments: [untimed(400), R], remove: 'u', journal: [], removed: [], voided: ['u'], ends: 'checkout' },
  { row: 13, payments: [server], remove: 'u', journal: [[['u', 400]]], removed: ['u'], voided: [], ends: 'kept' },
  { row: 13, payments: [server], journal: [[['u', 400]]], removed: ['u'], voided: [], ends: 'kept' },
])('#829 row $row: Remove $remove or confirm ends at $ends', async ({ row, payments, remove, held, journal, removed, voided, ends }) => {
  const fields = row === 12 ? { cashRoundings: [{ paymentId: 'u', minor: 2 }, { paymentId: 'r', minor: -1 }] } : {};
  const finished = held && { finishedElsewhere: 'Order 115 finished this sale.', heldElsewhere: held };
  const { result, order, voidTender, removeTender, cancelTender, complete, bulkInsert } = setup(payments, fields, 'tender', [], finished, row !== 8);
  if (row === 9 || row === 10) voidTender.mockReturnValue(false);
  if (remove) await act(async () => { await result.current.removeLeg(remove); });
  else {
    act(() => result.current.requestCancel());
    expect(result.current.cancelling).toBe(true);
    await act(async () => { await result.current.confirmCancel(); });
  }
  expect(journalled(bulkInsert)).toEqual(journal);
  expect(removeTender.mock.calls.flat()).toEqual(removed);
  expect(voidTender.mock.calls.flat()).toEqual(voided);
  expect(cancelTender).toHaveBeenCalledTimes(ends === 'cancelTender' ? 1 : 0);
  expect(complete).toHaveBeenCalledTimes(ends === 'complete' ? 1 : 0);
  expect(result.current.cancelling).toBe(false);
  expect(result.current.voidError).toBe(ends === 'kept' ? VOID_RECORDED_KEPT : undefined);
  if (ends === 'kept' || row === 12) expect(order.payments).toEqual(payments);
  else expect(order.payments.filter(p => p.status !== 'voided').map(p => p.id)).toEqual(held ?? []);
});

test('#829 row 11: a second Remove keeps the first journal row and clears the refusal', async () => {
  const { result, order, bulkInsert, voidTender, removeTender } = setup([untimed(400)], {}, 'tender', [], undefined, true);
  const stored: TenderVoid[] = [];
  bulkInsert.mockImplementation(async ([row]) => {
    if (stored.some(p => p.paymentId === row.paymentId)) return { success: [], error: [{ status: 409, documentId: row.paymentId }] };
    stored.push(row);
    return { success: [row], error: [] };
  });
  voidTender.mockReturnValueOnce(false);
  await act(async () => { await result.current.removeLeg('u'); });
  expect(result.current.voidError).toBe(VOID_RECORDED_KEPT);
  await act(async () => { await result.current.removeLeg('u'); });
  expect(journalled(bulkInsert)).toEqual([[['u', 400]], [['u', 400]]]);
  expect(stored).toEqual(bulkInsert.mock.calls[0][0]);
  expect(removeTender.mock.calls.flat()).toEqual(['u', 'u']);
  expect(voidTender.mock.calls.flat()).toEqual(['u', 'u']);
  expect(order.payments[0].status).toBe('voided');
  expect(result.current.voidError).toBeUndefined();
});

interface Row {
  row: string; payments: Payment[]; held: string[]; finished?: null; ends: 'complete' | 'cancelTender';
  /** One entry per write. */
  journal: [string, number][][]; voided?: string[]; removed?: string[]; returned?: string[];
}
test.each<Row>([
  { row: '1', payments: [H], held: ['h'], journal: [], ends: 'complete' },
  { row: '2', payments: [H, R], held: ['h'], journal: [[['r', 300]]], voided: ['r'], ends: 'complete' },
  { row: '3', payments: [takenCash('r', 400)], held: [], journal: [[['r', 400]]], voided: ['r'], ends: 'cancelTender' },
  { row: '4', payments: [untimed(400)], held: [], journal: [[['u', 400]]], removed: ['u'], ends: 'cancelTender' },
  { row: '5', payments: [untimed(400)], held: ['u'], journal: [[['u', 400]]], removed: ['u'], ends: 'cancelTender' },
  { row: '6', payments: [H, untimed(300)], held: ['h'], journal: [[['u', 300]]], removed: ['u'], ends: 'complete' },
  { row: '7', payments: [H, untimed(300)], held: [], finished: null, journal: [[['h', 400], ['u', 300]]], voided: ['h'], removed: ['u'], ends: 'cancelTender' },
  { row: '8', payments: [{ id: 'h', method: 'external', amountMinor: 400, status: 'pending', captureMode: 'server' }], held: ['h'], journal: [], ends: 'complete' },
  { row: '9', payments: [{ ...H, sessionId: 'earlier' }, { ...R, sessionId: 'earlier' }], held: ['h'], journal: [[['r', 300]]], returned: ['r'], ends: 'complete' },
  { row: '10', payments: [{ ...H, locked: true }, R], held: ['h'], journal: [[['r', 300]]], voided: ['r'], ends: 'complete' },
  { row: '13', payments: [{ ...H, status: 'voided' }, R], held: ['h'], journal: [[['r', 300]]], voided: ['r'], ends: 'cancelTender' },
  // A guard only: the library empties the held list as soon as no finished order is left (row 7).
  { row: '14', payments: [H], held: ['h'], finished: null, journal: [[['h', 400]]], voided: ['h'], ends: 'cancelTender' },
])('817c row $row: confirm gives back only what the finished order does not hold, then $ends', async ({ payments, held, finished, journal, voided = [], removed = [], returned = [], ends }) => {
  const { result, voidTender, voidEarlierCash, removeTender, cancelTender, complete, bulkInsert } = setupFinished(payments, held, finished);
  act(() => result.current.requestCancel());
  await act(async () => { await result.current.confirmCancel(); });
  expect(journalled(bulkInsert)).toEqual(journal);
  expect(voidTender.mock.calls.flat()).toEqual(voided);
  expect(removeTender.mock.calls.flat()).toEqual(removed);
  expect(voidEarlierCash.mock.calls.flat()).toEqual(returned);
  expect(complete).toHaveBeenCalledTimes(ends === 'complete' ? 1 : 0);
  expect(cancelTender).toHaveBeenCalledTimes(ends === 'cancelTender' ? 1 : 0);
  expect(result.current.voidError).toBeUndefined();
  expect(result.current.cancelling).toBe(false);
});

test('817c row 15: a payment the finished order takes up while the question is open is not given back', async () => {
  const { result, hold, voidTender, removeTender, cancelTender, complete, bulkInsert } = setupFinished([H], []);
  act(() => result.current.requestCancel());
  expect(result.current.cancelling).toBe(true);
  hold(['h']);
  await act(async () => { await result.current.confirmCancel(); });
  for (const call of [bulkInsert, voidTender, removeTender, cancelTender]) expect(call).not.toHaveBeenCalled();
  expect(complete).toHaveBeenCalledTimes(1);
});

test('817c row 1: two confirms at once complete once', async () => {
  const { result, cancelTender, complete } = setupFinished([H], ['h']);
  act(() => result.current.requestCancel());
  await act(async () => { await Promise.all([result.current.confirmCancel(), result.current.confirmCancel()]); });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(cancelTender).not.toHaveBeenCalled();
});

test('817c row 11: a void the sale refuses after the journal write neither completes nor cancels', async () => {
  const { result, voidTender, cancelTender, complete, bulkInsert } = setupFinished([H, R], ['h']);
  voidTender.mockReturnValue(false);
  act(() => result.current.requestCancel());
  await act(async () => { await result.current.confirmCancel(); });
  expect(journalled(bulkInsert)).toEqual([[['r', 300]]]);
  expect(voidTender.mock.calls).toEqual([['r']]);
  expect(result.current.voidError).toBe(VOID_RECORDED_KEPT);
  expect(complete).not.toHaveBeenCalled();
  expect(cancelTender).not.toHaveBeenCalled();
});

test('817c row 12: Remove opens the question for a payment that is held or to check, and voids the one to give back', async () => {
  const { result, voidTender, removeTender, cancelTender, complete, bulkInsert } = setupFinished([H, R, untimed(100)], ['h']);
  for (const [id, asks] of [['h', true], ['u', true], ['r', false]] as const) {
    await act(async () => { await result.current.removeLeg(id); });
    expect(result.current.cancelling).toBe(asks);
    act(() => result.current.keepPayments());
  }
  expect(journalled(bulkInsert)).toEqual([[['r', 300]]]);
  expect(voidTender.mock.calls).toEqual([['r']]);
  for (const call of [removeTender, cancelTender, complete]) expect(call).not.toHaveBeenCalled();
});

test('removeLeg refuses cash of another register before journalling', async () => {
  const { result, refuse, order, voidTender, bulkInsert } = setup([takenCash('a', 1000)]);
  refuse('a', 'other_register');
  await act(async () => { await result.current.removeLeg('a'); });
  expect([bulkInsert.mock.calls, voidTender.mock.calls]).toEqual([[], []]);
  expect(order.payments).toMatchObject([{ id: 'a', status: 'captured' }]);
  expect(result.current.voidError).toBe(`The payment was kept: ${EARLIER_CASH_OTHER_REGISTER}`);
});

test('confirmCancel writes nothing for either payment when the second is cash of another register', async () => {
  const { result, refuse, order, voidTender, bulkInsert, cancelTender } = setup([takenCash('a', 1000), takenCash('b', 500)]);
  refuse('b', 'other_register');
  await act(async () => { result.current.requestCancel(); });
  await act(async () => { await result.current.confirmCancel(); });
  expect([bulkInsert.mock.calls, voidTender.mock.calls, cancelTender.mock.calls]).toEqual([[], [], []]);
  expect(order.payments.map(p => p.status)).toEqual(['captured', 'captured']);
  expect(result.current.voidError).toBe(`The payment was kept: ${EARLIER_CASH_OTHER_REGISTER}`);
});

test('removeLeg leaves the answer earlier_session to the sale', async () => {
  const { result, refuse, voidTender, bulkInsert } = setup([takenCash('a', 1000)]);
  refuse('a', 'earlier_session');
  await act(async () => { await result.current.removeLeg('a'); });
  expect([bulkInsert.mock.calls.length, voidTender.mock.calls]).toEqual([1, [['a']]]);
  expect(result.current.voidError).toBeUndefined();
});

test('a payment whose answer changes while an earlier one is paid out is kept', async () => {
  const { result, refuse, order, voidTender, voidEarlierCash, bulkInsert, cancelTender } = setup([takenCash('b', 200), earlier]);
  const payOut = voidEarlierCash.getMockImplementation()!;
  voidEarlierCash.mockImplementation(async id => { refuse('b', 'other_register'); return payOut(id); });
  act(() => result.current.requestCancel());
  await act(async () => { await result.current.confirmCancel(); });
  expect(voidEarlierCash.mock.calls).toEqual([[earlier.id]]);
  expect(journalled(bulkInsert)).toEqual([[[earlier.id, 400]]]);
  for (const call of [voidTender, cancelTender]) expect(call).not.toHaveBeenCalled();
  expect(order.payments.map(p => p.status)).toEqual(['captured', 'voided']);
  expect(result.current.voidError).toBe(`The payment was kept: ${EARLIER_CASH_OTHER_REGISTER}`);
  expect(result.current.cancelling).toBe(true);
});
