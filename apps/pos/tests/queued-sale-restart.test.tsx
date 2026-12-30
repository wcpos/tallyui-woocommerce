import { act, cleanup, render, waitFor } from '@testing-library/react';
import { woocommerceCoupons, type OrderCreateEnvelope, type ServerCapabilities } from '@tallyui/core';
import { createOrderBuilder, finalizeOrder, outboxLogger, type CommandTransport } from '@tallyui/pos';
import { StrictMode, type ContextType } from 'react';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, expect, test, vi } from 'vitest';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext, NO_CATALOGUE } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OnlineStatusProvider } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { openOrderStore } from '../lib/sale/order-store';
import stores from './fixtures/stores.json';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function signIn() {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  const wcposApiUrl = `${home}/wp-json/wcpos/v2`;
  saveSession({
    site: { name: 'Shop', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });

  return wcposApiUrl;
}

test.each([
  { sale: 'split', site: '1.10.20', status: 200, expected: 'applied' },
  { sale: 'coupon', site: '1.10.20', status: 200, expected: 'applied' },
  { sale: 'split', site: '1.10.20', status: 500, expected: 'pending' },
  { sale: 'coupon', site: 500, status: 200, expected: 'pending' },
  { sale: 'coupon', site: '1.8.9', status: 200, expected: 'rejected' },
  { sale: 'coupon and split', site: '1.10.20', status: 200, expected: 'applied' },
  { sale: 'coupon and split', site: '1.10.20', status: 500, expected: 'pending' },
  { sale: 'coupon and split', site: 500, status: 200, expected: 'pending' },
  { sale: 'coupon and split', site: '1.8.9', status: 200, expected: 'rejected' },
])('queued $sale sale is $expected before the catalogue loads (/site $site, /status $status)', async ({
  sale, site, status, expected,
}) => {
  const wcposApiUrl = signIn();
  const capabilities = { orderCreate: 7, multiplePayments: true, coupons: true };
  const builder = createOrderBuilder({
    currency: 'USD', taxContext: { getTaxRatePpm: () => 0, getTaxRates: () => [], pricesIncludeTax: false,
      rounding: { granularity: 'woocommerce', roundAtSubtotal: false } },
  });
  builder.addLine({
    productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 600, currency: 'USD' },
  });
  if (sale !== 'split') {
    const coupon = { id: 7, code: 'save10', discount_type: 'percent' as const, amount: '10' };
    builder.setCoupons(['save10'], {
      configs: woocommerceCoupons.toCouponConfigs(['save10'], new Map([['save10', coupon]])),
      couponIds: new Map([['save10', '7']]), productCategories: new Map(), calcDiscountsSequentially: false,
    });
  }
  const total = builder.getSnapshot().totalMinor;
  if (sale === 'coupon') {
    builder.addPayment({ method: 'cash', amountMinor: total });
  } else {
    builder.addPayment({ method: 'cash', amountMinor: 400 });
    builder.addPayment({ method: 'external', amountMinor: total - 400 });
  }
  const order = finalizeOrder(builder.getSnapshot(), { capabilities });

  let restarted = false;
  const fetchStub = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.endsWith('/site')) {
      if (restarted && site === 500) return new Response('{}', { status: 500 });
      return Response.json({ wcpos_version: restarted ? site : '1.10.20' });
    }
    if (url.endsWith('/status')) {
      if (restarted && status === 500) return new Response('{}', { status: 500 });
      return Response.json({ capabilities: ['order_payments_list'] });
    }
    if (!url.endsWith('/push/orders')) throw new Error(`Unexpected request: ${url}`);
    if (!restarted) throw new TypeError('Offline');
    return Response.json({
      document: { id: 115, status: 'completed', total: (order.totalMinor / 100).toFixed(6) }, currentRevision: 'r1',
    }, { status: 201 });
  });
  vi.stubGlobal('fetch', fetchStub);
  const pushes = () => fetchStub.mock.calls.filter(([input]) => String(input).endsWith('/push/orders'));

  const storage = getRxStorageMemory();
  let box!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() {
    const outbox = useOutbox();
    if (outbox.enabled) box = outbox;
    return null;
  }
  const mount = (value: ContextType<typeof CatalogueContext>) => render(
    <SessionProvider>
      <CatalogueContext.Provider value={value}>
        <OutboxProvider storage={storage}><Probe /></OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>,
  );
  const first = mount({
    catalogue: { capabilities } as Catalogue, products: [], productsLoaded: true, status: 'ready',
  });
  await waitFor(() => expect(box.orders).not.toBeNull());
  await act(async () => { await box.record(order); });
  await waitFor(() => expect(box.state.nextAttemptAt).toBeDefined());
  expect(pushes()).toHaveLength(1);
  const firstCommand = JSON.parse(pushes()[0][1]!.body as string).mutationId;
  expect((await box.orders!.findOne(order.id).exec())?.syncStatus).toBe('pending');
  first.unmount();

  fetchStub.mockClear();
  restarted = true;
  mount(NO_CATALOGUE);
  if (expected === 'pending') {
    const endpoint = status === 500 ? 'status' : 'site';
    await waitFor(() => expect(fetchStub).toHaveBeenCalledWith(
      `${wcposApiUrl}/${endpoint}`, expect.objectContaining({ method: 'GET' }),
    ));
    await waitFor(() => expect(box.state.nextAttemptAt).toBeDefined());
  }
  await waitFor(async () => {
    const stored = await box.orders?.findOne(order.id).exec();
    expect(stored?.syncStatus).toBe(expected);
    if (expected === 'rejected') expect(stored?.error?.code).toBe('coupon_invalid');
  });
  if (expected !== 'applied') {
    expect(pushes()).toHaveLength(0);
    return;
  }
  expect(pushes()).toHaveLength(1);
  const { payload, mutationId } = JSON.parse(pushes()[0][1]!.body as string);
  expect(mutationId).toBe(firstCommand);
  expect(mutationId).toBe(order.commandId);
  if (sale !== 'coupon') {
    const payments = payload.meta_data.find((entry: { key: string }) => entry.key === '_woocommerce_pos_payments');
    if (sale === 'split') {
      expect(JSON.parse(payments.value)).toMatchObject([{ amount: '4.00' }, { amount: '8.00' }]);
    } else {
      expect(JSON.parse(payments.value)).toMatchObject([{ amount: '4.00' }, { amount: '6.80' }]);
    }
  }
  if (sale !== 'split') {
    expect(payload.coupon_lines).toEqual([{ code: 'save10' }]);
  }
});

