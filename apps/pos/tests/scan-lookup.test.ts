import { expect, test } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { lookupCode, scanOutcome } from '../lib/scan/lookup';
import products from './fixtures/products.json';
import variations from './fixtures/variations.json';

const traits = createWooCommerceConnector().traits.product;
const context = { currency: 'USD' };
const shirt = { ...products[2], variation_docs: variations.documents.filter(d => d.parent_id === products[2].id)
  .map(d => ({ ...d.payload, barcode: d.payload.global_unique_id })) };
const catalogue = [products[0], products[1], shirt];

test('finds Espresso by barcode', () => {
  expect(lookupCode(catalogue, traits, '2000000000015', context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 80 } },
  });
});

test('finds Espresso by trimmed, case-insensitive SKU', () => {
  expect(lookupCode(catalogue, traits, ' cof-esp ', context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 80 } },
  });
});

test('finds a specific variation by barcode', () => {
  expect(lookupCode(catalogue, traits, '2000000000138', context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 102 }, variant: { id: '104' } },
  });
});

test.each(['2000000000121', 'MER-TEE'])('finds a variable parent by its own code %s', code => {
  expect(lookupCode(catalogue, traits, code, context)).toMatchObject({ kind: 'product', product: { id: 102 } });
});

test.each(['999', ''])('returns none for an unmatched or empty code %s', code => {
  expect(lookupCode(catalogue, traits, code, context)).toEqual({ kind: 'none' });
});

test('counts entries sharing a barcode', () => {
  expect(lookupCode([products[0], { ...products[0], id: 980 }], traits, '2000000000015', context))
    .toEqual({ kind: 'several', count: 2 });
});

test('barcode matches take precedence over SKU matches', () => {
  const coldBrew = { ...products[1], id: 900, global_unique_id: 'COF-ESP' };
  expect(lookupCode([...catalogue, coldBrew], traits, 'COF-ESP', context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 900 } },
  });
});

test('scan outcome adds Espresso with its name alone', () => {
  expect(scanOutcome(catalogue, traits, '2000000000015', context)).toMatchObject({
    kind: 'add', entry: { product: { id: 80 } }, label: 'Espresso',
  });
});

test('scan outcome adds a shirt variation with its title in the label', () => {
  expect(scanOutcome(catalogue, traits, '2000000000138', context)).toMatchObject({
    kind: 'add', entry: { product: { id: 102 }, variant: { id: '104' } }, label: expect.stringContaining(' · '),
  });
});

test('scan outcome asks to choose a variant for a parent code', () => {
  expect(scanOutcome(catalogue, traits, 'MER-TEE', context)).toMatchObject({ kind: 'choose', product: { id: 102 } });
});

test('scan outcome returns none for an unmatched code', () => {
  expect(scanOutcome(catalogue, traits, '999', context)).toEqual({ kind: 'none' });
});

test('scan outcome rejects out-of-stock Espresso', () => {
  const outOfStock = [{ ...catalogue[0], stock_status: 'outofstock', stock_quantity: 0 }, ...catalogue.slice(1)];
  expect(scanOutcome(outOfStock, traits, '2000000000015', context)).toEqual({ kind: 'out-of-stock', label: 'Espresso' });
});

test('a variation scan resolves its own stock record', () => {
  const outOfStock = { ...shirt, stock_status: 'instock', variation_docs: shirt.variation_docs.map(doc =>
    ({ ...doc, manage_stock: true, stock_quantity: 0, stock_status: 'instock' })) };
  expect(scanOutcome([outOfStock], traits, '2000000000138', context).kind).toBe('out-of-stock');
  const backordered = { ...outOfStock, stock_status: 'outofstock', variation_docs: outOfStock.variation_docs.map(doc =>
    ({ ...doc, backorders: 'notify', stock_status: 'outofstock' })) };
  expect(scanOutcome([backordered], traits, '2000000000138', context).kind).toBe('add');
});

