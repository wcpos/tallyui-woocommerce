import { expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { Customer, CustomerPatch, CustomerTaxId } from '@tallyui/core';
import { customerSource, type CustomerSource } from '../lib/customers/customer-source';
import { saveSaleAddress, type Addresses } from '../lib/customers/save-sale-address';

const email = 'ann@example.invalid';
const reno: Addresses = { billing: { city: 'Reno', country: 'US', email } };
const leeds: Addresses = { billing: { city: 'Leeds', country: 'GB', email }, shipping: { city: 'Leeds', country: 'GB' } };

type TaxIdLists = Pick<Customer, 'taxIds' | 'unlistedTaxIds'>;
/** Runs the save against a store that holds `stored` for customer 7 (null: it has none). `answer`: what its update answers other than it was sent.
 *  Like the connector, a list sent leaves no ID in `unlistedTaxIds`, unless `answer` has one. */
async function run({ stored, seen = {}, sale, taxIds, answer, live = () => true }: { stored: (Addresses & TaxIdLists) | null; seen?: Addresses; sale?: Addresses;
  taxIds?: { seen: CustomerTaxId[]; sale: CustomerTaxId[] }; answer?: TaxIdLists; live?: () => boolean }) {
  const held: Customer | null = stored && { id: '7', name: 'Ann Lee', email: 'account@example.invalid', ...stored };
  const get = vi.fn(async (_id: string) => held);
  const update = vi.fn(async (_id: string, { seenTaxIds: _seen, ...patch }: CustomerPatch): Promise<Customer> => {
    const { unlistedTaxIds, ...rest } = held!;
    return { ...rest, ...(!patch.taxIds && unlistedTaxIds && { unlistedTaxIds }), ...patch, ...answer };
  });
  const result = await saveSaleAddress({ source: { get, update }, customerId: '7', seen, sale, taxIds, live });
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

const de: CustomerTaxId = { type: 'eu_vat', value: 'DE123456789', country: 'DE' };
const fr: CustomerTaxId = { type: 'eu_vat', value: 'FR12345678901', country: 'FR' };
const ref: CustomerTaxId = { type: 'other', value: 'REF-77', label: 'Member' };
const digits: CustomerTaxId = { type: 'other', value: '123456789' };
const [n123, n999, ab123] = ['123', '999', 'AB123'].map((value): CustomerTaxId => ({ type: 'other', value, label: 'Member' }));
const oslo: Addresses = { billing: { city: 'Oslo', country: 'NO', email } };
type Run = Parameters<typeof run>[0];

test.each<[string, Run, CustomerPatch]>([
  ['row 1: an ID added, and no address is sent', { stored: { ...reno, taxIds: [de, ref] }, taxIds: { seen: [de, ref], sale: [de, ref, fr] } },
    { taxIds: [de, ref, fr], seenTaxIds: [de, ref] }],
  ['row 2: every ID removed', { stored: { taxIds: [de, ref] }, taxIds: { seen: [de, ref], sale: [] } }, { taxIds: [], seenTaxIds: [de, ref] }],
  ['row 6: an unlisted ID that is on the sale', { stored: { taxIds: [de], unlistedTaxIds: [ref] }, taxIds: { seen: [de], sale: [de, ref] } },
    { taxIds: [de, ref], seenTaxIds: [de, ref] }],
  ['row 8: a type changed alone', { stored: { taxIds: [de] }, taxIds: { seen: [de], sale: [{ type: 'other', value: de.value }] } },
    { taxIds: [{ type: 'other', value: de.value }], seenTaxIds: [de] }],
  ['row 9: a label removed alone', { stored: { taxIds: [ref] }, taxIds: { seen: [ref], sale: [{ type: 'other', value: 'REF-77' }] } },
    { taxIds: [{ type: 'other', value: 'REF-77' }], seenTaxIds: [ref] }],
  ['row 10: the address and the IDs go in one update', { stored: { ...reno, taxIds: [de] }, seen: reno, sale: leeds, taxIds: { seen: [de], sale: [fr] } },
    { ...leeds, taxIds: [fr], seenTaxIds: [de] }],
  ['row 13: an address the store already holds is not sent with the IDs', { stored: { ...leeds, taxIds: [de] }, seen: reno, sale: leeds, taxIds: { seen: [de], sale: [fr] } },
    { taxIds: [fr], seenTaxIds: [de] }],
  ['row 27: a number that is another one with letters in front', { stored: { taxIds: [n123, n999] }, taxIds: { seen: [n123, n999], sale: [n123, ab123] } },
    { taxIds: [n123, ab123], seenTaxIds: [n123, n999] }],
  ['row 43: an unlisted ID removed alone', { stored: { taxIds: [de], unlistedTaxIds: [ref] }, taxIds: { seen: [de, ref], sale: [de] } },
    { taxIds: [de], seenTaxIds: [de, ref] }],
])('81u %s', async (_, options, patch) => {
  const { result, update } = await run(options);
  expect(update.mock.calls).toStrictEqual([['7', patch]]);
  expect(result).toMatchObject({ status: 'saved', customer: { id: '7', taxIds: patch.taxIds } });
});

test.each<[string, Run, string]>([
  ['row 3: a listed ID the sale never had', { stored: { taxIds: [de, ref] }, taxIds: { seen: [de], sale: [de, fr] } }, 'taxIds'],
  ['row 4: an unlisted ID', { stored: { taxIds: [de], unlistedTaxIds: [ref] }, taxIds: { seen: [de], sale: [de, fr] } }, 'taxIdsHidden'],
  ['row 5: a list the till refuses to show', { stored: { taxIds: [ref, ref] }, taxIds: { seen: [], sale: [de] } }, 'taxIdsHidden'],
  ['row 11: another address keeps the IDs back too', { stored: { ...reno, taxIds: [de] }, seen: oslo, sale: leeds, taxIds: { seen: [de], sale: [fr] } }, 'different'],
  ['row 12: an unseen ID keeps the address back too', { stored: { ...reno, taxIds: [de, ref] }, seen: reno, sale: leeds, taxIds: { seen: [de], sale: [fr] } }, 'taxIds'],
  ['row 25: a seen number under another type', { stored: { taxIds: [digits, de] }, taxIds: { seen: [digits], sale: [] } }, 'taxIds'],
  ['row 26: the same without a country', { stored: { taxIds: [digits, { type: 'eu_vat', value: '123456789' }] }, taxIds: { seen: [digits], sale: [] } }, 'taxIds'],
  ['row 44: seen digits without a country are not a British number', { stored: { taxIds: [{ type: 'eu_vat', value: 'GB123456789' }] },
    taxIds: { seen: [{ type: 'eu_vat', value: '123456789' }], sale: [] } }, 'taxIds'],
  ['row 15: the cashier left during the read', { stored: { taxIds: [de] }, taxIds: { seen: [de], sale: [fr] }, live: () => false }, 'left'],
])('81u %s: nothing is written', async (_, options, status) => {
  const { result, update } = await run(options);
  expect(result).toEqual({ status });
  expect(update).not.toHaveBeenCalled();
});

test.each([
  ['row 7: the same number with spaces, a prefix and small letters', '123456789', 'de 123 456 789'],
  ['row 28: a number the store has put the country in front of', de.value, '123456789'],
])('81u %s needs no write', async (_, value, typed) => {
  const { result, held, update } = await run({ stored: { taxIds: [{ ...de, value }] }, taxIds: { seen: [], sale: [{ type: 'eu_vat', value: typed, country: 'de' }] } });
  expect(result).toEqual({ status: 'saved', customer: held });
  expect(update).not.toHaveBeenCalled();
});

const gb = (value: string, country?: string): CustomerTaxId => ({ type: 'gb_vat', value, ...(country && { country }) });
test('81u row 36: a GB number typed without a country is the one the store has put GB in front of', async () => {
  const taxIds = [gb('GB123456789', 'GB')], sale = [gb('123456789')];
  const { result, held, update } = await run({ stored: { taxIds }, taxIds: { seen: [], sale }, answer: { taxIds } });
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: sale, seenTaxIds: taxIds }]]);
  expect(result).toEqual({ status: 'saved', customer: held });
});