test.each([
  { name: 'no catalogue' },
  { name: '/status 500 once', failure: 'status' },
  { name: 'flush during the pause', failure: 'status', retry: 'flush' },
  { name: 'offline then online during the pause', failure: 'status', retry: 'online' },
  { name: '/status 500 once in StrictMode', failure: 'status', strict: true },
  { name: '/site 500 once', failure: 'site' },
  { name: '/stores offline once', failure: 'offline' },
  { name: '/status HTML once', failure: 'html' },
  { name: '/stores 401 once', failure: 'unauthorized' },
  { name: 'catalogue says 3 without coupons', catalogue: 'poor' },
  { name: '1.10.19 answers at once', old: true },
  { name: '1.10.19 answers for two sales', old: true, second: true },
  { name: 'trusted catalogue', catalogue: 'trusted' },
  { name: 'trusted catalogue arrives during the wait', failure: 'status', wake: true },
  { name: 'unmount during the wait and reopen the same storage', failure: 'status', restart: true },
])('first send with $name', async ({ old, second, catalogue, failure, wake, restart, retry, strict }) => {
  signIn();
  const capabilities = { orderCreate: 14 } as const;
  const billing = { country: 'DE', city: 'Berlin', postcode: '10115' };
  const taxIds = [{ type: 'eu_vat', value: 'DE123456789' }];
  const builder = createOrderBuilder({
    currency: 'USD', taxContext: { getTaxRatePpm: () => 0, getTaxRates: () => [], pricesIncludeTax: false,
      rounding: { granularity: 'woocommerce', roundAtSubtotal: false } },
  });
  builder.addLine({
    productId: '80', variantId: '80', name: 'Espresso', quantity: 1, unitPrice: { amount: 1200, currency: 'USD' },
  });
  builder.setCustomer({ id: '7', name: 'Alex', billing, taxIds });
  builder.setNote('Leave at the door');
  builder.addPayment({ method: 'cash', methodId: 'pos_cash', amountMinor: 1200 });
  const order = finalizeOrder(builder.getSnapshot(), { capabilities });

  let reads = 0, restarted = false;
  const fetchStub = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.endsWith('/stores')) {
      reads++;
      if (reads === 1 && failure === 'offline') throw new TypeError('Offline');
      if (reads === 1 && failure === 'unauthorized') return Response.json({}, { status: 401 });
      return Response.json(stores);
    }
    if (url.endsWith('/status')) {
      if (failure === 'status' && (reads === 1 || wake || (restart && !restarted))) return Response.json({}, { status: 500 });
      if (reads === 1 && failure === 'html') return new Response('<html>Offline</html>');
      return Response.json({ capabilities: [] });
    }
    if (url.endsWith('/site')) {
      if (reads === 1 && failure === 'site') return Response.json({}, { status: 500 });
      return Response.json({ wcpos_version: old ? '1.10.19' : '2.0.11' });
    }
    if (url.endsWith('/push/orders')) return Response.json({
      document: { id: 115, status: old ? 'completed' : 'pending', total: (order.totalMinor / 100).toFixed(6) }, currentRevision: 'r1',
    }, { status: 201 });
    if (failure && url.endsWith('/payments')) return Response.json({ revision: 'r2' });
    if (url.endsWith('/payments') || url.endsWith('/close')) return Response.json({}, { status: 500 });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStub);
  const calls = (suffix: string) => fetchStub.mock.calls.filter(([url]) => String(url).endsWith(suffix));
  let failedAt = 0;
  const warn = vi.spyOn(outboxLogger, 'warn').mockImplementation(message => {
    if (message === 'The store could not be read, so new sales wait') failedAt = Date.now();
  });
  const storage = getRxStorageMemory();
  let box!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() {
    const outbox = useOutbox();
    if (outbox.enabled) box = outbox;
    return null;
  }
  const view = (source?: string) => (
    <SessionProvider>
      <CatalogueContext.Provider value={source ? {
        catalogue: { capabilities: source === 'trusted' ? capabilities : { orderCreate: 3, coupons: false } } as Catalogue,
        status: 'ready', products: [], productsLoaded: true,
      } : NO_CATALOGUE}>
        <OutboxProvider storage={storage}><Probe /></OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>
  );
  const tree = view(catalogue);
  const first = render(strict ? <StrictMode>{tree}</StrictMode> : retry === 'online'
    ? <OnlineStatusProvider wpApiUrl={null}>{tree}</OnlineStatusProvider> : tree);
  await waitFor(() => expect(box.orders).not.toBeNull());
  const name = box.orders!.database.name;
  if (failure) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  await act(async () => {
    const recorded = box.record(order);
    if (failure) await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('The store could not be read, so new sales wait'));
    await recorded;
  });
  if (failure) {
    expect(box.state.pending).toBe(1);
    expect(box.state.sending).toBe(false);
    expect(box.state.nextAttemptAt).toBe(failedAt + 5_000);
    expect(box.state.lastRetryReason).toBe('store_unread');
    expect(box.storeUnread).toBe(true);
    expect(calls('/push/orders')).toHaveLength(0);
    const waiting = await box.orders!.findOne(order.id).exec();
    expect(waiting?.syncStatus).toBe('pending');
    expect(waiting?.sentVersion).toBeUndefined();
    if (restart) {
      first.unmount();
      await vi.advanceTimersByTimeAsync(5_001);
      await new Promise<void>(resolve => setImmediate(resolve));
      await new Promise<void>(resolve => setImmediate(resolve));
      vi.useRealTimers();
      expect(reads).toBe(1);
      expect(calls('/push/orders')).toHaveLength(0);
      const reopened = await openOrderStore(name, storage);
      try {
        const saved = await reopened.orders.findOne(order.id).exec();
        expect(saved?.syncStatus).toBe('pending');
        expect(saved?.sentVersion).toBeUndefined();
      } finally {
        await reopened.close();
      }
      restarted = true;
      render(view());
    } else if (wake) {
      first.rerender(view('trusted'));
    } else if (retry === 'flush') {
      await act(async () => { void box.flush(); });
    } else if (retry === 'online') {
      act(() => { window.dispatchEvent(new Event('offline')); });
      act(() => { window.dispatchEvent(new Event('online')); });
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    }
  }

  if (old) {
    await waitFor(async () => expect((await box.orders!.findOne(order.id).exec())?.syncStatus).toBe('applied'));
    expect(calls('/push/orders')).toHaveLength(1);
    expect((await box.orders!.findOne(order.id).exec())?.sentVersion).toBe(3);
    if (second) {
      const another = finalizeOrder(builder.getSnapshot(), { capabilities });
      await act(async () => { await box.record(another); });
      await waitFor(async () => expect((await box.orders!.findOne(another.id).exec())?.syncStatus).toBe('applied'));
      expect((await box.orders!.findOne(another.id).exec())?.sentVersion).toBe(3);
      expect(calls('/push/orders')).toHaveLength(2);
    }
    expect(calls('/status')).toHaveLength(1);
    return;
  }
  await act(async () => {
    await vi.waitFor(() => expect(calls('/payments')).toHaveLength(1));
  });
  if (failure) {
    await act(async () => {
      await vi.waitFor(async () => expect((await box.orders!.findOne(order.id).exec())?.syncStatus).toBe('applied'));
    });
    if (retry) expect(Date.now()).toBeLessThan(failedAt + 5_000);
    expect(box.storeUnread).not.toBe(true);
    expect(box.state.lastRetryReason).toBeUndefined();
    expect(box.state.nextAttemptAt).toBeUndefined();
  }
  expect(reads).toBe(catalogue === 'trusted' ? 0 : failure && !wake ? 2 : 1);
  expect(calls('/push/orders')).toHaveLength(1);
  const { payload } = JSON.parse(calls('/push/orders')[0][1]!.body as string);
  expect(payload).toMatchObject({ customer_note: order.note, tax_ids: taxIds, billing });
  const stored = await box.orders!.findOne(order.id).exec();
  expect(stored?.sentVersion).toBe(12);
  expect(stored?.totalMinor).toBe(1200);
  expect(stored?.payments.map(payment => payment.amountMinor)).toEqual([1200]);
  expect(JSON.parse(calls('/payments')[0][1]!.body as string).payment).toMatchObject({ method_id: 'pos_cash', amount: '12.00' });
});

