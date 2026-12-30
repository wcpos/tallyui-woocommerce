import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMemo } from 'react';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ORDER_META_MAX, type OrderCreateEnvelope, type StoreSettings } from '@tallyui/core';
import { catalogueEntries, saleTaxContexts, TaxProvider, taxProviderProps, useSale, type CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { OrderCustomFields } from '../components/order-custom-fields';
import { OrderDetailsSheet } from '../components/order-details-sheet';
import { SaleScreen } from '../components/sale-screen';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { removeLine } from './cart-line-helpers';
import { memoryStorage } from './memory-storage';
import { takeCash } from './tender-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';

const connector = createWooCommerceConnector();
const [espresso] = catalogueEntries(products.filter(({ id }) => id === 80), connector.traits.product, { currency: 'USD' });
const rate = { state: '', postcode: '', city: '', postcodes: [], cities: [], class: 'standard', priority: 1, compound: false, shipping: true, order: 0 };
// The shop is in the US (10 %); a German customer pays 20 %.
const taxed: StoreSettings = { ...noTaxSettings, taxBasedOn: 'billing', baseTaxAddress: { country: 'US', state: '', city: '', postcode: '' },
  taxRateTable: [{ ...rate, id: 1, country: 'US', rate: '10.0000', name: 'Tax' }, { ...rate, id: 2, country: 'DE', rate: '20.0000', name: 'MwSt' }] };

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The open Order details sheet over a real sale with one Espresso. */
function mount(orderCreate = 12, settings: StoreSettings = noTaxSettings) {
  const till = { sale: undefined as unknown as ReturnType<typeof useSale> };
  function Till() {
    const taxContextFor = useMemo(() => saleTaxContexts(settings, { orderCreateVersion: orderCreate }), []);
    const sale = till.sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate }, taxContextFor });
    return <OrderDetailsSheet open onOpenChange={() => {}} side="left" note={sale.order.note} onNoteChange={sale.setNote} customFields={{ sale, orderCreate }} />;
  }
  render(<TaxProvider {...taxProviderProps(settings)}><Till /><PortalHost /></TaxProvider>);
  act(() => { till.sale.add(espresso, connector.traits.product); });
  return till;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
function addField(key: string, value: string) {
  press('order-custom-field-add');
  type('Key', key);
  type('Value', value);
  press('order-custom-field-save');
}
const wrap = [{ key: 'gift_wrap', value: 'Red' }];

test('87 row 1: a field is added with Add, not before, and its row shows it', () => {
  const till = mount();
  press('order-custom-field-add');
  expect(screen.getByTestId('order-custom-field-save').getAttribute('aria-disabled')).toBe('true');
  type('Key', ' gift_wrap ');
  type('Value', 'Red');
  expect(till.sale.order.meta).toBeUndefined();
  press('order-custom-field-save');
  expect(till.sale.order.meta).toEqual(wrap);
  expect(screen.getByTestId('order-custom-fields-title').textContent).toBe('Custom fields');
  expect(screen.getByLabelText<HTMLInputElement>('gift_wrap').value).toBe('Red');
});

test('87 row 2: a changed value follows, and Remove leaves no field and no heading', () => {
  const till = mount();
  addField('gift_wrap', 'Red');
  type('gift_wrap', 'Blue');
  expect(till.sale.order.meta).toEqual([{ key: 'gift_wrap', value: 'Blue' }]);
  fireEvent.click(screen.getByLabelText('Remove gift_wrap'));
  expect(till.sale.order.meta ?? []).toEqual([]);
  expect(screen.queryByTestId('order-custom-fields-title')).toBeNull();
});

test('87 row 3: a managed key and a key the sale has are refused, and the draft stays', () => {
  const till = mount();
  addField('gift_wrap', 'Red');
  press('order-custom-field-add');
  type('Value', 'Blue');
  for (const [key, problem] of [['_order_total', 'This key is managed by WCPOS. Choose another key.'],
    [' Is_Vat_Exempt ', 'This key is managed by WCPOS. Choose another key.'], ['gift_wrap', 'This sale already has gift_wrap. Change it above.']]) {
    type('Key', key);
    expect(screen.queryByRole('alert')).toBeNull();
    press('order-custom-field-save');
    expect(screen.getByRole('alert').textContent).toBe(problem);
    expect(screen.getByLabelText<HTMLInputElement>('Key').value).toBe(key);
    expect(screen.getByLabelText<HTMLInputElement>('Value').value).toBe('Blue');
    expect(till.sale.order.meta).toEqual(wrap);
  }
});

