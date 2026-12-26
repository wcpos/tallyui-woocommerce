import { createElement } from 'react';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { catalogueEntries, TaxProvider, useSale } from '@tallyui/pos';
import { parkedCartSchema, parkedCartMigrationStrategies, type ParkedCart, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { useCartRestore } from '../lib/sale/use-cart-restore';
import { useParkAndResume } from '../lib/sale/use-park-and-resume';
import { useParkedCarts } from '../lib/sale/use-parked-carts';
import products from './fixtures/products.json';

addRxPlugin(RxDBMigrationSchemaPlugin);
const traits = createWooCommerceConnector().traits.product;
const brokenTraits: typeof traits = { ...traits, getId: () => { throw new Error('broken product'); } };
const parkedSale: ParkedCart = {
  id: 'parked', parkedAt: '2026-11-15T10:00:00.000Z', orderDiscounts: [], itemCount: 3, totalMinor: 1000, currency: 'USD',
  lines: [
    { productId: '80', variantId: '80', quantity: 2, name: 'Espresso', discounts: [], price: { unitMinor: 300, taxInclusive: false } },
    { productId: '84', variantId: '84', quantity: 1, name: 'Cold Brew', discounts: [], price: { unitMinor: 400, taxInclusive: false } },
  ],
};
let db: RxDatabase;
let collection: ParkedCartCollection;

beforeEach(async () => {
  db = await createRxDatabase({
    name: `resume_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  const { parked_carts } = await db.addCollections({
    parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
  });
  collection = parked_carts;
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await db.remove();
});

async function setup(parked: ParkedCart, restoreTraits = traits) {
  await collection.insert(parked);
  const { result } = renderHook(() => {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 2 } });
    const store = useParkedCarts(collection);
    const cartRestore = useCartRestore(sale, products, restoreTraits, 'USD', () => {});
    return { sale, store, ...useParkAndResume(sale, { store, cartRestore, heldCartKey: undefined, catalogueReady: true, say: () => {} }) };
  }, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(TaxProvider, { ratesPpm: {}, pricesIncludeTax: false, children }),
  });
  await waitFor(() => expect(result.current.store.parked).toHaveLength(1));
  // Not awaited inside act, which would hold back the renders the restore steps wait for.
  async function resume() {
    let settled: string | null | undefined;
    act(() => { void result.current.resume(parked.id).then(message => { settled = message; }); });
    await waitFor(() => expect(settled).toBeDefined());
    return settled;
  }
  const openLine = () => act(() => { result.current.sale.add(catalogueEntries([products[0]], traits, { currency: 'USD' })[0], traits); });
  return { result, resume, openLine };
}
const stored = async () => (await collection.find().exec()).map(doc => doc.toJSON() as ParkedCart);

test('a resume that breaks puts the parked sale back beside the open one', async () => {
  const { result, resume, openLine } = await setup(parkedSale, brokenTraits);
  openLine();
  expect(await resume()).toBe('The sale could not be resumed: broken product. It is back in the parked sales.');
  const carts = await stored();
  expect(carts).toHaveLength(2);
  expect(carts.find(cart => cart.id === parkedSale.id)).toEqual(parkedSale);
  expect(carts.find(cart => cart.id !== parkedSale.id)).toMatchObject({ totalMinor: 300, lines: [{ productId: '80', quantity: 1 }] });
  expect(result.current.sale.order.lineItems).toEqual([]);
});

test('a parked sale whose customer is refused is resumed and leaves the parked list', async () => {
  const { result, resume } = await setup({
    ...parkedSale, customer: { id: '7', name: 'Gee Four', email: `${'a'.repeat(243)}@example.com` },
  });
  expect(await resume()).toBeNull();
  expect(result.current.sale.order.lineItems.map(line => [line.productId, line.quantity])).toEqual([['80', 2], ['84', 1]]);
  expect(result.current.sale.order.totalMinor).toBe(parkedSale.totalMinor);
  expect(await stored()).toEqual([]);
});

test('a parked sale that cannot be put back says why', async () => {
  const { resume, openLine } = await setup(parkedSale, brokenTraits);
  openLine();
  const insert = collection.insert.bind(collection);
  vi.spyOn(collection, 'insert').mockImplementation(cart => (cart as ParkedCart).id === parkedSale.id ? Promise.reject(new Error('disk full')) : insert(cart));
  const message = await resume();
  expect(message).toBe('The sale could not be resumed: broken product. disk full');
  expect(message).not.toContain('It is back');
});
