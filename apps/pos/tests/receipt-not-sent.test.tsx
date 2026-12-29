import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope, ReceiptTemplate, StoreOrder } from '@tallyui/core';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrdersScreen } from '../components/orders-screen';
import { notSentLines } from '../components/receipt-not-sent';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { storeBuyer } from '../lib/orders/store-buyer';
import { CatalogueContext, NO_CATALOGUE } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { openAddMenuItem } from './cart-head-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash } from './tender-helpers';

const line = { productId: '1', quantity: 1, unitPriceMinor: 500, discountMinor: 0, netMinor: 500, taxLines: [] };
const sale: PosOrder = {
  id: 'sale', commandId: 'command', createdAt: '2026-10-15T10:00:00Z', updatedAt: '2026-10-15T10:00:00Z',
  currency: 'USD', pricesIncludeTax: false, taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
  subtotalMinor: 1500, discountMinor: 0, taxMinor: 0, totalMinor: 1500, payments: [],
  syncStatus: 'applied', sentVersion: 11,
  customer: { taxIds: [{ type: 'VAT', value: '123' }] }, meta: [{ key: 'colour', value: 'blue' }],
  lines: [
    { ...line, id: 'a', name: 'Tea', sku: 'T2', catalogueSku: 'T1' },
    { ...line, id: 'b', name: 'Coffee', sku: 'C2', catalogueSku: 'C1' },
    { ...line, id: 'c', name: 'Gift card', sku: '', custom: { name: 'Gift card', taxStatus: 'none', virtual: true, downloadable: true } },
  ],
};
const virtual = "Gift card couldn't be sent to the store as virtual.";
const extras = [
  "The customer's tax IDs couldn't be sent to the store.",
  "The order's custom fields couldn't be sent to the store.",
  "The edited SKUs of Tea, Coffee couldn't be sent to the store.",
  virtual,
  "Gift card couldn't be sent to the store as downloadable.",
];

test('version 11 lists all five missing details in receipt order', () => {
  expect(notSentLines(sale)).toEqual(extras);
});

test('one edited SKU uses the singular', () => {
  expect(notSentLines({ ...sale, customer: null, meta: [], lines: [sale.lines[0]] }))
    .toEqual(["The edited SKU of Tea couldn't be sent to the store."]);
});

test('no omissions at version 14, before sending or while awaiting the store', () => {
  expect(notSentLines({ ...sale, sentVersion: 14 })).toEqual([]);
  expect(notSentLines({ ...sale, sentVersion: undefined, syncStatus: 'pending' })).toEqual([]);
  expect(notSentLines({ ...sale, syncStatus: 'pending', localWarnings: [{ code: 'customer_omitted', field: 'id' }] })).toEqual([]);
  expect(notSentLines(undefined)).toEqual([]);
});

test('81t row 25: tax ids removed from the sale have their own line, which is not the one for ids that were not sent', () => {
  const plain: PosOrder = { ...sale, sentVersion: 7, meta: [], lines: [{ ...line, id: 'a', name: 'Tea', sku: '' }] };
  const changed = { customerId: '7', id: '7', taxIdSource: 'sale' as const };
  expect(notSentLines({ ...plain, customer: changed })).toEqual(["The tax IDs removed from this sale couldn't be removed from the store's order."]);
  expect(notSentLines({ ...plain, customer: { ...changed, taxIds: sale.customer!.taxIds } })).toEqual([extras[0]]);
  expect(notSentLines({ ...plain, sentVersion: 14, customer: changed })).toEqual([]);
});

const address = { country: 'DE', city: 'Bonn' };
const addressCouponLine = "The address on this sale couldn't be sent to the store, because the sale has a coupon.";
const codeOnly = { code: 'save', couponId: '301', discountMinor: 50, discountTaxMinor: 0 };
const addressed: PosOrder = { ...sale, sentVersion: 14, customer: { billing: address, shipping: address }, meta: [],
  lines: [{ ...line, id: 'a', name: 'Tea', sku: '' }] };
