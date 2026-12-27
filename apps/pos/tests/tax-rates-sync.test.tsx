// PARITY 181: Sync in the Tax rates sheet reads the store's settings again, and never changes the tax of an open sale.
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import type { StoreSettings } from '@tallyui/core';
import type { Order } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { TaxRatesDialog } from '../components/settings/tax-rates-dialog';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { isSaleOpen } from '../lib/sale/sale-open';
import { StoreSettingsProvider, useHoldStoreSettings, useStoreSettingsSync, useTillStoreSettingsState } from '../lib/sale/store-settings-context';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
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
  ...noTaxSettings, taxRatesPpm: { default: percent * 10_000 },
  allTaxRates: [{ id: '1', name: 'GST', rate: `${percent}.0000`, taxClass: 'standard', priority: 1, location: { country: 'AU' } }],
});

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
  mocks.session = site('shop.example');
  mocks.storeSettings.mockReset().mockResolvedValue(taxed(10));
});
afterEach(() => { act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

let renders = 0;
/** The sheet as its callers draw it, with the rates of the provider's settings, and the rate those settings tax with. */
function Sheet() {
  const store = useTillStoreSettingsState();
  const [open, setOpen] = useState(true);
  renders++;
  if (store.state !== 'ready') return null;
  return <>
    <span data-testid="taxed-at">{store.settings.taxRatesPpm.default / 10_000}</span>
    <button data-testid="open-sheet" onClick={() => setOpen(true)} />
    {open ? <TaxRatesDialog rates={store.settings.allTaxRates} taxClassSlugs={store.settings.taxClassSlugs} onClose={() => setOpen(false)} /> : null}
  </>;
}
/** Stands in for the sale screen: opens and ends a sale. */
function Sale({ initially = false }: { initially?: boolean }) {
  const [open, setOpen] = useState(initially);
  useHoldStoreSettings(open);
  return <button data-testid="toggle-sale" onClick={() => setOpen(value => !value)} />;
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

const EMPTY = { lineItems: [], payments: [] } as Pick<Order, 'lineItems' | 'fees' | 'shipping' | 'payments'>;
const one = [{ id: '1' }] as never;
test.each([
  ['an empty cart', 'cart', EMPTY, false],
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

/** The real till inside the provider, as the catalogue route mounts it, with a Sync beside it. */
function Till({ connector }: { connector: Parameters<typeof SaleScreen>[0]['connector'] }) {
  const store = useTillStoreSettingsState();
  const refresh = useStoreSettingsSync();
  if (store.state !== 'ready') return null;
  return <>
    <button data-testid="resync" onClick={refresh?.sync} />
    <span data-testid="held-back">{String(refresh?.heldBack)}</span>
    <SaleScreen storeSettings={store.settings} connector={connector} currency="USD" products={products} storeName="Store"
      cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
  </>;
}
const cartTax = () => within(screen.getByTestId('cart-footer')).getAllByTestId(/^cart-total-tax-\d+$/)
  .map(row => within(row).getByText(/^\$/).textContent);

test('S5: the sale screen holds the rate of its open sale, and the next sale has the new one', async () => {
  const { createWooCommerceConnector } = await vi.importActual<typeof import('@tallyui/connector-woocommerce')>('@tallyui/connector-woocommerce');
  render(<StoreSettingsProvider><Till connector={createWooCommerceConnector()} /><PortalHost /></StoreSettingsProvider>);
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(cartTax()).toEqual(['$0.30']);
  mocks.storeSettings.mockResolvedValue(taxed(20));
  fireEvent.click(screen.getByTestId('resync'));
  await waitFor(() => { expect(screen.getByTestId('held-back').textContent).toBe('true'); });
  expect(cartTax()).toEqual(['$0.30']);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  const receipt = within((await screen.findByTestId('receipt-order')).parentElement!);
  expect(receipt.getByLabelText('Total: $3.30')).not.toBeNull();
  fireEvent.click(receipt.getByRole('button', { name: 'New sale' }));
  await waitFor(() => { expect(screen.getByTestId('held-back').textContent).toBe('false'); });
  fireEvent.click(await screen.findByText('Espresso'));
  await screen.findByLabelText('Edit quantity of Espresso');
  expect(cartTax()).toEqual(['$0.60']);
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
