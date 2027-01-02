import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RxCollection } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { firstValueFrom, filter } from 'rxjs';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase, readSyncCadence, resetCollection, setSyncCadence, startCatalogueReconcile, startReplication } from '@tallyui/database';
import { taxLogger } from '@tallyui/pos';
import type { Session } from '../lib/auth/session';
import { databaseName, startCatalogue, type Catalogue } from '../lib/catalogue/start-catalogue';
import { logRecordMigrationStrategies, logRecordSchema, type LogRecord } from '../lib/logs/log-store';
import { leftOverKey } from '../lib/sale/one-copy-at-start';
import { parkedCartMigrationStrategies, parkedCartSchema, type ParkedCart } from '../lib/sale/parked-carts';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';
import { memoryStorage } from './memory-storage';

vi.mock('@tallyui/database', async importOriginal => {
  const actual = await importOriginal<typeof import('@tallyui/database')>();
  return {
    ...actual, startCatalogueReconcile: vi.fn(options => actual.startCatalogueReconcile(options)),
    startReplication: vi.fn(options => actual.startReplication(options)),
    resetCollection: vi.fn(options => actual.resetCollection(options)),
    createTallyDatabase: vi.fn(options => actual.createTallyDatabase(options)),
  };
});

let session: Session;

beforeEach(() => {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  session = {
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 't1', refreshToken: 'refresh', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
  };
  for (const key of ['localStorage', 'sessionStorage']) {
    vi.stubGlobal(key, memoryStorage());
  }
});

afterEach(() => vi.unstubAllGlobals());

function fakeStore({ status = 200, advertised = [], site, coupons = [], productList = () => products }: {
  status?: number; advertised?: string[]; site?: Response | (() => Response); coupons?: any[]; productList?: () => typeof products;
}) {
  return vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/stores')) return Response.json(stores);
    if (url.pathname.endsWith('/cashier/2')) return Response.json({ id: 2, capabilities: ['create_customers'] });
    if (url.pathname.endsWith('/status')) return Response.json({ capabilities: advertised }, { status });
    if (url.pathname.endsWith('/site') && site) return typeof site === 'function' ? site() : site.clone(); // read twice at start
    if (url.pathname.endsWith('/coupons')) {
      const include = url.searchParams.get('include');
      if (include !== null) {
        const ids = new Set(include.split(',').map(Number));
        return Response.json(coupons.filter(coupon => ids.has(coupon.id)));
      }
      return Response.json(Number(url.searchParams.get('page') ?? 1) === 1
        ? coupons.filter(coupon => coupon.status === 'publish') : []);
    }
    if (url.pathname.endsWith('/variations')) {
      const included = new Set(url.searchParams.get('include')?.split(',').map(Number) ?? []);
      const documents = variations.documents.filter(variation => included.has(variation.id));
      return Response.json({ documents, meta: {} });
    }
    if (!url.pathname.endsWith('/products')) throw new Error(`Unexpected request: ${url.pathname}`);
    const modifiedAfter = url.searchParams.get('modified_after');
    const matching = productList().filter(product => !modifiedAfter || product.date_modified_gmt > modifiedAfter);
    const ordered = [...matching].sort(url.searchParams.get('orderby') === 'modified'
      ? (a, b) => b.date_modified_gmt.localeCompare(a.date_modified_gmt) : (a, b) => a.id - b.id);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('per_page'));
    return Response.json(ordered.slice(offset, offset + limit), { headers: { 'X-WP-Total': String(matching.length) } });
  });
}

/** A /site the till can read; one it cannot makes the next good answer read the permissions again (#1008). */
const readableSite = () => Response.json({ wcpos_version: '2.1.0' });

test('reads cashier capabilities with the connector authorization headers', async () => {
  const fetchImpl = fakeStore({ site: readableSite });
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory(), fetchImpl: fetchImpl as unknown as typeof fetch });
  try {
    expect(catalogue.cashier).toEqual({ known: true, granted: ['create_customers'], registry: true, reports: true });
    const cashierRequests = fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/cashier/2'));
    expect(cashierRequests).toHaveLength(1);
    expect(new Headers(cashierRequests[0][1]?.headers).get('Authorization')).toBe('Bearer t1');
  } finally {
    await catalogue.stop();
  }
});

test('a start reports each step it finishes, and a refused store info reports nothing', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const onProgress = vi.fn();
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory(), onProgress });
  await catalogue.stop();
  expect(onProgress.mock.calls).toEqual([[25], [50], [75], [90]]);
  onProgress.mockClear();
  const refused: typeof fetch = async () => new Response(null, { status: 403 });
  await expect(startCatalogue(session, { storage: getRxStorageMemory(), fetchImpl: refused, onProgress })).rejects.toThrow();
  expect(onProgress).not.toHaveBeenCalled();
});

test('E-2: a started catalogue reads the permissions again by hand', async () => {
  const fetchImpl = fakeStore({ site: readableSite });
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  const reads = () => fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/cashier/2'));
  try {
    expect(reads()).toHaveLength(1);
    await expect(catalogue.permissions.refresh()).resolves.toEqual({ kind: 'unchanged' });
    expect(reads()).toHaveLength(2);
  } finally {
    await catalogue.stop();
  }
});

test('#1008: permissions and a plugin version the start could not read are read again while the products download', async () => {
  // Only the till's clock is the test's: a read before `up` fails again and waits 60 seconds.
  vi.useFakeTimers({ toFake: ['Date'] });
  const store = fakeStore({});
  let up = false;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = new URL(String(input));
    const site = pathname.endsWith('/site');
    if (!site && !pathname.endsWith('/cashier/2')) return store(String(input), init);
    if (!up) return new Response(null, { status: 500 });
    return Response.json(site ? { wcpos_version: '2.0.11' } : { id: 2, capabilities: ['view_woocommerce_pos_reports'] });
  }));
  try {
    const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
    up = true;
    try {
      expect(catalogue.cashier).toMatchObject({ known: false, registry: true });
      await catalogue.replication.awaitInitialReplication();
      await new Promise(resolve => setTimeout(resolve, 20));
      vi.setSystemTime(Date.now() + 60_000);
      catalogue.replication.reSync();
      await vi.waitFor(async () => expect(await firstValueFrom(catalogue.cashier$))
        .toStrictEqual({ known: true, granted: ['view_woocommerce_pos_reports'], registry: false, reports: true }));
    } finally {
      await catalogue.stop();
    }
  } finally {
    vi.useRealTimers();
  }
});

test('a store below WCPOS 2.1.0 has no permission registry', async () => {
  const fetchImpl = fakeStore({ site: () => Response.json({ wcpos_version: '2.0.9' }) });
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory(), fetchImpl: fetchImpl as unknown as typeof fetch });
  try {
    expect(catalogue.cashier).toEqual({ known: true, granted: ['create_customers'], registry: false, reports: true });
  } finally {
    await catalogue.stop();
  }
});

test('C-3: a store at 1.10.20 starts without a word on the reports permission', async () => {
  const fetchImpl = fakeStore({ site: () => Response.json({ wcpos_version: '1.10.20' }) });
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory(), fetchImpl: fetchImpl as unknown as typeof fetch });
  try {
    expect(catalogue.cashier).toEqual({ known: true, granted: ['create_customers'], registry: false });
    expect('reports' in catalogue.cashier).toBe(false);
  } finally {
    await catalogue.stop();
  }
});

test('database names use stable FNV-1a hashes and valid RxDB characters', () => {
  const name = databaseName(session);
  expect(name).toBe(databaseName(session));
  expect(name).toMatch(/^[a-z][_$a-z0-9-]*$/);
  expect(databaseName({ ...session, site: { ...session.site, home: 'hello' } })).toBe('tallywoo_4f9f2cab_2');
  expect(databaseName({ ...session, tokens: { ...session.tokens, user: { ...session.tokens.user, id: 3 } } })).not.toBe(name);
});

