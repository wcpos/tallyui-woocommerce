import { createElement } from 'react';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import type { RxJsonSchema } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { ServerCapabilities, StoreSettings } from '@tallyui/core';
import { catalogueEntries, createOrderBuilder, saleTaxContexts, TAX_IDS_INVALID, TaxProvider, useSale } from '@tallyui/pos';
import { saleTaxIds } from '../lib/customers/sale-tax-ids';
import { copiedOrderId, parkCart, parkedCartSchema, parkedCartMigrationStrategies, restoreCart, sameSale } from '../lib/sale/parked-carts';
import type { ParkedCart } from '../lib/sale/parked-carts';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import variations from './fixtures/variations.json';

const traits = createWooCommerceConnector().traits.product;
const [espressoEntry, coldBrewEntry] = catalogueEntries(products.slice(0, 2), traits, { currency: 'USD' });
const lineDiscount = { type: 'fixed' as const, value: 50, label: 'Staff', couponCode: 'STAFF' };
const orderDiscount = { type: 'percentage' as const, value: 10, label: 'Ten percent' };
const gee = { id: '7', name: 'Gee Four', email: 'gee@example.invalid' };
const billing = { firstName: 'Gee', lastName: 'Four', company: 'G4', address1: '1 High St', address2: 'Flat 2', city: 'London',
  state: '', postcode: 'N1 1AA', country: 'GB', phone: '020 7946 0000', email: 'gee@example.invalid' };
const shipping = { address1: '9 Dock Rd', city: 'Portland', state: 'OR', postcode: '97201', country: 'US' };

addRxPlugin(RxDBMigrationSchemaPlugin);

afterEach(cleanup);

function orderFixture(withOrderDiscount = false) {
  const builder = createOrderBuilder({
    currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false },
  });
  const espresso = builder.addLine({
    productId: '80', variantId: '80', name: 'Espresso', sku: 'COF-ESP', quantity: 2, unitPrice: { amount: 300, currency: 'USD' },
  });
  builder.addLine({
    productId: '84', variantId: '84', name: 'Cold Brew', sku: 'COF-CLD', quantity: 1, unitPrice: { amount: 400, currency: 'USD' },
  });
  builder.applyLineDiscount(espresso, lineDiscount);
  if (withOrderDiscount) builder.applyOrderDiscount(orderDiscount);
  return builder.getSnapshot();
}

function restore(parked?: ParkedCart, catalogue = products, orderCreate = 2, customer?: ParkedCart['customer'], taxContextFor?: ReturnType<typeof saleTaxContexts>,
  { pricesIncludeTax = false, rate = 0, preventOverselling = false, currency = 'USD', customLineFacts = undefined as ServerCapabilities['customLineFacts'],
    customerTaxIdsCopied = undefined as ServerCapabilities['customerTaxIdsCopied'], taxExempt = undefined as boolean | undefined } = {}) {
  const { result } = renderHook(() => useSale({ currency, preventOverselling }, {
    registerId: 'web', cashierRef: '2', capabilities: { orderCreate, customLineFacts, customerTaxIdsCopied, taxExempt }, taxContextFor,
    stockFor: preventOverselling ? id => traits.getStock(catalogue.find(product => String(product.id) === id)!) : undefined,
  }), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, {
      ratesPpm: { default: rate }, pricesIncludeTax, children,
    }),
  });
  if (customer) act(() => result.current.setCustomer(customer));
  const steps = parked && restoreCart(result.current, parked, catalogue, traits, currency);
  let done = false;
  let problems: string[] = [];
  while (steps && !done) {
    const previous = result.current.order;
    act(() => {
      const step = steps.next(result.current);
      if (step.done) { done = true; problems = step.value; }
    });
    if (!done) expect(result.current.order).not.toBe(previous);
  }
  return { order: result.current.order, problems, taxLocation: result.current.taxLocation, result };
}

test('parkCart keeps openedAt as parkedAt; without it parkedAt is now', () => {
  const now = new Date('2026-11-18T10:30:00.000Z');
  expect(parkCart(orderFixture(), now, '2026-11-18T09:00:00.000Z').parkedAt).toBe('2026-11-18T09:00:00.000Z');
  expect(parkCart(orderFixture(), now).parkedAt).toBe(now.toISOString());
});

test('parks a real order with quantities, totals and only Discount fields', () => {
  const order = orderFixture();
  const now = new Date('2026-10-06T10:30:00.000Z');
  const parked = parkCart(order, now);
  expect(parked.id).toMatch(/^\d+-\d+~[\da-f]{8}$/);
  expect(parkCart(order).id).not.toBe(parked.id);
  expect(parked.parkedAt).toBe(now.toISOString());
  expect(parked.itemCount).toBe(3);
  expect(parked.totalMinor).toBe(order.totalMinor);
  expect(parked.totalMinor).toBe(950);
  expect(parked.lines).toEqual([
    { productId: '80', variantId: '80', name: 'Espresso', sku: 'COF-ESP', quantity: 2, discounts: [lineDiscount],
      price: { unitMinor: 300, taxInclusive: false } },
    { productId: '84', variantId: '84', name: 'Cold Brew', sku: 'COF-CLD', quantity: 1, discounts: [],
      price: { unitMinor: 400, taxInclusive: false } },
  ]);
  expect(parked.orderDiscounts).toEqual([]);
  expect(parkCart(orderFixture(true)).orderDiscounts).toEqual([orderDiscount]);
});

test('parks the customer summary and omits the customer key for guests', () => {
  const order = orderFixture();
  expect(parkCart({ ...order, customer: gee }).customer).toEqual(gee);
  expect(parkCart({ ...order, customer: { id: '7', name: 'Gee Four', email: '' } }).customer)
    .toEqual({ id: '7', name: 'Gee Four' });
  expect(parkCart(order)).not.toHaveProperty('customer');
});

test("parkCart keeps the customer's billing and shipping whole, and neither key without them", () => {
  expect(parkCart({ ...orderFixture(), customer: { ...gee, billing, shipping } }).customer).toEqual({ ...gee, billing, shipping });
  expect(parkCart({ ...orderFixture(), customer: { ...gee, billing: { country: 'GB', city: undefined } } }).customer!.billing).toStrictEqual({ country: 'GB' });
  expect(Object.keys(parkCart({ ...orderFixture(), customer: gee }).customer!)).toEqual(['id', 'name', 'email']);
});

const taxIds = [{ type: 'eu_vat', value: 'DE123456789', country: 'DE', label: 'VAT' }, { type: 'au_abn', value: '51824753556' }];
const elevenIds = Array.from({ length: 11 }, (_, index) => ({ type: 'eu_vat', value: `DE${index}` }));

test.each([undefined, true] as const)("#626: a parked sale resumes with its customer's tax ids and total (customerTaxIdsCopied: %s)", async customerTaxIdsCopied => {
  const options = { rate: 100000, customerTaxIdsCopied };
  const onSale = { ...gee, taxIds, ...(customerTaxIdsCopied ? { taxIdSource: 'customer' } : {}) };
  const { result } = restore(undefined, products, 2, { ...gee, taxIds }, undefined, options);
  act(() => result.current.add(espressoEntry, traits));
  expect(result.current.order.customer).toStrictEqual(onSale);
  const parked = parkCart(result.current.order);
  expect(parked.customer).toStrictEqual({ ...gee, taxIds });
  const db = await createRxDatabase({
    name: `parked_tax_ids_${crypto.randomUUID()}`, multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    await parked_carts.insert(parked);
    const stored = (await parked_carts.findOne(parked.id).exec())!.toJSON() as ParkedCart;
    expect(stored).toStrictEqual(parked);
    const { order, problems } = restore(stored, products, 2, undefined, undefined, options);
    expect(problems).toEqual([]);
    expect(order.customer).toStrictEqual(onSale);
    expect(order.totalMinor).toBe(parked.totalMinor);
    expect(order.totalMinor).toBe(330); // 3.00 plus 10%
  } finally {
    await db.remove();
  }
});

test('#626: a tax id parks without its undefined fields, and an empty list without the key', () => {
  const parkedIds = parkCart({ ...orderFixture(), customer: { ...gee, taxIds: [{ ...taxIds[1], country: undefined, label: undefined }] } });
  expect(parkedIds.customer!.taxIds).toStrictEqual([taxIds[1]]);
  expect(parkCart({ ...orderFixture(), customer: { ...gee, taxIds: [] } }).customer).not.toHaveProperty('taxIds');
});

test('#626: a default customer that resolves late leaves the parked customer and their tax ids on the sale', () => {
  const walkIn = { id: '9', name: 'Walk-in' };
  const { result, rerender } = renderHook(({ defaultCustomer }: { defaultCustomer?: typeof walkIn }) => useSale({ currency: 'USD' }, {
    registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2 }, defaultCustomer,
  }), {
    initialProps: {},
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, { ratesPpm: {}, pricesIncludeTax: false, children }),
  });
  const steps = restoreCart(result.current, { ...parkCart(orderFixture()), customer: { ...gee, taxIds } }, products, traits, 'USD');
  act(() => { steps.next(result.current); });
  // The step after the customer still has the sale of the render before the default customer, as in useCartRestore.
  const before = result.current;
  expect(before.order.customer).toStrictEqual({ ...gee, taxIds });
  rerender({ defaultCustomer: walkIn });
  expect(result.current.order.customer).toEqual(walkIn);
  let step!: IteratorResult<void, string[]>;
  act(() => { step = steps.next(before); });
  while (!step.done) act(() => { step = steps.next(result.current); });
  expect(step.value).toEqual([]);
  expect(result.current.order.lineItems.map(line => line.name)).toEqual(['Espresso', 'Cold Brew']);
  expect(result.current.order.customer).toStrictEqual({ ...gee, taxIds });
});

type Customer = ParkedCart['customer'];

/**
 * Restores the fixture sale parked for `parkedFor`, with `late` as the till's default customer between the first step and the next.
 * Only the first `accepted` calls of setCustomer reach the sale; `calls` counts them all. `taxExempt` parks it exempt, for a store that takes it.
 */
function resumeWithLateDefault(parkedFor: Customer, late: Customer, { orderCreate = 2, accepted = Infinity, customerTaxIdsCopied, taxExempt, taxContextFor }: {
  orderCreate?: number; accepted?: number; customerTaxIdsCopied?: true; taxExempt?: true; taxContextFor?: ReturnType<typeof saleTaxContexts>;
} = {}) {
  const onSale = (customer: Customer) => customer?.taxIds?.length && customerTaxIdsCopied && !customer.taxIdSource ? { ...customer, taxIdSource: 'customer' } : customer ?? null;
  const { result, rerender } = renderHook(({ defaultCustomer }: { defaultCustomer?: Customer }) => useSale({ currency: 'USD' }, {
    registerId: 'web', cashierRef: '2', capabilities: { orderCreate, customerTaxIdsCopied, taxExempt }, defaultCustomer, taxContextFor,
  }), {
    initialProps: {},
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, { ratesPpm: {}, pricesIncludeTax: false, children }),
  });
  let calls = 0;
  const given = (sale: ReturnType<typeof useSale>) => ({ ...sale, error: calls > accepted ? 'Not now' : sale.error,
    setCustomer: (customer: Parameters<typeof sale.setCustomer>[0]) => { if (++calls <= accepted) sale.setCustomer(customer); } });
  const { customer: _, ...cart } = parkCart(orderFixture());
  const steps = restoreCart(given(result.current), { ...cart, ...(parkedFor ? { customer: parkedFor } : {}), ...(taxExempt ? { taxExempt } : {}) }, products, traits, 'USD');
  act(() => { steps.next(given(result.current)); });
  const before = result.current;
  // Ids typed on the sale are not the customer's: the customer comes without them first.
  expect(before.order.customer).toStrictEqual(onSale(parkedFor?.taxIdSource ? gee : parkedFor));
  if (late) {
    // A guest sale has its first line by now, which keeps the default customer out: there the customer is put on by hand.
    if (parkedFor) rerender({ defaultCustomer: late });
    else act(() => result.current.setCustomer(late));
    expect(result.current.order.customer).toStrictEqual(onSale(late));
  }
  let step!: IteratorResult<void, string[]>;
  act(() => { step = steps.next(given(before)); });
  while (!step.done) act(() => { step = steps.next(given(result.current)); });
  const { order } = result.current;
  expect(order.lineItems.map(line => line.name)).toEqual(['Espresso', 'Cold Brew']);
  return { order, problems: step.value, calls, expected: onSale(parkedFor) };
}

