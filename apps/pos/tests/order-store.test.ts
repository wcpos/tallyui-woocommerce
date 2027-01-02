import { afterEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxJsonSchema, type RxStorage, type RxStorageInstanceCreationParams } from 'rxdb';
import { addRxPlugin } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { WEB_STORAGE_ENGINE } from '@tallyui/database';
import type { PosOrder } from '@tallyui/pos';
import type { Session } from '../lib/auth/session';
import { databaseName } from '../lib/catalogue/start-catalogue';
import { getOrdersHealth, openOrderStore, ordersDatabaseName } from '../lib/sale/order-store';
import schemaV9 from './fixtures/pos-orders-schema-v9.json';
import schemaV11 from './fixtures/pos-orders-schema-v11.json';
import schemaV39 from './fixtures/pos-orders-schema-v39.json';

// Upgrade tests build an old-schema store before openOrderStore runs, so they register the plugin themselves rather than relying on test order.
addRxPlugin(RxDBMigrationSchemaPlugin);

afterEach(() => vi.useRealTimers());

const session: Session = {
  site: { name: 'Store', home: 'hello', wpApiUrl: '', wcposApiUrl: '', authUrl: '' },
  tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
    user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
};

test('order database names reuse the stable FNV-1a hash with a separate prefix', () => {
  const name = ordersDatabaseName(session);
  expect(name).toBe('tallywoo_orders_4f9f2cab_2');
  expect(name).toBe(ordersDatabaseName(session));
  expect(name).toMatch(/^[a-z][_$a-z0-9-]*$/);
  expect(name).not.toBe(databaseName(session));
  expect(ordersDatabaseName({ ...session, site: { ...session.site, home: 'https://shop.example' } })).not.toBe(name);
  expect(ordersDatabaseName({ ...session, tokens: { ...session.tokens, user: { ...session.tokens.user, id: 3 } } })).not.toBe(name);
});

test('opens pos_orders and register collections in its own memory database and closes it', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const store = await openOrderStore(name, getRxStorageMemory());
  const db = store.orders.database;
  try {
    expect(db.name).toBe(name);
    expect(Object.keys(db.collections)).toEqual(['pos_orders', 'register_sessions', 'cash_movements', 'closures', 'tender_voids', 'drafts']);
    expect(store.orders.name).toBe('pos_orders');
    expect(await store.orders.find().exec()).toEqual([]);
    expect(db.closed).toBe(false);
  } finally {
    await store.close();
  }
  expect(db.closed).toBe(true);
});

test('waits for close and keeps the order', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const first = await openOrderStore(name, storage);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await first.orders.insert({
    id, commandId: crypto.randomUUID(), createdAt: now, updatedAt: now, syncStatus: 'applied',
    currency: 'EUR', pricesIncludeTax: false, lines: [], payments: [], customer: null,
    subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 0,
    taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
  });
  const closing = first.close();
  const second = await openOrderStore(name, storage);
  try {
    await closing;
    expect((await second.orders.findOne(id).exec())?.id).toBe(id);
  } finally {
    await second.close();
  }
});

test('waits for a pending open and its close', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const first = openOrderStore(name, storage).then(store => store.close());
  const second = await openOrderStore(name, storage);
  try {
    await first;
    expect(second.orders.database.closed).toBe(false);
  } finally {
    await second.close();
  }
});

test('opens after a failed open', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const broken = getRxStorageMemory();
  const error = new Error('storage failed');
  broken.createStorageInstance = async () => { throw error; };
  await expect(openOrderStore(name, broken)).rejects.toBe(error);
  const second = await openOrderStore(name, getRxStorageMemory());
  await second.close();
});

test('opens after a failed close', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const first = await openOrderStore(name, storage);
  const error = new Error('close failed');
  first.orders.database.onClose.push(() => { throw error; });
  await expect(first.close()).rejects.toBe(error);
  const second = await openOrderStore(name, storage);
  await second.close();
});