test.each([
  { status: 200, advertised: ['order_payments_list'], multiplePayments: true },
  { status: 200, advertised: [], multiplePayments: false },
  { status: 503, advertised: [], multiplePayments: false },
])('replicates, updates auth and stops with status $status and payments list $multiplePayments', async ({ status, advertised, multiplePayments }) => {
  const fetchImpl = fakeStore({ status, advertised });
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    expect(catalogue.capabilities?.multiplePayments).toBe(multiplePayments);
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/status'))).toHaveLength(1);
    expect(catalogue.parkedCarts!.name).toBe('parked_carts');
    expect(catalogue.parkedCarts!.database).toBe(catalogue.db);
    expect(await catalogue.parkedCarts!.find().exec()).toEqual([]);
    await catalogue.replication.awaitInitialReplication();
    const docs = (await catalogue.db.products.find().exec()).map(doc => doc.toJSON()).sort((a, b) => a.id - b.id);
    expect(docs).toHaveLength(products.length);
    products.forEach((product, index) => expect(docs[index]).toMatchObject({
      id: product.id, name: product.name, sku: product.sku,
      uuid: product.meta_data[0].value, barcode: product.global_unique_id,
    }));
    expect(catalogue.store.currency).toBe('USD');
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer t1');
    await catalogue.replication.awaitInSync();
    const before = fetchImpl.mock.calls.length;
    catalogue.setAccessToken('t2');
    await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThan(before));
    expect(new Headers(fetchImpl.mock.calls[before][1]?.headers).get('Authorization')).toBe('Bearer t2');
  } finally {
    await expect(catalogue.stop()).resolves.toBeUndefined();
  }
  expect(catalogue.db.closed).toBe(true);
});

// TallyUI 3.10.0: order.create 5 needs order_create_v5 in /status; 6 also needs /site to report WCPOS 1.9.0 or later, which gates coupons; order_payments_list alone gives split payments.
// 6.62.0: a WCPOS 2.0 store gives them by its version, while it keeps as many price decimals as its currency has.
test.each([
  { advertised: [], site: '404', siteResponse: new Response(null, { status: 404 }), orderCreate: 3, multiplePayments: false, coupons: false },
  { advertised: [], site: '1.10.19', siteResponse: Response.json({ wcpos_version: '1.10.19' }), orderCreate: 3, multiplePayments: false, coupons: true },
  { advertised: [], site: '1.10.20', siteResponse: Response.json({ wcpos_version: '1.10.20' }), orderCreate: 3, multiplePayments: false, coupons: true },
  { advertised: ['order_create_v5'], site: 'none', orderCreate: 5, multiplePayments: false, coupons: false },
  { advertised: ['order_payments_list'], site: 'none', orderCreate: 3, multiplePayments: true, coupons: false },
  { advertised: ['order_create_v5', 'order_payments_list'], site: 'none', orderCreate: 5, multiplePayments: true, coupons: false },
  { advertised: ['order_create_v5'], site: '1.10.20', siteResponse: Response.json({ wcpos_version: '1.10.20' }), orderCreate: 8, multiplePayments: false, coupons: true },
  { advertised: ['order_create_v5'], site: '1.8.9', siteResponse: Response.json({ wcpos_version: '1.8.9' }), orderCreate: 5, multiplePayments: false, coupons: false },
  { advertised: [], site: '2.0.11', siteResponse: Response.json({ wcpos_version: '2.0.11' }), orderCreate: 14, multiplePayments: true, coupons: true },
])('reads order.create $orderCreate and coupons $coupons from status $advertised and site $site', async ({ advertised, siteResponse, orderCreate, multiplePayments, coupons }) => {
  vi.stubGlobal('fetch', fakeStore({ advertised, site: siteResponse }));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    expect(catalogue.capabilities?.orderCreate).toBe(orderCreate);
    expect(catalogue.capabilities?.multiplePayments).toBe(multiplePayments);
    expect(catalogue.capabilities?.coupons).toBe(coupons);
  } finally {
    await catalogue.stop();
  }
});

test('syncs published coupons into catalogue.coupons from /coupons', async () => {
  const published = {
    id: 7, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10',
    date_modified_gmt: '2026-10-01T00:00:00', usage_count: 0, used_by: [],
    meta_data: [{ key: '_woocommerce_pos_uuid', value: 'c-7' }],
  };
  vi.stubGlobal('fetch', fakeStore({ coupons: [published, {
    ...published, id: 8, code: 'draft5', status: 'draft',
    meta_data: [{ key: '_woocommerce_pos_uuid', value: 'c-8' }],
  }] }));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await vi.waitFor(async () => {
      const coupons = await catalogue.coupons.find().exec();
      expect(coupons).toHaveLength(1);
      expect(coupons[0].code).toBe('save10');
      expect(coupons[0].id).toBe(7);
    });
  } finally {
    await catalogue.stop();
  }
});

test('the coupons collection stays empty when the store lists no coupons', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    const coupons = (catalogue.db.collections as Record<string, RxCollection>).coupons;
    expect(coupons).toBeDefined();
    expect(await coupons.find().exec()).toEqual([]);
  } finally {
    await catalogue.stop();
  }
});

test.each([
  { title: 'L-6: a failed log upgrade leaves the parked sale and writes one warning', fails: true },
  { title: 'L-7: a working log upgrade keeps the old row without a warning', fails: false },
])('$title', async ({ fails }) => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const db = await createTallyDatabase({ name: databaseName(session), connector: createWooCommerceConnector(), storage });
  const old: LogRecord = { id: 'old', timestamp: 1, level: 'info', scope: 'sync', message: 'Stored' };
  const sale = { id: 'sale', parkedAt: '2026-01-01T00:00:00Z', orderDiscounts: [], itemCount: 1, totalMinor: 125,
    lines: [{ productId: '1', name: 'Tea', quantity: 1, discounts: [] }] };
  try {
    const { count, lastSeen, ...properties } = logRecordSchema.properties;
    const { logs, parked_carts } = await db.addCollections({
      logs: { schema: { ...logRecordSchema, version: 1, properties }, migrationStrategies: { 1: (doc: any) => doc } },
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    await logs.insert(old);
    await parked_carts.insert(sale);
  } finally { await db.close(); }

  const upgrade = logRecordMigrationStrategies[2];
  if (fails) logRecordMigrationStrategies[2] = () => { throw new Error('Bad log row'); };
  const catalogue = await startCatalogue(session, { storage }).finally(() => { logRecordMigrationStrategies[2] = upgrade; });
  try {
    expect((await catalogue.parkedCarts!.findOne(sale.id).exec())?.toJSON()).toEqual(sale);
    taxLogger.warn('After opening');
    await vi.waitFor(async () => {
      expect(await catalogue.logs.findOne({ selector: { message: 'After opening' } }).exec()).toBeTruthy();
    });
    const message = 'The event log could not be upgraded. Rows that could not be upgraded were dropped.';
    const warnings = await catalogue.logs.find({ selector: { message } }).exec();
    expect((await catalogue.logs.findOne(old.id).exec())?.toJSON()).toEqual(fails ? undefined : old);
    expect(warnings).toHaveLength(fails ? 1 : 0);
    if (fails) {
      expect(warnings[0].toJSON()).toMatchObject({ level: 'warn', scope: 'sync', detail: '{"error":"Bad log row"}' });
      expect(warnings[0].count ?? 1).toBe(1);
    }
  } finally { await catalogue.stop(); }
});

test('keeps a local logs collection that the TallyUI loggers write to until stop', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory(), fetchImpl: fetchImpl as unknown as typeof fetch });
  let stopped = false;
  try {
    taxLogger.warn('catalogue log test');
    await vi.waitFor(async () => {
      const rows = await catalogue.logs.find({ selector: { message: 'catalogue log test' } }).exec();
      expect(rows).toHaveLength(1);
      expect(rows[0].scope).toBe('tax');
    });
    const insert = vi.spyOn(catalogue.logs, 'insert');
    await catalogue.stop();
    stopped = true;
    taxLogger.warn('after stop');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(insert).not.toHaveBeenCalled();
  } finally {
    if (!stopped) await catalogue.stop();
  }
});

test('logs a store-sync row when the products pull', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await catalogue.replication.awaitInitialReplication();
    await vi.waitFor(async () => {
      const rows = await catalogue.logs.find({ selector: { scope: 'sync' } }).exec();
      const row = rows.find(row => row.detail?.includes('"collection":"products"'));
      expect(row).toBeDefined();
      expect(row!.message).toMatch(/^Saved updates from your store · \d+ records?$/);
      expect(row!.durationMs).toEqual(expect.any(Number));
    });
  } finally {
    await catalogue.stop();
  }
});

