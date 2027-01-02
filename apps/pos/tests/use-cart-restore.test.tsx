import { createElement } from 'react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { addRxPlugin, createRxDatabase, type RxCollection } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { catalogueEntries, createOrderBuilder, orderDraftSchema, TaxProvider, useSale } from '@tallyui/pos';
import { attachLogStore, logRecordMigrationStrategies, logRecordSchema, TALLYUI_LOGGERS, type LogCollection } from '../lib/logs/log-store';
import { parkCart, restoreCart } from '../lib/sale/parked-carts';
import { useCartRestore, type CartRestore, type RestoreResult } from '../lib/sale/use-cart-restore';
import products from './fixtures/products.json';

const traits = createWooCommerceConnector().traits.product;
const lineDiscount = { type: 'fixed' as const, value: 50, label: 'Staff', couponCode: 'STAFF' };
const orderDiscount = { type: 'percentage' as const, value: 10, label: 'Ten percent' };
afterEach(cleanup);

function orderFixture(withOrderDiscount = false) {
  const builder = createOrderBuilder({
    currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false },
  });
  const espresso = builder.addLine({
    productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' },
  });
  builder.addLine({
    productId: '84', variantId: '84', name: 'Cold Brew', quantity: 1, unitPrice: { amount: 400, currency: 'USD' },
  });
  builder.applyLineDiscount(espresso, lineDiscount);
  if (withOrderDiscount) builder.applyOrderDiscount(orderDiscount);
  return builder.getSnapshot();
}

// 255 characters: one more than the sale takes, so useSale refuses the customer.
const refusedCustomer = { id: '7', name: 'Gee Four', email: `${'a'.repeat(243)}@example.com` };
const gee = { id: '7', name: 'Gee Four', email: 'gee@example.com' };
const walkIn = { id: '9', name: 'Walk-in' };
const linesBack = async () => {};
type Till = Pick<CartRestore, 'restoring'> & { sale: ReturnType<typeof useSale>; setDefaultCustomer(customer: typeof walkIn): void };

/** While `current` is true the next render gives the restore the sale of the render before, notes both ids and sets it back. */
type Older = { current: boolean; handed: { given: string; newest: string }[] };

// `afterStep` runs after the restore's own effect of each render, so what it does arrives with the next step.
function setup(catalogue = products, { defaultCustomer: firstDefault, productTraits = traits, applyCoupon, beforeStep, afterStep, drafts, onFilling, older }: {
  defaultCustomer?: { id: string; name: string }; productTraits?: typeof traits; applyCoupon?: (code: string) => Promise<string | null>;
  beforeStep?: (till: Till) => void; afterStep?: (till: Till) => void; drafts?: RxCollection; onFilling?: (filling: boolean) => void;
  older?: Older;
} = {}) {
  const { result } = renderHook(() => {
    const [defaultCustomer, setDefaultCustomer] = useState(firstDefault);
    const real = useSale({ currency: 'USD' }, {
      registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2 }, defaultCustomer, drafts,
    });
    const sale = applyCoupon ? { ...real, applyCoupon } : real;
    const before = useRef(sale);
    const given = older?.current ? before.current : sale;
    if (older?.current) {
      older.current = false;
      older.handed.push({ given: given.order.id, newest: sale.order.id });
    }
    before.current = sale;
    useEffect(() => { beforeStep?.(till); });
    const till = { sale, setDefaultCustomer, ...useCartRestore(given, catalogue, productTraits, 'USD', onFilling) };
    useEffect(() => { afterStep?.(till); });
    return till;
  }, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, {
      ratesPpm: {}, pricesIncludeTax: false, children,
    }),
  });
  return { result };
}

test('clears the sale and restores a parked cart', async () => {
  const { result } = setup();
  const unrelated = catalogueEntries([{ ...products[0], id: 999 }], traits, { currency: 'USD' })[0];
  act(() => result.current.sale.add(unrelated, traits));
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: true, problems: [] }); });
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
  expect(result.current.sale.order.lineItems.map(line => line.quantity)).toEqual([2, 1]);
  expect(result.current.restoring).toBeUndefined();
});

test('reports a missing product and restores the available line', async () => {
  const { result } = setup([products[1]]);
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: true, problems: ['Espresso is no longer in the catalogue.'] }); });
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['84']);
  expect(result.current.restoring).toBeUndefined();
});

