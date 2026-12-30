import { expect, test } from 'vitest';
import { heldFor, holdTill } from '../lib/till-hold';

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