test('opens three stores in order', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const opened: number[] = [];
  await Promise.all([1, 2, 3].map(async index => {
    const store = await openOrderStore(name, storage);
    opened.push(index);
    await store.close();
  }));
  expect(opened).toEqual([1, 2, 3]);
});

test('opens another name independently', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const first = await openOrderStore(name, storage);
  try {
    const other = await openOrderStore(`${name}_other`, storage);
    await other.close();
    expect(first.orders.database.closed).toBe(false);
  } finally {
    await first.close();
  }
});

test('R5 (#779): an opening waits longer than 20 seconds for the earlier store, then opens', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const first = await openOrderStore(name, storage);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settled = vi.fn();
  const opening = openOrderStore(name, storage);
  opening.then(settled, settled);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).not.toHaveBeenCalled();
  vi.useRealTimers();
  await first.close();
  const second = await opening;
  expect(second.orders.database.closed).toBe(false);
  await second.close();
});

test('closes after a collection fails', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const broken = getRxStorageMemory();
  const create = broken.createStorageInstance.bind(broken);
  const error = new Error('collection failed');
  broken.createStorageInstance = params => params.collectionName === 'pos_orders'
    ? Promise.reject(error) : create(params);
  await expect(openOrderStore(name, broken)).rejects.toBe(error);
  const second = await openOrderStore(name, getRxStorageMemory());
  await second.close();
});

test('opens pos_orders at schema version 40', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const store = await openOrderStore(name, getRxStorageMemory());
  try {
    expect(store.orders.schema.version).toBe(40);
  } finally {
    await store.close();
  }
});

test("keeps a till's version-9 orders byte for byte when the store opens at the current version", async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const syncedLineId = crypto.randomUUID();
  const pending: PosOrder = {
    id: crypto.randomUUID(), saleId: crypto.randomUUID(), commandId: crypto.randomUUID(),
    createdAt: '2026-10-14T09:30:00.000Z', updatedAt: '2026-10-14T09:30:00.000Z',
    currency: 'EUR', pricesIncludeTax: false, syncStatus: 'pending',
    registerId: 'web', sessionId: crypto.randomUUID(), cashierRef: '2',
    taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
    lines: [
      {
        id: crypto.randomUUID(), productId: '101', variantId: '102',
        name: 'Cotton shirt', sku: 'SHIRT-BLUE-M', quantity: 2,
        attributes: { Colour: 'Blue', Size: 'M' }, taxStatus: 'taxable',
        unitPriceMinor: 2000, discountMinor: 0, netMinor: 4000, netMicros: '40000000',
        taxLines: [{ code: 'VAT', ratePpm: 200000, taxMicros: '8000000' }],
      },
      {
        id: crypto.randomUUID(), productId: '103', name: 'Canvas tote', sku: 'TOTE', quantity: 1,
        taxStatus: 'taxable', unitPriceMinor: 1000, discountMinor: 0, netMinor: 1000,
        taxLines: [{ code: 'VAT', ratePpm: 200000, taxMicros: '2000000' }],
      },
    ],
    subtotalMinor: 5000, discountMinor: 0, taxMinor: 1000, totalMinor: 6000,
    payments: [{ id: crypto.randomUUID(), method: 'cash', amountMinor: 6000,
      tenderedMinor: 7000, changeMinor: 1000 }],
    customer: null, note: 'Paid while offline',
  };
  const synced: PosOrder = {
    id: crypto.randomUUID(), saleId: crypto.randomUUID(), commandId: crypto.randomUUID(),
    createdAt: '2026-10-14T09:00:00.000Z', updatedAt: '2026-10-14T09:00:02.000Z',
    currency: 'EUR', pricesIncludeTax: false, syncStatus: 'applied',
    registerId: 'web', sessionId: crypto.randomUUID(), cashierRef: '2', sentVersion: 6,
    serverRefs: { orderId: '5042', displayId: 'WC-5042', totalMinor: 2400 },
    taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
    lines: [{
      id: syncedLineId, productId: '104', name: 'Wool scarf', sku: 'SCARF', quantity: 1,
      taxStatus: 'taxable', unitPriceMinor: 2500, regularUnitPriceMinor: 3000,
      discountMinor: 500, netMinor: 2000, netMicros: '20000000',
      taxLines: [{ code: 'VAT', ratePpm: 200000, taxMicros: '4000000' }],
    }],
    coupons: [{ code: 'SAVE5', couponId: '301', discountMinor: 500, discountTaxMinor: 100 }],
    subtotalMinor: 2500, discountMinor: 500, taxMinor: 400, totalMinor: 2400,
    payments: [{ id: crypto.randomUUID(), method: 'external', amountMinor: 2400,
      reference: 'CARD-5042' }],
    customer: { id: '42', name: 'Alex Morgan', email: 'alex@example.com' },
    display: {
      currency: 'EUR', exponent: 2, taxInclusive: false,
      subtotalMinor: 2500, discountMinor: 500, taxMinor: 400, totalMinor: 2400,
      orderDiscountMinor: 0, coupons: [{ code: 'SAVE5', amountMinor: 500 }],
      lines: [{ lineId: syncedLineId, amountMinor: 2500, discounts: [] }],
    },
  };

  const db = await createRxDatabase({ name, storage, multiInstance: false });
  let before;
  try {
    const { pos_orders: orders } = await db.addCollections({
      pos_orders: { schema: schemaV9 as unknown as RxJsonSchema<PosOrder> },
    });
    await orders.insert(pending);
    await orders.insert(synced);
    before = (await orders.find({ sort: [{ id: 'asc' }] }).exec()).map(order => order.toJSON());
  } finally {
    await db.close();
  }

  const store = await openOrderStore(name, storage);
  try {
    expect(store.orders.schema.version).toBe(40);
    const after = (await store.orders.find({ sort: [{ id: 'asc' }] }).exec()).map(order => order.toJSON());
    expect(after).toEqual(before);
    expect(after.find(order => order.id === pending.id)?.syncStatus).toBe(pending.syncStatus);
  } finally {
    await store.close();
  }
});