// The till with no catalogue, in front of a store whose `/status` is dead unless `status` is given. Records the order.
async function sellAt({ order, site, status = () => new Response('{}', { status: 500 }), offline }: {
  order: ReturnType<typeof finalizeOrder>; site: () => string | undefined; status?: () => Response; offline?: boolean;
}) {
  signIn();
  const fetchStub = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.endsWith('/stores')) return Response.json(stores);
    if (url.endsWith('/status')) return status();
    if (url.endsWith('/site')) return site() ? Response.json({ wcpos_version: site() }) : new Response('{}', { status: 500 });
    if (url.endsWith('/push/orders')) return Response.json({
      document: { id: 115, status: site() === '2.0.11' ? 'pending' : 'completed', total: '12.000000' }, currentRevision: 'r1',
    }, { status: 201 });
    if (url.endsWith('/payments')) return Response.json({ revision: 'r2' });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStub);
  const calls = (suffix: string) => fetchStub.mock.calls.filter(([url]) => String(url).endsWith(suffix));
  let box!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() {
    const outbox = useOutbox();
    if (outbox.enabled) box = outbox;
    return null;
  }
  // The outbox keeps the `Date.now` it is made with, and it is made before the fake clock is on. This one reads the clock
  // that is on at each call; `new Date()` never calls `Date.now`, so it cannot call itself.
  vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime());
  render(
    <SessionProvider>
      <CatalogueContext.Provider value={NO_CATALOGUE}>
        <OnlineStatusProvider wpApiUrl={null}>
          <OutboxProvider storage={getRxStorageMemory()}><Probe /></OutboxProvider>
        </OnlineStatusProvider>
      </CatalogueContext.Provider>
    </SessionProvider>,
  );
  await waitFor(() => expect(box.orders).not.toBeNull());
  if (offline) act(() => { window.dispatchEvent(new Event('offline')); });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  // Each step ends its own act(), so `box` is what the till shows. A step is far shorter than the shortest pause.
  const until = async (met: () => boolean) => {
    for (let step = 0; step < 1000 && !met(); step++) await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(met()).toBe(true);
  };
  const endPause = () => act(async () => { await vi.advanceTimersByTimeAsync(box.state.nextAttemptAt! - Date.now()); });
  let recorded!: Promise<void>;
  await act(async () => { recorded = box.record(order); });
  return {
    box: () => box, endPause,
    // Ends the pause and runs the clock into the next one.
    async nextPause() {
      const ended = box.state.nextAttemptAt;
      await endPause();
      await until(() => box.state.nextAttemptAt !== undefined && box.state.nextAttemptAt !== ended);
    },
    pushes: () => calls('/push/orders').map(([, init]) => JSON.parse(init!.body as string)),
    // Runs the clock into the pause after the nth failed read.
    async fail(read: number) {
      if (read > 1) await endPause();
      await until(() => calls('/stores').length === read && box.state.nextAttemptAt !== undefined);
      await recorded;
    },
    applied: () => until(() => calls('/push/orders').length > 0 && box.state.pending === 0),
  };
}