test('81u row 37: another GB number is not, and nothing is written', async () => {
  const { result, update } = await run({ stored: { taxIds: [gb('GB999999999', 'GB')] }, taxIds: { seen: [], sale: [gb('123456789')] } });
  expect(result).toEqual({ status: 'taxIds' });
  expect(update).not.toHaveBeenCalled();
});

test.each<[string, CustomerTaxId[], TaxIdLists]>([
  ['row 14: in its list', [], { taxIds: [de] }],
  ['row 14b: in another field', [fr], { taxIds: [fr], unlistedTaxIds: [de] }],
])('81u %s: an ID the store still holds after the update is told', async (_, sale, answer) => {
  const { result, held, update } = await run({ stored: { taxIds: [de] }, taxIds: { seen: [de], sale }, answer });
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: sale, seenTaxIds: [de] }]]);
  expect(result).toEqual({ status: 'kept', customer: { ...held, ...answer } });
});

test('81u row 29: one of two IDs with the same digits that the store did not take is told', async () => {
  const sale: CustomerTaxId[] = [{ type: 'eu_vat', value: '12345678', country: 'DK' }, { type: 'eu_vat', value: '1234 5678', country: 'FI' }];
  const { result, update } = await run({ stored: {}, taxIds: { seen: [], sale }, answer: { taxIds: [{ ...sale[0]!, value: 'DK12345678' }] } });
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: sale, seenTaxIds: [] }]]);
  expect(result.status).toBe('kept');
});

