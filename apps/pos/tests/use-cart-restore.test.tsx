import { createElement } from 'react';
import { useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { catalogueEntries, createOrderBuilder, TaxProvider, useSale } from '@tallyui/pos';
import { parkCart, restoreCart } from '../lib/sale/parked-carts';
import { useCartRestore, type CartRestore } from '../lib/sale/use-cart-restore';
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

// `afterStep` runs after the restore's own effect of each render, so what it does arrives with the next step.
function setup(catalogue = products, { defaultCustomer: firstDefault, productTraits = traits, applyCoupon, afterStep }: {
  defaultCustomer?: { id: string; name: string }; productTraits?: typeof traits; applyCoupon?: (code: string) => Promise<string | null>;
  afterStep?: (till: Till) => void;
} = {}) {
  const onDone = vi.fn();
  const { result } = renderHook(() => {
    const [defaultCustomer, setDefaultCustomer] = useState(firstDefault);
    const real = useSale({ currency: 'USD' }, {
      registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2 }, defaultCustomer,
    });
    const sale = applyCoupon ? { ...real, applyCoupon } : real;
    const till = { sale, setDefaultCustomer, ...useCartRestore(sale, catalogue, productTraits, 'USD', onDone) };
    useEffect(() => { afterStep?.(till); });
    return till;
  }, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, {
      ratesPpm: {}, pricesIncludeTax: false, children,
    }),
  });
  return { result, onDone };
}

test('clears the sale and restores a parked cart', async () => {
  const { result, onDone } = setup();
  const unrelated = catalogueEntries([{ ...products[0], id: 999 }], traits, { currency: 'USD' })[0];
  act(() => result.current.sale.add(unrelated, traits));
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
  expect(result.current.sale.order.lineItems.map(line => line.quantity)).toEqual([2, 1]);
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onDone).toHaveBeenCalledWith(undefined);
  expect(result.current.restoring).toBeUndefined();
});

test('reports a missing product and restores the available line', async () => {
  const { result, onDone } = setup([products[1]]);
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(onDone).toHaveBeenCalledWith('Espresso is no longer in the catalogue.');
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['84']);
  expect(result.current.restoring).toBeUndefined();
});

test('settles an empty cart restore and clears restoring', async () => {
  const { result, onDone } = setup();
  const empty = { id: 'empty', parkedAt: new Date().toISOString(), lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0 };
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(empty, linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(result.current.restoring).toBeUndefined();
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onDone).toHaveBeenCalledWith(undefined);
});

test.each([
  ['no default customer', undefined],
  ['a default customer', { id: '9', name: 'Walk-in' }],
])('a refused customer is reported and the sale comes back as Guest: %s', async (_, defaultCustomer) => {
  expect(refusedCustomer.email).toHaveLength(255);
  const { result, onDone } = setup(products, { defaultCustomer });
  expect(result.current.sale.order.customer?.id).toBe(defaultCustomer?.id);
  const parked = { ...parkCart(orderFixture()), customer: refusedCustomer };
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(parked, linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  const { order, error } = result.current.sale;
  expect(order.lineItems.map(line => [line.productId, line.quantity, line.unitPriceMinor])).toEqual([['80', 2, 300], ['84', 1, 400]]);
  expect(order.totalMinor).toBe(parked.totalMinor);
  expect(order.customer).toBeNull();
  expect(error).toBeNull();
  expect(onDone).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Gee Four was refused:'));
  expect(onDone).not.toHaveBeenCalledWith(expect.stringContaining('..'));
});

test('a step that throws ends the restore on an empty sale, and the next restore works', async () => {
  let broken = true;
  // Only the second product breaks, so the first line is already on the sale when the step throws.
  const { result, onDone } = setup(products, { productTraits: { ...traits, getId: product => {
    if (broken && product.id === 84) throw new Error('broken product');
    return traits.getId(product);
  } } });
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toBe('The sale could not be resumed: broken product.'); });
  expect(result.current.restoring).toBeUndefined();
  expect(result.current.sale.order.lineItems).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
  broken = false;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
});

