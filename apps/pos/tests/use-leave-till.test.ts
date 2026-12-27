import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { useLeaveTill } from '../lib/sale/use-leave-till';

afterEach(cleanup);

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
  context.hold.mockResolvedValue('disk full');
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { await result.current(); });

  expect(context.say).toHaveBeenCalledWith('disk full');
  expect(context.onAddCashier).not.toHaveBeenCalled();
});

test('a failed switch with an empty cart is said', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.hold.mockResolvedValue(undefined);
  context.onSwitchCashier.mockResolvedValue('Sign-in failed');
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { await result.current('u2'); });

  expect(context.onSwitchCashier).toHaveBeenCalledWith('u2');
  expect(context.say).toHaveBeenCalledWith('Sign-in failed');
});

test('a switch holds nothing itself, says that it waits, and clears its line', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn().mockResolvedValue(null), onAddCashier: vi.fn(), say: vi.fn() };
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { await result.current('u2'); });

  expect(context.hold).not.toHaveBeenCalled();
  expect(context.say.mock.calls).toEqual([['Switching cashier…'], [undefined]]);
});

test('an earlier switch that ends last does not clear what the later one said', async () => {
  const sale = { stage: { kind: 'cart' }, saving: false };
  let endFirst!: (answer: null) => void;
  const context = { hold: vi.fn(), onSwitchCashier: vi.fn(), onAddCashier: vi.fn(), say: vi.fn() };
  context.onSwitchCashier.mockReturnValueOnce(new Promise(resolve => { endFirst = resolve; })).mockResolvedValueOnce('Sign-in failed.');
  const { result } = renderHook(() => useLeaveTill(sale as never, context as never));

  await act(async () => { const first = result.current('u2'); await result.current('u3'); endFirst(null); await first; });

  expect(context.say).toHaveBeenLastCalledWith('Sign-in failed.');
});
