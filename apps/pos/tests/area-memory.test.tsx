import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import type { RxCollection } from 'rxdb';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import * as pos from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CouponsScreen } from '../components/coupons-screen';
import { CustomersScreen } from '../components/customers-screen';
import { ProductsScreen } from '../components/products-screen';
import { AreaMemoryProvider } from '../lib/area-memory';
import type { Session } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { CustomerSource } from '../lib/customers/customer-source';
import fixtures from './fixtures/products.json';
import variations from './fixtures/variations.json';
import { memoryStorage } from './memory-storage';

// v2 keeps its area screens mounted, so a cashier who comes back finds the same search and filters.
const mocks = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('../lib/auth/session-context', () => ({ useSession: () => ({ session: mocks.session, ready: true, cashiers: [] }) }));

const cashier = (id = 1, home = 'https://shop.example', accessToken = 'token-1') =>
  ({ site: { home, name: 'Shop' }, tokens: { accessToken, user: { id, uuid: `uuid-${id}` } } }) as unknown as Session;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1000, height: 800, scale: 1, fontScale: 1 });
  mocks.session = cashier();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const connector = createWooCommerceConnector();
const hats = { id: 5, name: 'Hats' };
const product = (id: number, name: string, fields: object = {}) => ({
  id, name, type: 'simple', status: 'publish', sku: `SKU-${id}`, price: '10.00', regular_price: '10.00', sale_price: '', on_sale: false,
  purchasable: true, stock_status: 'instock', stock_quantity: null, manage_stock: false, categories: [], images: [], variations: [], meta_data: [], ...fields,
});
const shelf: any[] = [product(1, 'Wool Hat', { on_sale: true, categories: [hats] }), product(2, 'Wool Scarf', { on_sale: true }),
  product(3, 'Cap', { on_sale: true, categories: [hats] }), product(4, 'Wool Beret', { categories: [hats] })];
const productsScreen = (products = shelf) => <ProductsScreen products={products} connector={connector} currency="USD" locale="en_US" onBack={() => {}} />;

const couponDocs = [['10off', 'percent', 'publish'], ['5off', 'fixed_cart', 'publish'], ['5draft', 'fixed_cart', 'draft']]
  .map(([code, discount_type, status], i) => ({ uuid: `c-${i}`, id: i, code, discount_type, status, amount: '5', used_by: [] }));
const coupons = { find: () => ({ $: { subscribe: (next: (docs: unknown[]) => void) => {
  next(couponDocs.map(doc => ({ toJSON: () => doc })));
  return { unsubscribe() {} };
} } }) } as unknown as RxCollection;
const couponsScreen = <CouponsScreen coupons={coupons} currency="USD" locale="en_US" onBack={() => {}} />;

/** The app round one area: `show` swaps the screen (null is the till) while the provider stays; `signIn` changes the session under it. */
function app(first: ReactElement | null, Provider: typeof AreaMemoryProvider | null = AreaMemoryProvider) {
  let area = first;
  const tree = () => Provider ? <Provider>{area}<PortalHost /></Provider> : <>{area}<PortalHost /></>;
  const { rerender } = render(tree());
  const show = (next: ReactElement | null) => { area = next; rerender(tree()); };
  return { show, back: (next: ReactElement) => { show(null); show(next); }, signIn: (next: Session | null) => { mocks.session = next; rerender(tree()); } };
}

const click = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const box = (area: string) => screen.getByTestId(`search-${area}`) as HTMLInputElement;
const typeIn = (area: string, value: string) => fireEvent.change(box(area), { target: { value } });
const onSale = () => screen.getByTestId('filter-pill-on_sale').getAttribute('aria-pressed');
const pill = (field: string) => screen.getByTestId(`filter-pill-${field}`).textContent;
const ids = (prefix: string) => screen.queryAllByTestId(new RegExp(`^${prefix}-row-[^-]+$`)).map(el => el.getAttribute('data-testid')!.slice(prefix.length + 5)).sort();
const pickHats = () => { click('filter-pill-categories'); click('category-option-5'); };

test('M-1 Products: the search, On Sale and the category are still on, and the list shows only what fits', async () => {
  const { back } = app(productsScreen());
  typeIn('products', 'Wool');
  click('filter-pill-on_sale');
  pickHats();
  await waitFor(() => expect(ids('product')).toEqual(['1']));
  back(productsScreen());
  expect(box('products').value).toBe('Wool');
  expect(onSale()).toBe('true');
  expect(pill('categories')).toBe('Hats');
  expect(ids('product')).toEqual(['1']);
});

test('M-2 Products: a term typed just before leaving is in the box and applied at the first render back', () => {
  vi.useFakeTimers();
  try {
    const { show } = app(productsScreen());
    typeIn('products', ' Scarf ');
    expect(ids('product')).toHaveLength(4); // Not applied yet when the cashier leaves.
    show(null);
    const searched = vi.spyOn(pos, 'searchProducts');
    show(productsScreen());
    expect(box('products').value).toBe(' Scarf ');
    expect(ids('product')).toEqual(['2']);
    expect(searched.mock.calls[0][1]).toBe('Scarf');
  } finally { vi.useRealTimers(); }
});

const shirt = { ...fixtures[2], variation_docs: variations.documents.map(doc => doc.payload) };
const crumb = () => screen.queryByTestId('products-breadcrumb-here')?.textContent;