test("keeps a till's version-11 orders byte for byte when the store opens at the current version, then takes a current order", async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const syncedLineId = crypto.randomUUID();
  const pending: PosOrder = {
    id: crypto.randomUUID(), saleId: crypto.randomUUID(), commandId: crypto.randomUUID(),
    createdAt: '2026-10-14T09:30:00.000Z', updatedAt: '2026-10-14T09:30:00.000Z',
    currency: 'EUR', pricesIncludeTax: false, syncStatus: 'pending',
    registerId: 'web', sessionId: crypto.randomUUID(), cashierRef: '2',
    taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
    lines: [
      {
        id: crypto.randomUUID(), productId: '101', variantId: '102',
        name: 'Cotton shirt', sku: 'SHIRT-BLUE-M', quantity: 2,
        attributes: { Colour: 'Blue', Size: 'M' }, taxStatus: 'taxable',
        unitPriceMinor: 2000, discountMinor: 0, netMinor: 4000, netMicros: '40000000',
        taxLines: [{ code: 'VAT', ratePpm: 200000, taxMicros: '8000000' }],
      },
      {
        id: crypto.randomUUID(), productId: '103', name: 'Canvas tote', sku: 'TOTE', quantity: 1,
        taxStatus: 'taxable', unitPriceMinor: 1000, discountMinor: 0, netMinor: 1000,
        taxLines: [{ code: 'VAT', ratePpm: 200000, taxMicros: '2000000' }],
      },
    ],
    subtotalMinor: 5000, discountMinor: 0, taxMinor: 1000, totalMinor: 6000,
    payments: [{ id: crypto.randomUUID(), method: 'cash', amountMinor: 6000,
      tenderedMinor: 7000, changeMinor: 1000 }],
    customer: null, note: 'Paid while offline',
  };
  const synced: PosOrder = {
    id: crypto.randomUUID(), saleId: crypto.randomUUID(), commandId: crypto.randomUUID(),
    createdAt: '2026-10-14T09:00:00.000Z', updatedAt: '2026-10-14T09:00:02.000Z',
    currency: 'EUR', pricesIncludeTax: false, syncStatus: 'applied',
    registerId: 'web', sessionId: crypto.randomUUID(), cashierRef: '2', sentVersion: 7, downgradedFrom: 7,
    serverRefs: { orderId: '5042', displayId: 'WC-5042', totalMinor: 2400 },
    taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
    lines: [{
      id: syncedLineId, productId: '104', name: 'Wool scarf', sku: 'SCARF', quantity: 1,
      taxStatus: 'taxable', unitPriceMinor: 2500, regularUnitPriceMinor: 3000,
      discountMinor: 500, netMinor: 2000, netMicros: '20000000',
      taxLines: [{ code: 'VAT', ratePpm: 200000, taxMicros: '4000000' }],
    }],
    coupons: [{ code: 'SAVE5', couponId: '301', discountMinor: 500, discountTaxMinor: 100 }],
    subtotalMinor: 2500, discountMinor: 500, taxMinor: 400, totalMinor: 2400,
    payments: [{ id: crypto.randomUUID(), method: 'external', amountMinor: 2400,
      reference: 'CARD-5042' }],
    customer: { id: '42', name: 'Alex Morgan', email: 'alex@example.com' },
    display: {
      currency: 'EUR', exponent: 2, taxInclusive: false,
      subtotalMinor: 2500, discountMinor: 500, taxMinor: 400, totalMinor: 2400,
      orderDiscountMinor: 0, coupons: [{ code: 'SAVE5', amountMinor: 500 }],
      lines: [{ lineId: syncedLineId, amountMinor: 2500, discounts: [] }],
    },
  };

  const db = await createRxDatabase({ name, storage, multiInstance: false });
  let before;
  try {
    const { pos_orders: orders } = await db.addCollections({
      pos_orders: { schema: schemaV11 as unknown as RxJsonSchema<PosOrder> },
    });
    await orders.insert(pending);
    await orders.insert(synced);
    expect(orders.schema.version).toBe(11);
    before = (await orders.find({ sort: [{ id: 'asc' }] }).exec()).map(order => order.toJSON());
  } finally {
    await db.close();
  }

  const store = await openOrderStore(name, storage);
  try {
    expect(store.orders.schema.version).toBe(40);
    const after = (await store.orders.find({ sort: [{ id: 'asc' }] }).exec()).map(order => order.toJSON());
    expect(after).toEqual(before);
    expect(after.find(order => order.id === synced.id)?.sentVersion).toBe(7);

    const current: PosOrder = {
      ...pending,
      payments: [{ ...pending.payments[0], id: crypto.randomUUID(), takenAt: '2026-10-14T09:31:00.000Z' }],
      id: crypto.randomUUID(), saleId: crypto.randomUUID(), commandId: crypto.randomUUID(),
      syncStatus: 'pending', taxAddress: 'billing', sentVersion: 8,
      customer: {
        id: '43', name: 'Jamie Taylor', email: 'jamie@example.com',
        billing: {
          firstName: 'Jamie', lastName: 'Taylor', address1: '10 George Street',
          city: 'Sydney', postcode: '2000', country: 'AU',
        },
      },
    };
    await store.orders.insert(current);
    const inserted = (await store.orders.findOne(current.id).exec())?.toJSON();
    expect(inserted?.taxAddress).toBe('billing');
    expect(inserted?.customer?.billing?.country).toBe('AU');
    expect(inserted?.sentVersion).toBe(8);
    expect(inserted?.payments[0]?.takenAt).toBe('2026-10-14T09:31:00.000Z');
  } finally {
    await store.close();
  }
});

