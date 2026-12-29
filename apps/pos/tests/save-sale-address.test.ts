import { expect, test, vi } from 'vitest';
import type { Customer, CustomerPatch } from '@tallyui/core';
import { saveSaleAddress, type Addresses } from '../lib/customers/save-sale-address';

const email = 'ann@example.invalid';
const reno: Addresses = { billing: { city: 'Reno', country: 'US', email } };
const leeds: Addresses = { billing: { city: 'Leeds', country: 'GB', email }, shipping: { city: 'Leeds', country: 'GB' } };

/** Runs the save against a store that holds `stored` for customer 7 (null: it has none). */
async function run({ stored, seen, sale, live = () => true }: { stored: Addresses | null; seen: Addresses; sale: Addresses; live?: () => boolean }) {
  const held: Customer | null = stored && { id: '7', name: 'Ann Lee', email: 'account@example.invalid', ...stored };
  const get = vi.fn(async (_id: string) => held);
  const update = vi.fn(async (_id: string, patch: CustomerPatch): Promise<Customer> => ({ ...held!, ...patch }));
  const result = await saveSaleAddress({ source: { get, update }, customerId: '7', seen, sale, live });
  expect(get.mock.calls).toEqual([['7']]);
  return { result, held, update };
}

test('81b row 1: the address the store still holds is replaced by the sale\'s, with the stored billing email and no other field', async () => {
  const { result, update } = await run({ stored: reno, seen: reno, sale: leeds });
  expect(update.mock.calls).toStrictEqual([['7', { billing: { city: 'Leeds', country: 'GB', email }, shipping: { city: 'Leeds', country: 'GB' } }]]);
  expect(result).toMatchObject({ status: 'saved', customer: { name: 'Ann Lee', ...leeds } });
});

test('81b row 2: a profile address the till never showed is not wiped by a postcode', async () => {
  const { result, update } = await run({ stored: { billing: { address1: '1 High St' } }, seen: {}, sale: { billing: { postcode: '89501' }, shipping: { postcode: '89501' } } });
  expect(result).toEqual({ status: 'different' });
  expect(update).not.toHaveBeenCalled();
});

test('81b row 3: a profile with no address takes the one typed', async () => {
  const { result, update } = await run({ stored: {}, seen: {}, sale: { billing: { city: 'Leeds' }, shipping: { city: 'Leeds' } } });
  expect(result.status).toBe('saved');
  expect(update.mock.calls).toStrictEqual([['7', { billing: { city: 'Leeds' }, shipping: { city: 'Leeds' } }]]);
});

test('81b row 4: an address changed elsewhere since the customer was picked stays', async () => {
  const { result, update } = await run({ stored: { billing: { city: 'Oslo', country: 'NO', email } }, seen: reno, sale: leeds });
  expect(result).toEqual({ status: 'different' });
  expect(update).not.toHaveBeenCalled();
});

test('81b row 5: a stored shipping address the till did not show stays too', async () => {
  const { result, update } = await run({ stored: { ...reno, shipping: { city: 'Elko', country: 'US' } }, seen: reno, sale: leeds });
  expect(result).toEqual({ status: 'different' });
  expect(update).not.toHaveBeenCalled();
});

test('81b row 6: a profile that already holds the sale\'s address is saved without a write', async () => {
  const { result, held, update } = await run({ stored: leeds, seen: reno, sale: leeds });
  expect(result).toEqual({ status: 'saved', customer: held });
  expect(update).not.toHaveBeenCalled();
});

test('81b row 7: a cleared company and a cleared shipping address are left out, and shipping is still given', async () => {
  const stored: Addresses = { billing: { company: 'Acme', city: 'Reno', email }, shipping: { city: 'Elko' } };
  const { result, update } = await run({ stored, seen: stored, sale: { billing: { company: '', city: 'Reno', email } } });
  expect(result.status).toBe('saved');
  expect(update.mock.calls).toStrictEqual([['7', { billing: { city: 'Reno', email }, shipping: {} }]]);
});

test('81b row 8: another stored email is no other address, and is the one kept; a customer the store lost is gone', async () => {
  const stored: Addresses = { billing: { ...reno.billing, email: 'new@example.invalid' } };
  const changed = await run({ stored, seen: reno, sale: leeds });
  expect(changed.result.status).toBe('saved');
  expect(changed.update.mock.calls[0]![1].billing).toStrictEqual({ city: 'Leeds', country: 'GB', email: 'new@example.invalid' });
  const lost = await run({ stored: null, seen: reno, sale: leeds });
  expect(lost.result).toEqual({ status: 'gone' });
  expect(lost.update).not.toHaveBeenCalled();
});

test('81e: a cashier who left while the customer was read writes nothing', async () => {
  let here = true;
  const reading = run({ stored: reno, seen: reno, sale: leeds, live: () => here });
  here = false;
  const { result, update } = await reading;
  expect(result).toEqual({ status: 'left' });
  expect(update).not.toHaveBeenCalled();
});
