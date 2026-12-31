import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PRINT_HOLD_LIMIT_MS, usePrintHold } from '../lib/receipts/use-print-hold';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

type Receipt = { orderId: string | null; autoPrint?: boolean };

/** Every render's `held`, so an order's very first one can be read. */
function hold(first: Receipt) {
  const renders: { orderId: string | null; held: boolean }[] = [];
  const { result, rerender } = renderHook(({ orderId, autoPrint = true }: Receipt) => {
    const hook = usePrintHold(orderId, autoPrint);
    renders.push({ orderId, held: hook.held });
    return hook;
  }, { initialProps: first });
  return {
    show: rerender,
    held: () => result.current.held,
    firstHeld: (orderId: string | null) => renders.find(entry => entry.orderId === orderId)?.held,
    attempted: (orderId: string) => act(() => result.current.attempted(orderId)),
    pass: (ms: number) => act(() => { vi.advanceTimersByTime(ms); }),
  };
}

test('an order is held from its first render until its own print was attempted', () => {
  const receipt = hold({ orderId: 'a' });
  expect(receipt.firstHeld('a')).toBe(true);
  receipt.attempted('another');
  expect(receipt.held()).toBe(true);
  receipt.attempted('a');
  expect(receipt.held()).toBe(false);
  receipt.attempted('late');
  expect(receipt.held()).toBe(false);
});

test('the hold ends at its limit and stays ended', () => {
  expect(PRINT_HOLD_LIMIT_MS).toBe(8_000);
  const receipt = hold({ orderId: 'a' });
  receipt.pass(7_999);
  expect(receipt.held()).toBe(true);
  receipt.pass(1);
  expect(receipt.held()).toBe(false);
  receipt.show({ orderId: 'a' });
  expect(receipt.held()).toBe(false);
});

test.each(['ran out', 'was attempted'])('after an order that %s, the next is held in its first render for its own full limit', how => {
  const receipt = hold({ orderId: 'a' });
  if (how === 'ran out') receipt.pass(8_000);
  else { receipt.pass(5_000); receipt.attempted('a'); }
  expect(receipt.held()).toBe(false);
  receipt.show({ orderId: 'b' });
  expect(receipt.firstHeld('b')).toBe(true);
  receipt.pass(7_999);
  expect(receipt.held()).toBe(true);
  receipt.pass(1);
  expect(receipt.held()).toBe(false);
});

test('nothing is held with automatic printing off or without an order, and switching it off frees at once', () => {
  const receipt = hold({ orderId: null });
  expect(receipt.held()).toBe(false);
  receipt.show({ orderId: 'a', autoPrint: false });
  expect(receipt.firstHeld('a')).toBe(false);
  receipt.show({ orderId: 'b' });
  expect(receipt.held()).toBe(true);
  receipt.show({ orderId: 'b', autoPrint: false });
  expect(receipt.held()).toBe(false);
});
