import { expect, test } from 'vitest';
import { orderIdentity } from './order-identity';

const now = new Date(2026, 9, 15, 12, 0);
const known = { store: { id: '3', name: 'Main shop' }, cashiers: [{ id: '2', name: 'Paul' }, { id: '5', name: 'Ann' }] };
const order = { placedAt: new Date(2026, 9, 15, 10, 51).toISOString(), storeId: '3', cashierId: '2', createdVia: 'woocommerce-pos' };
const line = (overrides: Partial<Parameters<typeof orderIdentity>[0]> = {}) => orderIdentity({ ...order, ...overrides }, known, now);

test('the line says when, where, who and via', () => {
  expect(line()).toBe('Today · 10:51 · Main shop · Paul · POS');
});

test('store id 0 and no store id both leave the store out', () => {
  expect(line({ storeId: '0' })).toBe('Today · 10:51 · Paul · POS');
  expect(line({ storeId: undefined })).toBe('Today · 10:51 · Paul · POS');
});

test('another store shows its id', () => {
  expect(line({ storeId: '9' })).toBe('Today · 10:51 · 9 · Paul · POS');
});

test('every cashier this device knows shows their own name', () => {
  expect(line({ cashierId: '2' })).toBe('Today · 10:51 · Main shop · Paul · POS');
  expect(line({ cashierId: '5' })).toBe('Today · 10:51 · Main shop · Ann · POS');
});

test('a cashier this device does not know shows by number, never as the signed-in one', () => {
  expect(line({ cashierId: '7' })).toBe('Today · 10:51 · Main shop · Cashier #7 · POS');
});

test('cashier 0 and no cashier are left out', () => {
  expect(line({ cashierId: '0' })).toBe('Today · 10:51 · Main shop · POS');
  expect(line({ cashierId: undefined })).toBe('Today · 10:51 · Main shop · POS');
});

test('with no known names both show by id', () => {
  expect(orderIdentity(order, {}, now)).toBe('Today · 10:51 · 3 · Cashier #2 · POS');
});

test.each([
  ['woocommerce-pos', 'POS'], ['checkout', 'Online Store'], ['admin', 'WP Admin'], ['subscription', 'subscription'], [undefined, 'Unknown'],
])('created via %s reads %s', (createdVia, word) => {
  expect(line({ createdVia })).toBe(`Today · 10:51 · Main shop · Paul · ${word}`);
});