test('logs a store-sync row when the coupons pull', async () => {
  const fetchImpl = fakeStore({
    coupons: [{
      id: 7, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10',
      date_modified_gmt: '2026-10-01T00:00:00', usage_count: 0, used_by: [],
      meta_data: [{ key: '_woocommerce_pos_uuid', value: 'c-7' }],
    }],
    site: Response.json({ wcpos_version: '1.10.20' }),
  });
  // No product documents: the sync row must come from the coupons replication.
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => new URL(String(input)).pathname.endsWith('/products')
    ? Response.json([], { headers: { 'X-WP-Total': '0' } })
    : fetchImpl(String(input))));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await vi.waitFor(async () => {
      const rows = await catalogue.logs.find({ selector: { scope: 'sync' } }).exec();
      const row = rows.find(row => row.detail?.includes('"collection":"coupons"') && row.message.startsWith('Saved updates from your store'));
      expect(row).toBeDefined();
      expect(row!.message).toMatch(/^Saved updates from your store · \d+ records?$/);
      expect(row!.durationMs).toEqual(expect.any(Number));
    });
  } finally {
    await catalogue.stop();
  }
});

function productRequests(fetchImpl: ReturnType<typeof fakeStore>) {
  return fetchImpl.mock.calls.map(([input]) => new URL(String(input))).filter(url => url.pathname.endsWith('/products'));
}

test('meters the sync requests into hourly buckets', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await catalogue.replication.awaitInitialReplication();
    const productCalls = productRequests(fetchImpl).length;
    expect(productCalls).toBeGreaterThan(0);
    const metered = catalogue.requestMetrics.buckets().reduce((sum, bucket) => sum + bucket.requests, 0);
    expect(metered).toBeGreaterThanOrEqual(productCalls);
    expect(catalogue.db.collections.request_metrics).toBeDefined();
    expect(catalogue.db.collections.sync_cadence).toBeDefined();
  } finally {
    await catalogue.stop();
  }
});

test('pulls pages of the stored cadence size, Balanced by default', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await catalogue.replication.awaitInitialReplication();
    // Pages carry `offset`; the connector's pass-mark probe (per_page 1, orderby modified) is a fixed size.
    const pages = productRequests(fetchImpl).filter(url => url.searchParams.has('offset'))
      .map(url => url.searchParams.get('per_page'));
    expect(pages.length).toBeGreaterThan(0);
    expect(pages).toEqual(pages.map(() => '50'));
  } finally {
    await catalogue.stop();
  }
});

test('checks for product changes on the cadence timer', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  let latest: number | undefined;
  const subscription = catalogue.cadence.nextDueAtMs$.subscribe(value => { latest = value; });
  try {
    const due = await firstValueFrom(catalogue.cadence.nextDueAtMs$.pipe(filter(value => value !== undefined)));
    expect(due - Date.now()).toBeGreaterThanOrEqual(47_000);
    expect(due - Date.now()).toBeLessThanOrEqual(73_000);
    await catalogue.replication.awaitInSync();
    const before = productRequests(fetchImpl).length;
    catalogue.cadence.tickNow();
    await vi.waitFor(() => expect(productRequests(fetchImpl).length).toBeGreaterThan(before));
    await setSyncCadence(catalogue.syncCadence!, 'realtime');
    await vi.waitFor(() => expect(latest! - Date.now()).toBeLessThanOrEqual(12_500));
  } finally {
    subscription.unsubscribe();
    await catalogue.stop();
  }
});

test.each([401, 403])('surfaces a capability read refused with HTTP %s', async status => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => String(input).endsWith('/stores')
    ? Response.json(stores) : new Response(null, { status })));
  await expect(startCatalogue(session, { storage: getRxStorageMemory() })).rejects.toMatchObject({
    code: status === 401 ? 'unauthorized' : 'forbidden', status,
  });
});

test('passes each catalogue check a log that writes its rows', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  vi.mocked(startCatalogueReconcile).mockClear();
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    const products = vi.mocked(startCatalogueReconcile).mock.calls[0][0];
    const coupons = vi.mocked(startCatalogueReconcile).mock.calls[1][0];
    expect(products.collection).toBe(catalogue.db.products);
    expect(coupons.collection).toBe(catalogue.db.coupons);
    products.log!({ type: 'tombstoned', count: 2, keys: ['1', '2'] });
    coupons.log!({ type: 'refetched', count: 3, keys: ['a', 'b', 'c'] });
    await vi.waitFor(async () => {
      const rows = await catalogue.logs.find({ selector: { scope: 'sync' } }).exec();
      expect(rows.find(row => row.message === 'Removed items deleted in your store · 2')?.detail)
        .toContain('"collection":"products"');
      expect(rows.find(row => row.message === 'Fetched records again for missing details · 3')?.detail)
        .toContain('"collection":"coupons"');
    });
  } finally {
    await catalogue.stop();
  }
});

async function productIds(catalogue: Catalogue) {
  return (await catalogue.db.products.find().exec()).map(doc => doc.toJSON().id as number);
}

test('clearAndSync products empties the collection and downloads what the store lists now', async () => {
  let listed = products;
  vi.stubGlobal('fetch', fakeStore({ productList: () => listed }));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await catalogue.replication.awaitInitialReplication();
    const before = catalogue.replication;
    const [dropped, ...kept] = products;
    listed = kept;
    await catalogue.clearAndSync('products');
    await vi.waitFor(async () => expect(await productIds(catalogue)).toEqual(expect.arrayContaining(kept.map(product => product.id))));
    expect(await productIds(catalogue)).not.toContain(dropped.id);
    expect(catalogue.replication).not.toBe(before);
    expect(before.isStopped()).toBe(true);
  } finally {
    await catalogue.stop();
  }
});

test('the cadence checks the new products replication after clearAndSync', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await catalogue.replication.awaitInitialReplication();
    await catalogue.clearAndSync('products');
    await catalogue.replication.awaitInSync();
    const before = productRequests(fetchImpl).length;
    catalogue.cadence.tickNow();
    await vi.waitFor(() => expect(productRequests(fetchImpl).length).toBeGreaterThan(before));
  } finally {
    await catalogue.stop();
  }
});

test('clearAndSync coupons replaces the coupons with what the store lists now', async () => {
  const published = {
    id: 7, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10',
    date_modified_gmt: '2026-10-01T00:00:00', usage_count: 0, used_by: [],
    meta_data: [{ key: '_woocommerce_pos_uuid', value: 'c-7' }],
  };
  const coupons = [published];
  vi.stubGlobal('fetch', fakeStore({ coupons }));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  const couponIds = async () => (await catalogue.coupons.find().exec()).map(coupon => coupon.id);
  try {
    await vi.waitFor(async () => expect(await couponIds()).toEqual([7]));
    const before = catalogue.couponReplication;
    coupons.splice(0, 1, { ...published, id: 9, code: 'save20', meta_data: [{ key: '_woocommerce_pos_uuid', value: 'c-9' }] });
    await catalogue.clearAndSync('coupons');
    await vi.waitFor(async () => expect(await couponIds()).toEqual([9]));
    expect(catalogue.couponReplication).not.toBe(before);
  } finally {
    await catalogue.stop();
  }
});

test('a restart starts each replication under its stored reset generation', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const first = await startCatalogue(session, { storage });
  try {
    await first.replication.awaitInitialReplication();
    await first.clearAndSync('products');
  } finally {
    await first.stop();
  }
  vi.mocked(startReplication).mockClear();
  const second = await startCatalogue(session, { storage });
  try {
    const calls = vi.mocked(startReplication).mock.calls.map(([options]) => options);
    expect(calls.find(options => options.collection === second.db.products)?.generation).toBe(1);
    expect(calls.find(options => options.collection === second.db.coupons)?.generation).toBe(0);
  } finally {
    await second.stop();
  }
});