const otherIds = [{ type: 'eu_vat', value: 'FR12345678901', country: 'FR' }];
const walkIn = { id: '9', name: 'Walk-in' };

test.each<[string, Customer, Customer, true?]>([
  ['row 1: the same customer with another tax id', { ...gee, taxIds }, { ...gee, taxIds: otherIds }],
  ['row 1: the same, for a store that copies the ids', { ...gee, taxIds }, { ...gee, taxIds: otherIds }, true],
  ['row 2: the same customer without tax ids', { ...gee, taxIds }, gee],
  ['row 3: the same customer with tax ids the parked one lacks', gee, { ...gee, taxIds: otherIds }],
  ['row 5: another customer', { ...gee, taxIds }, walkIn],
  ['row 6: any customer on a guest sale', undefined, walkIn],
])('#626: a late default customer leaves the parked one whole, %s', (_, parkedFor, late, customerTaxIdsCopied) => {
  const { order, problems, expected } = resumeWithLateDefault(parkedFor, late, { customerTaxIdsCopied });
  expect(problems).toEqual([]);
  expect(order.customer).toStrictEqual(expected);
});

test('#626: row 4: a late default customer with another address leaves the parked address and its tax on the sale', () => {
  const settings = { ...noTaxSettings, taxBasedOn: 'billing', baseTaxAddress: { country: 'US', state: 'CA', city: '', postcode: '' },
    taxRateTable: [{ id: 1, country: 'US', state: 'CA', postcode: '', city: '', postcodes: [], cities: [], rate: '10.0000',
      name: 'CA Tax', class: 'standard', priority: 1, compound: false, shipping: true, order: 0 }] } as StoreSettings;
  const taxContextFor = saleTaxContexts(settings, { orderCreateVersion: 8 });
  const parkedFor = { ...gee, billing: { address1: '1 Main St', city: 'Fresno', state: 'CA', postcode: '93650', country: 'US' } };
  const { order, problems } = resumeWithLateDefault(parkedFor, { ...gee, billing: shipping }, { orderCreate: 8, taxContextFor });
  expect(problems).toEqual([]);
  expect(order.customer).toStrictEqual(parkedFor);
  expect(order.totalMinor).toBe(1045); // 6.00 - 0.50 + 4.00 = 9.50, plus CA Tax 10% (0.95); Oregon has none
});

test.each<[string, NonNullable<Customer>]>([
  ['keys in another order', { taxIds: [{ label: 'VAT', country: 'DE', value: 'DE123456789', type: 'eu_vat' }, taxIds[1]],
    shipping: { country: 'US', postcode: '97201', state: 'OR', city: 'Portland', address1: '9 Dock Rd' }, billing, email: gee.email, name: gee.name, id: gee.id }],
  ['an empty email and an empty list', { id: '7', name: 'Gee Four', email: '', taxIds: [] }],
])('#626: row 8: an unchanged parked customer is set once in the whole restore, %s', (_, parkedFor) => {
  const { order, problems, calls, expected } = resumeWithLateDefault(parkedFor, undefined, { customerTaxIdsCopied: true });
  expect(problems).toEqual([]);
  expect(order.customer).toEqual(expected);
  expect(calls).toBe(1);
});

test.each<[string, Customer, Customer, string]>([
  ['the parked customer', { ...gee, taxIds }, gee, 'Gee Four was refused: Not now.'],
  ['a guest', undefined, walkIn, 'The customer could not be taken off this sale: Not now.'],
])('#626: a sale that will not take %s back at the end says so once', (_, parkedFor, late, problem) => {
  const { problems, calls } = resumeWithLateDefault(parkedFor, late, { accepted: 1 });
  expect(calls).toBe(2);
  expect(problems).toEqual([problem]);
});

test('85 row 37c: a refused customer leaves the sale exempt', () => {
  const { order, problems, calls } = resumeWithLateDefault({ ...gee, taxIds }, gee, { accepted: 1, taxExempt: true });
  expect(calls).toBe(2);
  expect(problems).toEqual(['Gee Four was refused: Not now.']);
  expect(order.taxExempt).toBe(true);
});

test('#626: without the capability useSale refuses a customer with eleven tax ids, and takes them through saleTaxIds', () => {
  const raw = restore().result;
  act(() => raw.current.setCustomer({ ...gee, taxIds: elevenIds }));
  expect(raw.current.order.customer).toBeNull();
  expect(raw.current.error).toBe(TAX_IDS_INVALID);
  const { result } = restore();
  act(() => result.current.setCustomer({ ...gee, ...saleTaxIds(elevenIds) }));
  expect(result.current.order.customer).toStrictEqual(gee);
  expect(result.current.error).toBeNull();
});

// storeBuyer (lib/orders/store-buyer.ts) has a limit for a sale marked `customer_omitted`.
// This till cannot make such a sale as long as this holds.
test.each<[string, NonNullable<Customer>, string | null]>([
  ['an id of 65 characters', { ...gee, id: '7'.repeat(65) }, "This customer's id can't be sent to the store, so they weren't added to the sale."],
  ['an email of 255 characters', { ...gee, email: gee.email.padStart(255, 'g') }, "This customer's email can't be sent to the store, so they weren't added to the sale."],
  ['but one at both limits does', { ...gee, id: '7'.repeat(64), email: gee.email.padStart(254, 'g') }, null],
])('#841: a customer the store cannot take never gets on a sale, %s', (_, picked, error) => {
  for (const before of [undefined, gee]) {
    const { result } = restore(undefined, products, 2, before);
    act(() => result.current.setCustomer(picked));
    expect(result.current.order.customer).toStrictEqual(error ? before ?? null : picked);
    expect(result.current.error).toBe(error);
  }
});