test('settles an empty cart restore and clears restoring', async () => {
  const { result } = setup();
  const empty = { id: 'empty', parkedAt: new Date().toISOString(), lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0 };
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore(empty, linesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: true, problems: [] }); });
  expect(result.current.restoring).toBeUndefined();
});

test.each([
  ['no default customer', undefined],
  ['a default customer', { id: '9', name: 'Walk-in' }],
])('a refused customer is reported and the sale comes back as Guest: %s', async (_, defaultCustomer) => {
  expect(refusedCustomer.email).toHaveLength(255);
  const { result } = setup(products, { defaultCustomer });
  expect(result.current.sale.order.customer?.id).toBe(defaultCustomer?.id);
  const parked = { ...parkCart(orderFixture()), customer: refusedCustomer };
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore(parked, linesBack); });
  let done!: RestoreResult;
  await act(async () => { done = await pending; });
  const { order, error } = result.current.sale;
  expect(order.lineItems.map(line => [line.productId, line.quantity, line.unitPriceMinor])).toEqual([['80', 2, 300], ['84', 1, 400]]);
  expect(order.totalMinor).toBe(parked.totalMinor);
  expect(order.customer).toBeNull();
  expect(error).toBeNull();
  expect(done).toEqual({ restored: true, problems: [expect.stringContaining('Gee Four was refused:')] });
  expect(done).not.toEqual({ restored: true, problems: [expect.stringContaining('..')] });
});

test('a step that throws ends the restore on an empty sale, and the next restore works', async () => {
  let broken = true;
  // Only the second product breaks, so the first line is already on the sale when the step throws.
  const { result } = setup(products, { productTraits: { ...traits, getId: product => {
    if (broken && product.id === 84) throw new Error('broken product');
    return traits.getId(product);
  } } });
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: false, message: 'The sale could not be resumed: broken product.' }); });
  expect(result.current.restoring).toBeUndefined();
  expect(result.current.sale.order.lineItems).toEqual([]);
  broken = false;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: true, problems: [] }); });
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
});

test('a coupon whose check throws is reported and the next one is still tried', async () => {
  const applyCoupon = vi.fn(async (code: string) => {
    if (code === 'ten') throw new Error('could not requestRemote: {}');
    return null;
  });
  const { result } = setup(products, { applyCoupon });
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), coupons: ['ten', 'five'] }, linesBack); });
  let done!: RestoreResult;
  await act(async () => { done = await pending; });
  expect(done).toEqual({ restored: true, problems: ['Coupon ten was removed: it could not be checked.'] });
  expect(JSON.stringify(done)).not.toContain('requestRemote');
  expect(applyCoupon.mock.calls).toEqual([['ten'], ['five']]);
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
});

