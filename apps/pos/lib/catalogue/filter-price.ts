import { minorUnitDigits, moneyFromMajor } from '@tallyui/core';
import { useFormatStoreMoney, useStoreMoney } from '../money/store-money';

/** A price limit in words: the store's money format, or the plain number that is compared when it has more places than
 *  the format shows (3.999 would read "$4.00", though a product at $4.00 is left out). */
export function useFilterPrice(currency: string): (value: number) => string {
  const formatMoney = useFormatStoreMoney();
  const store = useStoreMoney();
  const digits = minorUnitDigits(currency);
  const storeDecimals = store?.currency.toUpperCase() === currency.toUpperCase() ? store.format.decimals : undefined;
  const places = Math.min(digits, storeDecimals ?? digits);
  return value => {
    const money = Number(value.toFixed(places)) === value ? moneyFromMajor(value, currency) : undefined;
    return (money && formatMoney(money)) ?? String(value);
  };
}
