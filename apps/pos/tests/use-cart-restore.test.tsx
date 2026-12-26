import { createElement } from 'react';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { catalogueEntries, createOrderBuilder, TaxProvider, useSale } from '@tallyui/pos';
import { parkCart } from '../lib/sale/parked-carts';
import { useCartRestore } from '../lib/sale/use-cart-restore';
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

function setup(catalogue = products, { defaultCustomer, productTraits = traits, applyCoupon }: {
  defaultCustomer?: { id: string; name: string }; productTraits?: typeof traits; applyCoupon?: (code: string) => Promise<string | null>;
} = {}) {
  const onDone = vi.fn();
  const { result } = renderHook(() => {
    const real = useSale({ currency: 'USD' }, {
      registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2 }, defaultCustomer,
    });
    const sale = applyCoupon ? { ...real, applyCoupon } : real;
    return { sale, ...useCartRestore(sale, catalogue, productTraits, 'USD', onDone) };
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
  act(() => { pending = result.current.restore(parkCart(orderFixture())); });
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
  act(() => { pending = result.current.restore(parkCart(orderFixture())); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(onDone).toHaveBeenCalledWith('Espresso is no longer in the catalogue.');
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['84']);
  expect(result.current.restoring).toBeUndefined();
});

test('settles an empty cart restore and clears restoring', async () => {
  const { result, onDone } = setup();
  const empty = { id: 'empty', parkedAt: new Date().toISOString(), lines: [], orderDiscounts: [], itemCount: 0, totalMinor: 0 };
  let pending!: Promise<string | null>;
  act(() => { pending = result.current.restore(empty); });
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
  act(() => { pending = result.current.restore(parked); });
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
  act(() => { pending = result.current.restore(parkCart(orderFixture())); });
  await act(async () => { expect(await pending).toBe('The sale could not be resumed: broken product.'); });
  expect(result.current.restoring).toBeUndefined();
  expect(result.current.sale.order.lineItems).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
  broken = false;
  act(() => { pending = result.current.restore(parkCart(orderFixture())); });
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
  act(() => { pending = result.current.restore({ ...parkCart(orderFixture()), coupons: ['ten', 'five'] }); });
  await act(async () => { expect(await pending).toBeNull(); });
  expect(applyCoupon.mock.calls).toEqual([['ten'], ['five']]);
  expect(onDone).toHaveBeenCalledExactlyOnceWith('Coupon ten was removed: no answer.');
  expect(result.current.sale.order.lineItems.map(line => line.productId)).toEqual(['80', '84']);
});
