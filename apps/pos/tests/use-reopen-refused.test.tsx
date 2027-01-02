import { renderHook } from '@testing-library/react';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector, wooProductSchema } from '@tallyui/connector-woocommerce';
import { woocommerceCoupons, type StoreSettings } from '@tallyui/core';
import { couponPricingBasis, createOrderBuilder, createTaxContext, finalizeOrder, taxProviderProps, type PosOrder } from '@tallyui/pos';
import { isReopenableOrder, useReopenRefused } from '../lib/orders/use-reopen-refused';
import { openOrderStore } from '../lib/sale/order-store';
import { noTaxSettings } from './fixtures/store-settings';

addRxPlugin(RxDBMigrationSchemaPlugin);

const mocks = vi.hoisted(() => ({ outbox: {} as any, catalogue: null as any, settings: {} as any }));
vi.mock('../lib/sale/outbox-context', () => ({ useOutbox: () => mocks.outbox }));
vi.mock('../lib/catalogue/catalogue-context', () => ({ useCatalogue: () => ({ catalogue: mocks.catalogue }) }));
vi.mock('../lib/sale/store-settings-context', () => ({ useTillStoreSettingsState: () => mocks.settings }));

const rate = (id: number, code: string, percent: string) =>
  [{ id, code, label: code, rate: percent, priority: 1, compound: false, shipping: false }];
// A store with taxes off still sends an empty rate table; without one the builder skips the coupon replay.
const noTax: StoreSettings = { ...noTaxSettings, taxRates: {}, taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false } };
const taxed = { ...noTax, taxBasedOn: 'base', taxRatesPpm: { default: 200_000, 'reduced-rate': 50_000 },
  taxRates: { standard: rate(1, 'STD', '20.0000'), 'reduced-rate': rate(2, 'RED', '5.0000') } } as StoreSettings;

const SESSION = '5b0c2f0e-54a5-4c37-9b53-0c8f6b1f2a11';
const CARRY = 'The coupon can’t be kept at the amounts already charged.';
const SETTINGS = 'The store’s settings are not loaded yet. Try again in a moment.';
const PRODUCTS = 'A product of this sale is not on this device, so its tax can’t be worked out. Check for product changes above, then try again.';
const FAILED = 'Couldn’t reopen this sale. Try again. If it keeps failing, reload the app.';

