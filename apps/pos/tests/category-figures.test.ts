import { expect, test } from 'vitest';
import type { PosOrder } from '@tallyui/pos';
import { categoryFigures } from '../lib/reports/category-figures';

const range = { from: '2026-10-06', to: '2026-10-06' };
const base: Omit<PosOrder, 'id' | 'totalMinor' | 'payments' | 'syncStatus'> = {
  createdAt: new Date(2026, 9, 6, 9, 15).toISOString(), updatedAt: new Date(2026, 9, 6, 14, 30).toISOString(),
  currency: 'USD', pricesIncludeTax: false, lines: [], subtotalMinor: 0, discountMinor: 0,
  taxMinor: 0, customer: null, commandId: 'command', taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
};
const products = [
  { id: 1, categories: [{ id: 10, name: 'Coffee' }] },
  { id: 2, categories: [{ id: 10, name: 'Coffee' }] },
  { id: 3, categories: [{ id: 20, name: 'Bakery' }, { id: 30, name: 'Sweets' }] },
];

test('categoryFigures sums lines by their product\'s first category, largest amount first', () => {
  const orders: PosOrder[] = [{ ...base, id: 'A', totalMinor: 1300, payments: [], syncStatus: 'applied', lines: [
    { id: 'a1', productId: '3', name: 'Muffin', sku: '', quantity: 1, unitPriceMinor: 400, discountMinor: 0, netMinor: 400, taxLines: [] },
    { id: 'a2', productId: '1', name: 'Espresso', sku: '', quantity: 2, unitPriceMinor: 300, discountMinor: 0, netMinor: 600, taxLines: [] },
    { id: 'a3', productId: '2', name: 'Latte', sku: '', quantity: 1, unitPriceMinor: 300, discountMinor: 0, netMinor: 300, taxLines: [] },
  ] }];
  expect(categoryFigures(orders, products, { currency: 'USD', range })).toEqual({
    parts: [
      { key: '10', label: 'Coffee', amountMinor: 900, quantity: 3 },
      { key: '20', label: 'Bakery', amountMinor: 400, quantity: 1 },
    ], unknownLines: 0, totalLines: 3,
  });
});

test('a category reads as the shop owner typed it, not as HTML', () => {
  const orders: PosOrder[] = [{ ...base, id: 'A', totalMinor: 300, payments: [], syncStatus: 'applied', lines: [
    { id: 'a1', productId: '1', name: 'Espresso', sku: '', quantity: 1, unitPriceMinor: 300, discountMinor: 0, netMinor: 300, taxLines: [] },
  ] }];
  expect(categoryFigures(orders, [{ id: 1, categories: [{ id: 10, name: 'Coffee &amp; Tea' }] }], { currency: 'USD', range }).parts)
    .toEqual([{ key: '10', label: 'Coffee & Tea', amountMinor: 300, quantity: 1 }]);
});

test('a product with no categories goes under Uncategorised', () => {
  const orders: PosOrder[] = [{ ...base, id: 'A', totalMinor: 600, payments: [], syncStatus: 'applied', lines: [
    { id: 'a1', productId: '1', name: 'Espresso', sku: '', quantity: 2, unitPriceMinor: 300, discountMinor: 0, netMinor: 600, taxLines: [] },
  ] }];
  expect(categoryFigures(orders, [{ id: 1, categories: [] }], { currency: 'USD', range })).toEqual({
    parts: [{ key: 'uncategorised', label: 'Uncategorised', amountMinor: 600, quantity: 2 }], unknownLines: 0, totalLines: 1,
  });
});

test('a line whose product is not synced goes under Unknown product and counts as an unknown line', () => {
  const orders: PosOrder[] = [{ ...base, id: 'A', totalMinor: 900, payments: [], syncStatus: 'applied', lines: [
    { id: 'a1', productId: '99', name: 'Missing', sku: '', quantity: 2, unitPriceMinor: 300, discountMinor: 0, netMinor: 600, taxLines: [] },
    { id: 'a2', productId: '1', name: 'Espresso', sku: '', quantity: 1, unitPriceMinor: 300, discountMinor: 0, netMinor: 300, taxLines: [] },
  ] }];
  expect(categoryFigures(orders, products, { currency: 'USD', range })).toEqual({
    parts: [
      { key: 'unknown', label: 'Unknown product', amountMinor: 600, quantity: 2 },
      { key: '10', label: 'Coffee', amountMinor: 300, quantity: 1 },
    ], unknownLines: 1, totalLines: 2,
  });
});

test('orders out of the period or in another currency are left out', () => {
  const order: PosOrder = { ...base, id: 'A', totalMinor: 300, payments: [], syncStatus: 'applied', lines: [
    { id: 'a1', productId: '1', name: 'Espresso', sku: '', quantity: 1, unitPriceMinor: 300, discountMinor: 0, netMinor: 300, taxLines: [] },
  ] };
  expect(categoryFigures([
    { ...order, createdAt: new Date(2026, 9, 5, 9, 15).toISOString() },
    { ...order, id: 'B', currency: 'EUR' },
  ], products, { currency: 'USD', range })).toEqual({ parts: [], unknownLines: 0, totalLines: 0 });
});