test('a store written by 6.64.0 (schema 39) opens at 40 with every sale as it was', async () => {
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const storage = getRxStorageMemory();
  const [sessionA, sessionB] = [crypto.randomUUID(), crypto.randomUUID()];
  const cash = (sessionId: string, amountMinor: number, takenAt: string): PosOrder['payments'][number] =>
    ({ id: crypto.randomUUID(), method: 'cash', amountMinor, tenderedMinor: amountMinor, changeMinor: 0, sessionId, takenAt });
  const sale = (createdAt: string, payments: PosOrder['payments']): PosOrder => {
    const totalMinor = payments.reduce((sum, payment) => sum + payment.amountMinor, 0);
    return {
      id: crypto.randomUUID(), saleId: crypto.randomUUID(), commandId: crypto.randomUUID(), createdAt, updatedAt: createdAt,
      currency: 'EUR', pricesIncludeTax: false, syncStatus: 'pending', registerId: 'web', sessionId: sessionB, cashierRef: '2',
      taxRounding: { granularity: 'woocommerce', roundAtSubtotal: false },
      lines: [{ id: crypto.randomUUID(), productId: '103', name: 'Canvas tote', sku: 'TOTE', quantity: 1, taxStatus: 'none',
        unitPriceMinor: totalMinor, discountMinor: 0, netMinor: totalMinor, taxLines: [] }],
      subtotalMinor: totalMinor, discountMinor: 0, taxMinor: 0, totalMinor, payments, customer: null,
    };
  };
  const applied = (order: PosOrder, orderId: string): PosOrder => ({ ...order, syncStatus: 'applied', sentVersion: 17,
    serverRefs: { orderId, displayId: `WC-${orderId}`, totalMinor: order.totalMinor } });
  const twoSessions = applied(sale('2027-01-02T09:00:00.000Z', [
    cash(sessionA, 100, '2026-12-31T16:00:00.000Z'), cash(sessionB, 200, '2027-01-02T09:00:00.000Z'),
  ]), '5042');
  const oneSession = applied(sale('2027-01-02T09:10:00.000Z', [cash(sessionB, 250, '2027-01-02T09:10:00.000Z')]), '5043');
  const waiting = sale('2027-01-02T09:20:00.000Z', [cash(sessionB, 400, '2027-01-02T09:20:00.000Z')]);
  const rows = async (orders: RxCollection<PosOrder>) =>
    (await orders.find({ sort: [{ createdAt: 'asc' }] }).exec()).map(order => order.toJSON());

  const db = await createRxDatabase({ name, storage, multiInstance: false });
  let before;
  try {
    const { pos_orders: orders } = await db.addCollections({
      pos_orders: { schema: schemaV39 as unknown as RxJsonSchema<PosOrder> },
    });
    expect(orders.schema.version).toBe(39);
    for (const order of [twoSessions, oneSession, waiting]) await orders.insert(order);
    before = await rows(orders);
    expect(before).toEqual([twoSessions, oneSession, waiting]);
  } finally {
    await db.close();
  }

  const upgraded = [{ ...before[0], otherSessionTakenAt: '2026-12-31T16:00:00.000Z' }, before[1], before[2]];
  for (const _opening of ['the upgrade', 'the next start']) {
    const store = await openOrderStore(name, storage);
    try {
      expect(store.orders.schema.version).toBe(40);
      const after = await rows(store.orders);
      expect(after).toStrictEqual(upgraded);
      expect(after.map(order => 'otherSessionTakenAt' in order)).toEqual([true, false, false]);
      expect(after[2]).toMatchObject({ syncStatus: 'pending', commandId: waiting.commandId });
      const visiting = await store.orders.find({ selector: { otherSessionTakenAt: { $gt: '' } } }).exec();
      expect(visiting.map(order => order.id)).toEqual([twoSessions.id]);
    } finally {
      await store.close();
    }
  }
});