test('M-3 Products: an open product is open again; once the search was cleared it is not', async () => {
  const { back } = app(productsScreen([shirt]));
  typeIn('products', 'Shirt');
  // The product opens under the applied search, not the one before it.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  click(`product-variations-${shirt.id}`);
  expect(crumb()).toBe('T-Shirt');
  back(productsScreen([shirt]));
  expect(crumb()).toBe('T-Shirt');
  typeIn('products', '');
  await waitFor(() => expect(crumb()).toBeUndefined());
  back(productsScreen([shirt]));
  expect(crumb()).toBeUndefined();
  expect(ids('product')).toEqual([String(shirt.id)]);
});

test('M-3 Products: a product opened in the list still shows its variations', () => {
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ variationsStyle: 'inline' }));
  const { back } = app(productsScreen([shirt]));
  const shown = () => screen.queryAllByTestId(/^products-variation-row-/).map(row => row.getAttribute('data-testid'));
  expect(shown()).toEqual([]);
  click(`product-variations-${shirt.id}`);
  const opened = shown();
  expect(opened).toHaveLength(shirt.variation_docs.length);
  back(productsScreen([shirt]));
  expect(shown()).toEqual(opened);
});

test('M-4 Coupons: the search and a filter are still on', async () => {
  const { back } = app(couponsScreen);
  typeIn('coupons', '5');
  click('filter-pill-status');
  click('coupon-filter-status-draft');
  await waitFor(() => expect(ids('coupons')).toEqual(['5draft']));
  back(couponsScreen);
  expect(box('coupons').value).toBe('5');
  expect(pill('status')).toBe('Draft');
  expect(ids('coupons')).toEqual(['5draft']);
});

test('M-5 Customers: the first request after coming back carries the kept search, and none goes without it', async () => {
  const search = vi.fn<CustomerSource['search']>().mockResolvedValue([]);
  const customers = <CustomersScreen source={{ search, create: vi.fn() }} onBack={() => {}} createBlockedReason={undefined} />;
  const { show } = app(customers);
  typeIn('customers', 'gee');
  await waitFor(() => expect(search.mock.calls).toEqual([[''], ['gee']]));
  show(null);
  search.mockClear();
  show(customers);
  expect(box('customers').value).toBe('gee');
  // Past the pause after typing: no second request follows either.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  expect(search.mock.calls).toEqual([['gee']]);
});

test('M-6 after Clear, coming back shows no search and no filter', async () => {
  const { back } = app(productsScreen());
  typeIn('products', 'nothing like it');
  click('filter-pill-on_sale');
  await screen.findByText('Nothing here matches the filters');
  back(productsScreen());
  expect(box('products').value).toBe('nothing like it');
  fireEvent.click(screen.getByText('Clear filters'));
  back(productsScreen());
  expect(box('products').value).toBe('');
  expect(onSale()).toBe('false');
  expect(ids('product')).toHaveLength(4);
});

test.each<[string, (Session | null)[], boolean]>([
  ['another cashier', [cashier(2)], false],
  ['another store', [cashier(1, 'https://other.example')], false],
  ['signed out and in again as the same cashier', [null, cashier()], false],
  ['another cashier and back', [cashier(2), cashier()], false],
  ['a renewed token', [cashier(1, 'https://shop.example', 'token-2')], true],
])('M-7 %s', (_name, sessions, kept) => {
  const { show, signIn } = app(productsScreen());
  typeIn('products', 'Wool');
  click('filter-pill-on_sale');
  show(null);
  sessions.forEach(signIn);
  show(productsScreen());
  expect(box('products').value).toBe(kept ? 'Wool' : '');
  expect(onSale()).toBe(String(kept));
});

test('M-8 a screen still open while the cashier changes writes nothing into the next cashier\'s memory', () => {
  const { back, signIn } = app(productsScreen());
  typeIn('products', 'Wool');
  signIn(cashier(2));
  // The provider does not remount what it holds.
  expect(box('products').value).toBe('Wool');
  click('filter-pill-on_sale');
  expect(onSale()).toBe('true');
  back(productsScreen());
  expect(box('products').value).toBe('');
  expect(onSale()).toBe('false');
});

test('M-9 the search of one area does not appear in another', () => {
  const { show } = app(productsScreen());
  typeIn('products', 'Wool');
  show(couponsScreen);
  expect(box('coupons').value).toBe('');
  expect(ids('coupons')).toHaveLength(3);
  show(productsScreen());
  expect(box('products').value).toBe('Wool');
});

test('M-10 a kept category no product has any more still shows as on, and its clear takes it off', () => {
  const { back } = app(productsScreen());
  pickHats();
  back(productsScreen(shelf.map(doc => ({ ...doc, categories: [] }))));
  expect(pill('categories')).toBe('#5');
  expect(ids('product')).toEqual([]);
  click('filter-pill-remove-categories');
  expect(pill('categories')).toBe('Category');
  expect(ids('product')).toHaveLength(4);
});

test('M-11 without the provider a screen that comes back starts empty', () => {
  const { back } = app(productsScreen(), null);
  typeIn('products', 'Wool');
  click('filter-pill-on_sale');
  back(productsScreen());
  expect(box('products').value).toBe('');
  expect(onSale()).toBe('false');
});
