import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import type { Customer, OrderEditSnapshot } from '@tallyui/core';
import { addPosOrderCollection, type PosOrder } from '@tallyui/pos';
import { refreshBuyer, storeBuyer } from '../lib/orders/store-buyer';

addRxPlugin(RxDBMigrationSchemaPlugin);

const now = '2026-12-28T10:00:00.000Z';
const vera = { id: '7', name: 'Vera Vat', email: 'vera@example.invalid' };
const ids = [{ type: 'eu_vat', value: 'GB123', label: 'VAT' }, { type: 'other', value: '456', label: 'Member' }];
const sale: PosOrder = {
  id: 'sale', createdAt: now, updatedAt: now, currency: 'USD', pricesIncludeTax: false,
  lines: [], payments: [], subtotalMinor: 300, discountMinor: 0, taxMinor: 0, totalMinor: 300,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: 'command',
  syncStatus: 'applied', serverRefs: { orderId: '901', totalMinor: 300 },
  customer: { ...vera, billing: { firstName: 'Vera' }, shipping: { city: 'York' }, taxIds: ids, taxIdSource: 'customer' },
};
const same = { id: '7', label: 'Vera' }, other = { id: '12', label: '#12' }, guest = { id: null, label: 'Guest' };
const billing = { firstName: 'Tess', lastName: 'Town', company: 'Town Ltd', address1: '12 Road', address2: 'Floor 1',
  city: 'Bath', state: 'Somerset', postcode: 'BA1', country: 'GB', phone: '123' };
const shipping = { firstName: 'Sam', lastName: 'Ship', city: 'London' };
const email = 'tess@example.invalid';
const full = { customer: other, billingAddress: { ...billing, email }, shippingAddress: { ...shipping, email: 'other', address2: '' } };
const tess = { id: '12', name: 'Tess Town', email, billing, shipping };
const omitted: PosOrder = { ...sale, localWarnings: [{ code: 'customer_omitted', field: 'id' }] };
const replacement = [{ type: 'eu_vat', value: '789', country: 'GB', label: 'Tax number' }];
const guestSale = { ...sale, customer: { name: vera.name, email: vera.email, taxIds: ids } };
const veraBilling = { firstName: 'Vera', lastName: 'Vat' };
const vat = { company: 'Vat Ltd' }, town = { company: 'Town Ltd' };
const guestVera = { ...guestSale.customer, billing: { ...veraBilling, ...vat } };
const sent: PosOrder = { ...sale, customer: guestVera, sentVersion: 12 };
const unsent: PosOrder = { ...sent, sentVersion: 3 };
const registered = { ...guestVera, id: vera.id };
const cleared = { customer: guest, billingAddress: { ...vat, email: vera.email } };
const changed = { customer: guest, billingAddress: { ...town, email } };
const emailOnly = { customer: guest, billingAddress: { email: vera.email } };
const empty = { customer: guest, billingAddress: {}, taxIds: [] };
const coupon = { code: 'save', couponId: '301', discountMinor: 50, discountTaxMinor: 0 };
const couponSale: PosOrder = { ...sent, sentVersion: 16, coupons: [coupon] };
const sam = { name: 'Sam Ship', email: vera.email, shipping, taxIds: ids };
const bareVera: PosOrder = { ...unsent, customer: { name: vera.name, taxIds: ids } };
const samAnswer = { ...cleared, shippingAddress: shipping };
const samBuyer = { billing: vat, email: vera.email, shipping };
const olga = { firstName: 'Olga', lastName: 'Other' };
const shippingChanges = [
  { action: 'cleared', shippingAddress: {}, expected: { billing: vat, email: vera.email }, registeredName: {} },
  { action: 'changed', shippingAddress: olga, expected: { billing: vat, email: vera.email, shipping: olga },
    registeredName: { name: 'Olga Other' } },
];
const walkIn: PosOrder = { ...sale, customer: null, sentVersion: 4 };
const veraAnswer = { customer: guest, billingAddress: { ...veraBilling, email: vera.email } };
const veraBuyer = { billing: veraBilling, email: vera.email };
const leftOut: PosOrder = { ...sale, sentVersion: 12, localWarnings: omitted.localWarnings, customer: null };
const allEmpty = { ...empty, shippingAddress: {} };
const veraTown = { name: vera.name, billing: town };
// A guest with nothing but an address, which a sale with a code-only coupon does not send.
const typed: PosOrder = { ...couponSale, customer: { billing: town } };
const earlier: PosOrder = { ...walkIn, customer: { ...veraBuyer, name: vera.name } };