test('a coupon whose check throws is reported and the next one is still tried', async () => {
  const applyCoupon = vi.fn(async (code: string) => {
    if (code === 'ten') throw new Error('no answer');
    return null;
  });
  const { result, onDone } = setup(products, { applyCoupon });
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), coupons: ['ten', 'five'] }, linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(applyCoupon.mock.calls).toEqual([['ten'], ['five']]);
  expect(onDone).toHaveBeenCalledExactlyOnceWith('Coupon ten was removed: no answer.');
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
});

test('another sale started while the lines come back ends the restore and stays', async () => {
  let started = false;
  let startedId: string | undefined;
  const { result, onDone } = setup(products, { afterStep: ({ sale }) => {
    if (started) startedId ??= sale.order.id;
    else if (sale.order.lineItems.length) { started = true; sale.newSale(); }
  } });
  const onLinesBack = vi.fn(linesBack);
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(parkCart(orderFixture()), onLinesBack); });
  await act(async () => { expect(await pending).toBe('The sale could not be resumed: another sale was started.'); });
  expect(started).toBe(true);
  expect(result.current.sale.order.id).toBe(startedId);
  expect(result.current.sale.order.lineItems).toEqual([]);
  expect(result.current.restoring).toBeUndefined();
  expect(onLinesBack).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

test('C3: a new sale started while a coupon is checked gets no coupon and no message about one', async () => {
  let answer!: (refusal: string | null) => void;
  const applyCoupon = vi.fn((_code: string) => new Promise<string | null>(resolve => { answer = resolve; }));
  const { result, onDone } = setup(products, { applyCoupon });
  let pending!: Promise<string | null>;
  await act(async () => { pending = result.current.restore({ ...parkCart(orderFixture()), coupons: ['ten', 'five'] }, linesBack); });
  expect(applyCoupon.mock.calls).toEqual([['ten']]);
  act(() => { result.current.sale.newSale(); });
  const { id } = result.current.sale.order;
  answer('the sale has changed');
  await act(async () => { expect(await pending).toBeNull(); });
  expect(applyCoupon.mock.calls).toEqual([['ten']]);
  expect(result.current.sale.order).toMatchObject({ id, lineItems: [], discounts: [], totalMinor: 0 });
  expect(onDone).toHaveBeenCalledExactlyOnceWith(undefined);
});

// The till's default customer resolves on the render between the parked customer and the first line.
test.each([
  ['C4: a refused customer comes back as Guest', refusedCustomer, (till: Till) => till.sale.error !== null, null, expect.stringMatching(/^Gee Four was refused:/)],
  ['C5: an accepted customer stays', gee, (till: Till) => till.restoring !== undefined, gee, undefined],
])('%s when the default customer resolves before the first line', async (_, customer, resolves, expected, message) => {
  const customersAtCoupon: unknown[] = [];
  const applyCoupon = async () => {
    // `result.current` follows the hook's own effects of the same render, so it is read a microtask later.
    await Promise.resolve();
    customersAtCoupon.push(result.current.sale.order.customer);
    return null;
  };
  const defaultsSeen: unknown[] = [];
  const { result, onDone } = setup(products, { applyCoupon, afterStep: till => {
    if (till.sale.order.customer?.id === walkIn.id) defaultsSeen.push(till.sale.order.lineItems.length);
    if (resolves(till)) till.setDefaultCustomer(walkIn);
  } });
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), customer, coupons: ['ten'] }, linesBack); });
  await act(async () => { expect(await pending).toBeNull(); });
  // useSale did put the default on the sale being filled.
  expect(defaultsSeen).toContain(1);
  expect(result.current.sale.order.customer).toEqual(expected);
  expect(customersAtCoupon).toEqual([expected]);
  expect(result.current.sale.order.lineItems.map(line => [line.productId, line.quantity])).toEqual([['80', 2], ['84', 1]]);
  expect(onDone).toHaveBeenCalledExactlyOnceWith(message);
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