let store: Awaited<ReturnType<typeof openOrderStore>>;
let orders: RxCollection<PosOrder>;
let productsDb: RxDatabase;
beforeEach(async () => {
  store = await openOrderStore(`reopen_${crypto.randomUUID()}`, getRxStorageMemory());
  orders = store.orders;
  productsDb = await createRxDatabase({ name: `reopen_products_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  await productsDb.addCollections({ products: { schema: wooProductSchema } });
  mocks.outbox = { enabled: true, orders };
  till(14);
});
afterEach(async () => { vi.restoreAllMocks(); await store.close(); await productsDb.close(); });

/** The store this till is signed in to: what it accepts, and its settings. */
function till(orderCreate: number, settings = noTax) {
  mocks.catalogue = { db: productsDb, connector: createWooCommerceConnector(), capabilities: { orderCreate, multiplePayments: true, coupons: true } };
  mocks.settings = { state: 'ready', settings };
}
/** The device's copy of product 80, as the connector writes it: keyed by its uuid, not by the store's id. */
const addReducedProduct = () => productsDb.products.insert({ uuid: '0b9f6a52-7c11-4f0e-8a31-7d0a4f5e6c80', id: 80, name: 'Tea', type: 'simple', tax_class: 'reduced-rate' });

/** A paid sale of $10.00 lines with coupon SAVE10 ($1.00 off), refused by the store over the coupon. */
async function refused({ settings = noTax, lines = 1, method = 'cash', shares = true, taxClass, sessionId }: {
  settings?: StoreSettings; lines?: number; method?: 'cash' | 'external'; shares?: boolean; taxClass?: string; sessionId?: string;
} = {}) {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: createTaxContext(taxProviderProps(settings)) });
  const ids = Array.from({ length: lines }, (_, i) => builder.addLine({
    productId: String(80 + i), name: `Tea ${i}`, unitPrice: { amount: 1000, currency: 'USD' }, taxClass }));
  if (shares) builder.setCoupons(['save10'], { kind: 'store-priced', basis: couponPricingBasis(builder.getSnapshot()),
    priced: new Map([['save10', { couponId: '7', lines: ids.map(lineId => ({ lineId, amountMinor: 100 / lines })) }]]) });
  else builder.setCoupons(['save10'], { couponIds: new Map([['save10', '7']]), productCategories: new Map(), calcDiscountsSequentially: false,
    configs: woocommerceCoupons.toCouponConfigs(['save10'],
      new Map([['save10', { id: 7, code: 'save10', discount_type: 'percent', amount: '10' }]])) });
  const { totalMinor } = builder.getSnapshot();
  builder.addPayment({ method, amountMinor: totalMinor, status: 'captured' });
  const order: PosOrder = { ...finalizeOrder(builder.getSnapshot(), { capabilities: { orderCreate: 14, multiplePayments: true, coupons: true } }),
    syncStatus: 'rejected', error: { code: 'coupon_invalid', message: 'Coupon "save10" has expired' }, ...(sessionId ? { sessionId } : {}) };
  expect(order.coupons?.map(coupon => coupon.discountMinor)).toEqual([100]);
  await orders.insert(order);
  return (await orders.findOne(order.id).exec())!.toMutableJSON() as PosOrder;
}
const addSession = (status: 'open' | 'closed') => orders.database.collections.register_sessions.insert({
  id: SESSION, closure_id: status === 'closed' ? SESSION : null, register_id: 'till-9', store_key: 'store', status,
  opened_at_gmt: '2026-12-01T09:00:00Z', counted_float_minor: 10000 });

const press = (order: PosOrder, withoutCoupon?: boolean) => renderHook(() => useReopenRefused()).result.current!(order, withoutCoupon);

/** The sale is back under its own id, its money kept once, the refusal stamped, and no second order written. */
async function expectReopened(order: PosOrder, want: { totalMinor: number; taxMinor?: number; balanceDueMinor: number; coupons: number }) {
  const drafts = await orders.database.collections.drafts.find().exec();
  expect(drafts.map(draft => draft.id)).toEqual([order.id]);
  const draft = JSON.parse(drafts[0].data);
  expect({ totalMinor: draft.totalMinor, taxMinor: draft.taxMinor, balanceDueMinor: draft.balanceDueMinor, coupons: (draft.coupons ?? []).length })
    .toEqual({ taxMinor: 0, ...want });
  expect(draft.payments.map((p: any) => [p.id, p.method, p.amountMinor, p.reopened]))
    .toEqual(order.payments.map(p => [p.id, p.method, p.amountMinor, true]));
  expect(draft.payments).toHaveLength(1);
  const rows = await orders.find().exec();
  expect(rows.map(row => [row.id, typeof row.reopenedAt])).toEqual([[order.id, 'string']]);
}
async function expectUntouched(order: PosOrder) {
  expect(await orders.database.collections.drafts.find().exec()).toEqual([]);
  expect((await orders.find().exec()).map(row => row.toJSON())).toEqual([order]);
}

test('RO-1: a cash sale comes back with its coupon at the amounts charged', async () => {
  const order = await refused();
  expect(order.totalMinor).toBe(900);
  expect(await press(order)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 900, balanceDueMinor: 0, coupons: 1 });
});

test('RO-2: a card sale of an open session keeps its one payment', async () => {
  await addSession('open');
  const order = await refused({ method: 'external', sessionId: SESSION });
  expect(await press(order)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 900, balanceDueMinor: 0, coupons: 1 });
});

test('RO-3: a fixed coupon over two taxed lines comes back with the total and the tax charged', async () => {
  till(14, taxed);
  const order = await refused({ settings: taxed, lines: 2 });
  expect([order.totalMinor, order.taxMinor]).toEqual([2280, 380]);
  expect(await press(order)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 2280, taxMinor: 380, balanceDueMinor: 0, coupons: 1 });
});

test('RO-4, RO-5: a store that can’t carry the coupon offers the sale without it, and that press keeps the cash once', async () => {
  till(3);
  const order = await refused();
  expect(await press(order)).toEqual({ reopened: false, text: CARRY, withoutCoupon: { collectMinor: 100, giveBackMinor: 0 }, final: true });
  await expectUntouched(order);
  expect(await press(order, true)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 1000, balanceDueMinor: 100, coupons: 0 });
});

test('RO-6: a coupon whose shares were not stored can’t be kept', async () => {
  const order = await refused({ shares: false });
  expect(await press(order)).toEqual({ reopened: false, text: CARRY, withoutCoupon: { collectMinor: 100, giveBackMinor: 0 }, final: true });
  await expectUntouched(order);
});

test('RO-7: a sale of a closed session stays refused', async () => {
  await addSession('closed');
  const order = await refused({ sessionId: SESSION });
  expect(await press(order)).toEqual({ reopened: false, final: true,
    text: 'This sale’s register session is closed, so it can’t be reopened here. Ask a manager to enter it in the store by hand.' });
  await expectUntouched(order);
});

test('RO-8: without the coupon, the line is taxed at its product’s own class', async () => {
  till(3, taxed);
  await addReducedProduct();
  const order = await refused({ settings: taxed, taxClass: 'reduced-rate' });
  expect([order.totalMinor, order.taxMinor]).toEqual([945, 45]);
  expect(await press(order, true)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 1050, taxMinor: 50, balanceDueMinor: 105, coupons: 0 });
});

test('RO-9: without the coupon, a product that is not on the device stops it while the store charges tax', async () => {
  till(3, taxed);
  const order = await refused({ settings: taxed, taxClass: 'reduced-rate' });
  expect(await press(order, true)).toEqual({ reopened: false, text: PRODUCTS, final: false });
  await expectUntouched(order);
});

test('RO-10: with taxes off, a product that is not on the device stops nothing', async () => {
  till(3);
  const order = await refused({ taxClass: 'reduced-rate' });
  expect(await press(order, true)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 1000, balanceDueMinor: 100, coupons: 0 });
});

test('RO-11: nothing is written before the store’s settings are loaded', async () => {
  const order = await refused();
  mocks.settings = { state: 'loading' };
  expect(await press(order)).toEqual({ reopened: false, text: SETTINGS, final: false });
  await expectUntouched(order);
});

test('RO-12: a sale that another sale already replaced is not reopened twice', async () => {
  const order = await refused();
  await orders.insert({ ...order, id: crypto.randomUUID(), commandId: crypto.randomUUID(), saleId: order.id, syncStatus: 'pending', error: undefined });
  const before = (await orders.find().exec()).map(row => row.toJSON());
  expect(await press(order)).toEqual({ reopened: false, text: 'This sale was already reopened as another sale.', final: true });
  expect((await orders.find().exec()).map(row => row.toJSON())).toEqual(before);
  expect(await orders.database.collections.drafts.find().exec()).toEqual([]);
});

test('RO-13: a draft that can’t be written leaves the refusal as it was, and the next press reopens it', async () => {
  const order = await refused();
  const write = vi.spyOn(orders.database.collections.drafts, 'upsert').mockRejectedValueOnce(new Error('disk full'));
  expect(await press(order)).toEqual({ reopened: false, text: FAILED, final: false });
  expect(write).toHaveBeenCalledTimes(1);
  await expectUntouched(order);
  write.mockRestore();
  expect(await press(order)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 900, balanceDueMinor: 0, coupons: 1 });
});

test('RO-14: only a coupon refusal the store holds no order for can be reopened', async () => {
  const order = await refused();
  expect(isReopenableOrder(order)).toBe(true);
  // The lists hold a reopened sale only when it was lost.
  expect(isReopenableOrder({ ...order, reopenedAt: '2026-12-01T09:00:00Z' })).toBe(true);
  for (const extra of [{ syncStatus: 'applied' }, { storeOrderId: '12' },
    { error: { code: 'invalid_payload', message: '' } }, { error: undefined }] as Partial<PosOrder>[])
    expect(isReopenableOrder({ ...order, ...extra })).toBe(false);
});

test('RO-15: a reopened sale that was lost from the cart is reopened again, with its money once', async () => {
  const order = await refused();
  expect(await press(order)).toEqual({ reopened: true });
  // As the library's resume does when every payment is a reopened one.
  await (await orders.database.collections.drafts.findOne(order.id).exec())!.remove();
  expect(await orders.database.collections.drafts.find().exec()).toEqual([]);
  const lost = (await orders.findOne(order.id).exec())!.toMutableJSON() as PosOrder;
  expect(await press(lost)).toEqual({ reopened: true });
  await expectReopened(order, { totalMinor: 900, balanceDueMinor: 0, coupons: 1 });
});

test('RO-16: no amount is named while a taxed product is not on the device', async () => {
  till(3, taxed);
  const order = await refused({ settings: taxed, taxClass: 'reduced-rate' });
  expect(await press(order)).toStrictEqual({ reopened: false, text: PRODUCTS, final: false });
  await expectUntouched(order);
});
