import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CheckoutIdentity } from '../components/checkout-identity';
import { classesOf, propsOf } from './classes-of';

type Order = ComponentProps<typeof CheckoutIdentity>['order'];
// Tokyo is UTC+9 all year: the clock stands at Tuesday 10 November 2026, 21:00 there.
const zone = 'Asia/Tokyo';
const createdAt = '2026-11-10T05:41:00.000Z';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-10T12:00:00.000Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = (order: Partial<Order> = {}, openedAt?: string) =>
  render(<CheckoutIdentity order={{ customer: null, createdAt, ...order }} openedAt={openedAt} zone={zone} />);

const ada = { firstName: 'Ada', lastName: 'Lovelace' };
const grace = { firstName: 'Grace', lastName: 'Hopper' };

test.each<[string, Partial<Order>, string]>([
  ['no customer', {}, 'Guest'],
  ['a customer with a name only', { customer: { id: '7', name: 'Shop Account' } }, 'Shop Account'],
  ['a customer with a billing person', { customer: { id: '7', name: 'Shop Account', billing: ada } }, 'Ada Lovelace'],
  ["the sale's own billing person over the customer's",
    { customer: { id: '7', name: 'Shop Account', billing: ada }, addresses: { billing: grace } }, 'Grace Hopper'],
  ['no customer and a typed billing person', { addresses: { billing: grace } }, 'Grace Hopper'],
  ['a customer with an empty name and an e-mail', { customer: { id: '7', name: '', email: 'ada@example.com' } }, 'ada@example.com'],
  ['a customer with an id only', { customer: { id: '7', name: '' } }, 'ID: 7'],
  ["the sale's own addresses are empty", { customer: { id: '7', name: 'Shop Account' }, addresses: {} }, 'Shop Account'],
])('I-1 the customer: %s', (_case, order, text) => {
  show(order);
  expect(screen.getByTestId('checkout-ledger-customer').textContent).toBe(text);
});

test.each<[string, string | undefined, string]>([
  ['opened today', '2026-11-10T00:05:00.000Z', 'Today · 09:05'],
  ['opened yesterday', '2026-11-09T05:30:00.000Z', 'Yesterday · 14:30'],
  ['opened on an earlier day', '2026-11-07T05:41:00.000Z', 'Sat 7 Nov · 14:41'],
  ["not parked before: the order's createdAt", undefined, 'Today · 14:41'],
  // 9 November 16:30 in UTC, yesterday there, plus 9 hours is 10 November 01:30 in Tokyo.
  ["another day in the store's zone than in UTC", '2026-11-09T16:30:00.000Z', 'Today · 01:30'],
])('I-2 the time: %s', (_case, openedAt, label) => {
  // Every row with an openedAt also shows that it wins: none of them has the time of createdAt and its day.
  show({}, openedAt);
  expect(screen.getByTestId('checkout-ledger-time').textContent).toBe(` · ${label}`);
});

test('I-3 an unreadable time is not drawn, nor its dot', () => {
  show({}, 'not a date');
  expect(screen.queryByTestId('checkout-ledger-time')).toBeNull();
  expect(screen.getByTestId('checkout-ledger-header').textContent).toBe('Guest');
});

test('I-4 a long name is cut and the time stays', () => {
  show();
  expect(classesOf('checkout-ledger-customer')).toEqual(expect.arrayContaining(['min-w-0', 'shrink']));
  expect(classesOf('checkout-ledger-time')).toContain('shrink-0');
  expect(classesOf('checkout-ledger-time')).not.toContain('shrink');
  for (const id of ['checkout-ledger-customer', 'checkout-ledger-time']) expect(propsOf(id)[0]).toMatchObject({ numberOfLines: 1 });
});