const billing = { country: 'DE', city: 'Berlin', postcode: '10115' };
const shipping = { country: 'AT', city: 'Wien', postcode: '1010' };
const taxIds = [{ type: 'eu_vat', value: 'DE123456789' }];

function sale(customer: { shipping?: typeof shipping; taxIds?: typeof taxIds }, options: Parameters<typeof finalizeOrder>[1], cardMinor = 0) {
  const builder = createOrderBuilder({
    currency: 'USD', taxContext: { getTaxRatePpm: () => 0, getTaxRates: () => [], pricesIncludeTax: false,
      rounding: { granularity: 'woocommerce', roundAtSubtotal: false } },
  });
  builder.addLine({
    productId: '80', variantId: '80', name: 'Espresso', quantity: 1, unitPrice: { amount: 1200, currency: 'USD' },
  });
  builder.setCustomer({ id: '7', name: 'Alex', billing, ...customer });
  builder.setNote('Leave at the door');
  builder.addPayment({ method: 'cash', methodId: 'pos_cash', amountMinor: 1200 - cardMinor });
  if (cardMinor) builder.addPayment({ method: 'external', amountMinor: cardMinor });
  return finalizeOrder(builder.getSnapshot(), options);
}

test('a dead /status: the sale goes out whole after the fourth failure', async () => {
  const order = sale({ shipping, taxIds }, { capabilities: { orderCreate: 14 } });
  const till = await sellAt({ order, site: () => '2.0.11' });
  for (const read of [1, 2, 3]) {
    await till.fail(read);
    expect(till.pushes()).toHaveLength(0);
  }
  await till.endPause();
  await till.applied();
  expect(till.pushes()).toHaveLength(1);
  expect(till.pushes()[0].payload).toMatchObject({ customer_note: 'Leave at the door', billing, shipping, tax_ids: taxIds });
  expect((await till.box().orders!.findOne(order.id).exec())?.sentVersion).toBe(12);
  expect(till.box().storeUnread).not.toBe(true);
});