test('notice$ follows the products replication after clearAndSync', async () => {
  const fetchImpl = fakeStore({});
  let refuse = false;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => refuse && new URL(String(input)).pathname.endsWith('/products')
    ? Response.json({ code: 'wcpos_update_required' }, { status: 426 })
    : fetchImpl(String(input), init)));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await catalogue.replication.awaitInitialReplication();
    await catalogue.clearAndSync('products');
    await catalogue.replication.awaitInitialReplication();
    refuse = true;
    const notice = firstValueFrom(catalogue.notice$.pipe(filter(value => value !== undefined)));
    catalogue.cadence.tickNow();
    await expect(notice).resolves.toMatchObject({ code: 'till_update_required', fixedBy: 'till' });
  } finally {
    await catalogue.stop();
  }
});

/** A store whose product pages wait until `open()`, so the first products sync cannot finish before it. */
function gatedStore() {
  const store = fakeStore({});
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/products')) await gate;
    return store(String(input), init);
  }));
  return open;
}

/** Holds the next reset's new replication at its initial sync until the returned release is called. */
function holdNextReset() {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const original = vi.mocked(resetCollection).getMockImplementation()!;
  vi.mocked(resetCollection).mockImplementationOnce(async (options: any) => {
    const state = await original(options);
    const initial = state.awaitInitialReplication.bind(state);
    state.awaitInitialReplication = async () => { await held; return initial(); };
    return state;
  });
  return release;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50));

test('R1: productsReady$ turns true after the first sync, and a products reset turns it false before cancelling', async () => {
  const open = gatedStore();
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  const first = catalogue.replication;
  const seen: [boolean, boolean][] = [];
  const subscription = catalogue.productsReady$.subscribe(ready => seen.push([ready, first.isStopped()]));
  try {
    open();
    await vi.waitFor(() => expect(seen).toEqual([[false, false], [true, false]]));
    const release = holdNextReset();
    const reset = catalogue.clearAndSync('products');
    expect(seen).toEqual([[false, false], [true, false], [false, false]]);
    await vi.waitFor(() => expect(catalogue.replication).not.toBe(first));
    await settle();
    // The old replication is cancelled and readiness waits for the new one's download.
    expect(first.isStopped()).toBe(true);
    expect(seen).toHaveLength(3);
    release();
    await reset;
    await vi.waitFor(() => expect(seen).toEqual([[false, false], [true, false], [false, false], [true, true]]));
  } finally {
    subscription.unsubscribe();
    await catalogue.stop();
  }
});

test('R2: a products reset during the first sync still ends with productsReady$ true', async () => {
  const open = gatedStore();
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    const reset = catalogue.clearAndSync('products');
    open();
    await reset;
    await vi.waitFor(async () => expect(await firstValueFrom(catalogue.productsReady$)).toBe(true));
  } finally {
    await catalogue.stop();
  }
});

test.each(['products', 'coupons'] as const)('R3: clearAndSync(%s) stays pending until the new replication downloads', async name => {
  vi.stubGlobal('fetch', fakeStore({}));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  const current = () => name === 'products' ? catalogue.replication : catalogue.couponReplication;
  try {
    await catalogue.replication.awaitInitialReplication();
    const before = current();
    const release = holdNextReset();
    let settled = false;
    const reset = catalogue.clearAndSync(name).then(() => { settled = true; });
    await vi.waitFor(() => expect(current()).not.toBe(before));
    await settle();
    expect(settled).toBe(false);
    release();
    await reset;
    expect(settled).toBe(true);
  } finally {
    await catalogue.stop();
  }
});

test('R4: a failed reset rejects, starts the products check again and leaves productsReady$ true', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await vi.waitFor(async () => expect(await firstValueFrom(catalogue.productsReady$)).toBe(true));
    const runners = vi.mocked(startCatalogueReconcile).mock.calls.length;
    vi.mocked(resetCollection).mockRejectedValueOnce(new Error('reset failed'));
    await expect(catalogue.clearAndSync('products')).rejects.toThrow('reset failed');
    expect(vi.mocked(startCatalogueReconcile).mock.calls.length).toBe(runners + 1);
    expect(await firstValueFrom(catalogue.productsReady$)).toBe(true);
  } finally {
    await catalogue.stop();
  }
});

test('R5: clearAndSync after stop() starts no replication, reset or check', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  await catalogue.stop();
  // resetCollection starts its replication inside @tallyui/database, so its own count is the one that moves.
  const counts = () => [startReplication, resetCollection, startCatalogueReconcile].map(fn => vi.mocked(fn).mock.calls.length);
  const before = counts();
  await expect(catalogue.clearAndSync('products')).resolves.toBeUndefined();
  expect(counts()).toEqual(before);
});

/** Starts a catalogue, waits until it is ready and records what productsReady$ says from there. */
async function readyCatalogue(fetchImpl: unknown = fakeStore({})) {
  vi.stubGlobal('fetch', fetchImpl);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  await vi.waitFor(async () => expect(await firstValueFrom(catalogue.productsReady$)).toBe(true));
  const seen: boolean[] = [];
  catalogue.productsReady$.subscribe(ready => seen.push(ready));
  return { catalogue, seen };
}

test('R6: a coupons reset turns productsReady$ false until the coupons are back', async () => {
  const { catalogue, seen } = await readyCatalogue();
  try {
    const release = holdNextReset();
    const reset = catalogue.clearAndSync('coupons');
    await settle();
    expect(seen).toEqual([true, false]);
    release();
    await reset;
    await vi.waitFor(() => expect(seen).toEqual([true, false, true]));
  } finally {
    await catalogue.stop();
  }
});

test('R7: with both cleared, productsReady$ stays false until the later one is back, whichever that is', async () => {
  const { catalogue, seen } = await readyCatalogue();
  const clear = (name: 'products' | 'coupons') => {
    const release = holdNextReset();
    return { release, reset: catalogue.clearAndSync(name) };
  };
  try {
    for (const productsFirst of [true, false]) {
      const products = clear('products');
      const coupons = clear('coupons');
      const [first, last] = productsFirst ? [products, coupons] : [coupons, products];
      first.release();
      await first.reset;
      await settle();
      expect(seen.at(-1)).toBe(false);
      last.release();
      await last.reset;
      await vi.waitFor(() => expect(seen.at(-1)).toBe(true));
    }
    expect(seen.filter(Boolean)).toHaveLength(3);
  } finally {
    await catalogue.stop();
  }
});

test('R8: a failed coupons reset gives productsReady$ back', async () => {
  const { catalogue, seen } = await readyCatalogue();
  try {
    vi.mocked(resetCollection).mockRejectedValueOnce(new Error('reset failed'));
    await expect(catalogue.clearAndSync('coupons')).rejects.toThrow('reset failed');
    expect(seen).toEqual([true, false, true]);
  } finally {
    await catalogue.stop();
  }
});

const coupon = {
  id: 7, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10',
  date_modified_gmt: '2026-10-01T00:00:00', usage_count: 0, used_by: [],
  meta_data: [{ key: '_woocommerce_pos_uuid', value: 'c-7' }],
};
type Answer = (url: URL, token: string | null) => Promise<Response | void> | Response | void;

/** A ready catalogue with its coupons stored; `answer` then replies first to every request, or leaves it to the store. */
async function answeredCatalogue(options: Parameters<typeof fakeStore>[0] = { coupons: [coupon] }) {
  const store = fakeStore(options);
  const till: { answer: Answer } = { answer: () => {} };
  const { catalogue, seen } = await readyCatalogue(vi.fn<typeof fetch>(async (input, init) =>
    await till.answer(new URL(String(input)), new Headers(init?.headers).get('Authorization')) ?? store(String(input), init)));
  await vi.waitFor(async () => expect(await couponCodes(catalogue)).toHaveLength(options.coupons?.length ?? 0));
  return { catalogue, seen, till };
}

async function couponCodes(catalogue: Catalogue) {
  return (await catalogue.coupons.find().exec()).map(doc => doc.code);
}

/** Clears the collection and records what it holds when the call resolves. */
function clearAndRead(catalogue: Catalogue, name: 'products' | 'coupons') {
  const ended = vi.fn();
  void catalogue.clearAndSync(name)
    .then(() => name === 'products' ? productIds(catalogue) : couponCodes(catalogue)).then(ended, ended);
  return ended;
}

const isCoupons = (url: URL) => url.pathname.endsWith('/coupons');
const refused = (status: number) => new Response(null, { status });

