// PARITY 181: Sync in the Tax rates sheet reads the store's settings again, and never changes the tax of an open sale.
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import type { StoreSettings } from '@tallyui/core';
import type { Order } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { StoreSettingsGate } from '../components/store-settings-gate';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { useStoreMoney } from '../lib/money/store-money';
import { classesOf } from './classes-of';
import { TaxRatesDialog } from '../components/settings/tax-rates-dialog';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { isSaleOpen } from '../lib/sale/sale-open';
import { StoreSettingsProvider, useHoldStoreSettings, useStoreSettingsSync, useTillStoreSettingsState } from '../lib/sale/store-settings-context';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import { openAddMenuItem } from './cart-head-helpers';
import { takeCash } from './tender-helpers';

const mocks = vi.hoisted(() => ({ session: null as unknown, storeSettings: vi.fn() }));

vi.mock('@tallyui/connector-woocommerce', async (original) => ({
  ...await original<typeof import('@tallyui/connector-woocommerce')>(),
  createWooCommerceConnector: () => ({ id: 'woocommerce', auth: { getHeaders: () => ({}) }, storeSettings: mocks.storeSettings }),
}));
vi.mock('../lib/auth/session-context', () => ({ useSession: () => ({ session: mocks.session, ready: true, hold: () => {}, cashiers: [] }) }));