// One UPC-A symbol reads as 12 digits on one scanner and as 13, with a leading zero, on another.
const UPC = '012345678905';
const UPC13 = `0${UPC}`;
const tea = (code: string, fields = {}) => ({ ...products[0], global_unique_id: code, ...fields });
const withVariation = (code: string) => ({ ...shirt, variation_docs: [{ ...shirt.variation_docs[0], barcode: code, global_unique_id: code }, ...shirt.variation_docs.slice(1)] });
const forms = [{ stored: UPC, scanned: UPC13 }, { stored: UPC13, scanned: UPC }];

test.each(forms)('L-1 a product stored as $stored is found by $scanned', ({ stored, scanned }) => {
  expect(lookupCode([tea(stored), products[1]], traits, scanned, context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 80 } }, searchFor: stored,
  });
});

test.each(forms)('L-2 a variation and a variable product stored as $stored are found by $scanned', ({ stored, scanned }) => {
  const variation = withVariation(stored);
  expect(lookupCode([products[0], variation], traits, scanned, context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 102 }, variant: { id: String(variation.variation_docs[0].id) } }, searchFor: stored,
  });
  const parent = { ...shirt, global_unique_id: stored };
  expect(lookupCode([products[0], parent], traits, scanned, context)).toMatchObject({ kind: 'product', product: { id: 102 }, searchFor: stored });
  expect(scanOutcome([products[0], parent], traits, scanned, context)).toMatchObject({ kind: 'choose', product: { id: 102 }, searchFor: stored });
});

test.each([[UPC, 80], [UPC13, 980]])('L-3 guard: with both forms in the store, %s finds its exact product', (scanned, id) => {
  const found = lookupCode([tea(UPC), tea(UPC13, { id: 980 })], traits, scanned, context);
  expect(found).toMatchObject({ kind: 'entry', entry: { product: { id } } });
  expect(found).not.toHaveProperty('searchFor');
});

test.each(forms)('L-4 guard: a SKU $stored is not found by $scanned', ({ stored, scanned }) => {
  expect(lookupCode([tea('', { sku: stored }), { ...shirt, sku: stored }], traits, scanned, context)).toEqual({ kind: 'none' });
});

test('L-5 the other form as a barcode comes before the scanned code as a SKU', () => {
  expect(lookupCode([tea('', { id: 980, sku: UPC13 }), tea(UPC)], traits, UPC13, context)).toMatchObject({
    kind: 'entry', entry: { product: { id: 80 } }, searchFor: UPC,
  });
});

test('L-6 two products with the other form are several', () => {
  const twice = [tea(UPC), tea(UPC, { id: 980 })];
  expect(lookupCode(twice, traits, UPC13, context)).toEqual({ kind: 'several', count: 2, searchFor: UPC });
  expect(scanOutcome(twice, traits, UPC13, context)).toEqual({ kind: 'several', count: 2, searchFor: UPC });
});

test('L-6 two variable products with the other form are several, and the search gets the stored form', () => {
  const twice = [{ ...shirt, global_unique_id: UPC }, { ...shirt, id: 980, global_unique_id: UPC }];
  expect(lookupCode(twice, traits, UPC13, context)).toEqual({ kind: 'several', count: 2, searchFor: UPC });
});

test('L-7 a variable product\'s own barcode comes before another product\'s SKU', () => {
  expect(lookupCode([tea('', { sku: UPC }), { ...shirt, global_unique_id: UPC }], traits, UPC, context)).toMatchObject({
    kind: 'product', product: { id: 102 },
  });
});

test.each([['2012345678905', UPC], ['12345670', '012345670']])('L-8 guard: %s has no other form', (scanned, stored) => {
  expect(lookupCode([tea(stored), tea(scanned.slice(1), { id: 980 })], traits, scanned, context)).toEqual({ kind: 'none' });
});

test('L-9 guard: an exact match has no searchFor', () => {
  expect(lookupCode([tea(UPC)], traits, UPC, context)).not.toHaveProperty('searchFor');
  expect(lookupCode([{ ...shirt, global_unique_id: UPC }], traits, UPC, context)).not.toHaveProperty('searchFor');
  expect(scanOutcome([{ ...shirt, global_unique_id: UPC }], traits, UPC, context)).not.toHaveProperty('searchFor');
  expect(lookupCode([tea(UPC), tea(UPC, { id: 980 })], traits, UPC, context)).toEqual({ kind: 'several', count: 2 });
});