test('R9: a coupons reset is over once the coupons are stored, not when their first empty pull ends', async () => {
  const { catalogue, seen, till } = await answeredCatalogue();
  try {
    const gates = { list: Promise.withResolvers<void>(), documents: Promise.withResolvers<void>() };
    till.answer = url => isCoupons(url) ? gates[url.searchParams.has('include') ? 'documents' : 'list'].promise : undefined;
    const ended = clearAndRead(catalogue, 'coupons');
    for (const gate of [gates.list, gates.documents]) {
      await settle();
      expect(seen).toEqual([true, false]);
      expect(ended).not.toHaveBeenCalled();
      gate.resolve();
    }
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(['save10']));
    expect(seen).toEqual([true, false, true]);
  } finally {
    await catalogue.stop();
  }
});

test('R10: a coupons reset ends when the store has no coupons', async () => {
  const { catalogue, seen } = await answeredCatalogue({});
  try {
    const ended = clearAndRead(catalogue, 'coupons');
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith([]));
    expect(seen).toEqual([true, false, true]);
  } finally {
    await catalogue.stop();
  }
});

test('R11: a coupons reset the store refuses (403) rejects and gives productsReady$ back', async () => {
  const { catalogue, seen, till } = await answeredCatalogue();
  try {
    till.answer = url => isCoupons(url) ? refused(403) : undefined;
    await expect(catalogue.clearAndSync('coupons')).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    await vi.waitFor(() => expect(seen).toEqual([true, false, true]));
  } finally {
    await catalogue.stop();
  }
});

// R12: products. R13: the coupons' list, and the coupon documents the list leads to.
test.each([
  { rule: 'R12', name: 'products', refuses: (url: URL) => url.pathname.endsWith('/products') },
  { rule: 'R13', name: 'coupons', refuses: isCoupons },
  { rule: 'R13 (documents)', name: 'coupons', refuses: (url: URL) => isCoupons(url) && url.searchParams.has('include') },
] as const)('$rule: a $name reset with a refused sign-in waits for the new token and its records', async ({ name, refuses }) => {
  const { catalogue, seen, till } = await answeredCatalogue();
  try {
    const asked = vi.fn();
    till.answer = (url, token) => {
      if (!refuses(url) || token !== 'Bearer t1') return undefined;
      asked();
      return refused(401);
    };
    const ended = clearAndRead(catalogue, name);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await settle();
    expect(seen).toEqual([true, false]);
    expect(ended).not.toHaveBeenCalled();
    catalogue.setAccessToken('t2');
    await vi.waitFor(() => expect(ended).toHaveBeenCalled());
    expect(ended).toHaveBeenCalledWith(name === 'coupons' ? ['save10'] : expect.arrayContaining(products.map(product => product.id)));
    expect(seen).toEqual([true, false, true]);
  } finally {
    await catalogue.stop();
  }
});

test('R14: a reset that fails after its cancel rejects and syncs on a new replication, ready once that is back', async () => {
  let listed = products;
  const { catalogue, seen, till } = await answeredCatalogue({ productList: () => listed });
  try {
    await catalogue.clearAndSync('products');
    await vi.waitFor(() => expect(seen).toEqual([true, false, true]));
    const before = catalogue.replication;
    const runners = vi.mocked(startCatalogueReconcile).mock.calls.length;
    const gate = Promise.withResolvers<void>();
    till.answer = url => url.pathname.endsWith('/products') ? gate.promise : undefined;
    vi.mocked(resetCollection).mockImplementationOnce(async options => {
      await options.state.cancel();
      throw new Error('reset failed');
    });
    await expect(catalogue.clearAndSync('products')).rejects.toThrow('reset failed');
    expect(catalogue.replication).not.toBe(before);
    expect(catalogue.replication.isStopped()).toBe(false);
    // The first reset stored generation 1.
    expect(vi.mocked(startReplication).mock.lastCall?.[0]).toMatchObject({ generation: 1 });
    expect(vi.mocked(startCatalogueReconcile).mock.calls.length).toBe(runners + 1);
    await settle();
    expect(seen).toEqual([true, false, true, false]);
    listed = [...products, {
      ...products[0], id: 990001, date_modified_gmt: '2099-01-01T00:00:00',
      meta_data: [{ ...products[0].meta_data[0], value: 'p-990001' }],
    }];
    gate.resolve();
    await vi.waitFor(() => expect(seen).toEqual([true, false, true, false, true]));
    expect(await productIds(catalogue)).toContain(990001);
  } finally {
    await catalogue.stop();
  }
});

test.each(['products', 'coupons'] as const)('R15: stop() while clearAndSync(%s) swaps leaves the call pending', async name => {
  const { catalogue } = await answeredCatalogue();
  const swap = Promise.withResolvers<void>();
  const original = vi.mocked(resetCollection).getMockImplementation()!;
  vi.mocked(resetCollection).mockImplementationOnce(async options => { await swap.promise; return original(options); });
  const ended = clearAndRead(catalogue, name);
  const stopped = catalogue.stop();
  swap.resolve();
  await stopped;
  await settle();
  expect(ended).not.toHaveBeenCalled();
});

// The list leads to the records. Held back, it comes after the initial replication's first, empty pull.
test.each(['at once', 'after the initial replication'])('R16: coupon records the store refuses (403), listed %s, reject and give productsReady$ back', async listed => {
  const { catalogue, seen, till } = await answeredCatalogue();
  try {
    // The pull's own retry, after 100 ms instead of 5 minutes: resume() does not cut the wait RxDB is already in.
    const original = vi.mocked(resetCollection).getMockImplementation()!;
    vi.mocked(resetCollection).mockImplementationOnce(options => original({ ...options, maxRetryTimeMs: 100 }));
    const list = Promise.withResolvers<void>();
    if (listed === 'at once') list.resolve();
    till.answer = url => isCoupons(url) ? url.searchParams.has('include') ? refused(403) : list.promise : undefined;
    const ended = clearAndRead(catalogue, 'coupons');
    if (listed !== 'at once') {
      await settle();
      await catalogue.couponReplication.awaitInitialReplication();
      expect(ended).not.toHaveBeenCalled();
      list.resolve();
    }
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(expect.objectContaining({ code: 'forbidden' })));
    expect(ended.mock.lastCall?.[0]).toBeInstanceOf(Error);
    expect(seen).toEqual([true, false, true]);
    // The store accepts them.
    till.answer = () => {};
    await vi.waitFor(async () => expect(await couponCodes(catalogue)).toEqual(['save10']));
    expect(seen).toEqual([true, false, true]);
  } finally {
    await catalogue.stop();
  }
});

test('R17: a products reset the store refuses (403) stays pending and not ready', async () => {
  const { catalogue, seen, till } = await answeredCatalogue();
  try {
    till.answer = url => url.pathname.endsWith('/products') ? refused(403) : undefined;
    const ended = clearAndRead(catalogue, 'products');
    await vi.waitFor(async () => expect(await firstValueFrom(catalogue.notice$)).toMatchObject({ fixedBy: 'store' }));
    await settle();
    expect(ended).not.toHaveBeenCalled();
    expect(seen).toEqual([true, false]);
  } finally {
    await catalogue.stop();
  }
});

test('R15 (refused records): a 403 that comes after stop() leaves the call pending', async () => {
  const { catalogue, till } = await answeredCatalogue();
  const asked = vi.fn();
  const answer = Promise.withResolvers<Response>();
  till.answer = url => isCoupons(url) && url.searchParams.has('include') ? (asked(), answer.promise) : undefined;
  const ended = clearAndRead(catalogue, 'coupons');
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  const stopped = catalogue.stop();
  answer.resolve(refused(403));
  await stopped;
  await settle();
  expect(ended).not.toHaveBeenCalled();
});

/** Starts a till whose start checks pass while the store refuses (401) every product request with the first token. */
async function startRefused(storage = getRxStorageMemory()) {
  const store = fakeStore({});
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => new URL(String(input)).pathname.endsWith('/products')
    && new Headers(init?.headers).get('Authorization') === 'Bearer t1' ? refused(401) : store(String(input), init)));
  const catalogue = await startCatalogue(session, { storage });
  // The sign-in hold stands, and the first sync has ended on its empty page.
  await vi.waitFor(async () => expect(await firstValueFrom(catalogue.notice$)).toMatchObject({ fixedBy: 'till' }));
  await catalogue.replication.awaitInitialReplication();
  await settle();
  return catalogue;
}
const allIds = products.map(product => product.id).sort((a, b) => a - b);
const heldIds = async (catalogue: Catalogue) => (await productIds(catalogue)).sort((a, b) => a - b);

