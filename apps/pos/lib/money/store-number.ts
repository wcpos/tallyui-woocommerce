import { useMemo } from 'react';
import type { MoneyFormat } from '@tallyui/core';
import { useStoreMoney } from './store-money';

/** Numbers that are not money, in the store's separators. `count`: up to three decimals, no trailing zeros (`1.234,5`);
 *  `tenth`: exactly one decimal, without the percent sign (`62,5`); `decimal`: decimal text as it stands (`8,25`). */
export interface StoreNumbers { count(value: number): string; tenth(value: number): string; decimal(text: string): string }

/** Rounds the decimal text a reader sees, half away from zero: 1.0005 is 1.001 though the double is a hair less. */
function rounded(value: number, places: number): string {
  const [digits, exponent = '0'] = String(Math.abs(value)).split('e');
  return (Math.round(Number(`${digits}e${Number(exponent) + places}`)) / 10 ** places).toFixed(places);
}

/** Without a format: no grouping and a dot, as `String(n)` reads. */
export function storeNumbers(format?: Pick<MoneyFormat, 'thousandSeparator' | 'decimalSeparator'>): StoreNumbers {
  const point = format?.decimalSeparator || '.';
  const written = (value: number, text: string) => {
    const [whole, fraction] = text.split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+$)/g, () => format?.thousandSeparator ?? '');
    return `${value < 0 && Number(text) !== 0 ? '-' : ''}${grouped}${fraction ? point + fraction : ''}`;
  };
  return {
    count: value => written(value, rounded(value, 3).replace(/\.?0+$/, '')),
    tenth: value => written(value, rounded(value, 1)),
    decimal: text => text.replace('.', () => point),
  };
}

/** The store's numbers; outside the store's provider, `storeNumbers()`. */
export function useStoreNumbers(): StoreNumbers {
  const format = useStoreMoney()?.format;
  return useMemo(() => storeNumbers(format), [format]);
}