const vat = (value: string, country: string): CustomerTaxId => ({ type: 'eu_vat', value, country });
test.each<[string, CustomerTaxId[], CustomerTaxId[], string]>([
  ['row 38: one dropped and another one held with the same digits', [vat('12345678', 'DK'), vat('1234 5678', 'FI')],
    [vat('DK12345678', 'DK'), vat('LU12345678', 'LU')], 'kept'],
  ['row 39: the same IDs in another order, as the store writes them', [vat('123 456 789', 'DE'), { type: 'other', value: 'ref-77' }],
    [{ type: 'other', value: 'REF-77' }, de], 'saved'],
  ['row 40: the same digits under another type', [digits], [de], 'kept'],
  ['row 40b: the same number under another type', [{ type: 'other', value: de.value }], [de], 'kept'],
])('81u the answer is compared one ID to one. %s', async (_, sale, taxIds, status) => {
  const { result, held, update } = await run({ stored: {}, taxIds: { seen: [], sale }, answer: { taxIds } });
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: sale, seenTaxIds: [] }]]);
  expect(result).toEqual({ status, customer: { ...held, taxIds } });
});

// The limit of TallyUI#3542, over the real connector: it does not report a tax field that another plugin cut down to the digits of a listed ID,
// so the store writes the whole number back and nobody is told. When #3542 is fixed, row 41 must read like row 42.
test.each<[string, string, string, CustomerTaxId[][]]>([
  ['row 41: a field without its country letters is written over (the limit)', '123456789', 'saved', [[de, fr]]],
  ['row 42: a field with another number keeps the IDs back', '987654321', 'taxIdsHidden', []],
])('81u %s', async (_, field, status, sent) => {
  const row = (taxIds: CustomerTaxId[], number: string) => ({ id: 7, first_name: 'Ann', last_name: 'Lee', tax_ids: taxIds, meta_data: [
    { key: '_woocommerce_pos_uuid', value: '0b9f3c52-6d1e-4a87-9c34-5e2f7a18d063' }, { key: 'billing_vat_number', value: number }] });
  const posted: CustomerTaxId[][] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call = `${init?.method} ${input}`;
    if (call === 'GET https://shop.example/customers?include=7&per_page=1&role=all') return Response.json([row([de], field)]);
    if (call !== 'POST https://shop.example/push/customers') throw new Error(`Not scripted: ${call}`);
    const taxIds: CustomerTaxId[] = JSON.parse(String(init?.body)).payload.tax_ids;
    posted.push(taxIds);
    return Response.json({ document: row(taxIds, de.value) });
  };
  const source = customerSource(createWooCommerceConnector(), () => ({ connectorId: 'woocommerce', baseUrl: 'https://shop.example', headers: {}, fetch }));
  const result = await saveSaleAddress({ source: source as Required<CustomerSource>, customerId: '7', seen: {}, taxIds: { seen: [de], sale: [de, fr] }, live: () => true });
  expect(result.status).toBe(status);
  expect(posted).toEqual(sent);
});
