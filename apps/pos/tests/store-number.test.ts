import { expect, test } from 'vitest';
import { storeNumbers } from '../lib/money/store-number';

const eu = storeNumbers({ thousandSeparator: '.', decimalSeparator: ',' });
const none = storeNumbers();
const empty = storeNumbers({ thousandSeparator: '', decimalSeparator: '' });

test('count groups thousands and drops trailing zeros', () => {
  expect([1234567, 999, 0].map(eu.count)).toEqual(['1.234.567', '999', '0']);
  expect([1234.5, 0.125, 1.0005, 4.0005, 2.0004].map(eu.count)).toEqual(['1.234,5', '0,125', '1,001', '4,001', '2']);
});

test('tenth always has one decimal, rounded half away from zero', () => {
  expect([62.5, 100, 1234.56, 1.25].map(eu.tenth)).toEqual(['62,5', '100,0', '1.234,6', '1,3']);
});

test('a minus stands before the digits, and never before a zero', () => {
  expect([-50, -1.25, -0.04].map(eu.tenth)).toEqual(['-50,0', '-1,3', '0,0']);
  expect(eu.count(-1234)).toBe('-1.234');
});

test('without a format there is no grouping and a dot', () => {
  expect(none.count(1234.5)).toBe('1234.5');
  expect(none.tenth(1234)).toBe('1234.0');
});

test('an empty decimal separator is a dot, an empty thousand separator groups nothing, and a space groups', () => {
  expect(empty.count(1234.5)).toBe('1234.5');
  expect(empty.tenth(62.5)).toBe('62.5');
  expect(storeNumbers({ thousandSeparator: ' ', decimalSeparator: ',' }).count(1234)).toBe('1 234');
});

test("decimal text takes the store's separator", () => {
  expect(['8.25', '20'].map(eu.decimal)).toEqual(['8,25', '20']);
});