test('a fork with a dead /status gets the same body as when /status answers', async () => {
  const order = sale({}, { capabilities: { orderCreate: 8 }, taxLocation: {
    taxBasedOn: 'billing', location: { ...billing, state: '' }, addressUsed: 'billing',
  } });
  const dead = await sellAt({ order, site: () => '1.10.20' });
  for (const read of [1, 2, 3]) await dead.fail(read);
  expect(dead.pushes()).toHaveLength(0);
  await dead.endPause();
  await dead.applied();
  const [body, ...more] = dead.pushes();
  expect(more).toEqual([]);
  expect(body.payload).toMatchObject({ customer_note: 'Leave at the door', billing });
  expect(body.payload.meta_data).toContainEqual({ key: '_woocommerce_pos_tax_based_on', value: 'billing' });

  cleanup();
  vi.useRealTimers();
  const healthy = await sellAt({ order, site: () => '1.10.20', status: () => Response.json({ capabilities: ['order_create_v5'] }) });
  await healthy.applied();
  expect(healthy.pushes()).toEqual([body]);
});

test('a dead /site as well: the till says it is stuck after the fourth failure and sends once /site answers', async () => {
  let version: string | undefined;
  const till = await sellAt({ order: sale({}, { capabilities: { orderCreate: 14 } }), site: () => version });
  for (const read of [1, 2, 3]) {
    await till.fail(read);
    expect(till.box().storeStuck).not.toBe(true);
  }
  await till.fail(4);
  expect(till.box().storeStuck).toBe(true);
  expect(till.pushes()).toHaveLength(0);
  version = '2.0.11';
  await act(async () => { void till.box().flush(); });
  await till.applied();
  expect(till.pushes()).toHaveLength(1);
  expect(till.box().storeStuck).not.toBe(true);
});

