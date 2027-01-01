import { expect, test } from 'vitest';
import { paidMark } from '../lib/sale/paid-mark';

test.each<[number | undefined, number | undefined, ReturnType<typeof paidMark>]>([
  [undefined, 600, null],
  [0, 0, null],
  [-5, 600, null],
  [NaN, 600, null],
  [1.5, 600, null],
  [400, 600, { label: 'Partly paid · <600> due', variant: 'info' }],
  [400, 0, { label: 'Paid in full', variant: 'ok' }],
  [400, undefined, null],
  [400, -5, null],
  [400, NaN, null],
  [400, 1.5, null],
])('M-1 paid %s, due %s', (paidMinor, balanceDueMinor, expected) => {
  expect(paidMark({ paidMinor, balanceDueMinor }, n => `<${n}>`)).toEqual(expected);
});