test('87 row 4: a store below order.create 12 shows only the fields the sale holds, to take off', () => {
  const till = mount(11);
  expect(screen.queryByTestId('order-custom-fields')).toBeNull();
  act(() => { till.sale.setMeta('gift_wrap', 'Red'); });
  expect(screen.getByTestId('order-custom-fields-old-store').textContent)
    .toBe("This store's plugin doesn't take custom fields, so its order won't carry them.");
  expect(screen.queryByTestId('order-custom-field-add')).toBeNull();
  fireEvent.click(screen.getByLabelText('Remove gift_wrap'));
  expect(screen.queryByTestId('order-custom-fields')).toBeNull();
});

test('87 row 5: once a payment is taken the fields are plain text; with none, nothing is drawn', () => {
  for (const held of [true, false]) {
    const till = mount();
    if (held) addField('gift_wrap', 'Red');
    act(() => till.sale.startTender('cash'));
    act(() => { till.sale.addTender({ method: 'cash', amountMinor: 100 }); });
    expect(till.sale.order.payments).toHaveLength(1);
    for (const label of ['gift_wrap', 'Remove gift_wrap']) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByTestId('order-custom-field-add')).toBeNull();
    expect(screen.queryByTestId('order-custom-field-gift_wrap')?.textContent).toBe(held ? 'gift_wrapRed' : undefined);
    expect(screen.queryByTestId('order-custom-fields-locked')?.textContent)
      .toBe(held ? "Custom fields can't be changed once a payment has started." : undefined);
    cleanup();
  }
});

