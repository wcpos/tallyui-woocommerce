// #909: a price limit reads in the store's format only when that shows the number the catalogue compares with.
import { renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { useFilterPrice } from '../lib/catalogue/filter-price';
import { StoreMoneyContext, type StoreMoney } from '../lib/money/store-money';

const wholeDollars: StoreMoney = { currency: 'USD', format: { position: 'left', symbol: '$', decimals: 0 } };
const wholeEuros: StoreMoney = { currency: 'EUR', format: { position: 'left', symbol: '€', decimals: 0 } };

test.each<[string, string, StoreMoney | undefined, number, string]>([
  ['USD, no store format', 'USD', undefined, 4, '$4.00'],
  ['USD, no store format', 'USD', undefined, 3.5, '$3.50'],
  ['USD, no store format', 'USD', undefined, 3.99, '$3.99'],
  ['USD, more places than shown', 'USD', undefined, 3.999, '3.999'],
  ['USD, a store without places', 'USD', wholeDollars, 4, '$4'],
  ['USD, a store without places', 'USD', wholeDollars, 3.5, '3.5'],
  ['JPY', 'JPY', undefined, 400, '¥400'],
  ['JPY, more places than shown', 'JPY', undefined, 400.5, '400.5'],
  ['USD, a store in another currency', 'USD', wholeEuros, 3.5, '$3.50'],
])('%s: %s with %j writes %d as %s', (_case, currency, store, value, text) => {
  const { result } = renderHook(() => useFilterPrice(currency), {
    wrapper: ({ children }) => <StoreMoneyContext.Provider value={store}>{children}</StoreMoneyContext.Provider>,
  });
  expect(result.current(value)).toBe(text);
});