const site = (host: string) => ({
  site: { name: 'Store', home: `https://${host}`, wpApiUrl: `https://${host}/wp-json`,
    wcposApiUrl: `https://${host}/wp-json/wcpos/v2`, authUrl: `https://${host}/wcpos-auth/` },
  tokens: { accessToken: 'access', refreshToken: 'refresh', expiresAt: Math.floor(Date.now() / 1000) + 86400,
    user: { id: 2, uuid: '12345678-1234-1234-1234-123456789abc', displayName: 'Cashier' } },
});
/** A store with one rate, `percent` on everything. */
const taxed = (percent: number): StoreSettings => ({
  ...noTaxSettings, moneyFormat: { decimals: 2 }, taxRatesPpm: { default: percent * 10_000 },
  allTaxRates: [{ id: '1', name: 'GST', rate: `${percent}.0000`, taxClass: 'standard', priority: 1, location: { country: 'AU' } }],
});

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
  mocks.session = site(`shop.example/${crypto.randomUUID()}`);
  mocks.storeSettings.mockReset().mockResolvedValue(taxed(10));
});
afterEach(() => { act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

let renders = 0;
let shown: StoreSettings;
/** The sheet as its callers draw it, with the rates of the provider's settings, and the rate those settings tax with. */
function Sheet({ initially = true }: { initially?: boolean }) {
  const store = useTillStoreSettingsState();
  const money = useStoreMoney();
  const [open, setOpen] = useState(initially);
  renders++;
  if (store.state !== 'ready') return null;
  shown = store.settings;
  return <>
    <span data-testid="currency">{money?.currency}</span>
    <span data-testid="taxed-at">{store.settings.taxRatesPpm.default / 10_000}</span>
    <button data-testid="open-sheet" onClick={() => setOpen(true)} />
    {open ? <TaxRatesDialog rates={store.settings.allTaxRates} taxClassSlugs={store.settings.taxClassSlugs} onClose={() => setOpen(false)} /> : null}
  </>;
}
/** Stands in for the sale screen: opens and ends a sale; `says` is what its cart without products holds, one more at each press. */
function Sale({ initially = false, onSync = false, says }: { initially?: boolean; onSync?: boolean; says?: string[] }) {
  const [said, setSaid] = useState(0);
  const [open, setOpen] = useState<boolean | null>(initially);
  const store = useTillStoreSettingsState();
  const settings = store.state === 'ready' ? store.settings : taxed(10);
  if (onSync && open === false && settings.taxRatesPpm.default === 200_000) setOpen(true);
  const sale = useHoldStoreSettings(!!open, settings, says?.[said]);
  return <><button data-testid="toggle-sale" onClick={() => setOpen(open ? null : true)}>{open && sale?.taxRatesPpm.default}</button>
    <button data-testid="says-next" onClick={() => setSaid(said + 1)} /></>;
}
const tree = (sale = <Sale />) => <StoreSettingsProvider><Sheet />{sale}<PortalHost /></StoreSettingsProvider>;
const taxedAt = () => screen.getByTestId('taxed-at').textContent;
const shownRate = () => within(screen.getByTestId('tax-rates-dialog')).getByText(/%$/).textContent;
const sync = () => fireEvent.click(screen.getByTestId('tax-rates-sync'));
const synced = async (calls: number) => {
  await waitFor(() => { expect(mocks.storeSettings).toHaveBeenCalledTimes(calls); });
  await waitFor(() => { expect(screen.queryByTestId('tax-rates-sync-active')).toBeNull(); });
};

test('S1: Sync reads the store once, turns meanwhile, and the open sheet shows the new rate', async () => {
  render(tree());
  await screen.findByTestId('tax-rates-dialog');
  expect(shownRate()).toBe('10%');
  let answer: (settings: StoreSettings) => void = () => {};
  mocks.storeSettings.mockImplementation(() => new Promise<StoreSettings>(done => { answer = done; }));
  sync();
  await screen.findByTestId('tax-rates-sync-active');
  sync();
  expect(mocks.storeSettings).toHaveBeenCalledTimes(2);
  await act(async () => { answer(taxed(20)); });
  await synced(2);
  expect(shownRate()).toBe('20%');
  expect(taxedAt()).toBe('20');
  expect(screen.queryByTestId('tax-rates-held')).toBeNull();
  expect(getToasts()).toEqual([]);
});

test('S2: during a sale the new rate waits, the sheet says so, and it applies when the sale ends, with no other request', async () => {
  render(tree());
  await screen.findByTestId('tax-rates-dialog');
  const before = renders;
  fireEvent.click(screen.getByTestId('toggle-sale'));
  await act(async () => {});
  expect(renders - before).toBeLessThanOrEqual(1);
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  expect((await screen.findByTestId('tax-rates-held')).textContent).toBe('Store settings changed; this applies after the current sale');
  await synced(2);
  expect([taxedAt(), shownRate()]).toEqual(['10', '10%']);
  fireEvent.click(screen.getByTestId('toggle-sale'));
  await waitFor(() => { expect(taxedAt()).toBe('20'); });
  expect(shownRate()).toBe('20%');
  expect(screen.queryByTestId('tax-rates-held')).toBeNull();
  expect(mocks.storeSettings).toHaveBeenCalledTimes(2);
});

const WAITS = 'Store settings changed; this applies after the current sale';
const heldText = () => screen.queryByTestId('tax-rates-held')?.textContent;
test('W-7: while nothing waits, a changed sentence draws no reader of the settings; while a sale is waited for the line follows it', async () => {
  render(tree(<Sale says={['One.', 'Two.', 'Three.']} />));
  await screen.findByTestId('tax-rates-dialog');
  fireEvent.click(screen.getByTestId('toggle-sale'));
  await act(async () => {});
  const before = renders;
  fireEvent.click(screen.getByTestId('says-next'));
  await act(async () => {});
  expect(renders).toBe(before);
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await synced(2);
  expect(heldText()).toBe(`${WAITS}. Two.`);
  fireEvent.click(screen.getByTestId('says-next'));
  expect(heldText()).toBe(`${WAITS}. Three.`);
  expect(taxedAt()).toBe('10');
});

test('a sentence that changes after a site change does not bring the old site\'s sale back', async () => {
  const says = ['One.', 'Two.'];
  const { rerender } = render(tree(<Sale initially says={says} />));
  await screen.findByTestId('tax-rates-dialog');
  mocks.session = site('other.example');
  mocks.storeSettings.mockResolvedValue(taxed(15));
  rerender(tree(<Sale initially says={says} />));
  await waitFor(() => { expect(taxedAt()).toBe('15'); });
  fireEvent.click(screen.getByTestId('says-next'));
  expect(taxedAt()).toBe('15');
  expect(heldText()).toBeUndefined();
});

const EMPTY = { lineItems: [], payments: [], discounts: [], note: '' } as Pick<Order, 'lineItems' | 'fees' | 'shipping' | 'payments' | 'discounts' | 'coupons' | 'note' | 'meta'>;
const one = [{ id: '1' }] as never;
test.each([
  ['an empty cart', 'cart', EMPTY, false],
  ['only a note', 'cart', { ...EMPTY, note: 'To go' }, true],
  ['only a custom field', 'cart', { ...EMPTY, meta: [{ key: 'gift_wrap', value: 'Red' }] }, true],
  ['only an order discount', 'cart', { ...EMPTY, discounts: one }, true],
  ['only a coupon', 'cart', { ...EMPTY, coupons: one }, true],
  ['an empty cart with empty lists', 'cart', { ...EMPTY, fees: [], shipping: [] }, false],
  ['a product', 'cart', { ...EMPTY, lineItems: one }, true],
  ['only a fee', 'cart', { ...EMPTY, fees: one }, true],
  ['only a shipping line', 'cart', { ...EMPTY, shipping: one }, true],
  ['a payment', 'cart', { ...EMPTY, payments: one }, true],
  ['checkout started', 'tender', EMPTY, true],
  ['the receipt of a finished sale', 'receipt', { ...EMPTY, lineItems: one, payments: one }, false],
])('S3: %s', (_name, kind, order, open) => {
  expect(isSaleOpen({ kind }, order)).toBe(open);
});

test('S4: a failed refresh keeps the rate and says so once, not again when the sheet reopens, and Sync works again', async () => {
  render(tree());
  await screen.findByTestId('tax-rates-dialog');
  mocks.storeSettings.mockRejectedValue(new Error('offline'));
  sync();
  await waitFor(() => { expect(getToasts()).toHaveLength(1); });
  expect(getToasts()[0]).toMatchObject({ title: 'Could not refresh the tax rates. Try again.', type: 'error' });
  await synced(2);
  expect([taxedAt(), shownRate()]).toEqual(['10', '10%']);
  fireEvent.click(screen.getByTestId('tax-rates-close'));
  await waitFor(() => { expect(screen.queryByTestId('tax-rates-dialog')).toBeNull(); });
  fireEvent.click(screen.getByTestId('open-sheet'));
  await screen.findByTestId('tax-rates-dialog');
  await act(async () => {});
  expect(getToasts()).toHaveLength(1);
  // The same failure again is said again.
  sync();
  await waitFor(() => { expect(getToasts()).toHaveLength(2); });
  await synced(3);
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await waitFor(() => { expect(shownRate()).toBe('20%'); });
  expect(getToasts()).toHaveLength(2);
});

test('opens as Sync lands', async () => {
  render(tree(<Sale onSync />));
  await screen.findByTestId('tax-rates-dialog');
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await synced(2);
  expect([taxedAt(), shownRate()]).toEqual(['10', '10%']);
  expect(screen.getByTestId('toggle-sale').textContent).toBe('100000');
  expect(screen.getByTestId('tax-rates-held').textContent).toBe('Store settings changed; this applies after the current sale');
  fireEvent.click(screen.getByTestId('toggle-sale'));
  expect(shownRate()).toBe('20%');
});

test('equal settings keep identity', async () => {
  render(tree());
  await screen.findByTestId('tax-rates-dialog');
  const first = shown;
  mocks.storeSettings.mockResolvedValue(taxed(10));
  sync();
  await synced(2);
  expect(shown).toBe(first);
  expect(screen.queryByTestId('tax-rates-held')).toBeNull();
});

const reload = 'Store currency changed; reload the till to use the new settings';
test('EUR waits until reload, then USD returns', async () => {
  render(tree());
  await screen.findByTestId('tax-rates-dialog');
  const first = shown;
  mocks.storeSettings.mockResolvedValue({ ...taxed(20), currency: 'EUR' });
  sync();
  await synced(2);
  expect([screen.getByTestId('currency').textContent, shownRate()]).toEqual(['USD', '10%']);
  expect(shown).toBe(first);
  expect(screen.getByTestId('tax-rates-held').textContent).toBe(reload);
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await synced(3);
  expect([taxedAt(), shownRate()]).toEqual(['20', '20%']);
  expect(screen.queryByTestId('tax-rates-held')).toBeNull();
});

test('500 after close', async () => {
  render(tree());
  await screen.findByTestId('tax-rates-dialog');
  let fail!: (error: Error) => void;
  mocks.storeSettings.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  sync();
  await screen.findByTestId('tax-rates-sync-active');
  fireEvent.click(screen.getByTestId('tax-rates-close'));
  expect(screen.queryByTestId('tax-rates-dialog')).toBeNull();
  await act(async () => { fail(Object.assign(new Error('HTTP 500'), { status: 500 })); });
  expect(getToasts()).toMatchObject([{ title: 'Could not refresh the tax rates. Try again.', type: 'error' }]);
  fireEvent.click(screen.getByTestId('open-sheet'));
  await screen.findByTestId('tax-rates-dialog');
  expect(shownRate()).toBe('10%');
  expect(getToasts()).toHaveLength(1);
});

test('Reduced disappears', async () => {
  mocks.storeSettings.mockResolvedValue({ ...taxed(10), taxClassSlugs: ['standard', 'reduced'] });
  render(tree());
  fireEvent.click(await screen.findByTestId('tax-rates-tab-reduced'));
  expect(classesOf('tax-rates-tab-reduced')).toContain('border-primary');
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await synced(2);
  expect(classesOf('tax-rates-tab-standard')).toContain('border-primary');
  expect(shownRate()).toBe('20%');
});

/** The real till inside the provider, as the catalogue route mounts it, with a Sync beside it. */
function Till({ connector }: { connector: Parameters<typeof SaleScreen>[0]['connector'] }) {
  const store = useTillStoreSettingsState();
  const refresh = useStoreSettingsSync();
  const outbox = useOutbox();
  if (store.state !== 'ready') return null;
  return <>
    {outbox.enabled && outbox.orders ? <span>Order store ready</span> : null}
    <button data-testid="resync" onClick={refresh?.sync} />
    <span data-testid="held-back">{refresh?.waiting}</span>
    <span data-testid="held-sentence">{refresh?.held}</span>
    <StoreSettingsGate store={store}>{settings => <SaleScreen storeSettings={settings} connector={connector} currency="USD" products={products} storeName="Store"
      cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />}</StoreSettingsGate>
  </>;
}
const cartTax = () => within(screen.getByTestId('cart-footer')).getAllByTestId(/^cart-total-tax-\d+$/)
  .map(row => within(row).getByText(/^\$/).textContent);

async function renderTill() {
  const { createWooCommerceConnector } = await vi.importActual<typeof import('@tallyui/connector-woocommerce')>('@tallyui/connector-woocommerce');
  render(<StoreSettingsProvider>
    <OutboxProvider transportFor={() => ({ send: async () => ({ kind: 'retry', reason: 'network' }) })} storage={getRxStorageMemory()}>
      <Till connector={createWooCommerceConnector()} /><Sheet initially={false} /><PortalHost />
    </OutboxProvider>
  </StoreSettingsProvider>);
  await screen.findByText('Order store ready');
}

test('empty till adopts 20%', async () => {
  await renderTill();
  fireEvent.click(screen.getByTestId('open-sheet'));
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await synced(2);
  expect(shownRate()).toBe('20%');
  fireEvent.click(screen.getByTestId('tax-rates-close'));
  fireEvent.click(screen.getByText('Espresso'));
  expect(cartTax()).toEqual(['$0.60']);
});

const DISCOUNT_HELD = `${WAITS}. This sale has a discount but no products yet. Add a product, or press + to clear it.`;
async function addDiscount() {
  openAddMenuItem('discount');
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  fireEvent.change(dialog.getByLabelText('Discount value'), { target: { value: '10' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
}
/** Sync in the Tax rates sheet, which stays open; the store answers with `settings`. */
async function syncTo(settings: StoreSettings) {
  fireEvent.click(screen.getByTestId('open-sheet'));
  mocks.storeSettings.mockResolvedValue(settings);
  sync();
  await synced(2);
}

test('W-3: the line names a discount and a note, and follows the cart when the note goes', async () => {
  await renderTill();
  await addDiscount();
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
  fireEvent.change(screen.getByLabelText('Customer note'), { target: { value: 'To go' } });
  fireEvent.click(screen.getByTestId('order-details-close'));
  fireEvent.click(screen.getByTestId('cart-line-total'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Espresso' }));
  await syncTo(taxed(20));
  expect(heldText()).toBe(`${WAITS}. This sale has a discount and a note but no products yet. Add a product to park it.`);
  fireEvent.click(screen.getByTestId('cart-note-row'));
  fireEvent.change(screen.getByLabelText('Customer note'), { target: { value: '' } });
  expect(heldText()).toBe(DISCOUNT_HELD);
  expect(mocks.storeSettings).toHaveBeenCalledTimes(2);
}, 20_000);

test('W-4: a changed currency asks for a reload, whatever the empty cart holds', async () => {
  await renderTill();
  await addDiscount();
  await syncTo({ ...taxed(20), currency: 'EUR' });
  expect(heldText()).toBe(reload);
});

test('W-8: what the empty cart holds is named while the sale is waited for, not while a reload is', async () => {
  await renderTill();
  await addDiscount();
  await syncTo(taxed(20));
  expect(`${WAITS}. ${screen.getByTestId('held-sentence').textContent}`).toBe(DISCOUNT_HELD);
  mocks.storeSettings.mockResolvedValue({ ...taxed(20), currency: 'EUR' });
  sync();
  await synced(3);
  expect(screen.getByTestId('held-back').textContent).toBe('reload');
  expect(screen.getByTestId('held-sentence').textContent).toBe('');
});

test('W-5: a product beside the discount shows the sale, so the line names nothing', async () => {
  await renderTill();
  await addDiscount();
  fireEvent.click(screen.getByText('Espresso'));
  await syncTo(taxed(20));
  expect(heldText()).toBe(WAITS);
});

test('W-6: + clears the discount, as the line says, and the new settings are in use', async () => {
  await renderTill();
  await addDiscount();
  await syncTo(taxed(20));
  expect(heldText()).toBe(DISCOUNT_HELD);
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  expect(heldText()).toBeUndefined();
  expect([taxedAt(), shownRate()]).toEqual(['20', '20%']);
});

test.each([10, 20])('empty cart note at %i%%', async percent => {
  await renderTill();
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
  fireEvent.change(screen.getByLabelText('Customer note'), { target: { value: 'To go' } });
  fireEvent.click(screen.getByTestId('order-details-close'));
  fireEvent.click(screen.getByTestId('cart-line-total'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Espresso' }));
  expect(screen.getByTestId('cart-empty')).not.toBeNull();
  fireEvent.click(screen.getByTestId('open-sheet'));
  mocks.storeSettings.mockResolvedValue(taxed(percent));
  sync();
  await synced(2);
  expect(shownRate()).toBe('10%');
  expect(heldText()).toBe(percent === 10 ? undefined : `${WAITS}. This sale has a note but no products yet. Add a product to park it.`);
  fireEvent.click(screen.getByTestId('tax-rates-close'));
  fireEvent.click(screen.getByText('Espresso'));
  expect(cartTax()).toEqual(['$0.30']);
  fireEvent.click(screen.getByTestId('cart-foot-more'));
  fireEvent.click(within(screen.getByTestId('cart-foot-menu')).getByRole('menuitem', { name: 'Order details' }));
  expect((screen.getByLabelText('Customer note') as HTMLTextAreaElement).value).toBe('To go');
});

test.each([
  { percent: 20, removed: false },
  { percent: 10, removed: false },
  { percent: 20, removed: true },
])('empty cart discount at $percent%, removed=$removed', async ({ percent, removed }) => {
  await renderTill();
  openAddMenuItem('discount');
  const dialog = within(screen.getByTestId('add-discount-dialog'));
  fireEvent.change(dialog.getByLabelText('Discount value'), { target: { value: '10' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(screen.queryByTestId('add-discount-dialog')).toBeNull());
  if (removed) {
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByRole('button', { name: /^Remove discount Order discount 10%/ }));
    fireEvent.click(screen.getByTestId('cart-line-total'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Espresso' }));
    expect(screen.getByTestId('cart-empty')).not.toBeNull();
  }
  fireEvent.click(screen.getByTestId('open-sheet'));
  mocks.storeSettings.mockResolvedValue(taxed(percent));
  sync();
  await synced(2);
  const held = screen.queryByTestId('tax-rates-held')?.textContent;
  fireEvent.click(screen.getByTestId('tax-rates-close'));
  if (!removed) {
    fireEvent.click(screen.getByText('Espresso'));
    const footer = within(screen.getByTestId('cart-footer'));
    expect(within(footer.getByText('Total').parentElement!).getByText(/^\$/).textContent).toBe('$2.97');
    expect(within(footer.getByText('Discount').parentElement!).getByText('−$0.30')).not.toBeNull();
    expect(cartTax()).toEqual(['$0.27']);
    expect(held).toBe(percent === 10 ? undefined : DISCOUNT_HELD);
    if (percent === 10) return;
    fireEvent.click(screen.getByTestId('cart-checkout'));
    await takeCash(1000);
    const receipt = within((await screen.findByTestId('receipt-order')).parentElement!);
    fireEvent.click(receipt.getByRole('button', { name: 'New sale' }));
  }
  fireEvent.click(await screen.findByText('Espresso'));
  const footer = within(screen.getByTestId('cart-footer'));
  expect(footer.queryByText('Discount')).toBeNull();
  expect(cartTax()).toEqual(['$0.60']);
  expect(within(footer.getByText('Total').parentElement!).getByText('$3.60')).not.toBeNull();
}, 20_000);

const zero = { ...taxed(20), moneyFormat: { decimals: 0 } };
test('decimals change on receipt', async () => {
  await renderTill();
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  const receipt = await screen.findByTestId('receipt-order');
  fireEvent.click(screen.getByTestId('open-sheet'));
  mocks.storeSettings.mockResolvedValue(zero);
  sync();
  await synced(2);
  expect(screen.queryByTestId('store-decimals-block')).toBeNull();
  expect(screen.getByTestId('receipt-order')).toBe(receipt);
  expect(shownRate()).toBe('10%');
  expect(screen.getByTestId('tax-rates-held').textContent).toBe(reload);
}, 20_000);

test('Check again opens the till', async () => {
  mocks.storeSettings.mockResolvedValue(zero);
  await renderTill();
  mocks.storeSettings.mockResolvedValue(taxed(20));
  fireEvent.click(screen.getByTestId('store-decimals-check-again'));
  expect(await screen.findByText('Espresso')).toBeTruthy();
});

test('S5: the sale screen holds the rate of its open sale, and the next sale has the new one', async () => {
  await renderTill();
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(cartTax()).toEqual(['$0.30']);
  mocks.storeSettings.mockResolvedValue(taxed(20));
  fireEvent.click(screen.getByTestId('resync'));
  await waitFor(() => { expect(screen.getByTestId('held-back').textContent).toBe('sale'); });
  expect(cartTax()).toEqual(['$0.30']);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  const receipt = within((await screen.findByTestId('receipt-order')).parentElement!);
  expect(receipt.getByLabelText('Total: $3.30')).not.toBeNull();
  fireEvent.click(receipt.getByRole('button', { name: 'New sale' }));
  await waitFor(() => { expect(screen.getByTestId('held-back').textContent).toBe(''); });
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(cartTax()).toEqual(['$0.60']);
  expect(taxedAt()).toBe('20');
  expect(screen.getByTestId('held-back').textContent).toBe('');
  expect(mocks.storeSettings).toHaveBeenCalledTimes(2);
}, 20_000);

test('S6: a sale open at one site does not hold the next site\'s settings', async () => {
  const { rerender } = render(tree(<Sale initially />));
  await screen.findByTestId('tax-rates-dialog');
  mocks.session = site('other.example');
  mocks.storeSettings.mockResolvedValue(taxed(15));
  rerender(tree(<Sale initially />));
  await waitFor(() => { expect(taxedAt()).toBe('15'); });
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await synced(3);
  expect(taxedAt()).toBe('20');
  expect(screen.queryByTestId('tax-rates-held')).toBeNull();
});

test('S7: a sale screen that goes away with a sale open lets the waiting settings in', async () => {
  const { rerender } = render(tree());
  await screen.findByTestId('tax-rates-dialog');
  fireEvent.click(screen.getByTestId('toggle-sale'));
  mocks.storeSettings.mockResolvedValue(taxed(20));
  sync();
  await screen.findByTestId('tax-rates-held');
  await synced(2);
  expect(taxedAt()).toBe('10');
  rerender(tree(<></>));
  await waitFor(() => { expect(taxedAt()).toBe('20'); });
  expect(screen.queryByTestId('tax-rates-held')).toBeNull();
  expect(mocks.storeSettings).toHaveBeenCalledTimes(2);
});