test('a tax-exclusive line adds its tax; an inclusive line\'s net already holds it', () => {
  const orders: PosOrder[] = [
    { ...base, id: 'exclusive', totalMinor: 859, payments: [], syncStatus: 'applied', lines: [
      { id: 'l1', productId: '1', name: 'Exclusive', sku: '', quantity: 1, unitPriceMinor: 800, discountMinor: 0, netMinor: 800,
        taxLines: [{ ratePpm: 73125, taxMicros: '58500000' }] },
    ] },
    { ...base, id: 'inclusive', pricesIncludeTax: true, totalMinor: 1075, payments: [], syncStatus: 'applied', lines: [
      { id: 'l2', productId: '3', name: 'Inclusive', sku: '', quantity: 1, unitPriceMinor: 1075, discountMinor: 0, netMinor: 1075,
        taxLines: [{ ratePpm: 75000, taxMicros: '75000000' }] },
    ] },
  ];
  expect(categoryFigures(orders, products, { currency: 'USD', range })).toEqual({
    parts: [
      { key: '20', label: 'Bakery', amountMinor: 1075, quantity: 1 },
      { key: '10', label: 'Coffee', amountMinor: 859, quantity: 1 },
    ], unknownLines: 0, totalLines: 2,
  });
});

const branded = [
  { id: 1, categories: [{ id: 10, name: 'Coffee' }], brands: [{ id: 51, name: 'Acme' }, { id: 52, name: 'Zeta' }] },
  { id: 2, categories: [{ id: 20, name: 'Bakery' }], brands: [{ id: 52, name: 'Zeta' }] },
  { id: 3, categories: [{ id: 10, name: 'Coffee' }], brands: [] },
];
const brandedOrders: PosOrder[] = [{ ...base, id: 'A', totalMinor: 2150, payments: [], syncStatus: 'applied', lines: [
  { id: 'a1', productId: '99', name: 'Missing', sku: '', quantity: 1, unitPriceMinor: 200, discountMinor: 0, netMinor: 200, taxLines: [] },
  { id: 'a2', productId: '1', name: 'A', sku: '', quantity: 2, unitPriceMinor: 250, discountMinor: 0, netMinor: 500, taxLines: [] },
  { id: 'a3', productId: '3', name: 'C', sku: '', quantity: 1, unitPriceMinor: 400, discountMinor: 0, netMinor: 400, taxLines: [] },
  { id: 'a4', productId: '2', name: 'B', sku: '', quantity: 3, unitPriceMinor: 350, discountMinor: 0, netMinor: 1050, taxLines: [] },
] }];

test('by brand, a line goes under its product\'s first brand, No brand or Unknown product, largest amount first', () => {
  expect(categoryFigures(brandedOrders, branded, { currency: 'USD', range, group: 'brands' })).toEqual({
    parts: [
      { key: '52', label: 'Zeta', amountMinor: 1050, quantity: 3 },
      { key: '51', label: 'Acme', amountMinor: 500, quantity: 2 },
      { key: 'nobrand', label: 'No brand', amountMinor: 400, quantity: 1 },
      { key: 'unknown', label: 'Unknown product', amountMinor: 200, quantity: 1 },
    ], unknownLines: 1, totalLines: 4,
  });
});

test('a brand reads as the shop owner typed it, not as HTML', () => {
  const catalogue = [{ id: 1, brands: [{ id: 51, name: 'Black &amp; Decker' }] }];
  expect(categoryFigures(brandedOrders, catalogue, { currency: 'USD', range, group: 'brands' }).parts.find(row => row.key === '51')?.label)
    .toBe('Black & Decker');
});

test('by brand, the sales of every day in the period add up and one before or after it is not counted', () => {
  // Each day sells its own number of times what brandedOrders does; only days 5 and 6 together make five.
  const times: Record<number, number> = { 4: 1, 5: 2, 6: 3, 7: 7 };
  const on = (day: number): PosOrder => ({ ...brandedOrders[0], id: `day-${day}`, createdAt: new Date(2026, 9, day, 9, 15).toISOString(),
    lines: brandedOrders[0].lines.map(line => ({ ...line, quantity: line.quantity * times[day], netMinor: line.netMinor * times[day] })) });
  const days = { from: '2026-10-05', to: '2026-10-06' };
  expect(categoryFigures([on(4), on(5), on(6), on(7)], branded, { currency: 'USD', range: days, group: 'brands' })).toEqual({
    parts: [
      { key: '52', label: 'Zeta', amountMinor: 5250, quantity: 15 },
      { key: '51', label: 'Acme', amountMinor: 2500, quantity: 10 },
      { key: 'nobrand', label: 'No brand', amountMinor: 2000, quantity: 5 },
      { key: 'unknown', label: 'Unknown product', amountMinor: 1000, quantity: 5 },
    ], unknownLines: 2, totalLines: 8,
  });
});

test('with no group given, products that carry brands are still counted by category', () => {
  expect(categoryFigures(brandedOrders, branded, { currency: 'USD', range })).toEqual({
    parts: [
      { key: '20', label: 'Bakery', amountMinor: 1050, quantity: 3 },
      { key: '10', label: 'Coffee', amountMinor: 900, quantity: 3 },
      { key: 'unknown', label: 'Unknown product', amountMinor: 200, quantity: 1 },
    ], unknownLines: 1, totalLines: 4,
  });
});