test.each([undefined, gee, { ...gee, billing, shipping }, { ...gee, taxIds }])('the v12 schema stores a real parked cart with optional customer %j, variants and discount fields', async customer => {
  const db = await createRxDatabase({
    name: `parked_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    expect(parkedCartSchema.version).toBe(12);
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const builder = createOrderBuilder({
      currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false },
    });
    const espresso = builder.addLine({
      productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' },
    });
    const coldBrew = builder.addLine({
      productId: '84', name: 'Cold Brew', quantity: 1, unitPrice: { amount: 400, currency: 'USD' },
    });
    builder.applyLineDiscount(espresso, { type: 'fixed', value: 50 });
    builder.applyLineDiscount(coldBrew, lineDiscount);
    builder.applyOrderDiscount({ type: 'percentage', value: 10 });
    const parked = { ...parkCart(builder.getSnapshot()), ...(customer ? { customer } : {}) };
    expect(parked.lines[0].variantId).toBe('80');
    expect(parked.lines[1].variantId).toBeUndefined();
    expect(parked.lines[0].discounts).toEqual([{ type: 'fixed', value: 50 }]);
    expect(parked.orderDiscounts).toEqual([{ type: 'percentage', value: 10 }]);
    await parked_carts.insert(parked);
    const stored = (await parked_carts.findOne(parked.id).exec())!.toJSON();
    expect(stored).toEqual(parked);
    expect(stored.currency).toBe('USD');
  } finally {
    await db.remove();
  }
});

test('a plain sale has no note or undefined values and passes validating storage', async () => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const parked = parkCart(result.current.order);
  expect(parked).not.toHaveProperty('note');
  expect(parked).toStrictEqual(JSON.parse(JSON.stringify(parked)));
  const db = await createRxDatabase({
    name: 'parked_plain', multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    await parked_carts.insert(parked);
    expect((await parked_carts.findOne(parked.id).exec())!.toJSON()).toStrictEqual(parked);
    await parked_carts.insert({ ...parked, id: crypto.randomUUID(), itemCount: 0.5, lines: [{ ...parked.lines[0], quantity: 0.5 }] });
  } finally {
    await db.remove();
  }
});

test("parkCart keeps the order's coupon codes in order", () => {
  const order = orderFixture();
  const coupons = [
    { code: 'a', couponId: '1', discountMinor: 50, discountTaxMinor: 0 },
    { code: 'b', couponId: '2', discountMinor: 20, discountTaxMinor: 0 },
  ];
  expect(parkCart({ ...order, coupons }).coupons).toEqual(['a', 'b']);
  expect(parkCart({ ...order, coupons: [] })).not.toHaveProperty('coupons');
  expect(parkCart(order)).not.toHaveProperty('coupons');
});

test('a v2 parked cart migrates to v3 unchanged', async () => {
  const v2Properties = JSON.parse(JSON.stringify(parkedCartSchema.properties));
  delete v2Properties.coupons;
  delete v2Properties.currency;
  delete v2Properties.taxExempt;
  delete v2Properties.meta;
  delete v2Properties.customer.properties.taxIds;
  delete v2Properties.customer.properties.taxIdSource;
  const v2Schema = { ...parkedCartSchema, version: 2, properties: v2Properties } as RxJsonSchema<ParkedCart>;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_coupons_migration', multiInstance: false, storage };
  const parked = parkCart(orderFixture(true));
  delete parked.currency;
  const oldDb = await createRxDatabase(options);
  try {
    const { parked_carts } = await oldDb.addCollections({
      parked_carts: { schema: v2Schema, migrationStrategies: { 1: (doc: any) => doc, 2: (doc: any) => doc } },
    });
    await parked_carts.insert(parked);
  } finally {
    await oldDb.close();
  }
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const carts = await parked_carts.find().exec();
    expect(carts).toHaveLength(1);
    expect(carts[0].toJSON()).toEqual(parked);
    expect(carts[0].toJSON()).not.toHaveProperty('coupons');
  } finally {
    await db.remove();
  }
});

test('a v3 parked cart with a customer and no addresses migrates to v5 unchanged and resumes taxed on the base', async () => {
  const v3Customer = { ...parkedCartSchema.properties.customer, properties: { id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' } } };
  const v3Properties: Record<string, unknown> = { ...parkedCartSchema.properties, customer: v3Customer };
  delete v3Properties.currency;
  delete v3Properties.taxExempt;
  delete v3Properties.meta;
  const v3Schema = { ...parkedCartSchema, version: 3, properties: v3Properties } as RxJsonSchema<ParkedCart>;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_addresses_migration', multiInstance: false, storage };
  const parked = { ...parkCart(orderFixture()), customer: gee };
  delete parked.currency;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({
    parked_carts: { schema: v3Schema, migrationStrategies: { 1: (doc: any) => doc, 2: (doc: any) => doc, 3: (doc: any) => doc } },
  });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const carts = await parked_carts.find().exec();
    expect(carts).toHaveLength(1);
    expect(carts[0].toJSON()).toEqual(parked);
    // The shop is in California (10%). finalize stores a taxAddress only for a billing or shipping tax location.
    const settings = { ...noTaxSettings, taxBasedOn: 'billing', baseTaxAddress: { country: 'US', state: 'CA', city: '', postcode: '' },
      taxRateTable: [{ id: 1, country: 'US', state: 'CA', postcode: '', city: '', postcodes: [], cities: [], rate: '10.0000',
        name: 'CA Tax', class: 'standard', priority: 1, compound: false, shipping: true, order: 0 }] } as StoreSettings;
    const { order, problems, taxLocation } = restore(carts[0].toJSON(), products, 8, undefined, saleTaxContexts(settings, { orderCreateVersion: 8 }));
    expect(problems).toEqual([]);
    expect(order.customer).toEqual(gee);
    expect(taxLocation).toMatchObject({ addressUsed: 'base', location: { country: 'US', state: 'CA' } });
    expect(order.totalMinor).toBe(1045); // 6.00 - 0.50 + 4.00 = 9.50, plus CA Tax 10% (0.95)
  } finally {
    await db.remove();
  }
});

test('a v4 cart migrates to v5 unchanged and resumes at the current catalogue price', async () => {
  const v4Schema = JSON.parse(JSON.stringify(parkedCartSchema));
  v4Schema.version = 4;
  const fields = v4Schema.properties;
  fields.itemCount.type = 'integer';
  delete fields.note;
  delete fields.currency;
  delete fields.taxExempt;
  delete fields.meta;
  delete fields.lines.items.properties.price;
  delete fields.lines.items.properties.sku;
  delete fields.lines.items.properties.picks;
  delete fields.fees.items.properties.percent;
  delete fields.fees.items.properties.amountIncludesTax;
  delete fields.shipping.items.properties.amountIncludesTax;
  delete fields.customer.properties.taxIds;
  delete fields.customer.properties.taxIdSource;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_prices_migration', multiInstance: false, storage };
  const parked = parkCart(orderFixture());
  delete parked.currency;
  for (const line of parked.lines) {
    delete line.price;
    delete line.sku;
    delete line.picks;
  }
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({
    parked_carts: { schema: v4Schema, migrationStrategies: { 1: (doc: any) => doc, 2: (doc: any) => doc, 3: (doc: any) => doc, 4: (doc: any) => doc } },
  });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const carts = await parked_carts.find().exec();
    expect(carts).toHaveLength(1);
    expect(carts[0].toJSON()).toEqual(parked);
    expect(carts[0].toJSON()).not.toHaveProperty('currency');
    const { order, problems } = restore(carts[0].toJSON(), [{ ...products[0], price: '6.00', regular_price: '6.00' }, products[1]]);
    expect(problems).toEqual([]);
    expect(order.lineItems[0].unitPriceMinor).toBe(600);
    expect(order.totalMinor).toBe(1550);
    expect(restore(carts[0].toJSON(), products, 2, undefined, undefined, { currency: 'EUR' }).problems).toEqual([]);
  } finally {
    await db.remove();
  }
});

test('migrates a v0 cart unchanged, without a customer, after reopening the database', async () => {
  const v0Schema: RxJsonSchema<Omit<ParkedCart, 'customer' | 'fees' | 'shipping' | 'coupons' | 'note' | 'currency' | 'addresses' | 'taxExempt' | 'meta'>> = {
    version: 0, primaryKey: 'id', type: 'object',
    properties: {
      id: { type: 'string', maxLength: 64 },
      parkedAt: { type: 'string', maxLength: 32 },
      lines: { type: 'array', items: {
        type: 'object', properties: {
          productId: { type: 'string' }, variantId: { type: 'string' },
          quantity: { type: 'number' }, name: { type: 'string' },
          discounts: { type: 'array', items: {
            type: 'object', properties: {
              type: { type: 'string', enum: ['percentage', 'fixed'] }, value: { type: 'number' },
              label: { type: 'string' }, couponCode: { type: 'string' },
            }, required: ['type', 'value'],
          } },
        }, required: ['productId', 'quantity', 'name', 'discounts'],
      } },
      orderDiscounts: { type: 'array', items: {
        type: 'object', properties: {
          type: { type: 'string', enum: ['percentage', 'fixed'] }, value: { type: 'number' },
          label: { type: 'string' }, couponCode: { type: 'string' },
        }, required: ['type', 'value'],
      } },
      itemCount: { type: 'integer' }, totalMinor: { type: 'integer' },
    },
    required: ['id', 'parkedAt', 'lines', 'orderDiscounts', 'itemCount', 'totalMinor'],
    indexes: ['parkedAt'],
  };
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_customer_migration', multiInstance: false, storage };
  const parked = parkCart(orderFixture(true));
  delete parked.currency;
  const oldDb = await createRxDatabase(options);
  try {
    const { parked_carts } = await oldDb.addCollections({ parked_carts: { schema: v0Schema } });
    await parked_carts.insert(parked);
  } finally {
    await oldDb.close();
  }
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const carts = await parked_carts.find().exec();
    expect(carts).toHaveLength(1);
    expect(carts[0].toJSON()).toEqual(parked);
    expect(carts[0].toJSON()).not.toHaveProperty('customer');
  } finally {
    await db.remove();
  }
});

test('restores the parked customer through real useSale', () => {
  const { order, problems } = restore({ ...parkCart(orderFixture()), customer: gee });
  expect(problems).toEqual([]);
  expect(order.customer).toEqual(gee);
});

test('a shipping line keeps its method when the sale is parked and restored', () => {
  const { result } = restore(undefined, products, 5);
  act(() => {
    result.current.add(espressoEntry, traits);
    result.current.addShipping({ name: 'Delivery', amountMinor: 500, methodId: 'flat_rate' });
  });
  const parked = parkCart(result.current.order);
  expect(parked.shipping![0].methodId).toBe('flat_rate');
  const { order, problems } = restore(parked, products, 5);
  expect(problems).toEqual([]);
  expect(order.shipping![0].methodId).toBe('flat_rate');
});

test('parks and restores a fee, shipping and a custom line with an equal total', () => {
  const { result } = renderHook(() => useSale({ currency: 'USD' }, {
    registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 5 },
  }), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, {
      ratesPpm: {}, pricesIncludeTax: false, children,
    }),
  });
  act(() => result.current.add(catalogueEntries([products[0]], traits, { currency: 'USD' })[0], traits));
  act(() => {
    result.current.setQuantity(result.current.order.lineItems[0].id, 2);
    result.current.addCustomLine({ name: 'Gift wrap', priceMinor: 300, taxStatus: 'none' });
    result.current.addFee({ name: 'Bag', amountMinor: 20 });
    result.current.addShipping({ name: 'Delivery', amountMinor: 500 });
  });
  const parked = parkCart(result.current.order);
  expect(parked.fees).toEqual([{ name: 'Bag', amountMinor: 20, taxStatus: 'taxable' }]);
  expect(parked.shipping).toEqual([{ name: 'Delivery', amountMinor: 500, taxStatus: 'taxable' }]);
  expect(parked.lines.find(line => line.name === 'Gift wrap')!.custom).toEqual({ priceMinor: 300, taxStatus: 'none' });
  expect(parked.totalMinor).toBe(1420);
  const { order, problems } = restore(parked, products, 5);
  expect(problems).toEqual([]);
  expect(order.totalMinor).toBe(1420);
  expect(order.fees).toHaveLength(1);
  expect(order.fees![0]).toMatchObject({ name: 'Bag', amountMinor: 20 });
  expect(order.shipping).toHaveLength(1);
  expect(order.shipping![0]).toMatchObject({ name: 'Delivery', amountMinor: 500 });
  expect(order.lineItems).toContainEqual(expect.objectContaining({
    custom: true, name: 'Gift wrap', unitPriceMinor: 300, taxStatus: 'none',
  }));
  expect(order.lineItems.find(line => line.productId === '80')!.quantity).toBe(2);
});

test('migrates a v1 cart unchanged and restores it', async () => {
  const v1Schema: RxJsonSchema<Omit<ParkedCart, 'fees' | 'shipping' | 'coupons' | 'note' | 'currency' | 'addresses' | 'taxExempt' | 'meta'>> = {
    version: 1, primaryKey: 'id', type: 'object',
    properties: {
      id: { type: 'string', maxLength: 64 },
      parkedAt: { type: 'string', maxLength: 32 },
      customer: {
        type: 'object', properties: {
          id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' },
        }, required: ['id', 'name'], additionalProperties: false,
      },
      lines: { type: 'array', items: {
        type: 'object', properties: {
          productId: { type: 'string' }, variantId: { type: 'string' },
          quantity: { type: 'number' }, name: { type: 'string' },
          discounts: { type: 'array', items: {
            type: 'object', properties: {
              type: { type: 'string', enum: ['percentage', 'fixed'] }, value: { type: 'number' },
              label: { type: 'string' }, couponCode: { type: 'string' },
            }, required: ['type', 'value'],
          } },
        }, required: ['productId', 'quantity', 'name', 'discounts'],
      } },
      orderDiscounts: { type: 'array', items: {
        type: 'object', properties: {
          type: { type: 'string', enum: ['percentage', 'fixed'] }, value: { type: 'number' },
          label: { type: 'string' }, couponCode: { type: 'string' },
        }, required: ['type', 'value'],
      } },
      itemCount: { type: 'integer' }, totalMinor: { type: 'integer' },
    },
    required: ['id', 'parkedAt', 'lines', 'orderDiscounts', 'itemCount', 'totalMinor'],
    indexes: ['parkedAt'],
  };
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_charges_migration', multiInstance: false, storage };
  const parked = parkCart(orderFixture(true));
  delete parked.currency;
  const oldDb = await createRxDatabase(options);
  try {
    const { parked_carts } = await oldDb.addCollections({
      parked_carts: { schema: v1Schema, migrationStrategies: { 1: (doc: any) => doc } },
    });
    await parked_carts.insert(parked);
  } finally {
    await oldDb.close();
  }
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    const carts = await parked_carts.find().exec();
    expect(carts).toHaveLength(1);
    const migrated = carts[0].toJSON();
    expect(migrated).toEqual(parked);
    expect(migrated).not.toHaveProperty('fees');
    expect(migrated).not.toHaveProperty('shipping');
    for (const line of migrated.lines) expect(line).not.toHaveProperty('custom');
    const { order, problems } = restore(migrated);
    expect(problems).toEqual([]);
    expect(order.totalMinor).toBe(parked.totalMinor);
  } finally {
    await db.remove();
  }
});

test.each([undefined, gee])('restores a guest cart through real useSale with previous customer %j', customer => {
  const { order, problems } = restore(parkCart(orderFixture()), products, 2, customer);
  expect(problems).toEqual([]);
  expect(order.customer).toBeNull();
});

test.each([false, true])('restores quantities and discounts through real useSale (order discount: %s)', withOrderDiscount => {
  const original = orderFixture(withOrderDiscount);
  const { order, problems } = restore(parkCart(original));
  expect(problems).toEqual([]);
  expect(order.subtotalMinor).toBe(original.subtotalMinor);
  expect(order.totalMinor).toBe(original.totalMinor);
  expect(order.lineItems.map(line => [line.productId, line.variantId, line.quantity])).toEqual([
    ['80', '80', 2], ['84', '84', 1],
  ]);
  expect(parkCart(order).lines).toEqual(parkCart(original).lines);
  expect(parkCart(order).orderDiscounts).toEqual(parkCart(original).orderDiscounts);
});

test('keeps the original sale and regular prices when the catalogue changes', () => {
  const { result } = restore();
  act(() => result.current.add(coldBrewEntry, traits));
  const parked = parkCart(result.current.order);
  const { order, problems } = restore(parked, [{ ...products[1], price: '7.00', regular_price: '8.00', sale_price: '7.00' }]);
  expect(problems).toEqual([]);
  expect(order.lineItems[0]).toMatchObject({ unitPriceMinor: 400, regularUnitPriceMinor: 500 });
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test.each([650, null])('keeps an edited price with regular price %s', regularUnitPriceMinor => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const { id } = result.current.order.lineItems[0];
  act(() => {
    result.current.setUnitPrice(id, 225);
    result.current.updateLine(id, { regularUnitPriceMinor });
  });
  const parked = parkCart(result.current.order);
  expect(parked.currency).toBe('USD');
  const { order, problems } = restore(parked);
  expect(problems).toEqual([]);
  expect(order.lineItems[0].unitPriceMinor).toBe(225);
  expect(order.lineItems[0].regularUnitPriceMinor).toBe(regularUnitPriceMinor ?? undefined);
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test('keeps a split of three as three single lines with their exact names', () => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const { id } = result.current.order.lineItems[0];
  act(() => {
    result.current.setQuantity(id, 3);
    result.current.splitLine(id);
  });
  const parked = parkCart(result.current.order);
  const { order, problems } = restore(parked);
  expect(problems).toEqual([]);
  expect(order.lineItems.map(line => [line.name, line.quantity])).toEqual([['Espresso', 1], ['Espresso', 1], ['Espresso', 1]]);
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test('keeps separate prices, quantities and discounts for the same product', () => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const { id } = result.current.order.lineItems[0];
  act(() => {
    result.current.setQuantity(id, 2);
    result.current.splitLine(id);
  });
  const second = result.current.order.lineItems[1].id;
  act(() => {
    result.current.setUnitPrice(id, 200);
    result.current.setQuantity(id, 3);
    result.current.applyDiscount(id, lineDiscount);
    result.current.setUnitPrice(second, 250);
    result.current.applyDiscount(second, orderDiscount);
  });
  const parked = parkCart(result.current.order);
  const { order, problems } = restore(parked);
  expect(problems).toEqual([]);
  expect(order.lineItems.map(line => [line.unitPriceMinor, line.quantity, line.discountMinor])).toEqual([[200, 3, 50], [250, 1, 25]]);
  expect(parkCart(order).lines).toEqual(parked.lines);
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test.each([lineDiscount, orderDiscount])('applies $type discount to the edited price', discount => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const { id } = result.current.order.lineItems[0];
  act(() => {
    result.current.setUnitPrice(id, 450);
    result.current.applyDiscount(id, discount);
  });
  const parked = parkCart(result.current.order);
  const { order, problems } = restore(parked);
  expect(problems).toEqual([]);
  expect(order.lineItems[0].discounts).toMatchObject([{ ...discount, amountMinor: discount.type === 'fixed' ? 50 : 45 }]);
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test('restores edited name, SKU, chosen options and order note', () => {
  const variant = variations.documents.find(doc => doc.payload.id === 106)!.payload;
  const shirt = { ...products[2], attributes: [{ id: 0, name: 'Size', variation: true, options: ['S', 'M'] }],
    variation_docs: [{ ...variant, attributes: variant.attributes.filter(attribute => attribute.name !== 'Size') }] };
  const [entry] = catalogueEntries([shirt], traits, { currency: 'USD' });
  const { result } = restore(undefined, [shirt], 6);
  act(() => result.current.add({ ...entry, picks: { Size: 'S' } }, traits));
  act(() => {
    result.current.updateLine(result.current.order.lineItems[0].id, { name: 'Sample', sku: 'SAMPLE-S' });
    result.current.setNote('Collect Friday');
  });
  const parked = parkCart(result.current.order);
  expect(parked.lines[0].picks).toEqual({ Size: 'S' });
  const { order, problems } = restore(parked, [shirt], 6);
  expect(problems).toEqual([]);
  expect(order.lineItems[0]).toMatchObject({ name: 'Sample', sku: 'SAMPLE-S', anyAttributes: ['Size'], attributes: { Size: 'S', Colour: 'Black' } });
  expect(order.note).toBe('Collect Friday');
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test('a restored percentage fee follows the cart when another product is added', () => {
  const { result } = restore(undefined, products, 5);
  act(() => {
    result.current.add(espressoEntry, traits);
    result.current.addFee({ name: 'Service', amountMinor: 0, percent: 10 });
  });
  const parked = parkCart(result.current.order);
  const resumed = restore(parked, products, 5);
  expect(resumed.problems).toEqual([]);
  expect(resumed.order.totalMinor).toBe(parked.totalMinor);
  expect(resumed.order.fees![0]).toMatchObject({ percent: 10, amountMinor: 30 });
  act(() => resumed.result.current.add(coldBrewEntry, traits));
  expect(resumed.result.current.order.fees![0].amountMinor).toBe(70);
});

test.each([true, false])('fixed charges entered with amountIncludesTax %s on a tax-exclusive order', amountIncludesTax => {
  const { result } = restore(undefined, products, 5, undefined, undefined, { rate: 100000 });
  act(() => {
    result.current.add(espressoEntry, traits);
    result.current.addFee({ name: 'Bag', amountMinor: 110, amountIncludesTax });
    result.current.addShipping({ name: 'Courier', amountMinor: 220, amountIncludesTax });
  });
  const parked = parkCart(result.current.order);
  const { order, problems } = restore(parked, products, 5, undefined, undefined, { rate: 100000 });
  expect(problems).toEqual([]);
  expect(order.totalMinor).toBe(parked.totalMinor);
  expect(order.totalMinor).toBe(amountIncludesTax ? 660 : 693);
  expect(order.fees![0].amountMinor).toBe(110);
  expect(order.shipping![0].amountMinor).toBe(220);
  for (const charge of [parked.fees![0], parked.shipping![0], order.fees![0], order.shipping![0]]) {
    if (amountIncludesTax) expect(charge.amountIncludesTax).toBe(true);
    else expect(charge).not.toHaveProperty('amountIncludesTax');
  }
});

test('uses current catalogue prices and reports a changed store tax setting', () => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const parked = parkCart(result.current.order);
  const catalogue = [{ ...products[0], price: '6.00', regular_price: '6.00' }];
  const { order, problems } = restore(parked, catalogue, 2, undefined, undefined, { pricesIncludeTax: true });
  expect(problems).toEqual(["Espresso is at today's price: the store's tax setting has changed."]);
  expect(order.lineItems[0]).toMatchObject({ unitPriceMinor: 600, regularUnitPriceMinor: 600, taxInclusive: true });
  expect(order.totalMinor).toBe(600);
});

const currencyChanged = "The store's currency has changed since this sale was parked: products are at today's prices.";

test('another store currency brings every line back at catalogue prices with one message', () => {
  const { result } = restore();
  act(() => {
    result.current.add(espressoEntry, traits);
    result.current.add(coldBrewEntry, traits);
  });
  const [espresso, coldBrew] = result.current.order.lineItems;
  act(() => {
    result.current.setUnitPrice(espresso.id, 225);
    result.current.setQuantity(espresso.id, 2);
    result.current.setQuantity(coldBrew.id, 3);
  });
  const parked = parkCart(result.current.order);
  expect(parked.lines.map(line => line.price)).toMatchObject([{ unitMinor: 225 }, { unitMinor: 400, regularMinor: 500 }]);
  const catalogue = [{ ...products[0], price: '6.00', regular_price: '6.00' },
    { ...products[1], price: '7.00', regular_price: '8.00', sale_price: '7.00' }];
  const { order, problems } = restore(parked, catalogue, 2, undefined, undefined, { currency: 'EUR' });
  expect(problems).toEqual([currencyChanged]);
  expect(order.lineItems.map(line => [line.name, line.quantity, line.unitPriceMinor, line.regularUnitPriceMinor])).toEqual([
    ['Espresso', 2, 600, 600], ['Cold Brew', 3, 700, 800],
  ]);
  expect(order.totalMinor).toBe(3300); // 2 x 6.00 + 3 x 7.00
});

test('another store currency and tax setting give the currency message only', () => {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  const parked = parkCart(result.current.order);
  const catalogue = [{ ...products[0], price: '6.00', regular_price: '6.00' }];
  const { order, problems } = restore(parked, catalogue, 2, undefined, undefined, { pricesIncludeTax: true, currency: 'EUR' });
  expect(problems).toEqual([currencyChanged]);
  expect(order.lineItems[0]).toMatchObject({ unitPriceMinor: 600, regularUnitPriceMinor: 600, taxInclusive: true });
  expect(order.totalMinor).toBe(600);
});

test('a sale with only a custom line keeps its number in another store currency, without a message', () => {
  const { result } = restore(undefined, products, 5);
  act(() => { result.current.addCustomLine({ name: 'Gift wrap', priceMinor: 300, taxStatus: 'none' }); });
  const { order, problems } = restore(parkCart(result.current.order), products, 5, undefined, undefined, { currency: 'EUR' });
  expect(problems).toEqual([]);
  expect(order.lineItems).toMatchObject([{ custom: true, name: 'Gift wrap', unitPriceMinor: 300 }]);
});

const FACTS = { customLineFacts: { virtual: true, downloadable: true } } as const;

/** Two Gift cards at $5.00 less a $0.50 line discount, marked with `facts`, as they are parked. */
function parkedGiftCards(facts: { virtual?: boolean; downloadable?: boolean }) {
  const { result } = restore(undefined, products, 14, undefined, undefined, FACTS);
  act(() => {
    const added = result.current.addCustomLine({ name: 'Gift card', priceMinor: 500, quantity: 2, taxStatus: 'none', ...facts });
    result.current.applyDiscount((added as { id: string }).id, lineDiscount);
  });
  return parkCart(result.current.order);
}

test('a virtual and downloadable custom line is stored and comes back with both flags and the same total', async () => {
  const parked = parkedGiftCards({ virtual: true, downloadable: true });
  expect(parked.lines[0].custom).toStrictEqual({ priceMinor: 500, taxStatus: 'none', virtual: true, downloadable: true });
  const db = await createRxDatabase({
    name: 'parked_custom_facts', multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    await parked_carts.insert(parked);
    const stored = (await parked_carts.findOne(parked.id).exec())!.toJSON();
    expect(stored).toStrictEqual(parked);
    const { order, problems } = restore(stored, products, 14, undefined, undefined, FACTS);
    expect(problems).toEqual([]);
    expect(order.lineItems).toMatchObject([{ custom: true, name: 'Gift card', virtual: true, downloadable: true }]);
    expect(order.totalMinor).toBe(parked.totalMinor);
    expect(order.totalMinor).toBe(950);
  } finally {
    await db.remove();
  }
});

test('a custom line with neither flag parks neither key', () => {
  expect(Object.keys(parkedGiftCards({}).lines[0].custom!)).toEqual(['priceMinor', 'taxStatus']);
});

test('a store that no longer records the facts gets the line back without the flags, and says so', () => {
  const { order, problems } = restore(parkedGiftCards({ virtual: true, downloadable: true }), products, 14);
  expect(problems).toEqual(['Gift card is no longer marked virtual or downloadable: this store does not record it.']);
  expect(order.lineItems).toHaveLength(1);
  expect(order.lineItems[0]).toMatchObject({ custom: true, name: 'Gift card', unitPriceMinor: 500, quantity: 2, discounts: [lineDiscount] });
  expect(order.lineItems[0]).not.toHaveProperty('virtual');
  expect(order.lineItems[0]).not.toHaveProperty('downloadable');
  expect(order.totalMinor).toBe(950);
});

const BOTH = { virtual: true, downloadable: true } as const;

test('a flagged item reopened while the store status is unread keeps both flags, its discount and its total', () => {
  const { order, problems } = restore(parkedGiftCards(BOTH), products, 3);
  expect(problems).toEqual([]);
  expect(order.lineItems).toHaveLength(1);
  expect(order.lineItems[0]).toMatchObject({ custom: true, name: 'Gift card', unitPriceMinor: 500, quantity: 2, discounts: [lineDiscount], ...BOTH });
  expect(order.totalMinor).toBe(950);
});

test('flags kept through an unread status are parked again and come back on a store that records them', () => {
  const again = parkCart(restore(parkedGiftCards(BOTH), products, 3).order);
  expect(again.lines[0].custom).toStrictEqual({ priceMinor: 500, taxStatus: 'none', ...BOTH });
  const { order, problems } = restore(again, products, 14, undefined, undefined, FACTS);
  expect(problems).toEqual([]);
  expect(order.lineItems).toMatchObject([{ name: 'Gift card', discounts: [lineDiscount], ...BOTH }]);
  expect(order.totalMinor).toBe(950);
});

// 5 is the lowest version that counts as read.
test.each([5, 14])('flags kept through an unread status go, with the message, once the store is read at %i without the facts', orderCreate => {
  const again = parkCart(restore(parkedGiftCards(BOTH), products, 3).order);
  const { order, problems } = restore(again, products, orderCreate);
  expect(problems).toEqual(['Gift card is no longer marked virtual or downloadable: this store does not record it.']);
  expect(order.lineItems).toHaveLength(1);
  expect(order.lineItems[0]).not.toHaveProperty('virtual');
  expect(order.lineItems[0]).not.toHaveProperty('downloadable');
  expect(order.totalMinor).toBe(950);
});

test('a flagged item reopened while the status is unread keeps its place between two products', () => {
  const parked = parkedGiftCards(BOTH);
  const [espresso, coldBrew] = parkCart(orderFixture()).lines;
  const { order, problems } = restore({ ...parked, lines: [espresso, ...parked.lines, coldBrew] }, products, 3);
  expect(problems).toEqual([]);
  expect(order.lineItems.map(({ name, virtual, downloadable }) => [name, virtual, downloadable])).toEqual([
    ['Espresso', undefined, undefined], ['Gift card', true, true], ['Cold Brew', undefined, undefined],
  ]);
  expect(order.totalMinor).toBe(1900); // 5.50 + 9.50 + 4.00
});

test.each([['virtual', 'downloadable'], ['downloadable', 'virtual']])('an item with only %s keeps it while the status is unread, and gets no %s key', (kept, absent) => {
  const { order, problems } = restore(parkedGiftCards({ [kept]: true }), products, 3);
  expect(problems).toEqual([]);
  expect(order.lineItems[0]).toHaveProperty(kept, true);
  expect(order.lineItems[0]).not.toHaveProperty(absent);
});

test('a flagged item the sale will not put back is reported, and the next line follows', () => {
  const parked = parkedGiftCards(BOTH);
  const { result } = restore(undefined, products, 3);
  const refusing = () => ({ ...result.current, restore: () => 'Not now' });
  const steps = restoreCart(refusing(), { ...parked, lines: [...parked.lines, parkCart(orderFixture()).lines[1]] }, products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(refusing()); }); while (!step!.done);
  expect(step!.value).toEqual(['Gift card was refused: Not now.']);
  expect(result.current.order.lineItems.map(line => line.name)).toEqual(['Cold Brew']);
});

test('a v5 cart with a custom line migrates to v12 unchanged', async () => {
  const v5Schema = JSON.parse(JSON.stringify(parkedCartSchema));
  v5Schema.version = 5;
  delete v5Schema.properties.taxExempt;
  delete v5Schema.properties.meta;
  delete v5Schema.properties.addresses;
  delete v5Schema.properties.customer.properties.taxIds;
  delete v5Schema.properties.customer.properties.taxIdSource;
  delete v5Schema.properties.lines.items.properties.custom.properties.virtual;
  delete v5Schema.properties.lines.items.properties.custom.properties.downloadable;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_custom_facts_migration', multiInstance: false, storage };
  const parked = parkedGiftCards({});
  const identity = (doc: any) => doc;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({
    parked_carts: { schema: v5Schema, migrationStrategies: { 1: identity, 2: identity, 3: identity, 4: identity, 5: identity } },
  });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    expect(parked_carts.schema.version).toBe(12);
    const carts = await parked_carts.find().exec();
    expect(carts.map(cart => cart.toJSON())).toStrictEqual([parked]);
  } finally {
    await db.remove();
  }
});

test('#626: a v6 cart whose customer has addresses migrates to v12 unchanged and restores', async () => {
  const v6Schema = JSON.parse(JSON.stringify(parkedCartSchema));
  v6Schema.version = 6;
  delete v6Schema.properties.taxExempt;
  delete v6Schema.properties.meta;
  delete v6Schema.properties.addresses;
  delete v6Schema.properties.customer.properties.taxIds;
  delete v6Schema.properties.customer.properties.taxIdSource;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_tax_ids_migration', multiInstance: false, storage };
  const parked = parkCart({ ...orderFixture(), customer: { ...gee, billing, shipping } });
  const identity = (doc: any) => doc;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({
    parked_carts: { schema: v6Schema, migrationStrategies: { 1: identity, 2: identity, 3: identity, 4: identity, 5: identity, 6: identity } },
  });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    expect(parked_carts.schema.version).toBe(12);
    const carts = await parked_carts.find().exec();
    expect(carts.map(cart => cart.toJSON())).toStrictEqual([parked]);
    const { order, problems } = restore(carts[0].toJSON() as ParkedCart);
    expect(problems).toEqual([]);
    expect(order.customer).toStrictEqual({ ...gee, billing, shipping });
    expect(order.totalMinor).toBe(950);
  } finally {
    await db.remove();
  }
});

test.each([0, 1])('reports a refused add or quantity with stock %i and restores the following line', stock_quantity => {
  const catalogue = [{ ...products[0] }, products[1]];
  catalogue[0].stock_quantity = stock_quantity;
  const { order, problems } = restore(parkCart(orderFixture()), catalogue, 2, undefined, undefined, { preventOverselling: true });
  expect(problems).toEqual([stock_quantity === 0 ? 'Espresso was refused: Only 0 available for Espresso.'
    : 'Quantity for Espresso was refused: Only 1 available for Espresso.']);
  expect(order.lineItems.map(line => [line.name, line.quantity])).toEqual(stock_quantity === 0
    ? [['Cold Brew', 1]] : [['Espresso', 1], ['Cold Brew', 1]]);
});

test('restores the following line without yielding after a refused add between two catalogue lines', () => {
  const shirt = { ...products[2], type: 'simple' };
  const [shirtEntry] = catalogueEntries([shirt], traits, { currency: 'USD' });
  const { result } = restore();
  act(() => {
    result.current.add(espressoEntry, traits);
    result.current.add(coldBrewEntry, traits);
    result.current.add(shirtEntry, traits);
  });
  const catalogue = [products[0], { ...products[1] }, shirt];
  catalogue[1].stock_quantity = 0;
  const { order, problems } = restore(parkCart(result.current.order), catalogue, 2, undefined, undefined, { preventOverselling: true });
  expect(problems).toEqual(['Cold Brew was refused: Only 0 available for Cold Brew.']);
  expect(order.lineItems.map(line => [line.name, line.quantity])).toEqual([['Espresso', 1], ['T-Shirt', 1]]);
});

test('reports and skips a product missing from the catalogue', () => {
  const { order, problems } = restore(parkCart(orderFixture()), [products[1]]);
  expect(problems).toEqual(['Espresso is no longer in the catalogue.']);
  expect(order.lineItems.map(line => line.productId)).toEqual(['84']);
  expect(order.totalMinor).toBe(400);
});

test('reports and skips a product whose parked variant is no longer available', () => {
  const { order, problems } = restore(parkCart(orderFixture()), [{ ...products[0], type: 'variable' }, products[1]]);
  expect(problems).toEqual(['Espresso is no longer available.']);
  expect(order.lineItems.map(line => line.productId)).toEqual(['84']);
});

test('restores the matching synced variation with its quantity, price and discount', () => {
  const shirt = { ...products[2], variation_docs: variations.documents.filter(doc => doc.parent_id === products[2].id).map(doc => doc.payload) };
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  const lineId = builder.addLine({
    productId: '102', variantId: '106', name: 'T-Shirt · M / Black', sku: 'MER-TEE-M-BLK', quantity: 2, unitPrice: { amount: 2500, currency: 'USD' },
  });
  builder.applyLineDiscount(lineId, lineDiscount);
  const parked = parkCart(builder.getSnapshot());
  const { order, problems } = restore(parked, [shirt]);
  expect(problems).toEqual([]);
  expect(order.lineItems).toHaveLength(1);
  expect(order.lineItems[0]).toMatchObject({
    productId: '102', variantId: '106', name: 'T-Shirt · M / Black', quantity: 2, unitPriceMinor: 2500,
  });
  expect(order.subtotalMinor).toBe(builder.getSnapshot().subtotalMinor);
  expect(order.totalMinor).toBe(4950);
  expect(parkCart(order).lines).toEqual(parked.lines);
  const missingShirt = { ...shirt, variation_docs: shirt.variation_docs.slice(0, 2) };
  const missing = restore(parked, [missingShirt]);
  expect(missing.problems).toEqual(['T-Shirt · M / Black is no longer available.']);
  expect(missing.order.lineItems).toEqual([]);
});

test('reports refused line and order discounts without applying them', () => {
  const parked = parkCart(orderFixture(true));
  parked.lines[0].discounts[0].value = 601;
  parked.orderDiscounts = [{ type: 'fixed', value: 1001 }];
  const { order, problems } = restore(parked);
  expect(problems).toEqual([
    'Discount for Espresso was refused: The discount is more than the line.',
    'Order discount was refused: The discount is more than the order.',
  ]);
  expect(order.totalMinor).toBe(1000);
  expect(order.lineItems[0].discounts).toEqual([]);
  expect(order.discounts).toEqual([]);
});

// The shop is in the US (10 %); the store also has a rate for DE (20 %).
const rateRow = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
const byBilling = saleTaxContexts({ ...noTaxSettings, taxBasedOn: 'billing', baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
  taxRateTable: [{ ...rateRow, id: 1, country: 'US', rate: '10.0000', name: 'Tax' }, { ...rateRow, id: 2, country: 'DE', rate: '20.0000', name: 'MwSt' }],
} as StoreSettings, { orderCreateVersion: 14 });
const bonn = { country: 'DE', city: 'Bonn' };

/** One Espresso at 3.00, with these addresses typed on the sale. */
function typedSale(customer: ParkedCart['customer'], typedBilling?: typeof bonn) {
  const { result } = restore(undefined, products, 14, customer, byBilling);
  act(() => result.current.add(espressoEntry, traits));
  act(() => { expect(result.current.setAddresses(typedBilling, typedBilling)).toBe(true); });
  return result.current.order;
}

test('row 13: a guest address typed on the sale comes back with its tax', () => {
  const order = typedSale(undefined, bonn);
  expect(order.totalMinor).toBe(360);
  const parked = parkCart(order);
  expect(parked.addresses).toStrictEqual({ billing: bonn, shipping: bonn });
  const resumed = restore(parked, products, 14, undefined, byBilling);
  expect(resumed.problems).toEqual([]);
  expect(resumed.order.customer).toBeNull();
  expect(resumed.order.addresses).toEqual({ billing: bonn, shipping: bonn });
  expect(resumed.order.addressSource).toBe('entered');
  expect(resumed.order.totalMinor).toBe(360);
});

test('row 14: a customer whose addresses were cleared for the sale stays without them', () => {
  const order = typedSale({ ...gee, billing: bonn });
  expect(order.totalMinor).toBe(330);
  const parked = parkCart(order);
  expect(parked.addresses).toStrictEqual({});
  const resumed = restore(parked, products, 14, undefined, byBilling);
  expect(resumed.problems).toEqual([]);
  expect(resumed.order.customer).toStrictEqual({ ...gee, billing: bonn });
  expect(resumed.order.addresses).toEqual({});
  expect(resumed.order.addressSource).toBe('entered');
  expect(resumed.order.totalMinor).toBe(330);
});

test('row 15: a customer refused at resume leaves the typed address on a guest sale, and the problem names the customer', () => {
  const parked = parkCart(typedSale({ ...gee }, bonn));
  // By hand: restore() wants a new order after each step, and a refused customer leaves the order as it was.
  const { result } = restore(undefined, products, 14, undefined, byBilling);
  const steps = restoreCart(result.current, { ...parked, customer: { ...gee, email: gee.email.padStart(255, 'g') } }, products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(result.current); }); while (!step!.done);
  expect(step!.value).toEqual(["Gee Four was refused: This customer's email can't be sent to the store, so they weren't added to the sale."]);
  const { order } = result.current;
  expect(order.customer).toBeNull();
  expect(order.addresses).toEqual({ billing: bonn, shipping: bonn });
  expect(order.totalMinor).toBe(360);
});

test('a cart without typed addresses parks without the field, a customer with their own included', () => {
  expect(parkCart(orderFixture())).not.toHaveProperty('addresses');
  const { result } = restore(undefined, products, 14, { ...gee, billing: bonn }, byBilling);
  act(() => result.current.add(espressoEntry, traits));
  expect(parkCart(result.current.order)).not.toHaveProperty('addresses');
});

test('an address the sale will not take is reported, and the rest of the cart is back', () => {
  const parked = parkCart(typedSale(undefined, bonn));
  const { result } = restore(undefined, products, 14, undefined, byBilling);
  const refusing = () => ({ ...result.current, setAddresses: () => false });
  const steps = restoreCart(refusing(), parked, products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(refusing()); }); while (!step!.done);
  expect(step!.value).toEqual(['The address on this sale could not be brought back. Enter it again with the address pin beside the customer.']);
  expect(result.current.order.lineItems.map(line => line.name)).toEqual(['Espresso']);
  expect(result.current.order.totalMinor).toBe(330);
});

const typedId = [{ type: 'eu_vat', value: 'DE999999999', country: 'DE' }];
const REMOVED = { ...gee, taxIdSource: 'sale' as const };
const TYPED = { ...REMOVED, taxIds: typedId };
const copies = { customerTaxIdsCopied: true as const };

/** One Espresso for this customer, parked: with their own tax ids, or with `changed` in their place. */
function parkedWithIds(customer: ParkedCart['customer'], changed?: typeof typedId) {
  const { result } = restore(undefined, products, 14, customer, byBilling, copies);
  act(() => result.current.add(espressoEntry, traits));
  if (changed) act(() => { expect(result.current.setTaxIds(changed)).toBe(true); });
  return parkCart(result.current.order);
}

/** The cart as the till's database gives it back. */
async function stored(parked: ParkedCart) {
  const db = await createRxDatabase({
    name: `parked_typed_ids_${crypto.randomUUID()}`, multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    await parked_carts.insert(parked);
    return (await parked_carts.findOne(parked.id).exec())!.toJSON() as ParkedCart;
  } finally {
    await db.remove();
  }
}

test.each<[string, ParkedCart['customer'], typeof typedId | undefined, ParkedCart['customer'], object]>([
  ['18: typed ids', { ...gee, taxIds }, typedId, TYPED, TYPED],
  ['18: typed ids for a customer without any', gee, typedId, TYPED, TYPED],
  ['19: removed ids', { ...gee, taxIds }, [], REMOVED, REMOVED],
  ["20: the customer's own ids", { ...gee, taxIds }, undefined, { ...gee, taxIds }, { ...gee, taxIds, taxIdSource: 'customer' }],
])('81t row %s come back from the database as they were parked', async (_, customer, changed, inCart, onSale) => {
  const cart = await stored(parkedWithIds(customer, changed));
  // Strict: a cart with the customer's own ids has no taxIdSource.
  expect(cart.customer).toStrictEqual(inCart);
  const { order, problems } = restore(cart, products, 14, undefined, byBilling, copies);
  expect(problems).toEqual([]);
  // Strict: nothing is left of the id that is put on and off again for removed ids.
  expect(order.customer).toStrictEqual(onSale);
  expect(order.lineItems.map(line => line.name)).toEqual(['Espresso']);
  expect(order.totalMinor).toBe(330);
});

test.each<[string, Customer, Customer]>([
  ['another customer, typed ids', TYPED, walkIn],
  ['the same customer with own ids, typed ids', TYPED, { ...gee, taxIds: otherIds }],
  ['the same customer with own ids, removed ids', REMOVED, { ...gee, taxIds: otherIds }],
])('81t row 21: a late default customer leaves the ids of the parked sale: %s', (_, parkedFor, late) => {
  const { order, problems, expected } = resumeWithLateDefault(parkedFor, late, copies);
  expect(problems).toEqual([]);
  expect(order.customer).toStrictEqual(parkedFor);
  expect(expected).toStrictEqual(parkedFor);
});

test('81t row 22: typed ids the sale will not take are reported, and the rest of the cart is back', () => {
  const parked = parkedWithIds(gee, typedId);
  const { result } = restore(undefined, products, 14, undefined, byBilling, copies);
  const refusing = () => ({ ...result.current, setTaxIds: () => false });
  const steps = restoreCart(refusing(), parked, products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(refusing()); }); while (!step!.done);
  expect(step!.value).toEqual(['The tax IDs on this sale could not be brought back. Enter them again with the address pin beside the customer.']);
  expect(result.current.order.lineItems.map(line => line.name)).toEqual(['Espresso']);
  expect(result.current.order.customer).toStrictEqual(gee);
});

test.each<[string, 'none' | 'empty' | 'all', typeof bonn | undefined, number]>([
  ['1: the placeholder is not taken off', 'empty', undefined, 2],
  ['2: the same with a typed address', 'empty', bonn, 2],
  ['3: the placeholder is not put on', 'all', undefined, 1],
  ['3: nothing is refused', 'none', undefined, 1],
])('906 row %s: removed ids leave no placeholder on the customer', (_, refused, address, customerCalls) => {
  const before = restore(parkedWithIds({ ...gee, taxIds }, []), products, 14, undefined, byBilling, copies).result;
  if (address) act(() => { expect(before.current.setAddresses(address, address)).toBe(true); });
  const { result } = restore(undefined, products, 14, undefined, byBilling, copies);
  let calls = 0;
  const refusing = (): typeof result.current => {
    const sale = result.current;
    return { ...sale, setCustomer: customer => { calls++; sale.setCustomer(customer); },
      setTaxIds: ids => refused !== 'all' && (refused === 'none' || ids.length > 0) && sale.setTaxIds(ids) };
  };
  const steps = restoreCart(refusing(), parkCart(before.current.order), products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(refusing()); }); while (!step!.done);
  expect(step!.value).toEqual(refused === 'none' ? [] : ['The tax IDs on this sale could not be brought back. Enter them again with the address pin beside the customer.']);
  const { order } = result.current;
  expect(order.customer).toStrictEqual(refused === 'none' ? REMOVED : gee);
  expect(order.lineItems.map(line => line.name)).toEqual(['Espresso']);
  expect(order.addressSource === 'entered').toBe(address !== undefined);
  if (address) expect(order.addresses).toEqual({ billing: address, shipping: address });
  expect(calls).toBe(customerCalls);
});

test('81tb row 11: a customer refused at resume takes the typed ids along, and only the refusal is reported', () => {
  const parked = parkedWithIds(gee, typedId);
  const { result } = restore(undefined, products, 14, undefined, byBilling, copies);
  let writes = 0;
  const counting = () => ({ ...result.current, setTaxIds: () => { writes++; return false; } });
  const steps = restoreCart(counting(), { ...parked, customer: { ...parked.customer!, email: gee.email.padStart(255, 'g') } }, products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(counting()); }); while (!step!.done);
  expect(step!.value).toEqual(["Gee Four was refused: This customer's email can't be sent to the store, so they weren't added to the sale."]);
  expect(result.current.order.customer).toBeNull();
  expect(result.current.order.lineItems.map(line => line.name)).toEqual(['Espresso']);
  expect(writes).toBe(0);
});

test("a v8 cart with the customer's own tax ids migrates to v12 unchanged", async () => {
  const v8Schema = JSON.parse(JSON.stringify(parkedCartSchema));
  v8Schema.version = 8;
  delete v8Schema.properties.taxExempt;
  delete v8Schema.properties.meta;
  delete v8Schema.properties.customer.properties.taxIdSource;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_typed_ids_migration', multiInstance: false, storage };
  const parked = parkCart({ ...orderFixture(), customer: { ...gee, taxIds } });
  const { 9: _, 10: __, 11: ___, 12: ____, ...toV8 } = parkedCartMigrationStrategies;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({ parked_carts: { schema: v8Schema, migrationStrategies: toV8 } });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    expect((await parked_carts.find().exec()).map(cart => cart.toJSON())).toStrictEqual([parked]);
  } finally {
    await db.remove();
  }
});

test('a v7 cart migrates to v12 unchanged, and v12 stores typed addresses', async () => {
  const v7Schema = JSON.parse(JSON.stringify(parkedCartSchema));
  v7Schema.version = 7;
  delete v7Schema.properties.taxExempt;
  delete v7Schema.properties.meta;
  delete v7Schema.properties.addresses;
  delete v7Schema.properties.customer.properties.taxIdSource;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_addresses_migration', multiInstance: false, storage };
  const parked = parkCart({ ...orderFixture(), customer: { ...gee, billing, shipping, taxIds } });
  const identity = (doc: any) => doc;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({
    parked_carts: { schema: v7Schema, migrationStrategies: { 1: identity, 2: identity, 3: identity, 4: identity, 5: identity, 6: identity, 7: identity } },
  });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    expect(parked_carts.schema.version).toBe(12);
    const carts = await parked_carts.find().exec();
    expect(carts.map(cart => cart.toJSON())).toStrictEqual([parked]);
    for (const typed of [parkCart(typedSale(undefined, bonn)), parkCart(typedSale({ ...gee, billing }))]) {
      await parked_carts.insert(typed);
      expect((await parked_carts.findOne(typed.id).exec())!.toJSON()).toStrictEqual(typed);
    }
  } finally {
    await db.remove();
  }
});

const EXEMPT_LOST = 'This sale was tax exempt, and that could not be brought back. Turn on Tax exempt in Order details if the store still takes it.';
const exemptStore = { rate: 100000, taxExempt: true };
/** Espresso 3.00, a fee of 5.00 and a custom line of 3.00: 12.10 with 10 % tax, 11.00 exempt. */
function chargedSale(exempt: boolean) {
  const { result } = restore(undefined, products, 14, undefined, undefined, exemptStore);
  act(() => result.current.add(espressoEntry, traits));
  act(() => { result.current.addFee({ name: 'Service', amountMinor: 500 }); });
  act(() => { result.current.addCustomLine({ name: 'Gift wrap', priceMinor: 300 }); });
  expect(result.current.order.totalMinor).toBe(1210);
  if (!exempt) return result.current.order;
  act(() => { expect(result.current.setTaxExempt(true)).toBe(true); });
  expect(result.current.order.totalMinor).toBe(1100);
  return result.current.order;
}

test('85 row 18: an exempt sale parks, is stored and comes back exempt at its total', async () => {
  const parked = await stored(parkCart(chargedSale(true)));
  expect(parked.taxExempt).toBe(true);
  const { order, problems } = restore(parked, products, 14, undefined, undefined, exemptStore);
  expect(problems).toEqual([]);
  expect(order.taxExempt).toBe(true);
  expect(order.totalMinor).toBe(1100);
  expect(parked.totalMinor).toBe(1100);
});

test('85 row 19: a taxed sale is stored without the mark, and its restore does not ask for it', async () => {
  for (const exempt of [true, false]) {
    const parked = await stored(parkCart(chargedSale(exempt)));
    expect('taxExempt' in parked).toBe(exempt);
    const { result } = restore(undefined, products, 14, undefined, undefined, exemptStore);
    const asked: boolean[] = [];
    const counting = () => ({ ...result.current, setTaxExempt: (on: boolean) => { asked.push(on); return result.current.setTaxExempt(on); } });
    const steps = restoreCart(counting(), parked, products, traits, 'USD');
    let step: IteratorResult<void, string[]>;
    do act(() => { step = steps.next(counting()); }); while (!step!.done);
    expect(step!.value).toEqual([]);
    expect(asked).toEqual(exempt ? [true] : []);
    expect(result.current.order.totalMinor).toBe(exempt ? 1100 : 1210);
  }
});

test('85 row 20: a store that no longer takes it gets the sale back taxed, and the cashier is told', async () => {
  const parked = await stored(parkCart(chargedSale(true)));
  const { order, problems } = restore(parked, products, 14, undefined, undefined, { rate: 100000 });
  expect(problems).toEqual([EXEMPT_LOST]);
  expect('taxExempt' in order).toBe(false);
  expect(order.totalMinor).toBe(1210);
  expect(order.lineItems.map(line => line.name)).toEqual(['Espresso', 'Gift wrap']);
  expect(order.fees?.map(fee => fee.name)).toEqual(['Service']);
});

test('85 row 22: a v9 cart migrates to v12 unchanged and restores taxed', async () => {
  const v9Schema = JSON.parse(JSON.stringify(parkedCartSchema));
  v9Schema.version = 9;
  delete v9Schema.properties.taxExempt;
  delete v9Schema.properties.meta;
  const storage = wrappedValidateAjvStorage({ storage: getRxStorageMemory() });
  const options = { name: 'parked_tax_exempt_migration', multiInstance: false, storage };
  const parked = parkCart(chargedSale(false));
  const { 10: _, 11: __, 12: ___, ...toV9 } = parkedCartMigrationStrategies;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({ parked_carts: { schema: v9Schema, migrationStrategies: toV9 } });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  try {
    const { parked_carts } = await db.addCollections({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    expect(parked_carts.schema.version).toBe(12);
    const [cart] = (await parked_carts.find().exec()).map(doc => doc.toJSON() as ParkedCart);
    expect(cart).toStrictEqual(parked);
    const { order, problems } = restore(cart, products, 14, undefined, undefined, exemptStore);
    expect(problems).toEqual([]);
    expect('taxExempt' in order).toBe(false);
    expect(order.totalMinor).toBe(1210);
  } finally {
    await db.remove();
  }
});

const STILL_EXEMPT = 'This sale is still tax exempt. Add a product, then turn it off in Order details if tax is due.';
type Charge = Parameters<ReturnType<typeof useSale>['addFee']>[0];
/** One Espresso at 3.00, a fee and a shipping line of 13.20 on a 10 % store: the cart parked taxed, then made exempt and parked again. */
function parkedCharges(fee: Partial<Charge>, courier: Partial<Charge>) {
  const { result } = restore(undefined, products, 14, undefined, undefined, exemptStore);
  act(() => result.current.add(espressoEntry, traits));
  act(() => { result.current.addFee({ name: 'Service', amountMinor: 1320, ...fee }); });
  act(() => { result.current.addShipping({ name: 'Courier', amountMinor: 1320, ...courier }); });
  const taxed = parkCart(result.current.order);
  act(() => { expect(result.current.setTaxExempt(true)).toBe(true); });
  return { taxed, exempt: parkCart(result.current.order), totalMinor: result.current.order.totalMinor, result };
}
const withTax = { amountIncludesTax: true };

test('85 row 31: an exempt sale parks its charges as they were entered, at the exempt total', () => {
  const { exempt, totalMinor } = parkedCharges(withTax, withTax);
  expect(exempt.fees).toStrictEqual([{ name: 'Service', amountMinor: 1320, taxStatus: 'taxable', ...withTax }]);
  expect(exempt.shipping).toStrictEqual([{ name: 'Courier', amountMinor: 1320, taxStatus: 'taxable', ...withTax }]);
  expect(totalMinor).toBe(2700);
  expect(exempt.totalMinor).toBe(2700);
});

test('85 row 32: charges of a parked exempt sale cost what was entered when the rate has changed and the exemption goes off', async () => {
  const cart = await stored(parkedCharges(withTax, withTax).exempt);
  const { result, problems } = restore(cart, products, 14, undefined, undefined, { rate: 200000, taxExempt: true });
  expect(problems).toEqual([]);
  expect(result.current.order.taxExempt).toBe(true);
  act(() => { expect(result.current.setTaxExempt(false)).toBe(true); });
  const { fees, shipping: lines, totalMinor } = result.current.order;
  // 13.20 with 2.20 tax in it: 11.00 net.
  const figures = [...fees!, ...lines!].map(({ amountMinor, amountIncludesTax, taxMicros }) => [amountMinor, amountIncludesTax, Number(taxMicros) / 1e6]);
  expect(figures).toEqual([[1320, true, 220], [1320, true, 220]]);
  // Espresso 3.60 and twice 13.20.
  expect(totalMinor).toBe(3000);
});

// A known fault in @tallyui/pos, not what we want. When this fails after a @tallyui upgrade the fault is cured: expect the fee at 1320
// with tax and a total of 3000, as in row 32, and take the limit out of the release notes.
test('85 row 40, a known limit (TallyUI#3538): a fee undone on an exempt sale comes back at its net amount', async () => {
  const { result: before } = parkedCharges(withTax, withTax);
  expect(before.current.order.totalMinor).toBe(2700);
  const { id } = before.current.order.fees![0];
  const removal = before.current.removal('fee', id)!;
  act(() => { expect(before.current.removeFee(id)).toBeNull(); });
  expect(before.current.order.fees ?? []).toEqual([]);
  act(() => { expect(before.current.restore(removal)).toBeNull(); });
  expect(before.current.order.totalMinor).toBe(2700);
  const cart = await stored(parkCart(before.current.order));
  expect(cart.fees).toStrictEqual([{ name: 'Service', amountMinor: 1200, taxStatus: 'taxable' }]);
  expect(cart.shipping).toStrictEqual([{ name: 'Courier', amountMinor: 1320, taxStatus: 'taxable', ...withTax }]);
  const { result, problems } = restore(cart, products, 14, undefined, undefined, { rate: 200000, taxExempt: true });
  expect(problems).toEqual([]);
  act(() => { expect(result.current.setTaxExempt(false)).toBe(true); });
  // Espresso 3.60, the fee 12.00 and 2.40 tax, shipping 13.20.
  expect(result.current.order.totalMinor).toBe(3120);
});

test.each<[string, Partial<Charge>, Partial<Charge>, object]>([
  ['33: charges entered without tax', {}, {}, { amountMinor: 1320 }],
  ['34: a percent fee', { percent: 10 }, {}, { amountMinor: 30, percent: 10 }],
  ['34: a percent fee that includes tax', { percent: 10, ...withTax }, withTax, { amountMinor: 30, percent: 10, ...withTax }],
])('85 row %s parks from an exempt sale as from the taxed one', (_, fee, courier, asParked) => {
  const { taxed, exempt, totalMinor } = parkedCharges(fee, courier);
  expect(exempt.fees).toStrictEqual([{ name: 'Service', taxStatus: 'taxable', ...asParked }]);
  expect(exempt.shipping).toStrictEqual([{ name: 'Courier', amountMinor: 1320, taxStatus: 'taxable', ...courier }]);
  expect(exempt).toStrictEqual({ ...taxed, id: exempt.id, parkedAt: exempt.parkedAt, taxExempt: true, totalMinor });
});

// One Espresso at 3.00 beside the charges, on a store that adds 10 % to its prices. Every figure is worked out by hand, in cents.
test.each([
  // 13.20 holds 1.20 tax at 10 % and 2.20 at 20 %, so an exempt charge is 12.00, or 11.00.
  { charges: '13.20 and 13.20, both with tax in them', fee: withTax, courier: withTax,
    parked: 2700, at10: 2700, at20: 2500, off10: 2970, off20: 3000 },
  { charges: '13.20 and 13.20, both without tax', fee: {}, courier: {},
    parked: 2940, at10: 2940, at20: 2940, off10: 3234, off20: 3528 },
  // The fee is 0.30.
  { charges: 'a 10 % fee and 13.20, both without tax', fee: { percent: 10 }, courier: {},
    parked: 1650, at10: 1650, at20: 1650, off10: 1815, off20: 1980 },
  // The fee is 0.30 with its tax: 0.27 exempt at 10 %, 0.25 at 20 %.
  { charges: 'a 10 % fee and 13.20, both with tax in them', fee: { percent: 10, ...withTax }, courier: withTax,
    parked: 1527, at10: 1527, at20: 1425, off10: 1680, off20: 1710 },
])('85 money: $charges', async ({ fee, courier, parked, at10, at20, off10, off20 }) => {
  const { taxed, exempt, totalMinor } = parkedCharges(fee, courier);
  expect(taxed.totalMinor).toBe(off10);
  expect(totalMinor).toBe(parked);
  const cart = await stored(exempt);
  expect(cart.totalMinor).toBe(parked);
  for (const [rate, back, off] of [[100000, at10, off10], [200000, at20, off20]]) {
    const { result, problems } = restore(cart, products, 14, undefined, undefined, { rate, taxExempt: true });
    expect(problems).toEqual([]);
    expect(result.current.order.taxExempt).toBe(true);
    expect(result.current.order.totalMinor).toBe(back);
    act(() => { expect(result.current.setTaxExempt(false)).toBe(true); });
    expect('taxExempt' in result.current.order).toBe(false);
    expect(result.current.order.totalMinor).toBe(off);
  }
});

test('85 row 35: an exempt cart whose only product is gone says that the sale is still exempt', () => {
  const { result } = restore(undefined, products, 14, undefined, undefined, exemptStore);
  act(() => result.current.add(espressoEntry, traits));
  act(() => { expect(result.current.setTaxExempt(true)).toBe(true); });
  const { order, problems } = restore(parkCart(result.current.order), [], 14, undefined, undefined, exemptStore);
  expect(problems).toEqual(['Espresso is no longer in the catalogue.', STILL_EXEMPT]);
  expect(order.lineItems).toEqual([]);
  expect(order.taxExempt).toBe(true);
});

test('85 row 39: an exempt cart whose product is gone and whose fee is back gets the same sentence', () => {
  const { result } = restore(undefined, products, 14, undefined, undefined, exemptStore);
  act(() => result.current.add(espressoEntry, traits));
  act(() => { result.current.addFee({ name: 'Service', amountMinor: 500 }); });
  act(() => { expect(result.current.setTaxExempt(true)).toBe(true); });
  const { order, problems } = restore(parkCart(result.current.order), [], 14, undefined, undefined, exemptStore);
  expect(problems).toEqual(['Espresso is no longer in the catalogue.', STILL_EXEMPT]);
  expect(order.fees).toMatchObject([{ name: 'Service', amountMinor: 500 }]);
  expect(order.lineItems).toEqual([]);
  expect(order.taxExempt).toBe(true);
});

test.each<[string, 'setAddresses' | 'setTaxIds' | null, string[]]>([
  ['36: the exemption comes back once, after the customer, the tax ids and the address', null, []],
  ['37: a refused address leaves the sale exempt', 'setAddresses', ['The address on this sale could not be brought back. Enter it again with the address pin beside the customer.']],
  ['37b: refused tax IDs leave the sale exempt', 'setTaxIds', ['The tax IDs on this sale could not be brought back. Enter them again with the address pin beside the customer.']],
])('85 row %s', (_, refused, expected) => {
  const store = { ...copies, taxExempt: true };
  const open = () => restore(undefined, products, 14, undefined, byBilling, store).result;
  const before = open();
  act(() => before.current.setCustomer(gee));
  act(() => before.current.add(espressoEntry, traits));
  act(() => { expect(before.current.setTaxIds(typedId)).toBe(true); });
  act(() => { expect(before.current.setAddresses(bonn, bonn)).toBe(true); });
  act(() => { expect(before.current.setTaxExempt(true)).toBe(true); });
  const after = open();
  const calls: string[] = [];
  const recording = () => {
    const sale = after.current;
    const noted = <A extends unknown[], R>(name: string, call: (...args: A) => R) => (...args: A) => { calls.push(name); return call(...args); };
    return { ...sale, setCustomer: noted('setCustomer', sale.setCustomer), setTaxIds: noted('setTaxIds', refused === 'setTaxIds' ? () => false : sale.setTaxIds),
      setAddresses: noted('setAddresses', refused === 'setAddresses' ? () => false : sale.setAddresses), setTaxExempt: noted('setTaxExempt', sale.setTaxExempt) };
  };
  const steps = restoreCart(recording(), parkCart(before.current.order), products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(recording()); }); while (!step!.done);
  expect(step!.value).toEqual(expected);
  expect(new Set(calls)).toEqual(new Set(['setCustomer', 'setTaxIds', 'setAddresses', 'setTaxExempt']));
  // Its first call is the last call of all: once, and after the others.
  expect(calls.indexOf('setTaxExempt')).toBe(calls.length - 1);
  expect(after.current.order.taxExempt).toBe(true);
  expect(after.current.order.totalMinor).toBe(300);
});

const fields = [{ key: 'gift_wrap', value: 'Red' }, { key: 'desk', value: '' }];
function saleWithFields() {
  const { result } = restore(undefined, products, 12);
  act(() => result.current.add(espressoEntry, traits));
  act(() => { for (const { key, value } of fields) result.current.setMeta(key, value); });
  return result.current.order;
}

test('87: a parked sale is stored with its custom fields and comes back with them in order, on an older store too', async () => {
  const parked = await stored(parkCart(saleWithFields()));
  expect(parked.meta).toStrictEqual(fields);
  const { order, problems } = restore(parked, products, 11);
  expect(problems).toEqual([]);
  expect(order).toMatchObject({ meta: fields, totalMinor: 300 });
  // A sale without custom fields parks no key for them.
  for (const none of [orderFixture(), { ...orderFixture(), meta: [] }]) expect(parkCart(none)).not.toHaveProperty('meta');
});

test('87: a custom field the sale refuses is reported, and the rest of the sale is back', () => {
  const { result } = restore(undefined, products, 12);
  const refusing = () => ({ ...result.current, setMeta: (key: string, value: string | null) => key !== 'gift_wrap' && result.current.setMeta(key, value) });
  const steps = restoreCart(refusing(), parkCart(saleWithFields()), products, traits, 'USD');
  let step: IteratorResult<void, string[]>;
  do act(() => { step = steps.next(refusing()); }); while (!step!.done);
  expect(step!.value).toEqual(['The custom field gift_wrap could not be brought back.']);
  expect(result.current.order.meta).toEqual([fields[1]]);
  expect(result.current.order.lineItems.map(line => line.name)).toEqual(['Espresso']);
});

test('87: a v10 cart migrates to v12 unchanged and restores without custom fields', async () => {
  const v10Schema = { ...JSON.parse(JSON.stringify(parkedCartSchema)), version: 10 };
  delete v10Schema.properties.meta;
  const options = { name: 'parked_custom_fields_migration', multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) };
  const parked = parkCart({ ...chargedSale(true), note: 'Collect Friday' });
  const { 11: _, 12: __, ...toV10 } = parkedCartMigrationStrategies;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({ parked_carts: { schema: v10Schema, migrationStrategies: toV10 } });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  const { parked_carts } = await db.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  const [cart] = (await parked_carts.find().exec()).map(doc => doc.toJSON() as ParkedCart);
  expect(parked_carts.schema.version).toBe(12);
  await db.remove();
  expect(cart).toStrictEqual(parked);
  const { order, problems } = restore(cart, products, 14, undefined, undefined, exemptStore);
  expect(problems).toEqual([]);
  expect(order).toMatchObject({ note: 'Collect Friday', taxExempt: true });
});

/** A real sale of an Espresso (3.00, or `typed`) and an untouched Cold Brew (4.00). */
function saleWithPrice(typed?: number) {
  const { result } = restore();
  act(() => result.current.add(espressoEntry, traits));
  act(() => result.current.add(coldBrewEntry, traits));
  if (typed !== undefined) act(() => { result.current.setUnitPrice(result.current.order.lineItems[0].id, typed); });
  return result.current.order;
}
const pricesOf = (order: ReturnType<typeof saleWithPrice>) => order.lineItems.map(line => [line.name, line.unitPriceMinor, line.typedPrice]);

test('a v11 cart migrates to v12 unchanged and restores its price without the typed mark', async () => {
  const v11Schema = { ...JSON.parse(JSON.stringify(parkedCartSchema)), version: 11 };
  delete v11Schema.properties.lines.items.properties.price.properties.typed;
  const options = { name: 'parked_typed_price_migration', multiInstance: false, storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) };
  const parked = parkCart(saleWithPrice(225));
  delete parked.lines[0].price!.typed;
  const { 12: _, ...toV11 } = parkedCartMigrationStrategies;
  const oldDb = await createRxDatabase(options);
  const old = await oldDb.addCollections({ parked_carts: { schema: v11Schema, migrationStrategies: toV11 } });
  await old.parked_carts.insert(parked);
  await oldDb.close();
  const db = await createRxDatabase(options);
  const { parked_carts } = await db.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  const [cart] = (await parked_carts.find().exec()).map(doc => doc.toJSON() as ParkedCart);
  expect(parked_carts.schema.version).toBe(12);
  await db.remove();
  expect(cart).toStrictEqual(parked);
  const { order, problems } = restore(cart);
  expect(problems).toEqual([]);
  expect(pricesOf(order)).toEqual([['Espresso', 225, undefined], ['Cold Brew', 400, undefined]]);
});

test('a typed price is parked with its mark, an untouched one without the key, and the schema takes both', async () => {
  const parked = await stored(parkCart(saleWithPrice(225)));
  expect(parked.lines.map(({ price }) => price)).toStrictEqual([
    { unitMinor: 225, regularMinor: 300, taxInclusive: false, typed: true }, { unitMinor: 400, regularMinor: 500, taxInclusive: false }]);
});

test('a restored typed price stays typed; a parked price that is not today\'s and nobody typed is kept without the mark', () => {
  const parked = parkCart(saleWithPrice(225));
  const dearer = products.map(product => product.id === 84 ? { ...product, price: '4.50', sale_price: '4.50' } : product);
  const { order, problems } = restore(parked, dearer);
  expect(problems).toEqual([]);
  expect(pricesOf(order)).toEqual([['Espresso', 225, true], ['Cold Brew', 400, undefined]]);
  expect(order.totalMinor).toBe(parked.totalMinor);
});

test('#1052 A-1: the id of a copy names its order, a plain id names none', () => {
  const orderId = crypto.randomUUID();
  expect([copiedOrderId(`${orderId}~1a2b3c4d`), copiedOrderId(orderId)]).toEqual([orderId, undefined]);
  const order = { ...orderFixture(), id: '1767250000000-12345' };
  const [one, other] = [parkCart(order).id, parkCart(order).id];
  expect([copiedOrderId(one), copiedOrderId(other), one === other, one.length <= 64]).toEqual([order.id, order.id, false, true]);
});

const fullCart: ParkedCart = {
  ...parkCart({ ...orderFixture(true), customer: gee, addresses: { billing }, addressSource: 'entered', note: 'Call first', meta: [{ key: 'table', value: '4' }] }),
  taxExempt: true, coupons: ['ten'],
  fees: [{ name: 'Service', amountMinor: 500, taxStatus: 'none' }], shipping: [{ name: 'Courier', amountMinor: 700, taxStatus: 'none' }],
};
const reversed = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).reverse()) as T;

test('#1052 A-2: the same content is the same sale, whatever its id, times, key order and undefined fields', () => {
  const again = reversed({ ...fullCart, id: 'again', parkedAt: '2026-12-01T00:00:00.000Z', totalMinor: 1, itemCount: 1,
    customer: reversed({ ...gee, billing: undefined }), lines: fullCart.lines.map(line => reversed({ ...line, picks: undefined })) });
  expect(Object.keys(again)).not.toEqual(Object.keys(fullCart));
  expect([sameSale(fullCart, again), sameSale(again, fullCart)]).toEqual([true, true]);
});

const [firstLine, ...otherLines] = fullCart.lines;
test.each<[string, Partial<ParkedCart>]>([
  ['quantity', { lines: [{ ...firstLine, quantity: 3 }, ...otherLines] }], ['line discount', { lines: [{ ...firstLine, discounts: [] }, ...otherLines] }],
  ['price', { lines: [{ ...firstLine, price: { ...firstLine.price!, unitMinor: 310 } }, ...otherLines] }],
  ['order discount', { orderDiscounts: [{ ...orderDiscount, value: 11 }] }], ['note', { note: undefined }],
  ['customer', { customer: { ...gee, id: '8' } }], ['fee', { fees: [{ ...fullCart.fees![0], amountMinor: 501 }] }],
  ['shipping line', { shipping: [{ ...fullCart.shipping![0], name: 'Pickup' }] }], ['coupon', { coupons: ['ten', 'five'] }],
  ['tax exempt', { taxExempt: undefined }], ['meta', { meta: [{ key: 'table', value: '5' }] }],
  ['address', { addresses: { billing: { ...billing, postcode: 'N1 1AB' } } }],
])('#1052 A-2: another %s is another sale', (_field, change) => {
  expect([sameSale(fullCart, { ...fullCart, ...change }), sameSale({ ...fullCart, ...change }, fullCart)]).toEqual([false, false]);
});