const cases: [string, PosOrder, OrderEditSnapshot, PosOrder['customer']][] = [
  ['another buyer, only allowed non-empty address parts', sale, full, tess],
  ['same id, changed billing name', sale, { customer: same, billingAddress: billing },
    { id: vera.id, name: 'Tess Town', billing, taxIds: ids }],
  ['same id, no billing or shipping', sale, { customer: same, billingAddress: { email: '', city: '' } },
    { id: vera.id, name: vera.name, taxIds: ids }],
  ['same guest with email', guestSale, { customer: guest, billingAddress: { ...veraBilling, email: vera.email } },
    { ...guestSale.customer, billing: veraBilling }],
  ['another guest without email', guestSale, { customer: guest, billingAddress: billing },
    { billing }],
  ['another guest with email', guestSale, { customer: guest, billingAddress: { ...billing, email } },
    { billing, email }],
  ['guest with empty billing', guestSale, { customer: guest, readOnly: { billingAddress: { value: {}, reason: 'Old' } } },
    { name: vera.name, taxIds: ids }],
  ['guest previously known only by email', { ...sale, customer: { email: vera.email } }, { customer: guest, billingAddress: billing },
    { billing }],
  ['same id and billing name without email', sale, { customer: same, billingAddress: veraBilling },
    { id: vera.id, name: vera.name, billing: veraBilling, taxIds: ids }],
  ['same id without a billing address', sale, { customer: same }, { ...vera, taxIds: ids }],
  ['same id keeps the name ahead of shipping', sale, { customer: same, shippingAddress: shipping }, { ...vera, shipping, taxIds: ids }],
  ['guest with nothing left', sale, { customer: guest, billingAddress: {}, taxIds: [] }, null],
  ['guest with a billing name', sale, { customer: guest, billingAddress: { lastName: 'Town' } },
    { billing: { lastName: 'Town' } }],
  ['another buyer with only a shipping name', sale, { customer: other, shippingAddress: shipping }, { id: '12', name: 'Sam Ship', shipping }],
  ['never the label or the old email', sale, { customer: other }, { id: '12' }],
  ['new numbers', sale, { customer: same, taxIds: replacement }, { ...vera, taxIds: replacement }],
  ['numbers removed', sale, { customer: same, taxIds: [] }, vera],
  ['same numbers retain labels', sale, { customer: same, taxIds: [{ type: 'other', value: '456' }, { type: 'vat', value: '123' }] },
    { ...vera, taxIds: ids }],
  ['older plugin, same buyer', sale, { customer: same }, { ...vera, taxIds: ids }],
  ['older plugin, different buyer', sale, { readOnly: {
    customer: { value: other, reason: 'Old' }, billingAddress: { value: full.billingAddress, reason: 'Old' },
    shippingAddress: { value: shipping, reason: 'Old' },
  } }, tess],
  ['omitted and still empty', omitted, { customer: guest, billingAddress: { email: '' }, taxIds: [] }, omitted.customer],
  ['omitted but now named', omitted, full, tess],
  ['no buyer fields at all', sale, { taxIds: [] }, sale.customer],
  ['sent guest name cleared', sent, cleared,
    { billing: vat, email: vera.email }],
  ['sent guest name cleared with new company and email', sent, changed,
    { billing: town, email }],
  ['sent guest name and tax ids cleared with new company and email', sent, { ...changed, taxIds: [] },
    { billing: town, email }],
  ['a shipping name of a guest stays in the address after the sent name was cleared', sent, { ...cleared, shippingAddress: shipping },
    { billing: vat, email: vera.email, shipping }],
  ['unsent guest name with matching email in another case', unsent,
    { customer: guest, billingAddress: { email: 'Vera@Example.invalid' } },
    { name: vera.name, email: 'Vera@Example.invalid', taxIds: ids }],
  ['unsent guest name with another email', unsent, { customer: guest, billingAddress: { email } },
    { email }],
  ['unsent guest name with another company', unsent, { customer: guest, billingAddress: { ...town, email: vera.email } },
    { billing: town, email: vera.email }],
  ['unsent guest name with matching company alone', unsent, { customer: guest, billingAddress: vat },
    { name: vera.name, billing: vat, taxIds: ids }],
  ['version 10 without a tax address', { ...sent, sentVersion: 10 }, emailOnly,
    guestSale.customer],
  ['version 8 with a billing tax address', { ...sent, sentVersion: 8, taxAddress: 'billing' }, cleared,
    { billing: vat, email: vera.email }],
  ['same id with sent name cleared', { ...sent, customer: registered }, { ...cleared, customer: same },
    { id: vera.id, billing: vat, email: vera.email, taxIds: ids }],
  ['same id with unsent name', { ...unsent, customer: registered }, { ...emailOnly, customer: same },
    { ...vera, taxIds: ids }],
  ['same id without a billing answer for a sent name', { ...sent, customer: registered }, { customer: same },
    { ...vera, taxIds: ids }],
  ['bare guest name never sent', { ...guestSale, sentVersion: 12 }, emailOnly,
    guestSale.customer],
  ['omitted id with sent name cleared', { ...sent, localWarnings: omitted.localWarnings }, empty, null],
  ['omitted id with unsent name', { ...unsent, localWarnings: omitted.localWarnings }, empty, guestVera],
  ['version 16 with a code-only coupon', couponSale, emailOnly, guestSale.customer],
  ['version 16 with a code-only coupon and a billing tax address', { ...couponSale, taxAddress: 'billing' }, cleared,
    { billing: vat, email: vera.email }],
  ['version 16 with coupon lines', { ...couponSale, coupons: [{ ...coupon,
    lines: [{ lineId: '1', discountMinor: 50, discountTaxMinor: 0 }] }] }, cleared,
    { billing: vat, email: vera.email }],
  ['version 16 with a carried coupon without lines', { ...couponSale, coupons: [{ ...coupon, carried: true }] }, cleared,
    { billing: vat, email: vera.email }],
  ['unchanged shipping name keeps guest tax ids', { ...sent, customer: sam },
    { ...emailOnly, shippingAddress: shipping }, { email: vera.email, shipping, taxIds: ids }],
  ['clearing shipping keeps a guest name absent from both addresses',
    { ...sent, customer: { name: vera.name, shipping, taxIds: ids } },
    { customer: guest, billingAddress: {}, shippingAddress: {} }, bareVera.customer],
  ['omitted customer with sent shipping name cleared',
    { ...omitted, sentVersion: 12, customer: { name: 'Sam Ship', shipping } }, { ...empty, shippingAddress: {} }, null],
  ['known limit: a new email replaces a guest without email', bareVera,
    { customer: guest, billingAddress: { email } }, { email }],
  ['known limit: a new company replaces a guest without email', bareVera,
    { customer: guest, billingAddress: town }, { billing: town }],
  ['same id with another name than the billing name that was cleared', { ...sent, customer: { ...registered, name: 'Vee' } },
    { ...cleared, customer: same }, { id: vera.id, billing: vat, email: vera.email, taxIds: ids }],
  ['omitted customer known only by a sent billing name, now cleared',
    { ...sent, localWarnings: omitted.localWarnings, customer: { billing: veraBilling } }, empty, null],
  ["no shipping address in the answer keeps a guest's shipping name", { ...sent, customer: sam }, emailOnly,
    { name: 'Sam Ship', email: vera.email, taxIds: ids }],
  ["a left-out customer's own name stays when a sent company is cleared", { ...leftOut, customer: veraTown }, allEmpty,
    { name: vera.name }],
  ['a left-out customer sent without the address stays whole', { ...leftOut, sentVersion: 3, customer: veraTown }, allEmpty,
    veraTown],
  ["a guest's address that was not sent stays when the store has none", typed, allEmpty, typed.customer],
  ["a guest's address that was not sent gives way to the store's", typed, { customer: guest, billingAddress: billing }, { billing }],
  ["a guest's address that was sent is the store's to clear", { ...typed, coupons: [] }, allEmpty, null],
  ["a guest's address that was not sent gives way to an email of the store's", typed, emailOnly, { email: vera.email }],
];

