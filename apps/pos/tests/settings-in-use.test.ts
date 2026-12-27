import { expect, test } from 'vitest';
import { settingsInUse, settingsWaiting } from '../lib/sale/settings-in-use';
import { noTaxSettings } from './fixtures/store-settings';

const usd = { ...noTaxSettings, moneyFormat: { decimals: 2 }, taxRatesPpm: { default: 100_000 } };
const same = structuredClone(usd);
const next = { ...usd, taxRatesPpm: { default: 200_000 } };
const eur = { ...next, currency: 'EUR' };
const blocked = { ...next, moneyFormat: { decimals: 0 } };

test.each([
  ['nothing read', usd, undefined, usd, undefined],
  ['open sale', next, eur, usd, usd],
  ['first read', undefined, usd, null, usd],
  ['equal settings', usd, same, null, usd],
  ['currency change', usd, eur, null, usd],
  ['decimals change', usd, blocked, null, usd],
  ['Check again', blocked, next, null, next],
  ['back to USD', usd, next, null, next],
] as const)('in use: %s', (_, used, read, sale, expected) => {
  expect(settingsInUse(used, read, sale)).toBe(expected);
});

test.each([
  ['nothing used', undefined, next, undefined],
  ['nothing read', usd, undefined, undefined],
  ['equal settings', usd, same, undefined],
  ['currency change', usd, eur, 'reload'],
  ['decimals change', usd, blocked, 'reload'],
  ['new rate', usd, next, 'sale'],
] as const)('waiting: %s', (_, used, read, expected) => {
  expect(settingsWaiting(used, read)).toBe(expected);
});