test('a first download the store refuses (401) is not ready until the products are stored', async () => {
  const catalogue = await startRefused();
  try {
    expect(await heldIds(catalogue)).toEqual([]);
    expect(await firstValueFrom(catalogue.productsReady$)).toBe(false);
    catalogue.setAccessToken('t2');
    await firstValueFrom(catalogue.productsReady$.pipe(filter(Boolean)));
    expect(await heldIds(catalogue)).toEqual(allIds);
  } finally {
    await catalogue.stop();
  }
});

test('a till that holds products is ready although the store refuses (401) their next download', async () => {
  const storage = getRxStorageMemory();
  vi.stubGlobal('fetch', fakeStore({}));
  const first = await startCatalogue(session, { storage });
  await first.replication.awaitInitialReplication().finally(() => first.stop());
  const catalogue = await startRefused(storage);
  try {
    expect(await firstValueFrom(catalogue.productsReady$)).toBe(true);
    expect(await heldIds(catalogue)).toEqual(allIds);
    // A refused download has not ended, so a product the till does not hold may still come.
    expect(await firstValueFrom(catalogue.productsDownloaded$)).toBe(false);
    catalogue.setAccessToken('t2');
    await firstValueFrom(catalogue.productsDownloaded$.pipe(filter(Boolean)));
  } finally {
    await catalogue.stop();
  }
});

test('a store without products is ready once its first download ends', async () => {
  vi.stubGlobal('fetch', fakeStore({ productList: () => [] }));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    await firstValueFrom(catalogue.productsReady$.pipe(filter(Boolean)));
    expect(await heldIds(catalogue)).toEqual([]);
  } finally {
    await catalogue.stop();
  }
});

test('a start whose look for a stored product fails closes the database, and the next start succeeds', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const broken = new Error('the products could not be read');
  const original = vi.mocked(createTallyDatabase).getMockImplementation()!;
  let opened: Awaited<ReturnType<typeof createTallyDatabase>> | undefined;
  vi.mocked(createTallyDatabase).mockImplementationOnce(async options => {
    opened = await original(options);
    vi.spyOn(opened.products, 'findOne').mockReturnValueOnce({ exec: () => Promise.reject(broken) } as never);
    return opened;
  });
  await expect(startCatalogue(session, { storage })).rejects.toBe(broken);
  // Outside production RxDB lets a second start open the same name again, so the open database is asked for itself.
  expect(opened?.closed).toBe(true);
  const catalogue = await startCatalogue(session, { storage });
  try {
    await firstValueFrom(catalogue.productsReady$.pipe(filter(Boolean)));
    expect(await heldIds(catalogue)).toEqual(allIds);
  } finally {
    await catalogue.stop();
  }
});

test('T-1 (#737): a start waits until the stopping catalogue of the same name has closed its database', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const first = await startCatalogue(session, { storage });
  let letGo!: () => void;
  const held = new Promise<void>(resolve => { letGo = resolve; });
  const order: string[] = [];
  const close = first.db.close.bind(first.db);
  vi.spyOn(first.db, 'close').mockImplementation(async () => {
    await held;
    const result = await close();
    order.push('first closed');
    return result;
  });
  const original = vi.mocked(createTallyDatabase).getMockImplementation()!;
  vi.mocked(createTallyDatabase).mockClear().mockImplementationOnce(options => {
    order.push(`second opens, first closed: ${first.db.closed}`);
    return original(options);
  });
  const onProgress = vi.fn();
  const stopping = first.stop();
  const second = startCatalogue(session, { storage, onProgress });
  try {
    await vi.waitFor(() => expect(first.db.close).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onProgress).toHaveBeenCalledWith(50));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(createTallyDatabase).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalledWith(75);
    letGo();
    await second;
    expect(order).toEqual(['first closed', 'second opens, first closed: true']);
    expect(createTallyDatabase).toHaveBeenCalledTimes(1);
  } finally {
    letGo();
    await stopping;
    await (await second).stop();
  }
});

/** In the next start every addCollections of one of these collections rejects with `broken`. */
function breakNextAddCollections(broken: Error, names: string[]) {
  const original = vi.mocked(createTallyDatabase).getMockImplementation()!;
  const held: { db?: Awaited<ReturnType<typeof createTallyDatabase>> } = {};
  vi.mocked(createTallyDatabase).mockImplementationOnce(async options => {
    held.db = await original(options);
    const add = held.db.addCollections.bind(held.db);
    vi.spyOn(held.db, 'addCollections').mockImplementation(async creators => {
      if (names.some(name => name in creators)) throw broken;
      return add(creators);
    });
    return held.db;
  });
  return held;
}

test('T-2 (#737): a start that fails after its database opened closes it, and the next start succeeds', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const broken = new Error('the collections could not be added');
  const held = breakNextAddCollections(broken, ['logs']);
  await expect(startCatalogue(session, { storage })).rejects.toBe(broken);
  expect(held.db?.closed).toBe(true);
  await (await startCatalogue(session, { storage })).stop();
});

test('T-3 (#737): a failed start keeps its own error when the close fails too', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const broken = new Error('the collections could not be added');
  const held = breakNextAddCollections(broken, ['logs']);
  const failing = startCatalogue(session, {
    storage: getRxStorageMemory(),
    // 75 comes after the open and before the log is added.
    onProgress: percent => { if (percent === 75) vi.spyOn(held.db!, 'close').mockRejectedValueOnce(new Error('the close failed')); },
  });
  await expect(failing).rejects.toBe(broken);
  vi.mocked(held.db!.close).mockRestore();
  await held.db!.close();
});

test.each([false, true])('T-4 (#737): a failed step of stop() is reported and the database closed (the close fails too: %s)', async closeFails => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const first = await startCatalogue(session, { storage });
  const broken = new Error('the replication could not be cancelled');
  vi.spyOn(first.replication, 'cancel').mockRejectedValueOnce(broken);
  const close = vi.spyOn(first.db, 'close');
  if (closeFails) close.mockRejectedValueOnce(new Error('the close failed'));
  await expect(first.stop()).rejects.toBe(broken);
  expect(close).toHaveBeenCalledTimes(1);
  if (closeFails) await first.db.close();
  expect(first.db.closed).toBe(true);
  await (await startCatalogue(session, { storage })).stop();
});

/** Waits until the products' first download has ended and records what productsDownloaded$ says from there. */
async function downloadsOf(catalogue: Catalogue) {
  await firstValueFrom(catalogue.productsDownloaded$.pipe(filter(Boolean)));
  const downloads: boolean[] = [];
  catalogue.productsDownloaded$.subscribe(downloaded => downloads.push(downloaded));
  return downloads;
}

test('R18 (T4): with no product in the store, a coupons reset leaves productsDownloaded$ true throughout', async () => {
  const { catalogue, seen } = await readyCatalogue(fakeStore({ productList: () => [], coupons: [coupon] }));
  try {
    const downloads = await downloadsOf(catalogue);
    const release = holdNextReset();
    const reset = catalogue.clearAndSync('coupons');
    await settle();
    expect(seen).toEqual([true, false]);
    expect(downloads).toEqual([true]);
    release();
    await reset;
    await vi.waitFor(() => expect(seen).toEqual([true, false, true]));
    expect(downloads).toEqual([true]);
  } finally {
    await catalogue.stop();
  }
});

test('R19 (T5): a products reset turns productsDownloaded$ false until the new download ends, also when it brings none', async () => {
  let listed = products;
  const { catalogue } = await readyCatalogue(fakeStore({ productList: () => listed }));
  try {
    const downloads = await downloadsOf(catalogue);
    listed = [];
    const release = holdNextReset();
    const reset = catalogue.clearAndSync('products');
    await vi.waitFor(async () => expect(await heldIds(catalogue)).toEqual([]));
    await settle();
    expect(downloads).toEqual([true, false]);
    release();
    await reset;
    await vi.waitFor(() => expect(downloads).toEqual([true, false, true]));
    expect(await heldIds(catalogue)).toEqual([]);
  } finally {
    await catalogue.stop();
  }
});