test.each(cases)('storeBuyer: %s', (_, held, snapshot, expected) => {
  expect(storeBuyer(held, snapshot)).toStrictEqual(expected);
});

const reads: [string, PosOrder, [OrderEditSnapshot, PosOrder['customer']][]][] = [
  ['a walk-in billing name, then cleared', walkIn, [[veraAnswer, veraBuyer], [emailOnly, { email: vera.email }]]],
  ['a walk-in billing name, then cleared, then the shipping name cleared', walkIn, [
    [{ ...veraAnswer, shippingAddress: shipping }, { ...veraBuyer, shipping }],
    [{ ...emailOnly, shippingAddress: shipping }, { email: vera.email, shipping }],
    [{ ...emailOnly, shippingAddress: {} }, { email: vera.email }]]],
  ['a walk-in billing name, then another company and email', walkIn, [[veraAnswer, veraBuyer], [changed, { billing: town, email }]]],
  ['a walk-in keeps its tax ids under the same billing name', walkIn, [
    [{ ...veraAnswer, taxIds: replacement }, { ...veraBuyer, taxIds: replacement }],
    [veraAnswer, { ...veraBuyer, taxIds: replacement }]]],
  ['a name stored by an earlier build gives way to another guest', earlier,
    [[{ customer: guest, billingAddress: { ...billing, email } }, { billing, email }]]],
  ['known limit: a name stored by an earlier build stays after clearing', earlier,
    [[emailOnly, { name: vera.name, email: vera.email }]]],
  ['known limit: a registered name typed on a sale sent without its addresses stays after clearing',
    { ...sale, sentVersion: 4, customer: { ...vera, taxIds: ids } }, [
      [{ customer: same, billingAddress: { ...olga, email: vera.email } }, { ...vera, name: 'Olga Other', billing: olga, taxIds: ids }],
      [{ ...emailOnly, customer: same }, { ...vera, name: 'Olga Other', taxIds: ids }]]],
  ['a guest known by the shipping name is the same guest under that billing name',
    { ...sent, customer: { shipping, email: vera.email, taxIds: ids } },
    [[{ customer: guest, billingAddress: { firstName: 'Sam', lastName: 'Ship', email: vera.email } },
      { billing: { firstName: 'Sam', lastName: 'Ship' }, email: vera.email, taxIds: ids }]]],
  ['a left-out customer gets a shipping name and a tax id, then both are cleared', leftOut, [
    [{ customer: guest, billingAddress: {}, shippingAddress: shipping, taxIds: replacement }, { shipping, taxIds: replacement }],
    [allEmpty, null]]],
  ['a left-out customer gets a company, then it is cleared', leftOut, [
    [{ customer: guest, billingAddress: town, shippingAddress: {}, taxIds: [] }, { billing: town }],
    [allEmpty, null]]],
  ['known limit: an address the store had stays after clearing on a sale sent without its own', typed, [
    [{ customer: guest, billingAddress: billing }, { billing }],
    [allEmpty, { billing }]]],
  ["a guest's address the store had on a sale sent at version 4, then cleared", walkIn, [
    [{ customer: guest, billingAddress: town }, { billing: town }], [allEmpty, null]]],
  ["a guest's address the store had on a sale sent at version 10, then cleared", { ...walkIn, sentVersion: 10 }, [
    [{ customer: guest, billingAddress: town }, { billing: town }], [allEmpty, null]]],
];

