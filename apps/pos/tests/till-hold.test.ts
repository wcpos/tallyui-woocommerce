import { expect, test, vi } from 'vitest';
import { heldFor, holdTill, onPaymentHold } from '../lib/till-hold';

test('a payment counts before a reset, and a reset before a write', () => {
  expect(heldFor()).toBeUndefined();
  const write = holdTill('write');
  expect(heldFor()).toBe('write');
  const payment = holdTill('payment');
  const reset = holdTill('reset');
  expect(heldFor()).toBe('payment');
  payment();
  expect(heldFor()).toBe('reset');
  reset();
  expect(heldFor()).toBe('write');
  write();
  expect(heldFor()).toBeUndefined();
});

test('a second call of one release does not end another hold', () => {
  const first = holdTill('write');
  const second = holdTill('write');
  first();
  first();
  expect(heldFor()).toBe('write');
  second();
  expect(heldFor()).toBeUndefined();
});

test('the listener hears once that a payment begins and once that it ends', () => {
  const told: unknown[] = [];
  onPaymentHold(() => { told.push(heldFor()); });
  const payment = holdTill('payment');
  expect(told).toEqual(['payment']);
  payment();
  payment();
  expect(told).toEqual(['payment', undefined]);
});

test('the listener hears nothing of a reset or a write', () => {
  const changed = vi.fn();
  onPaymentHold(changed);
  for (const reason of ['reset', 'write'] as const) holdTill(reason)();
  expect(changed).not.toHaveBeenCalled();
});
