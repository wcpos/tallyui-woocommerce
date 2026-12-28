import { expect, test } from 'vitest';
import { saleTaxIds } from '../lib/customers/sale-tax-ids';

const vat = { type: 'eu_vat', value: 'DE123456789', country: 'DE', label: 'VAT' };
const ids = (count: number) => Array.from({ length: count }, (_, index) => ({ type: 'eu_vat', value: `DE${index}` }));

// The library's limits, in numbers: a new release that moves one should fail here.
test.each([
  ['ten ids', ids(10)],
  ['a type of 32 characters', [{ ...vat, type: 't'.repeat(32) }]],
  ['a number of 64 characters', [{ ...vat, value: '1'.repeat(64) }]],
  ['a label of 255 characters', [{ ...vat, label: 'l'.repeat(255) }]],
  ['one number under two types', [vat, { ...vat, type: 'de_vat' }]],
])('#626: %s pass whole', (_name, taxIds) => {
  expect(saleTaxIds(taxIds)).toStrictEqual({ taxIds });
});

test.each([
  ['eleven ids', ids(11)],
  ['a type of 33 characters', [vat, { ...vat, type: 't'.repeat(33) }]],
  ['a number of 65 characters', [vat, { ...vat, value: '1'.repeat(65) }]],
  ['a label of 256 characters', [vat, { ...vat, value: '2', label: 'l'.repeat(256) }]],
  ['a type and number twice', [vat, { type: vat.type, value: vat.value }]],
  ['a type and number twice but for a space', [vat, { ...vat, value: `${vat.value} ` }]],
  ['a NUL', [vat, { ...vat, value: '1\u00002' }]],
  ['an empty number', [vat, { ...vat, value: ' ' }]],
  ['a country of three letters', [vat, { ...vat, value: '2', country: 'DEU' }]],
  ['an empty list', []],
  ['no list', undefined],
])('#626: %s gives no tax ids', (_name, taxIds) => {
  expect(saleTaxIds(taxIds)).toStrictEqual({});
});