test('a coupon whose check throws leaves a row in the till log', async () => {
  addRxPlugin(RxDBMigrationSchemaPlugin);
  const logsDb = await createRxDatabase({ name: `restore_logs_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  const { logs } = await logsDb.addCollections<{ logs: LogCollection }>({
    logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies } });
  const store = attachLogStore(logs, { loggers: TALLYUI_LOGGERS });
  try {
    const { result } = setup(products, { applyCoupon: async () => { throw new Error('the coupons are closed'); } });
    let pending!: Promise<RestoreResult>;
    act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), coupons: ['ten'] }, linesBack); });
    await act(async () => { await pending; });
    await store.flush();
    const rows = (await logs.find().exec()).map(row => row.toJSON());
    expect(rows.filter(row => row.scope === 'cart')).toMatchObject([
      { level: 'warn', message: 'Coupon could not be applied', code: 'ten', detail: expect.stringContaining('the coupons are closed') },
    ]);
  } finally {
    await store.detach();
    await logsDb.close();
  }
});

test('another sale started while the lines come back ends the restore and stays', async () => {
  let started = false;
  let startedId: string | undefined;
  const { result } = setup(products, { afterStep: ({ sale }) => {
    if (started) startedId ??= sale.order.id;
    else if (sale.order.lineItems.length) { started = true; sale.newSale(); }
  } });
  const onLinesBack = vi.fn(linesBack);
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), onLinesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: false, message: 'The sale could not be resumed: another sale was started.' }); });
  expect(started).toBe(true);
  expect(result.current.sale.order.id).toBe(startedId);
  expect(result.current.sale.order.lineItems).toEqual([]);
  expect(result.current.restoring).toBeUndefined();
  expect(onLinesBack).not.toHaveBeenCalled();
});

test('C3: a new sale started while a coupon is checked gets no coupon and no message about one', async () => {
  let answer!: (refusal: string | null) => void;
  const applyCoupon = vi.fn((_code: string) => new Promise<string | null>(resolve => { answer = resolve; }));
  const { result } = setup(products, { applyCoupon });
  let pending!: Promise<RestoreResult>;
  await act(async () => { pending = result.current.restore({ ...parkCart(orderFixture()), coupons: ['ten', 'five'] }, linesBack); });
  expect(applyCoupon.mock.calls).toEqual([['ten']]);
  act(() => { result.current.sale.newSale(); });
  const { id } = result.current.sale.order;
  answer('the sale has changed');
  await act(async () => { expect(await pending).toEqual({ restored: true, problems: [] }); });
  expect(applyCoupon.mock.calls).toEqual([['ten']]);
  expect(result.current.sale.order).toMatchObject({ id, lineItems: [], discounts: [], totalMinor: 0 });
});

// The till's default customer resolves on the render between the parked customer and the first line.
test.each([
  ['C4: a refused customer comes back as Guest', refusedCustomer, (till: Till) => till.sale.error !== null, null, [expect.stringMatching(/^Gee Four was refused:/)]],
  ['C5: an accepted customer stays', gee, (till: Till) => till.restoring !== undefined, gee, []],
])('%s when the default customer resolves before the first line', async (_, customer, resolves, expected, problems) => {
  const customersAtCoupon: unknown[] = [];
  const applyCoupon = async () => {
    // `result.current` follows the hook's own effects of the same render, so it is read a microtask later.
    await Promise.resolve();
    customersAtCoupon.push(result.current.sale.order.customer);
    return null;
  };
  const defaultsSeen: unknown[] = [];
  const { result } = setup(products, { applyCoupon, afterStep: till => {
    if (till.sale.order.customer?.id === walkIn.id) defaultsSeen.push(till.sale.order.lineItems.length);
    if (resolves(till)) till.setDefaultCustomer(walkIn);
  } });
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), customer, coupons: ['ten'] }, linesBack); });
  await act(async () => { expect(await pending).toEqual({ restored: true, problems }); });
  // useSale did put the default on the sale being filled.
  expect(defaultsSeen).toContain(1);
  expect(result.current.sale.order.customer).toEqual(expected);
  expect(customersAtCoupon).toEqual([expected]);
  expect(result.current.sale.order.lineItems.map(line => [line.productId, line.quantity])).toEqual([['80', 2], ['84', 1]]);
});

// Through the hook a Guest sale has its first line in the step that clears the customer, so no render lets the default in
// between. The generator is stepped by hand to show that it does not count on that.
test('C6: restoreCart ends a sale parked as Guest without the customer it finds on it', () => {
  const { result } = setup();
  const steps = restoreCart(result.current.sale, parkCart(orderFixture()), products, traits, 'USD');
  act(() => { steps.next(result.current.sale); });
  act(() => { result.current.sale.setCustomer(walkIn); });
  expect(result.current.sale.order.customer).toEqual(walkIn);
  let problems: unknown;
  while (!problems) act(() => { problems = steps.next(result.current.sale).value; });
  expect(problems).toEqual([]);
  expect(result.current.sale.order.customer).toBeNull();
  expect(result.current.sale.order.lineItems).toHaveLength(2);
});

test('C7: a sale the library puts back meanwhile is kept, not cleared or filled', async () => {
  const db = await createRxDatabase({ name: `restore_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  const { drafts } = await db.addCollections({ drafts: { schema: orderDraftSchema } });
  const draft = orderFixture();
  await drafts.insert({ id: draft.id, data: JSON.stringify(draft) });
  const query = drafts.findOne(draft.id);
  const read = query.exec.bind(query);
  vi.spyOn(query, 'exec').mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    return read();
  });
  vi.spyOn(drafts, 'findOne').mockReturnValueOnce(query);
  const onFilling = vi.fn();
  let asked: Promise<string | null> | undefined;
  // The first step only sets the customer, so the cart is still empty when the library starts to put the draft into it.
  const { result } = setup(products, { drafts, onFilling, afterStep: till => {
    if (till.restoring && !asked) asked = till.sale.resume(draft.id);
  } });
  let pending!: Promise<RestoreResult>;
  act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), customer: gee }, linesBack); });
  // Let React render the next restore step once the delayed draft read finishes.
  let answer: RestoreResult | undefined;
  void pending.then(value => { answer = value; });
  await waitFor(() => expect(answer).toEqual({ restored: false, message: 'The sale could not be resumed: another sale was started.' }));
  expect(await asked).toBeNull();
  expect([result.current.sale.order.id, result.current.sale.order.lineItems.length]).toEqual([draft.id, 2]);
  expect(result.current.restoring).toBeUndefined();
  expect(onFilling).toHaveBeenLastCalledWith(false);
  await db.close();
});