/** A memory storage with the web engine's mark, so its writes are watched. `hold` keeps the next write to a collection waiting until `answer`. */
function webStorage() {
  const memory = getRxStorageMemory();
  let next = '';
  let answer!: () => void;
  const storage: RxStorage<any, any> = Object.assign(Object.create(memory), { tallyEngine: WEB_STORAGE_ENGINE,
    createStorageInstance: async (params: RxStorageInstanceCreationParams<any, any>) => {
      const instance = await memory.createStorageInstance(params);
      const write = instance.bulkWrite.bind(instance);
      instance.bulkWrite = async (...args) => {
        if (params.collectionName === next) { next = ''; await new Promise<void>(resolve => { answer = resolve; }); }
        return write(...args);
      };
      return instance;
    } });
  return { storage, hold: (collection: string) => { next = collection; }, answer: () => answer() };
}

type Store = Awaited<ReturnType<typeof openOrderStore>>;
/** Holds a write of `store` past its 10 s limit, without waiting for it; the returned function answers the write. */
async function stall(web: ReturnType<typeof webStorage>, store: Store) {
  const real = globalThis.setTimeout;
  const limits: (() => void)[] = [];
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 10_000) return real(run, ms, ...rest as []);
    limits.push(run);
    return real(() => {}, 0);
  }) as typeof setTimeout);
  web.hold('cash_movements');
  const write = store.orders.database.collections.cash_movements.insert({ id: crypto.randomUUID(), session_id: 's1', type: 'no_sale', amountMinor: 0, reason: '', created_at_gmt: '2026-12-31T09:00:00' });
  await vi.waitFor(() => expect(limits).toHaveLength(1));
  timers.mockRestore();
  limits[0]();
  return async () => { web.answer(); await write; };
}
function statuses(store: Store) {
  const seen: string[] = []; // The status at this moment, then every later one.
  getOrdersHealth(store.orders)!.subscribe(health => seen.push(health.status));
  return seen;
}