test.each(reads)('storeBuyer reads: %s', (_, held, steps) => {
  let { customer } = held;
  for (const [snapshot, expected] of steps) {
    customer = storeBuyer({ ...held, customer }, snapshot);
    expect(customer).toStrictEqual(expected);
  }
});

test.each(shippingChanges)('storeBuyer: guest shipping name $action on the second read', ({ shippingAddress, expected }) => {
  const customer = storeBuyer(sent, samAnswer);
  expect(customer).toStrictEqual(samBuyer);
  expect(storeBuyer({ ...sent, customer }, { ...cleared, shippingAddress })).toStrictEqual(expected);
});

test('storeBuyer: the same shipping answer twice gives the same guest', () => {
  const customer = storeBuyer(sent, samAnswer);
  expect(customer).toStrictEqual(samBuyer);
  expect(storeBuyer({ ...sent, customer }, samAnswer)).toStrictEqual(customer);
});

test.each(shippingChanges)('storeBuyer: registered shipping name $action on the second read', ({ shippingAddress, expected, registeredName }) => {
  const customer = storeBuyer({ ...sent, customer: registered }, { ...samAnswer, customer: same });
  expect(customer).toStrictEqual({ ...samBuyer, name: 'Sam Ship', id: vera.id, taxIds: ids });
  expect(storeBuyer({ ...sent, customer }, { ...cleared, customer: same, shippingAddress }))
    .toStrictEqual({ ...expected, ...registeredName, id: vera.id, taxIds: ids });
});

