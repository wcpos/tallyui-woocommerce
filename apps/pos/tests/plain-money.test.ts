import { describe, expect, it } from 'vitest';
import { formatStoreMoney, plainMoney } from '../lib/money/store-money';

// #659: when the formatter gives no string, money reads in major units, never the bare minor-unit integer.
describe('plainMoney', () => {
  it('a code Intl rejects reads in major units', () => {
    expect(formatStoreMoney({ amount: 375, currency: 'X1' })).toBeUndefined();
    expect(plainMoney({ amount: 375, currency: 'X1' })).toBe('3.75');
  });

  it('zero-place currency', () => {
    expect(plainMoney({ amount: 375, currency: 'JPY' })).toBe('375');
  });

  it('three-place currency', () => {
    expect(plainMoney({ amount: 3750, currency: 'KWD' })).toBe('3.750');
  });

  it('negative amount', () => {
    expect(plainMoney({ amount: -5, currency: 'USD' })).toBe('-0.05');
  });
});
