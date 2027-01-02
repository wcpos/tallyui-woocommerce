import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { usePaymentInFlight } from '../lib/sale/payment-in-flight';
import { useLeaveTill } from '../lib/sale/use-leave-till';
import { dismissToast, getToasts } from '../lib/toast/toast';

afterEach(() => { cleanup(); dismissToast(); vi.useRealTimers(); });

test('a sale being saved refuses the redirect and holds nothing', async () => {
  const sale = { stage: { kind: 'cart' }, saving: true };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.hold.mockResolvedValue(undefined);
  renderHook(() => useLeaveTill(sale as never, context as never));

  await expect(runBeforeLeave()).resolves.toBe('Finish or cancel the payment first.');
  expect(context.hold).not.toHaveBeenCalled();
});

test('a failed hold refuses the redirect with its message', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.hold.mockResolvedValue('disk full');
  renderHook(() => useLeaveTill(sale as never, context as never));

  await expect(runBeforeLeave()).resolves.toBe('disk full');
});

test('a failed hold stops adding a cashier and is said', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.onAddCashier.mockResolvedValue('disk full');
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { await result.current.changeCashier(); });

  expect(context.say.mock.calls).toEqual([[undefined], ['disk full']]);
  // The session provider runs the before-leave handler, which holds the cart.
  expect(context.hold).not.toHaveBeenCalled();
});

test('a failed switch with an empty cart is said', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.hold.mockResolvedValue(undefined);
  context.onSwitchCashier.mockResolvedValue('Sign-in failed');
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { await result.current.changeCashier('u2'); });

  expect(context.onSwitchCashier).toHaveBeenCalledWith('u2');
  expect(context.say).toHaveBeenCalledWith('Sign-in failed');
});

test('a switch holds nothing itself, says that it waits, and clears its line', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn().mockResolvedValue(null), onAddCashier: vi.fn(), say: vi.fn() };
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  let ended!: Promise<void>;
  act(() => { ended = result.current.changeCashier('u2'); });
  expect(result.current.switching).toBe(true);
  await act(() => ended);

  expect(context.hold).not.toHaveBeenCalled();
  expect(context.say.mock.calls).toEqual([[undefined]]);
  expect(result.current.switching).toBe(false);
});

test('an earlier switch that ends last does not clear what the later one said', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  let endFirst!: (answer: null) => void;
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.onSwitchCashier.mockReturnValueOnce(new Promise(resolve => { endFirst = resolve; })).mockResolvedValueOnce('Sign-in failed.');
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { const first = result.current.changeCashier('u2'); await result.current.changeCashier('u3'); endFirst(null); await first; });

  expect(context.say).toHaveBeenLastCalledWith('Sign-in failed.');
  expect(result.current.switching).toBe(false);
});

/** A till whose switches wait until the test ends them. */
function waitingTill() {
  const switches: { resolve(answer: string | null): void; reject(error: Error): void }[] = [];
  const context = {
    hold: vi.fn(), onAddCashier: vi.fn(), onSignOut: vi.fn(), say: vi.fn(),
    onSwitchCashier: vi.fn(() => new Promise<string | null>((resolve, reject) => { switches.push({ resolve, reject }); })),
  };
  const { result } = renderHook(() => useLeaveTill({ stage: { kind: 'cart' }, saving: false } as never, context as never));
  const press = (uuid?: string) => { let ended!: Promise<void>; act(() => { ended = result.current.changeCashier(uuid); }); return ended; };
  return { result, context, switches, press };
}

test("an earlier switch's answer is said too, and the waiting line stays for the later one", async () => {
  const { result, context, switches, press } = waitingTill();
  const first = press('u2'); const second = press('u3');
  await act(async () => { switches[0].resolve('too late'); await first; });
  expect(result.current.switching).toBe(true);
  await act(async () => { switches[1].resolve('Sign-in failed.'); await second; });
  expect(result.current.switching).toBe(false);
  expect(context.say.mock.calls).toEqual([[undefined], [undefined], ['too late'], ['Sign-in failed.']]);
});

test('a switch that throws ends the waiting line', async () => {
  const { result, switches, press } = waitingTill();
  const ended = press('u2');
  expect(result.current.switching).toBe(true);
  await act(async () => { switches[0].reject(new Error('broken')); await expect(ended).rejects.toThrow('broken'); });
  expect(result.current.switching).toBe(false);
});