test.each<PosOrder>([unsent, { ...couponSale, sentVersion: 6 }])(
  'known limit: a name added and then cleared on a sale sent without its address still prints', held => {
  const customer = storeBuyer(held, { customer: guest, billingAddress: { ...veraBilling, email: vera.email } });
  expect(customer).toStrictEqual({ ...guestSale.customer, billing: veraBilling });
  expect(storeBuyer({ ...held, customer }, emailOnly)).toStrictEqual(guestSale.customer);
});

const heldOlga = { ...vera, name: 'Olga Other', taxIds: ids };
const heldGuest = { name: 'Olga Other', email: vera.email, taxIds: ids };
const noNames = { customer: same, billingAddress: { email: vera.email } };
// Everything but the name differs from the held buyer: only the name may come from here.
const veraAccount: Customer = { id: vera.id, name: vera.name, email: 'account@example.invalid', billing: town, shipping, taxIds: replacement };
type Account = (id: string) => Promise<Customer | null>;
const found: Account = async () => veraAccount;
const accounts: { row: string; held: PosOrder['customer']; sentVersion?: PosOrder['sentVersion']; snapshot: OrderEditSnapshot; account?: Account;
  localWarnings?: PosOrder['localWarnings']; expected: PosOrder['customer']; unread?: boolean; reads: number }[] = [
  { row: '1: no names, the account answers', held: heldOlga, snapshot: noNames,
    expected: { ...heldOlga, name: vera.name }, reads: 1 },
  { row: '2: no names, the account read fails', held: heldOlga, snapshot: noNames, account: async () => { throw new Error('offline'); },
    expected: heldOlga, unread: true, reads: 1 },
  { row: '3: no names, the store has no such account', held: heldOlga, snapshot: noNames, account: async () => null,
    expected: heldOlga, unread: true, reads: 1 },
  { row: '3: no names, the account has an empty name', held: heldOlga, snapshot: noNames, account: async () => ({ ...veraAccount, name: ' ' }),
    expected: heldOlga, unread: true, reads: 1 },
  { row: '4: a billing name', held: heldOlga, snapshot: { customer: same, billingAddress: { ...billing, email: vera.email } },
    expected: { ...heldOlga, name: 'Tess Town', billing }, reads: 0 },
  { row: '5: a shipping name only', held: heldOlga, snapshot: { ...noNames, shippingAddress: shipping },
    expected: { ...heldOlga, shipping }, reads: 0 },
  { row: '6: a guest', held: heldGuest, snapshot: emailOnly, expected: heldGuest, reads: 0 },
  { row: '7: another customer', held: heldOlga, snapshot: { ...noNames, customer: other },
    expected: { id: '12', email: vera.email }, reads: 0 },
  { row: '8: the sent billing name was cleared', held: { ...heldOlga, billing: olga }, sentVersion: 12, snapshot: noNames,
    expected: { id: vera.id, email: vera.email, taxIds: ids }, reads: 0 },
  { row: '11: the store left the customer out and answers a guest', held: heldOlga, localWarnings: omitted.localWarnings,
    snapshot: empty, expected: heldOlga, reads: 0 },
  { row: '12: an answer without any buyer field', held: heldOlga, snapshot: {}, expected: heldOlga, reads: 0 },
  { row: '13: an order the till may not edit names the customer', held: heldOlga, snapshot: { readOnly: {
    customer: { value: same, reason: 'Old' }, billingAddress: { value: { email: vera.email }, reason: 'Old' },
    shippingAddress: { value: {}, reason: 'Old' },
  } }, expected: { ...heldOlga, name: vera.name }, reads: 1 },
];