test('an offline till is not stuck on the store until it is online again', async () => {
  const till = await sellAt({ order: sale({}, { capabilities: { orderCreate: 14 } }), site: () => undefined, offline: true });
  for (const read of [1, 2, 3, 4]) await till.fail(read);
  expect(till.box().storeUnread).toBe(true);
  expect(till.box().storeStuck).not.toBe(true);
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(till.box().storeStuck).toBe(true);
  expect(till.pushes()).toHaveLength(0);
});

test('the outbox says offline only while the till is', async () => {
  const till = await sellAt({ order: sale({}, { capabilities: { orderCreate: 14 } }), site: () => undefined, offline: true });
  expect(till.box().offline).toBe(true);
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(till.box()).not.toHaveProperty('offline');
});

test('an older refusal and missing plugin stay out of a wait for the store, and show again after it', async () => {
  signIn();
  const capabilities: ServerCapabilities = { orderCreate: 14 };
  let answer: ServerCapabilities | undefined;
  // The store refuses the first batch, then no longer has the route.
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async () => ({ kind: 'retry', reason: 'status_404' }))
    .mockResolvedValueOnce({ kind: 'refused', status: 403, reason: 'Forbidden' });
  const transport = { send, readCapabilities: async () => answer };
  const storage = getRxStorageMemory();
  let box!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() {
    const outbox = useOutbox();
    if (outbox.enabled) box = outbox;
    return null;
  }
  const view = (value: ContextType<typeof CatalogueContext>) => (
    <SessionProvider>
      <CatalogueContext.Provider value={value}>
        <OutboxProvider transportFor={() => transport} storage={storage}><Probe /></OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>
  );
  const { rerender } = render(view({ catalogue: { capabilities } as Catalogue, products: [], productsLoaded: true, status: 'ready' }));
  await waitFor(() => expect(box.orders).not.toBeNull());
  await act(async () => { await box.record(sale({}, { capabilities })); });
  await waitFor(() => expect(box.state.refused).toEqual({ status: 403, reason: 'Forbidden' }));
  for (let answered = 0; answered < 3; answered++) await act(async () => { await box.flush(); });
  await waitFor(() => expect(box.state.backendMissing).toBeDefined());
  expect(box.state.refused).toBeDefined();

  // Without the catalogue the next new sale waits until the store is read.
  rerender(view(NO_CATALOGUE));
  await act(async () => { await box.record(sale({}, { capabilities })); });
  await waitFor(() => expect(box.storeUnread).toBe(true));
  expect(box.state).toMatchObject({ pending: 2, lastRetryReason: 'store_unread' });
  expect(box.state.refused).toBeUndefined();
  expect(box.state.backendMissing).toBeUndefined();

  answer = capabilities;
  await act(async () => { void box.flush(); });
  await waitFor(() => expect(box.storeUnread).not.toBe(true));
  expect(box.state.refused).toEqual({ status: 403, reason: 'Forbidden' });
  expect(box.state.backendMissing).toBeDefined();
});