const registered = { customerId: '7', id: '7', ...addressed.customer };

test.each<[string, Partial<PosOrder>, string[]]>([
  ['a guest at version 7', { sentVersion: 7 }, []],
  ['a guest at version 14', {}, []],
  ['a guest with a coupon', { coupons: [codeOnly] }, [addressCouponLine]],
  ['a registered customer with a coupon', { coupons: [codeOnly], customer: registered }, [addressCouponLine]],
  ['a coupon and the address that taxed the sale', { coupons: [codeOnly], taxAddress: 'billing' }, []],
  ['a coupon that is carried whole', { coupons: [{ ...codeOnly, carried: true } as NonNullable<PosOrder['coupons']>[number]] }, []],
  ['a registered customer at version 7', { sentVersion: 7, customer: registered }, []],
  ['an order the store has not applied', { sentVersion: 7, syncStatus: 'pending' }, []],
  ['an address with only empty parts', { sentVersion: 7, customer: { billing: { city: '' }, shipping: {} } }, []],
])('the address of the sale: %s', (_, order, lines) => {
  expect(notSentLines({ ...addressed, ...order })).toEqual(lines);
});

test("the line about a guest's address stays after the store's order is read without one", () => {
  const held: PosOrder = { ...addressed, coupons: [codeOnly] };
  const customer = storeBuyer(held, { customer: { id: null, label: 'Guest' }, billingAddress: {}, shippingAddress: {} });
  expect(notSentLines({ ...held, customer })).toEqual([addressCouponLine]);
});

test.each([4, 10] as const)("no line for an address the store gives a guest's sale that was sent without one at version %i", sentVersion => {
  const held: PosOrder = { ...addressed, sentVersion, customer: null };
  const customer = storeBuyer(held, { customer: { id: null, label: 'Guest' }, billingAddress: address, shippingAddress: {} });
  expect(customer).toEqual({ billing: address });
  expect(notSentLines({ ...held, customer })).toEqual([]);
});

test('each omitted customer field comes before the payment reference and extras', () => {
  expect(notSentLines({ ...sale, localWarnings: [
    { code: 'payment_reference_dropped', paymentId: 'p' },
    { code: 'customer_omitted', field: 'email' }, { code: 'customer_omitted', field: 'id' },
  ] })).toEqual([
    "The customer's email couldn't be sent to the store, so the order isn't linked to them.",
    "The customer's id couldn't be sent to the store, so the order isn't linked to them.",
    "The terminal's payment reference couldn't be kept; the payment is recorded without it.",
    ...extras,
  ]);
});

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.querySelectorAll('style[data-receipt-print], style[data-receipt-page]').forEach(style => style.remove());
});

const storeOrder: StoreOrder = {
  id: '305', reference: '305', status: 'completed', placedAt: sale.createdAt,
  currency: 'USD', pricesIncludeTax: false, customer: null,
  lines: [{ id: '1', name: 'Gift card', quantity: 1, subtotalMinor: 500, subtotalTaxMinor: 0, totalMinor: 500, taxMinor: 0 }],
  fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 500 }],
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 500,
};