test('O-1: on the web engine a write held past its limit stalls the health until it is answered', async () => {
  const web = webStorage();
  const store = await openOrderStore(`tallywoo_orders_${crypto.randomUUID()}`, web.storage);
  const seen = statuses(store);
  expect(seen).toEqual(['ok']);
  const answer = await stall(web, store);
  expect(seen).toEqual(['ok', 'stalled']);
  await answer();
  expect(seen).toEqual(['ok', 'stalled', 'ok']);
  await store.close();
});

test('O-2: any other storage, and no orders collection, has no health', async () => {
  const store = await openOrderStore(`tallywoo_orders_${crypto.randomUUID()}`, getRxStorageMemory());
  expect([store.orders, null, undefined].map(getOrdersHealth)).toEqual([undefined, undefined, undefined]);
  await store.close();
});

test('O-3: two stores on one storage each have their own health', async () => {
  const web = webStorage();
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const first = await openOrderStore(name, web.storage);
  const second = await openOrderStore(`${name}_other`, web.storage);
  const answer = await stall(web, first);
  expect([statuses(first), statuses(second)]).toEqual([['stalled'], ['ok']]);
  await answer();
  await Promise.all([first.close(), second.close()]);
});

test('O-4: a store opened again has a new health', async () => {
  const web = webStorage();
  const name = `tallywoo_orders_${crypto.randomUUID()}`;
  const first = await openOrderStore(name, web.storage);
  await first.close();
  const second = await openOrderStore(name, web.storage);
  expect(getOrdersHealth(first.orders)).toBeDefined();
  expect(getOrdersHealth(second.orders)).not.toBe(getOrdersHealth(first.orders));
  expect(statuses(second)).toEqual(['ok']);
  await second.close();
});

test('the hand-over to another tab closes an open order store', async () => {
  // The hand-over closes the storage for good, so this test has the modules to itself.
  vi.resetModules();
  const { closeAppStorage } = await import('../lib/app-storage');
  const fresh = await import('../lib/sale/order-store');
  const { orders, close } = await fresh.openOrderStore(`tallywoo_orders_${crypto.randomUUID()}`, getRxStorageMemory());
  expect(orders.database.closed).toBe(false);
  await closeAppStorage();
  expect(orders.database.closed).toBe(true);
  await close();
});