test('a split sale waits on a /status that rejects, and the cash sale behind it goes out', async () => {
  const options = { capabilities: { orderCreate: 7, multiplePayments: true } };
  const split = sale({}, options, 800);
  const till = await sellAt({ order: split, site: () => '1.10.20', status: () => { throw new TypeError('Failed to fetch'); } });
  for (const read of [1, 2, 3]) await till.fail(read);
  const cash = sale({}, options);
  await act(async () => { await till.box().record(cash); });
  // The fourth read lets sales go. After five failed sends the outbox sends one sale at a time: the split one, then the cash one.
  for (let pause = 0; pause < 10 && !till.pushes().length; pause++) await till.nextPause();
  expect(till.pushes().map(push => push.mutationId)).toEqual([cash.commandId]);
  expect((await till.box().orders!.findOne(cash.id).exec())?.syncStatus).toBe('applied');
  expect((await till.box().orders!.findOne(split.id).exec())?.syncStatus).toBe('pending');
});

test.each([
  { answer: 'never comes', late: false },
  { answer: 'comes after the second one', late: true },
])('a sale on its way when the till moves goes out again as the same order; the first answer $answer', async ({ late }) => {
  signIn();
  const capabilities = { orderCreate: 7 };
  const order = sale({}, { capabilities });
  // The store files one order per mutationId, and answers a repeated one with the order it has.
  const filed = new Map<string, object>();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const fetchStub = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/site')) return Response.json({ wcpos_version: '1.10.20' });
    if (url.endsWith('/status')) return Response.json({ capabilities: [] });
    if (!url.endsWith('/push/orders')) throw new Error(`Unexpected request: ${url}`);
    const { mutationId } = JSON.parse(init!.body as string);
    const known = filed.get(mutationId);
    const document = known ?? { id: 115 + filed.size, status: 'completed', total: '12.000000' };
    filed.set(mutationId, document);
    const answer = Response.json({ document, currentRevision: 'r1' }, { status: known ? 200 : 201 });
    if (pushes().length > 1) return answer;
    await held;
    return answer;
  });
  vi.stubGlobal('fetch', fetchStub);
  const pushes = () => fetchStub.mock.calls.filter(([input]) => String(input).endsWith('/push/orders'))
    .map(([, init]) => JSON.parse(init!.body as string));
  const storage = getRxStorageMemory();
  let box!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() {
    const outbox = useOutbox();
    if (outbox.enabled) box = outbox;
    return null;
  }
  const mount = () => render(
    <SessionProvider>
      <CatalogueContext.Provider value={{ catalogue: { capabilities } as Catalogue, products: [], productsLoaded: true, status: 'ready' }}>
        <OutboxProvider storage={storage}><Probe /></OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>,
  );
  const expectOneOrder = async () => {
    expect(pushes()).toHaveLength(2);
    expect(filed.size).toBe(1);
    expect((await box.orders!.find().exec()).map(({ id, syncStatus, serverRefs }) => [id, syncStatus, serverRefs?.orderId]))
      .toEqual([[order.id, 'applied', '115']]);
  };
  try {
    const first = mount();
    await waitFor(() => expect(box.orders).not.toBeNull());
    await act(async () => { await box.record(order); });
    await waitFor(() => expect(filed.size).toBe(1));
    const { database } = box.orders!;
    // Joins the run that waits for the held answer. It never rejects: a run catches its own errors, a closed database's too.
    const firstRun = box.flush();
    expect((await box.orders!.findOne(order.id).exec())?.syncStatus).toBe('pending');
    expect(pushes()).toHaveLength(1);
    first.unmount();

    mount();
    await waitFor(() => expect(box.orders && box.orders.database !== database).toBe(true));
    await waitFor(async () => expect((await box.orders!.findOne(order.id).exec())?.syncStatus).toBe('applied'));
    const [sent, again] = pushes();
    expect(sent.mutationId).toBe(order.commandId);
    expect(again.mutationId).toBe(sent.mutationId);
    expect(again.payload).toEqual(sent.payload);
    await expectOneOrder();
    if (!late) return;
    release();
    // The first till has read the late answer, and done all it does with it, by the end of this.
    await firstRun;
    await expectOneOrder();
  } finally {
    release();
  }
});