test.each([
  { when: 'before', cancels: false, said: [true] },
  { when: 'after', cancels: true, said: [true, false, true] },
])('R20: a products reset that fails $when its cancel leaves productsDownloaded$ at $said', async ({ cancels, said }) => {
  const { catalogue } = await readyCatalogue();
  try {
    const downloads = await downloadsOf(catalogue);
    vi.mocked(resetCollection).mockImplementationOnce(async options => {
      if (cancels) await options.state.cancel();
      throw new Error('reset failed');
    });
    await expect(catalogue.clearAndSync('products')).rejects.toThrow('reset failed');
    await vi.waitFor(() => expect(downloads).toEqual(said));
    await settle();
    expect(downloads).toEqual(said);
  } finally {
    await catalogue.stop();
  }
});

test('E5: a products sync that rejects leaves productsDownloaded$ false; a later one that ends cleanly turns it true', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const original = vi.mocked(startReplication).getMockImplementation()!;
  // The first replication started is the products'.
  vi.mocked(startReplication).mockImplementationOnce(options => {
    const state = original(options);
    state.awaitInSync = () => Promise.reject(new Error('sync failed'));
    return state;
  });
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  const downloads: boolean[] = [];
  catalogue.productsDownloaded$.subscribe(downloaded => downloads.push(downloaded));
  try {
    // The failed sync has ended the wait for readiness.
    await firstValueFrom(catalogue.productsReady$.pipe(filter(Boolean)));
    await settle();
    expect(downloads).not.toContain(true);
    await catalogue.clearAndSync('products');
    await vi.waitFor(() => expect(downloads.at(-1)).toBe(true));
  } finally {
    await catalogue.stop();
  }
});

// The order that ends awaitInSync() without a download, held by hand: 1. the initial replication ends on an empty page
// (sign-in refused); 2. the new token's pull is on its way and the call stands at awaitInSync(); 3. stop() cancels the
// replication; 4. the pull is answered, RxDB takes it as an empty page and awaitInSync() resolves.
test.each(['products', 'coupons'] as const)('R18: stop() while clearAndSync(%s) waits at awaitInSync() for a pull on its way leaves the call pending', async name => {
  const { catalogue, seen, till } = await answeredCatalogue();
  const current = () => name === 'products' ? catalogue.replication : catalogue.couponReplication;
  const before = current();
  const asked = vi.fn();
  const answer = Promise.withResolvers<Response>();
  till.answer = (url, token) => {
    if (!url.pathname.endsWith(`/${name}`)) return undefined;
    if (token === 'Bearer t1') return refused(401);
    // The coupons' list is answered: it leads to the records.
    return name === 'products' || url.searchParams.has('include') ? (asked(), answer.promise) : undefined;
  };
  const ended = vi.fn();
  void catalogue.clearAndSync(name).then(ended, ended);
  await vi.waitFor(() => expect(current()).not.toBe(before));
  await current().awaitInitialReplication();
  const inSync = vi.spyOn(current(), 'awaitInSync');
  catalogue.setAccessToken('t2');
  await vi.waitFor(() => {
    expect(asked).toHaveBeenCalled();
    // The products' second wait is the one that turns productsDownloaded$ true.
    expect(inSync).toHaveBeenCalledTimes(name === 'products' ? 2 : 1);
  });
  expect(ended).not.toHaveBeenCalled();
  const stopped = catalogue.stop();
  answer.resolve(refused(403));
  await stopped;
  // RxDB does say it is in sync, to every wait; the call must not pass that on.
  for (const { value } of inSync.mock.results) await expect(value).resolves.toBe(true);
  await settle();
  expect(ended).not.toHaveBeenCalled();
  // A stopped download never counts as finished.
  if (name === 'products') expect(await firstValueFrom(catalogue.productsDownloaded$)).toBe(false);
  expect(seen).toEqual([true, false]);
});

test.each<[string, () => Response, boolean, { registry: true; reports: true }?]>([
  ['a products answer with a new fingerprint', () => Response.json([], { headers: { 'X-WCPOS-Permissions': '0123456789abcdef' } }), false, { registry: true, reports: true }],
  ['a refused products request', () => new Response(null, { status: 403 }), false],
  ['a read still open at stop()', () => new Response(null, { status: 403 }), true],
])('cashier$ (#687 rows 1, 7, 12): %s', async (_, products, stops, proved) => {
  // An older plugin: its /site was read, so only the answer under test starts a read.
  const store = fakeStore({ site: () => new Response(null, { status: 404 }) });
  let answer: (() => Response) | undefined;
  let open: (() => void) | undefined;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (answer && pathname.endsWith('/products')) return answer();
    if (!answer || !pathname.endsWith('/cashier/2')) return store(String(input), init);
    if (stops) await new Promise<void>(resolve => { open = resolve; });
    return Response.json({ id: 2, capabilities: ['edit_users'] });
  });
  const { catalogue } = await readyCatalogue(fetchImpl);
  const reads = () => fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/cashier/2'));
  const seen: unknown[] = [];
  catalogue.cashier$.subscribe(value => seen.push(value));
  const start = { known: true, granted: ['create_customers'], registry: false };
  try {
    expect(seen).toEqual([start]);
    catalogue.setAccessToken('t2');
    answer = products;
    catalogue.replication.reSync();
    await vi.waitFor(() => expect(reads()).toHaveLength(2));
    // The read carries the token of now.
    expect(new Headers(reads()[1][1]?.headers).get('Authorization')).toBe('Bearer t2');
    if (!stops) await vi.waitFor(() => expect(seen).toHaveLength(2));
  } finally {
    await catalogue.stop();
  }
  open?.();
  await settle();
  expect(seen).toEqual(stops ? [start] : [start, { known: true, granted: ['edit_users'], registry: false, ...proved }]);
  expect(reads()).toHaveLength(2);
  expect(catalogue.cashier).toEqual(start);
});

test('R-9: a store whose clock is ten minutes ahead sets clockSkew$ and logs it once', async () => {
  const store = fakeStore({});
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const response = await store(String(input), init);
    response.headers.set('Date', new Date(Date.now() + 600_000).toUTCString());
    return response;
  }));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    const seconds = await firstValueFrom(catalogue.clockSkew$.pipe(filter(value => value !== undefined)));
    expect(seconds).toBeGreaterThanOrEqual(595);
    expect(seconds).toBeLessThanOrEqual(605);
    await catalogue.replication.awaitInitialReplication();
    await vi.waitFor(async () => {
      const rows = await catalogue.logs.find().exec();
      expect(rows.filter(row => row.code === 'CLIENT171')).toHaveLength(1);
    });
  } finally {
    await catalogue.stop();
  }
});

test('R-9: answers without a Date leave clockSkew$ undefined', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  const seen: (number | undefined)[] = [];
  const subscription = catalogue.clockSkew$.subscribe(value => seen.push(value));
  try {
    await catalogue.replication.awaitInitialReplication();
    expect(seen).toEqual([undefined]);
  } finally {
    subscription.unsubscribe();
    await catalogue.stop();
  }
});

const parked = (id: string): ParkedCart => ({ id, parkedAt: '2026-01-01T00:00:00Z', orderDiscounts: [], itemCount: 1, totalMinor: 125,
  lines: [{ productId: '1', name: 'Tea', quantity: 1, discounts: [] }] });
/** Each local list: its collection, how the cashier reads it, and what the catalogue then says. */
const LISTS = [
  ['S-1', 'parked_carts', 'parked sales', { parkedCarts: true, receiptEmails: false, settings: [] }],
  ['S-2', 'receipt_emails', 'receipt emails', { parkedCarts: false, receiptEmails: true, settings: [] }],
  ['S-3', 'sync_cadence', 'sync interval', { parkedCarts: false, receiptEmails: false, settings: ['sync interval'] }],
  ['S-4', 'request_metrics', 'request counts', { parkedCarts: false, receiptEmails: false, settings: ['request counts'] }],
  ['S-5', 'printer_profiles', 'printers', { parkedCarts: false, receiptEmails: false, settings: ['printers'] }],
  ['S-6', 'scanner_profiles', 'scanners', { parkedCarts: false, receiptEmails: false, settings: ['scanners'] }],
] as const;
const openOf = (catalogue: Catalogue) => LISTS.map(([, list]) => list).filter(list => catalogue.db.collections[list]);
const upgradeWarnings = async (catalogue: Catalogue) => (await catalogue.logs.find().exec())
  .filter(row => /list could not be upgraded/.test(row.message)).map(row => [row.level, row.message, row.detail]);
