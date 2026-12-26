import { paymentMethodOf } from '@tallyui/core';
import { expect, test } from 'vitest';
import { orderPaymentOptions } from './order-payment-methods';

test('store methods keep their order and title even when an order names the method differently', () => {
  const cash = paymentMethodOf('cash');
  const card = paymentMethodOf('external');
  expect(orderPaymentOptions([card, cash, card], [{ payments: [
    { method: 'cash', title: 'Old cash', amountMinor: 300 },
    { method: 'ach', title: 'ACH', amountMinor: 100 },
  ] }])).toEqual([
    { value: 'external', label: 'Card terminal', kind: 'card' },
    { value: 'cash', label: 'Cash', kind: 'cash' },
    { value: 'ach', label: 'ACH', kind: 'other' },
  ]);
});

test('order methods use the first non-empty title and sort by label then id', () => {
  expect(orderPaymentOptions([], [
    { payments: [{ method: 'z', title: '', amountMinor: 100 }, { method: 'b', title: 'Gift', amountMinor: 200 }] },
    { payments: [{ method: 'a', title: 'Gift', amountMinor: 100 }, { method: 'z', title: 'Bank', amountMinor: 200 }] },
    { payments: [{ method: 'z', title: 'Transfer', amountMinor: 300 }] },
  ])).toEqual([
    { value: 'z', label: 'Bank', kind: 'other' },
    { value: 'a', label: 'Gift', kind: 'other' },
    { value: 'b', label: 'Gift', kind: 'other' },
  ]);
});

test('empty ids are dropped, missing titles use the id and unknown kinds become other', () => {
  const method = { ...paymentMethodOf('cash'), id: 'voucher', title: '', kind: 'voucher' };
  expect(orderPaymentOptions([{ ...method, id: '' }, method], [{ payments: [
    { method: '', title: 'Missing', amountMinor: 100 }, { method: 'cheque', amountMinor: 200 },
  ] }])).toEqual([
    { value: 'voucher', label: 'voucher', kind: 'other' },
    { value: 'cheque', label: 'cheque', kind: 'other' },
  ]);
});