test.each([
  [49, 'while the draft read is pending'],
  [49, 'after the draft arrives but before React draws it'],
  [50, 'when the draft read starts between render and the first restore step'],
] as const)('row %i: the parked cart stays parked %s', async (row, when) => {
  const db = await createRxDatabase({ name: `restore_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  const { drafts } = await db.addCollections({ drafts: { schema: orderDraftSchema } });
  const draft = orderFixture(true);
  await drafts.insert({ id: draft.id, data: JSON.stringify(draft) });
  const query = drafts.findOne(draft.id);
  const read = query.exec.bind(query);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(query, 'exec').mockImplementationOnce(async () => { await held; return read(); });
  vi.spyOn(drafts, 'findOne').mockReturnValueOnce(query);
  const onFilling = vi.fn();
  const onLinesBack = vi.fn(linesBack);
  let asked!: Promise<string | null>;
  const { result } = setup(products, { drafts, onFilling, beforeStep: till => {
    if (row === 50 && till.restoring && !asked) asked = till.sale.resume(draft.id);
  } });
  const cart = parkCart(orderFixture());
  const newSale = vi.spyOn(result.current.sale, 'newSale');
  let pending!: Promise<RestoreResult>;
  await act(async () => {
    if (row === 49) {
      asked = result.current.sale.resume(draft.id);
      if (when === 'while the draft read is pending') {
        expect(result.current.sale.registerView().saving).toBe(true);
      } else {
        release();
        await asked;
        expect(result.current.sale.registerView().saleId).toBe(draft.id);
        expect(result.current.sale.order.id).not.toBe(draft.id);
      }
    }
    pending = result.current.restore(cart, onLinesBack);
  });
  if (row === 49) expect(newSale).not.toHaveBeenCalled();
  expect(onFilling).not.toHaveBeenCalledWith(true);
  await act(async () => { release(); expect(await asked).toBeNull(); });
  expect(await pending).toEqual({ restored: false, message: expect.stringMatching(/^The sale could not be resumed:/) });
  expect(onLinesBack).not.toHaveBeenCalled();
  expect(result.current.sale.order).toMatchObject({ id: draft.id, lineItems: draft.lineItems, discounts: draft.discounts, totalMinor: draft.totalMinor });
  expect(result.current.restoring).toBeUndefined();
  await db.close();
});

test('row 51: a parked cart is not filled into the sale that arrived when the hook still holds the render before', async () => {
  const db = await createRxDatabase({ name: `restore_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  const { drafts } = await db.addCollections({ drafts: { schema: orderDraftSchema } });
  const draft = orderFixture(true);
  await drafts.insert({ id: draft.id, data: JSON.stringify(draft) });
  const onFilling = vi.fn();
  const onLinesBack = vi.fn(linesBack);
  const older: Older = { current: false, handed: [] };
  const { result } = setup(products, { drafts, onFilling, older });
  const emptyId = result.current.sale.order.id;
  // No customer, so the first step already adds a line.
  const cart = parkCart(orderFixture());
  expect(cart.customer).toBeUndefined();
  let pending!: Promise<RestoreResult>;
  await act(async () => {
    expect(await result.current.sale.resume(draft.id)).toBeNull();
    // Only the id tells that the drawn sale is behind: nothing is being saved any more.
    expect(result.current.sale.registerView()).toMatchObject({ saving: false, saleId: draft.id });
    expect(result.current.sale.order.id).toBe(emptyId);
    expect(emptyId).not.toBe(draft.id);
    older.current = true;
    pending = result.current.restore(cart, onLinesBack);
  });
  // Handed over once, in the render that drew the draft.
  expect(older).toEqual({ current: false, handed: [{ given: emptyId, newest: draft.id }] });
  expect(await pending).toEqual({ restored: false, message: expect.stringMatching(/^The sale could not be resumed:/) });
  expect(onLinesBack).not.toHaveBeenCalled();
  expect(onFilling).not.toHaveBeenCalledWith(true);
  expect(result.current.sale.order).toMatchObject({ id: draft.id, lineItems: draft.lineItems, discounts: draft.discounts, totalMinor: draft.totalMinor });
  expect(result.current.restoring).toBeUndefined();
  await db.close();
});
