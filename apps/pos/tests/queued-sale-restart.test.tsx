import { act, cleanup, render, waitFor } from '@testing-library/react';
import { woocommerceCoupons } from '@tallyui/core';
import { createOrderBuilder, finalizeOrder } from '@tallyui/pos';
import type { ContextType } from 'react';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, expect, test, vi } from 'vitest';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext, NO_CATALOGUE } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  { sale: 'split', site: '1.10.20', status: 200, expected: 'applied' },
  { sale: 'coupon', site: '1.10.20', status: 200, expected: 'applied' },
  { sale: 'split', site: '1.10.20', status: 500, expected: 'pending' },
  { sale: 'coupon', site: 500, status: 200, expected: 'pending' },
  { sale: 'coupon', site: '1.8.9', status: 200, expected: 'rejected' },
])('queued $sale sale is $expected before the catalogue loads (/site $site, /status $status)', async ({
  sale, site, status, expected,
}) => {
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

  const capabilities = { orderCreate: 7, multiplePayments: true, coupons: true };
  const builder = createOrderBuilder({
    currency: 'USD', taxContext: { getTaxRatePpm: () => 0, getTaxRates: () => [], pricesIncludeTax: false,
      rounding: { granularity: 'woocommerce', roundAtSubtotal: false } },
  });
  builder.addLine({
    productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 600, currency: 'USD' },
  });
  if (sale === 'split') {
    builder.addPayment({ method: 'cash', amountMinor: 400 });
    builder.addPayment({ method: 'external', amountMinor: 800 });
  } else {
    const coupon = { id: 7, code: 'save10', discount_type: 'percent' as const, amount: '10' };
    builder.setCoupons(['save10'], {
      configs: woocommerceCoupons.toCouponConfigs(['save10'], new Map([['save10', coupon]])),
      couponIds: new Map([['save10', '7']]), productCategories: new Map(), calcDiscountsSequentially: false,
    });
    builder.addPayment({ method: 'cash', amountMinor: builder.getSnapshot().totalMinor });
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
  expect((await box.orders!.findOne(order.id).exec())?.syncStatus).toBe('pending');
  first.unmount();

  fetchStub.mockClear();
  restarted = true;
  mount(NO_CATALOGUE);
  if (expected === 'pending') {
    const endpoint = sale === 'split' ? 'status' : 'site';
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
  const { payload } = JSON.parse(pushes()[0][1]!.body as string);
  if (sale === 'split') {
    const payments = payload.meta_data.find((entry: { key: string }) => entry.key === '_woocommerce_pos_payments');
    expect(JSON.parse(payments.value)).toMatchObject([{ amount: '4.00' }, { amount: '8.00' }]);
  } else {
    expect(payload.coupon_lines).toEqual([{ code: 'save10' }]);
  }
});