const warningOf = (list: string, name: string) =>
  ['warn', `The ${name} list could not be upgraded and was left as it is`, JSON.stringify({ list, error: 'Bad upgrade' })];

test.each(LISTS)('%s (#1076): the till opens without %s alone', async (_row, list, name, missing) => {
  vi.stubGlobal('fetch', fakeStore({}));
  breakNextAddCollections(new Error('Bad upgrade'), [list]);
  const onProgress = vi.fn();
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory(), onProgress });
  try {
    expect(onProgress.mock.calls).toEqual([[25], [50], [75], [90]]);
    expect(catalogue.missing).toEqual(missing);
    expect(openOf(catalogue)).toEqual(LISTS.map(([, other]) => other).filter(other => other !== list));
    const fields = { parked_carts: catalogue.parkedCarts, receipt_emails: catalogue.receiptEmails, sync_cadence: catalogue.syncCadence,
      printer_profiles: catalogue.printerProfiles, scanner_profiles: catalogue.scannerProfiles };
    for (const [key, field] of Object.entries(fields)) expect([key, field?.name]).toEqual([key, key === list ? undefined : key]);
    await vi.waitFor(async () => expect(await upgradeWarnings(catalogue)).toEqual([warningOf(list, name)]));
    await catalogue.replication.awaitInitialReplication();
    expect(await catalogue.db.products.count().exec()).toBe(products.length);
  } finally { await catalogue.stop(); }
});

test('S-7 (#1076): two lists that fail at once are both named, the settings in their own order', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  breakNextAddCollections(new Error('Bad upgrade'), ['scanner_profiles', 'sync_cadence']);
  const catalogue = await startCatalogue(session, { storage: getRxStorageMemory() });
  try {
    expect(catalogue.missing).toEqual({ parkedCarts: false, receiptEmails: false, settings: ['sync interval', 'scanners'] });
    expect(openOf(catalogue)).toEqual(['parked_carts', 'receipt_emails', 'request_metrics', 'printer_profiles']);
    await vi.waitFor(async () => expect(await upgradeWarnings(catalogue)).toHaveLength(2));
  } finally { await catalogue.stop(); }
});

test('S-8 (#1076): without its list the cadence is the balanced one, and the stored choice comes back', async () => {
  const fetchImpl = fakeStore({});
  vi.stubGlobal('fetch', fetchImpl);
  const storage = getRxStorageMemory();
  const first = await startCatalogue(session, { storage });
  await setSyncCadence(first.syncCadence!, 'realtime');
  await first.stop();
  breakNextAddCollections(new Error('Bad upgrade'), ['sync_cadence']);
  const without = await startCatalogue(session, { storage });
  try {
    const due = await firstValueFrom(without.cadence.nextDueAtMs$.pipe(filter(value => value !== undefined)));
    expect(due - Date.now()).toBeGreaterThanOrEqual(47_000);
    expect(due - Date.now()).toBeLessThanOrEqual(73_000);
  } finally { await without.stop(); }
  const again = await startCatalogue(session, { storage });
  try {
    expect((await readSyncCadence(again.syncCadence!)).preset).toBe('realtime');
  } finally { await again.stop(); }
});

const missedFlag = () => localStorage.getItem(`tallywoo.parked-missed.${databaseName(session)}`);
/** Starts and stops; with `broken` the parked sales cannot be opened. */
async function parkedStart(storage: unknown, { broken = false, work }: { broken?: boolean; work?: (catalogue: Catalogue) => Promise<unknown> } = {}) {
  if (broken) breakNextAddCollections(new Error('Bad upgrade'), ['parked_carts']);
  const catalogue = await startCatalogue(session, { storage });
  try { await work?.(catalogue); } finally { await catalogue.stop(); }
  return catalogue.parkedCameBack;
}
const park = (...ids: string[]) => (catalogue: Catalogue) => catalogue.parkedCarts!.bulkInsert(ids.map(parked));

test('S-9 (#1076): after a start without them, the parked sales that are back are counted until it is confirmed', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  expect([await parkedStart(storage, { work: park('a', 'b') }), missedFlag()]).toEqual([0, null]);
  expect([await parkedStart(storage), missedFlag()]).toEqual([0, null]);
  expect([await parkedStart(storage, { broken: true }), missedFlag()]).toEqual([0, '1']);
  expect([await parkedStart(storage), missedFlag()]).toEqual([2, '1']);
  expect([await parkedStart(storage), missedFlag()]).toEqual([2, '1']);
});

test('S-9 (#1076): an empty list that is back clears the flag without a count', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  await parkedStart(storage, { broken: true });
  expect([await parkedStart(storage), missedFlag()]).toEqual([0, null]);
});

test('S-9 (#1076): a parked sale whose removal is left over is not counted', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  await parkedStart(storage, { work: park('a', 'gone') });
  localStorage.setItem(leftOverKey(databaseName(session)), '["gone"]');
  await parkedStart(storage, { broken: true });
  expect(localStorage.getItem(leftOverKey(databaseName(session)))).toBe('["gone"]');
  expect(await parkedStart(storage)).toBe(1);
});

test('S-9 (#1076): a localStorage that throws does not stop the start', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const refuse = () => { throw new Error('The storage is blocked'); };
  vi.stubGlobal('localStorage', { ...memoryStorage(), getItem: refuse, setItem: refuse, removeItem: refuse });
  const storage = getRxStorageMemory();
  expect(await parkedStart(storage, { broken: true })).toBe(0);
  expect(await parkedStart(storage)).toBe(0);
});

test('S-10 (#1076): a start whose database closes while a list opens fails instead of going on without the list', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const held = breakNextAddCollections(new Error('unused'), []);
  const broken = new Error('the database is closing');
  const onProgress = vi.fn((percent: number) => {
    if (percent === 75) vi.mocked(held.db!.addCollections).mockImplementationOnce(async () => { void held.db!.close(); throw broken; });
  });
  await expect(startCatalogue(session, { storage: getRxStorageMemory(), onProgress })).rejects.toBe(broken);
  expect(onProgress).not.toHaveBeenCalledWith(90);
  expect([held.db!.closed, missedFlag()]).toEqual([true, null]);
});

test('S-11 (#1076): a parked sale that cannot be upgraded does not keep the till shut, and is there once it can', async () => {
  vi.stubGlobal('fetch', fakeStore({}));
  const storage = getRxStorageMemory();
  const db = await createTallyDatabase({ name: databaseName(session), connector: createWooCommerceConnector(), storage });
  const latest = parkedCartSchema.version;
  const { [latest]: upgrade, ...before } = parkedCartMigrationStrategies as Record<number, (doc: any) => any>;
  const { parked_carts } = await db.addCollections({ parked_carts: { schema: { ...parkedCartSchema, version: latest - 1 }, migrationStrategies: before } });
  await parked_carts.bulkInsert([parked('a'), parked('b')]);
  await db.close();
  const strategies = parkedCartMigrationStrategies as Record<number, (doc: any) => any>;
  strategies[latest] = doc => { if (doc.id === 'b') throw new Error('Bad sale'); return upgrade(doc); };
  try {
    await parkedStart(storage, { work: async ({ missing, parkedCarts }) => {
      expect([missing.parkedCarts, parkedCarts]).toEqual([true, undefined]);
    } });
  } finally { strategies[latest] = upgrade; }
  const back = await parkedStart(storage, { work: async ({ missing, parkedCarts }) => {
    expect(missing.parkedCarts).toBe(false);
    expect((await parkedCarts!.find().exec()).map(doc => doc.toJSON())).toEqual([parked('a'), parked('b')]);
  } });
  expect(back).toBe(2);
});
