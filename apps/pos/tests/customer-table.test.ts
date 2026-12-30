import { expect, test } from 'vitest';
import type { Customer } from '@tallyui/core';
import { DEFAULT_CUSTOMER_SORT, customerInitials, sortCustomers, storeSort } from '../lib/customers/customer-table';
import { nextSort } from '../lib/table-sort';

test('initials take the first and last word, two letters of one word, and ? for none', () => {
  expect(customerInitials({ name: 'Gee Four' })).toBe('GF');
  expect(customerInitials({ name: 'ada king lovelace' })).toBe('AL');
  expect(customerInitials({ name: 'Cher' })).toBe('CH');
  expect(customerInitials({ name: '   ' })).toBe('?');
});

test('initials use the email local part when the name is the email', () => {
  expect(customerInitials({ name: 'z@example.invalid', email: 'z@example.invalid' })).toBe('Z');
  expect(customerInitials({ name: 'zed@example.invalid', email: 'zed@example.invalid' })).toBe('ZE');
});

const byLastName: Customer[] = [
  { id: '10', name: 'b', lastName: 'lovelace' },
  { id: '2', name: 'a', lastName: 'Lovelace' },
  { id: '3', name: 'c', lastName: 'Brown' },
  { id: '4', name: 'd' },
];

test('customers sort by last name ascending by default, ignoring case, then by id', () => {
  const list = [...byLastName];
  expect(sortCustomers(list, DEFAULT_CUSTOMER_SORT).map(c => c.id)).toEqual(['4', '3', '2', '10']);
  expect(list.map(c => c.id)).toEqual(['10', '2', '3', '4']);
});

test('descending reverses the order, tie-break included', () => {
  expect(sortCustomers(byLastName, { field: 'last_name', direction: 'desc' }).map(c => c.id)).toEqual(['10', '2', '3', '4']);
});

test('first name and email sort by their own field', () => {
  expect(sortCustomers([{ id: '1', name: 'x', firstName: 'Cy' }, { id: '2', name: 'y', firstName: 'ada' }],
    { field: 'first_name', direction: 'asc' }).map(c => c.id)).toEqual(['2', '1']);
  expect(sortCustomers([{ id: '1', name: 'x', email: 'b@x.invalid' }, { id: '2', name: 'y', email: 'a@x.invalid' }],
    { field: 'email', direction: 'asc' }).map(c => c.id)).toEqual(['2', '1']);
});

test('pressing the sorted column flips it and another column starts ascending', () => {
  expect(nextSort({ field: 'last_name', direction: 'asc' }, 'last_name')).toEqual({ field: 'last_name', direction: 'desc' });
  expect(nextSort({ field: 'last_name', direction: 'desc' }, 'last_name')).toEqual({ field: 'last_name', direction: 'asc' });
  expect(nextSort({ field: 'last_name', direction: 'desc' }, 'email')).toEqual({ field: 'email', direction: 'asc' });
});

// v2 customers/index.tsx:51-60: id and date_created_gmt are sort fields.
test('id sorts numerically: 9 before 10, descending reverses', () => {
  const list: Customer[] = [{ id: '10', name: 'a' }, { id: '9', name: 'b' }, { id: '100', name: 'c' }];
  expect(sortCustomers(list, { field: 'id', direction: 'asc' }).map(c => c.id)).toEqual(['9', '10', '100']);
  expect(sortCustomers(list, { field: 'id', direction: 'desc' }).map(c => c.id)).toEqual(['100', '10', '9']);
});

test('date created sorts by time with no date first ascending, and descending reverses', () => {
  const list: Customer[] = [
    { id: '1', name: 'newest', createdAt: '2026-10-06T03:10:29Z' },
    { id: '2', name: 'oldest', createdAt: '2023-08-21T12:00:00Z' },
    { id: '3', name: 'none' },
    { id: '4', name: 'newer', createdAt: '2025-01-02T00:00:00Z' },
  ];
  expect(sortCustomers(list, { field: 'date_created_gmt', direction: 'asc' }).map(c => c.name)).toEqual(['none', 'oldest', 'newer', 'newest']);
  expect(sortCustomers(list, { field: 'date_created_gmt', direction: 'desc' }).map(c => c.name)).toEqual(['newest', 'newer', 'oldest', 'none']);
});

test.each([
  ['date_modified_gmt', 'modifiedAt'], ['date_created_gmt', 'createdAt'],
] as const)('%s sorts a date that cannot be read like a missing one', (field, key) => {
  const list: Customer[] = [
    { id: '1', name: 'a', [key]: '2026-01-01T00:00:00Z' },
    { id: '2', name: 'b', [key]: '0000-00-00T00:00:00Z' },
    { id: '3', name: 'c', [key]: '2023-01-01T00:00:00Z' },
  ];
  expect(sortCustomers(list, { field, direction: 'asc' }).map(c => c.id)).toEqual(['2', '3', '1']);
  expect(sortCustomers(list, { field, direction: 'desc' }).map(c => c.id)).toEqual(['1', '3', '2']);
});

const SORTS = ['first_name', 'last_name', 'email', 'date_created'];
test.each([
  ['first_name', 'first_name'], ['last_name', 'last_name'], ['email', 'email'], ['date_created_gmt', 'date_created'],
] as const)("%s is the store's %s, both ways, and nothing when the store does not list it", (field, name) => {
  expect(storeSort({ field, direction: 'asc' }, SORTS)).toEqual({ field: name, dir: 'asc' });
  expect(storeSort({ field, direction: 'desc' }, SORTS)).toEqual({ field: name, dir: 'desc' });
  expect(storeSort({ field, direction: 'asc' }, SORTS.filter(other => other !== name))).toBeUndefined();
  expect(storeSort({ field, direction: 'asc' })).toBeUndefined();
});

test.each(['role', 'username', 'date_modified_gmt'] as const)('the store never sorts by %s, even when it lists the name', field => {
  for (const direction of ['asc', 'desc'] as const) {
    expect(storeSort({ field, direction }, SORTS)).toBeUndefined();
    expect(storeSort({ field, direction }, [...SORTS, field])).toBeUndefined();
  }
});

// 4 has no value; 10 and 9 are equal, so their ids decide. Each field gives its own order.
const byNewFields: Customer[] = [
  { id: '10', name: 'a', role: 'customer', username: 'Mia', modifiedAt: '2023-08-21T12:00:00Z' },
  { id: '3', name: 'b', role: 'Subscriber', username: 'ada', modifiedAt: '2025-01-02T00:00:00Z' },
  { id: '4', name: 'c' },
  { id: '7', name: 'd', role: 'Author', username: 'Zed', modifiedAt: '2026-10-06T03:10:29Z' },
  { id: '9', name: 'e', role: 'Customer', username: 'mia', modifiedAt: '2023-08-21T12:00:00Z' },
];
test.each([
  ['role', ['4', '7', '9', '10', '3']],
  ['username', ['4', '3', '9', '10', '7']],
  ['date_modified_gmt', ['4', '9', '10', '3', '7']],
] as const)('%s sorts a missing value first, equal ones by id, and descending reverses', (field, up) => {
  expect(sortCustomers(byNewFields, { field, direction: 'asc' }).map(c => c.id)).toEqual(up);
  expect(sortCustomers(byNewFields, { field, direction: 'desc' }).map(c => c.id)).toEqual([...up].reverse());
});

test('the store never sorts by id', () => {
  expect(storeSort({ field: 'id', direction: 'asc' }, SORTS)).toBeUndefined();
  expect(storeSort({ field: 'id', direction: 'desc' }, [...SORTS, 'id'])).toBeUndefined();
});