test.each([['Another account', 'onAddCashier'], ['Sign out', 'onSignOut']] as const)(
  '%s ends the waiting line at once, and the earlier refusal is said before its own', async (_name, asks) => {
    const { result, context, switches, press } = waitingTill();
    const first = press('u2');
    let refuse!: (answer: string) => void;
    context[asks].mockReturnValue(new Promise(resolve => { refuse = resolve; }));
    let ended!: Promise<void>;
    act(() => {
      ended = asks === 'onSignOut' ? result.current.signOut() : result.current.changeCashier();
      // In the same tick as the press: nothing may come between it and the session provider's count.
      expect(context[asks]).toHaveBeenCalledTimes(1);
    });
    expect(result.current.switching).toBe(false);
    await act(async () => { switches[0].resolve('too late'); await first; });
    await act(async () => { refuse('disk full'); await ended; });
    expect(context.say.mock.calls).toEqual([[undefined], [undefined], ['too late'], ['disk full']]);
  });

const TENDER = { stage: { kind: 'tender' }, saving: false };
const SAVING = { stage: { kind: 'cart' }, saving: true };
const IDLE = { stage: { kind: 'cart' }, saving: false };
/** A mounted till, and whether a payment is in flight as another screen reads it. */
const till = (sale: object) => renderHook(({ sale }) => useLeaveTill(sale as never, { hold: vi.fn(), say: vi.fn() } as never), { initialProps: { sale } });
const elsewhere = () => renderHook(() => usePaymentInFlight()).result;

test('U-1: another screen sees the payment from the tender until the sale is saved', () => {
  const paying = elsewhere();
  const { rerender } = till(IDLE);
  const seen = [TENDER, SAVING, IDLE].map(sale => { rerender({ sale }); return paying.current; });
  expect(seen).toEqual([true, true, false]);
});

test('U-2: a till that goes during a payment leaves none in flight', () => {
  const paying = elsewhere();
  const { unmount } = till(TENDER);
  expect(paying.current).toBe(true);
  unmount();
  expect(paying.current).toBe(false);
});

test.each([['older', 0], ['newer', 1]])('U-3: two tills pay, and the %s one that goes first does not clear the payment of the other', (_name, first) => {
  const paying = elsewhere();
  const tills = [till(TENDER), till(TENDER)];
  tills[first].unmount();
  expect(paying.current).toBe(true);
  tills[1 - first].unmount();
  expect(paying.current).toBe(false);
});

/** A till asked to leave at 0 ms, whose save waits until the test ends it. */
function savingTill() {
  vi.useFakeTimers();
  let end!: { resolve(held: unknown): void; reject(error: Error): void };
  const hold = vi.fn(() => new Promise((resolve, reject) => { end = { resolve, reject }; }));
  const { unmount } = renderHook(() => useLeaveTill(IDLE as never, { hold, say: vi.fn() } as never));
  return { hold, unmount, answer: runBeforeLeave(), resolve: (held: unknown) => end.resolve(held), reject: (error: Error) => end.reject(error) };
}
const STILL_SAVING = expect.objectContaining({ id: 'leave-still-saving', type: 'info', title: 'The open sale is still being saved.',
  description: 'Leaving the till waits for it. You can go on with the sale.' });

test('L-4: a save that takes 10 s is said once, and goes on; a second ask shares it', async () => {
  const { hold, answer, resolve } = savingTill();
  const answered = vi.fn();
  void answer.then(answered, answered);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(getToasts()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(getToasts()).toEqual([STILL_SAVING]);
  const second = runBeforeLeave();
  await vi.advanceTimersByTimeAsync(0);
  expect(getToasts()).toEqual([STILL_SAVING]);
  // The toast's own 10 s are over: a timer of the second ask would show it again now.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getToasts()).toEqual([]);
  expect(hold).toHaveBeenCalledTimes(1);
  expect(answered).not.toHaveBeenCalled();
  resolve(undefined);
  await expect(Promise.all([answer, second])).resolves.toEqual([null, null]);
});

test.each([['held', undefined, null], ['refused', 'disk full', 'disk full'], ['failed', new Error('broken'), null]])(
  'L-5: a slow save that ends %s closes the toast and answers as before', async (_name, ends, expected) => {
    const { answer, resolve, reject } = savingTill();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getToasts()).toEqual([STILL_SAVING]);
    if (ends instanceof Error) { reject(ends); await expect(answer).rejects.toBe(ends); }
    else { resolve(ends); await expect(answer).resolves.toBe(expected); }
    expect(getToasts()).toEqual([]);
  });

// Read at 10 s too: a toast shown then is gone by itself at 20 s.
async function expectNoToast() {
  for (const ms of [10_000, 10_000]) { await vi.advanceTimersByTimeAsync(ms); expect(getToasts()).toEqual([]); }
}

test('L-6: a save that ends at once says nothing', async () => {
  const { answer, resolve } = savingTill();
  resolve(undefined);
  await expect(answer).resolves.toBeNull();
  await expectNoToast();
});

test('L-7: a till that goes while its sale is being saved says nothing', async () => {
  const { answer, resolve, unmount } = savingTill();
  unmount();
  await expectNoToast();
  resolve(undefined);
  await expect(answer).resolves.toBeNull();
});