async function sellCard(template = false) {
  const capabilities = { orderCreate: 13, multiplePayments: false };
  const catalogue = { ...NO_CATALOGUE, catalogue: { capabilities } as Catalogue };
  const receiptTemplates = async (): Promise<ReceiptTemplate[]> => template
    ? [{ id: 'card', title: 'Card', kind: 'receipt', engine: 'html', dataModel: 'wcpos', body: '<p>{{store.name}}</p>' }] : [];
  const connector = { ...createWooCommerceConnector(), receiptTemplates };
  const send: CommandTransport<OrderCreateEnvelope>['send'] = async batch => ({ kind: 'results', results: batch.map(e => ({
    id: e.id, status: 'applied', serverRefs: { orderId: '305', displayId: '305', totalMinor: 500 },
  })) });
  const storage = getRxStorageMemory();
  let outbox!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() { const value = useOutbox(); if (value.enabled) outbox = value; return null; }
  const app = (orders?: StoreOrder[]) => (
    <SessionProvider><CatalogueContext.Provider value={catalogue}>
      <OutboxProvider transportFor={() => ({ send })} storage={storage}>
        <CatalogueContext.Provider value={NO_CATALOGUE}>
          <Probe />
          <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} capabilities={capabilities} />
          <OrdersScreen onBack={() => {}} history={orders ? { list: async () => ({ orders, hasMore: false }) } : null}
            storeName={stores[0].name} cashierName="Paul" />
          <PortalHost />
        </CatalogueContext.Provider>
      </OutboxProvider>
    </CatalogueContext.Provider></SessionProvider>
  );
  const { rerender } = render(app());
  await vi.waitFor(() => expect(outbox?.orders).toBeTruthy());
  openAddMenuItem('misc-product');
  const form = within(screen.getByTestId('charge-form'));
  fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Gift card' } });
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '5.00' } });
  fireEvent.click(form.getByRole('button', { name: 'Add to Cart' }));
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await takeCash(500);
  await vi.waitFor(() => expect(outbox.recent[0]?.syncStatus).toBe('applied'));
  // Version 13 has no Virtual switch. Mark the completed sale's custom item in the outbox.
  const doc = (await outbox.orders!.findOne(outbox.recent[0].id).exec())!;
  const [item] = doc.toMutableJSON().lines;
  await act(async () => { await doc.incrementalPatch({ lines: [{ ...item, custom: { ...item.custom!, virtual: true } }] }); });
  return () => rerender(app([{ ...storeOrder, clientOrderId: doc.id },
    { ...storeOrder, id: '306', reference: '306', clientOrderId: 'another-till' }]));
}

test.each([false, true])('the till shows the omitted virtual mark off paper (store template: %s)', async template => {
  await sellCard(template);
  await screen.findByTestId(template ? 'store-receipt-frame' : 'receipt-order');
  const text = await screen.findByTestId('receipt-not-sent-0');
  expect(text.textContent).toBe(virtual);
  expect(text.closest('[data-print="hide"]')).not.toBeNull();
}, 20_000);

async function openStoreReceipt(id: string) {
  fireEvent.click(await screen.findByTestId(`history-open-${id}`));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.getByTestId('receipt-order').textContent).toBe(`Order ${id}`);
}

const back = () => fireEvent.click(screen.getAllByRole('button', { name: 'Back' }).find(b => b.dataset.testid !== 'orders-back')!);

test('Orders shows the same omission from the local list and the matching store order', async () => {
  const listStoreOrders = await sellCard();
  fireEvent.click(await screen.findByRole('button', { name: 'New sale' }));
  fireEvent.click(await screen.findByTestId(/^order-open-/));
  expect((await screen.findByTestId('receipt-not-sent')).textContent).toBe(virtual);
  back();
  listStoreOrders();
  await openStoreReceipt('305');
  expect((await screen.findByTestId('receipt-not-sent')).textContent).toBe(virtual);
}, 20_000);

test('a different till’s store order never shows the previous sale’s omission', async () => {
  const listStoreOrders = await sellCard();
  fireEvent.click(await screen.findByRole('button', { name: 'New sale' }));
  listStoreOrders();
  await openStoreReceipt('305');
  expect((await screen.findByTestId('receipt-not-sent')).textContent).toBe(virtual);
  back();
  fireEvent.click(screen.getByTestId('order-modal-close'));
  await openStoreReceipt('306');
  expect(screen.queryByTestId('receipt-not-sent')).toBeNull();
  await act(async () => {});
  expect(screen.queryByTestId('receipt-not-sent')).toBeNull();
}, 20_000);