test('87 row 6: a customer taxed at another address leaves the field on the sale', () => {
  const till = mount(12, taxed);
  addField('gift_wrap', 'Red');
  expect(till.sale.order.totalMinor).toBe(330);
  act(() => till.sale.setCustomer({ id: '8', name: 'Bo Kern', billing: { country: 'DE', city: 'Bonn' } }));
  expect(till.sale.order.totalMinor).toBe(360);
  expect(till.sale.order.meta).toEqual(wrap);
  expect(screen.getByLabelText<HTMLInputElement>('gift_wrap').value).toBe('Red');
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

test('87 row 7: the finished sale goes to the store at order.create 12 with its field', async () => {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const capabilities = { orderCreate: 12 };
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(({ id }) => ({ id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  render(<SessionProvider>
    <OutboxProvider transportFor={() => ({ send, readCapabilities: async () => capabilities })} storage={getRxStorageMemory()}>
      <OrderStoreReady />
      <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products} capabilities={capabilities}
        storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
      <PortalHost />
    </OutboxProvider>
  </SessionProvider>);
  await screen.findByText('Order store ready');
  press('product-tile-80');
  press('cart-foot-more');
  fireEvent.click(screen.getByText('Order details'));
  addField('gift_wrap', 'Red');
  press('order-details-close');
  press('cart-checkout');
  await takeCash(300);
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0][0]).toMatchObject({ version: 12, payload: { meta: wrap } });
}, 20_000);

test('87b row 1: a field left on a sale without products is named in the cart, and taken off from there', () => {
  render(<>
    <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products} capabilities={{ orderCreate: 12 }}
      storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
    <PortalHost />
  </>);
  press('product-tile-80');
  press('cart-foot-more');
  fireEvent.click(screen.getByText('Order details'));
  addField('gift_wrap', 'Red');
  press('order-details-close');
  removeLine('Espresso');
  expect(screen.queryByTestId('cart-foot-more')).toBeNull();
  expect(screen.getByTestId('cart-note-row').textContent).toBe('Custom field: gift_wrap');
  press('cart-note-row');
  expect(screen.getByLabelText<HTMLInputElement>('gift_wrap').value).toBe('Red');
  fireEvent.click(screen.getByLabelText('Remove gift_wrap'));
  press('order-details-close');
  expect(screen.queryByTestId('cart-note-row')).toBeNull();
});

type FieldsSale = Parameters<typeof OrderCustomFields>[0]['sale'];
/** The section over a hand-made sale. */
function mountFields(meta: { key: string; value: string }[], over: object = {}, payments: object[] = []) {
  const sale = { order: { meta, payments }, stage: { kind: 'cart' }, settleOnly: false, enteredPayment: null, setMeta: () => false, ...over };
  render(<OrderCustomFields sale={sale as unknown as FieldsSale} orderCreate={12} />);
}

test('87b row 5: the refusal goes with Cancel, and with typing in the draft', () => {
  mountFields([]);
  const refusal = () => screen.queryByTestId('order-custom-fields-refused')?.textContent;
  addField('gift_wrap', 'Red');
  expect(refusal()).toBe('The custom field was not changed on this sale.');
  press('order-custom-field-cancel');
  expect(refusal()).toBeUndefined();
  addField('gift_wrap', 'Red');
  expect(refusal()).toBe('The custom field was not changed on this sale.');
  type('Value', 'Blue');
  expect(refusal()).toBeUndefined();
});

const REFUSED = 'The custom field was not changed on this sale.';
const refusedText = () => screen.queryByTestId('order-custom-fields-refused')?.textContent;
test.each<[string, () => void]>([
  ['row 1: a refused Remove', () => fireEvent.click(screen.getByLabelText('Remove gift_wrap'))],
  ['row 2: a refused change of a value', () => type('gift_wrap', 'Blue')],
])('87c %s keeps its message while another field is drafted', (_, attempt) => {
  mountFields(wrap);
  expect(refusedText()).toBeUndefined();
  for (const step of [attempt, () => press('order-custom-field-add'), () => type('Key', 'colour'), () => type('Value', 'Green'),
    () => press('order-custom-field-cancel')]) {
    step();
    expect(refusedText()).toBe(REFUSED);
  }
  expect(screen.queryByTestId('order-custom-field-draft')).toBeNull();
});

test('87c row 3: a refused Add loses its message with typing in the key, and with Cancel', () => {
  mountFields(wrap);
  addField('colour', 'Green');
  expect(refusedText()).toBe(REFUSED);
  type('Key', 'color');
  expect(refusedText()).toBeUndefined();
  press('order-custom-field-save');
  expect(refusedText()).toBe(REFUSED);
  press('order-custom-field-cancel');
  expect(refusedText()).toBeUndefined();
});

test('87c row 4: an accepted Add clears the message of a refused Remove', () => {
  mountFields(wrap, { setMeta: (_: string, value: string | null) => value !== null });
  fireEvent.click(screen.getByLabelText('Remove gift_wrap'));
  expect(refusedText()).toBe(REFUSED);
  addField('colour', 'Green');
  expect(refusedText()).toBeUndefined();
});

const leg = (status: string) => [{ id: 'p', method: 'card', amountMinor: 100, status }];
test.each<[string, boolean, object, object[]]>([
  ['the tender stage with no payment', true, { stage: { kind: 'tender' } }, []],
  ['a settle-only sale', true, { settleOnly: true }, []],
  ['an entered payment', true, { enteredPayment: { method: 'cash', amountMinor: 100 } }, []],
  ['a captured payment', true, {}, leg('captured')],
  ['a pending payment', true, {}, leg('pending')],
  ['a voided payment', false, {}, leg('voided')],
  ['a failed payment', false, {}, leg('failed')],
])('87b row 6: %s: locked %s', (_, locked, over, payments) => {
  mountFields(wrap, over, payments);
  expect(screen.getByTestId('order-custom-field-gift_wrap').textContent).toBe(locked ? 'gift_wrapRed' : 'gift_wrapRemove');
  for (const drawn of [screen.queryByLabelText('gift_wrap'), screen.queryByLabelText('Remove gift_wrap'), screen.queryByTestId('order-custom-field-add')])
    expect(drawn === null).toBe(locked);
});

test('87b row 7: a sale with all the fields it can hold offers no more', () => {
  for (const [held, offered] of [[ORDER_META_MAX, false], [ORDER_META_MAX - 1, true]] as const) {
    mountFields(Array.from({ length: held }, (_, index) => ({ key: `field_${index}`, value: '' })));
    expect(screen.queryByTestId('order-custom-field-add') !== null).toBe(offered);
    cleanup();
  }
});

test('87b row 8: a cleared value leaves the field and its box', () => {
  const till = mount();
  addField('gift_wrap', 'Red');
  const box = screen.getByLabelText<HTMLInputElement>('gift_wrap');
  type('gift_wrap', '');
  expect(till.sale.order.meta).toEqual([{ key: 'gift_wrap', value: '' }]);
  expect(screen.getByLabelText('gift_wrap')).toBe(box);
  expect(box.value).toBe('');
});