describe('refreshBuyer', () => {
  let db: RxDatabase, orders: RxCollection<PosOrder>;
  const stored = async () => (await orders.findOne(sale.id).exec(true)).toJSON(true);

  beforeEach(async () => {
    db = await createRxDatabase({ name: `buyer_${crypto.randomUUID()}`, multiInstance: false,
      storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
    orders = await addPosOrderCollection(db);
    await orders.insert(sale);
  });
  afterEach(async () => { vi.restoreAllMocks(); await db.close(); });

  async function hold(customer: PosOrder['customer'], sentVersion: PosOrder['sentVersion'] = 4,
    localWarnings?: PosOrder['localWarnings']) {
    await (await orders.findOne(sale.id).exec(true))
      .incrementalPatch({ customer, sentVersion, ...(localWarnings ? { localWarnings } : {}) });
    return (await orders.findOne(sale.id).exec(true)).toMutableJSON();
  }

  test.each(accounts)('account row $row', async ({ held, sentVersion, localWarnings, snapshot, account = found, expected, unread, reads }) => {
    const read = vi.fn(account);
    expect(await refreshBuyer(orders, await hold(held, sentVersion, localWarnings), async () => snapshot, read))
      .toStrictEqual({ customer: expected, ...(unread ? { accountUnread: true } : {}) });
    expect((await stored()).customer).toStrictEqual(expected);
    expect(read.mock.calls).toEqual(Array.from({ length: reads }, () => [vera.id]));
  });

  test('account row 9: a newer read that finishes while the account is held keeps its buyer', async () => {
    const held = await hold(heldOlga);
    let answer!: (customer: Customer) => void;
    const account = vi.fn<Account>(() => new Promise(resolve => { answer = resolve; }));
    const older = refreshBuyer(orders, held, async () => noNames, account);
    await vi.waitFor(() => expect(account).toHaveBeenCalledOnce());
    await refreshBuyer(orders, held, async () => full, account);
    answer(veraAccount);
    expect(await older).toStrictEqual({ customer: { ...heldOlga, name: vera.name } });
    expect((await stored()).customer).toEqual(tess);
    expect(account).toHaveBeenCalledOnce();
  });

  test("account row 10: the account's name already held leaves the revision alone", async () => {
    const held = await hold({ ...heldOlga, name: vera.name });
    const { revision } = await orders.findOne(sale.id).exec(true);
    const account = vi.fn(found);
    expect(await refreshBuyer(orders, held, async () => noNames, account)).toStrictEqual({ customer: held.customer });
    expect((await orders.findOne(sale.id).exec(true)).revision).toBe(revision);
    expect(account).toHaveBeenCalledOnce();
  });

  test('no account is read when the order is gone or could not be read, and none is missed without the reader', async () => {
    const held = await hold(heldOlga), account = vi.fn(found);
    expect(await refreshBuyer(orders, held, async () => null, account)).toBe('gone');
    await expect(refreshBuyer(orders, held, async () => { throw new Error('offline'); }, account)).rejects.toThrow('offline');
    expect(account).not.toHaveBeenCalled();
    expect(await refreshBuyer(orders, held, async () => noNames)).toStrictEqual({ customer: heldOlga });
  });

  test('a cleared guest name stays off the stored sale after both reads', async () => {
    const row = await orders.findOne(sale.id).exec(true);
    await row.incrementalPatch({ customer: guestVera, sentVersion: 12 });
    const read = async () => cleared;
    await refreshBuyer(orders, sent, read);
    const refreshed = (await orders.findOne(sale.id).exec(true)).toMutableJSON();
    expect(refreshed.customer).toStrictEqual({ billing: vat, email: vera.email });
    await refreshBuyer(orders, refreshed, read);
    expect((await stored()).customer).toStrictEqual({ billing: vat, email: vera.email });
  });

  test("a walk-in's billing name, then cleared, leaves no name on the stored sale", async () => {
    const row = await orders.findOne(sale.id).exec(true);
    await row.incrementalPatch({ customer: null, sentVersion: 4 });
    await refreshBuyer(orders, walkIn, async () => veraAnswer);
    const refreshed = (await orders.findOne(sale.id).exec(true)).toMutableJSON();
    expect(refreshed.customer).toStrictEqual(veraBuyer);
    await refreshBuyer(orders, refreshed, async () => emailOnly);
    expect((await stored()).customer).toStrictEqual({ email: vera.email });
  });

  test.each(shippingChanges)('guest shipping name $action on the stored sale after two reads', async ({ shippingAddress, expected }) => {
    const row = await orders.findOne(sale.id).exec(true);
    await row.incrementalPatch({ customer: guestVera, sentVersion: 12 });
    await refreshBuyer(orders, sent, async () => samAnswer);
    const refreshed = (await orders.findOne(sale.id).exec(true)).toMutableJSON();
    expect(refreshed.customer).toStrictEqual(samBuyer);
    await refreshBuyer(orders, refreshed, async () => ({ ...cleared, shippingAddress }));
    expect((await stored()).customer).toStrictEqual(expected);
  });

  test('reads by store id and changes only customer on the till row', async () => {
    const read = vi.fn(async () => ({ ...full, taxIds: replacement }));
    const customer = { ...tess, taxIds: replacement };
    expect(await refreshBuyer(orders, sale, read)).toEqual({ customer });
    expect(read).toHaveBeenCalledExactlyOnceWith('901');
    expect((await orders.findOne(sale.id).exec(true)).toJSON()).toStrictEqual({ ...sale, customer });
  });

  test('repeating a read that changed the buyer leaves the revision alone', async () => {
    const read = async () => full;
    await refreshBuyer(orders, sale, read);
    const row = await orders.findOne(sale.id).exec(true);
    expect(row.toJSON().customer).toEqual(tess);
    await refreshBuyer(orders, sale, read);
    expect((await orders.findOne(sale.id).exec(true)).revision).toBe(row.revision);
  });

  test('equal content in another key order leaves the revision alone', async () => {
    const row = await orders.findOne(sale.id).exec(true);
    await row.incrementalPatch({ customer: { shipping, billing, email, name: tess.name, id: tess.id } });
    const before = await stored();
    await refreshBuyer(orders, sale, async () => full);
    expect(await stored()).toEqual(before);
  });

  test.each(['pending', 'rejected'] as const)('leaves a row now %s unchanged', async syncStatus => {
    let answer!: (snapshot: OrderEditSnapshot) => void;
    const pending = refreshBuyer(orders, sale, () => new Promise(resolve => { answer = resolve; }));
    await (await orders.findOne(sale.id).exec(true)).incrementalPatch({ syncStatus });
    const before = await stored();
    answer(full);
    await pending;
    expect(await stored()).toEqual(before);
  });

  test('a missing order and a failed read both leave the row unchanged', async () => {
    const before = await stored();
    expect(await refreshBuyer(orders, sale, async () => null)).toBe('gone');
    expect(await stored()).toEqual(before);
    await expect(refreshBuyer(orders, sale, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(await stored()).toEqual(before);
  });

  test('a late answer cannot overwrite a later read', async () => {
    let first!: (snapshot: OrderEditSnapshot) => void;
    const pending = refreshBuyer(orders, sale, () => new Promise(resolve => { first = resolve; }));
    await refreshBuyer(orders, sale, async () => full);
    first({ customer: guest });
    await pending;
    expect((await stored()).customer).toEqual(tess);
  });

  test('a sale that leaves applied just before the write keeps its buyer', async () => {
    const row = await orders.findOne(sale.id).exec(true);
    const modify = row.incrementalModify.bind(row);
    const write = vi.spyOn(row, 'incrementalModify').mockImplementationOnce(async change => {
      await modify(data => ({ ...data, syncStatus: 'rejected' }));
      return modify(change);
    });
    await refreshBuyer(orders, sale, async () => full);
    expect(write).toHaveBeenCalled();
    expect(await stored()).toMatchObject({ customer: sale.customer, syncStatus: 'rejected' });
  });

  test('a newer read that starts just before the write keeps the older answer out', async () => {
    const row = await orders.findOne(sale.id).exec(true);
    const modify = row.incrementalModify.bind(row);
    let answer!: (snapshot: OrderEditSnapshot) => void;
    let newer!: ReturnType<typeof refreshBuyer>;
    const write = vi.spyOn(row, 'incrementalModify').mockImplementationOnce(change => {
      newer = refreshBuyer(orders, sale, () => new Promise(resolve => { answer = resolve; }));
      return modify(change);
    });
    await refreshBuyer(orders, sale, async () => ({ customer: guest }));
    expect(write).toHaveBeenCalled();
    expect((await stored()).customer).toEqual(sale.customer);
    answer(full);
    await newer;
    expect((await stored()).customer).toEqual(tess);
  });

  test('a failed write still gives the receipt the buyer', async () => {
    const row = await orders.findOne(sale.id).exec(true);
    const write = vi.spyOn(row, 'incrementalModify').mockRejectedValueOnce(new Error('full'));
    expect(await refreshBuyer(orders, sale, async () => full)).toEqual({ customer: tess });
    expect(write).toHaveBeenCalledOnce();
    expect((await stored()).customer).toEqual(sale.customer);
  });
});
