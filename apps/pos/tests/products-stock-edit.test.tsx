import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { ProductsScreen } from '../components/products-screen';
import { EDIT_PRODUCTS_DENIED } from '../lib/auth/capabilities';
import type { Session } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { useStockEdit } from '../lib/products/use-stock-edit';
import { memoryStorage } from './memory-storage';
import products from './fixtures/products.json';
import variations from './fixtures/variations.json';

const NO_VARIATIONS = ['edit_woocommerce_pos_stock', 'edit_products', 'edit_others_products', 'edit_published_products'];
const espresso = { ...products[0], stock_quantity: 10 };
// 105 takes its stock from the parent: WooCommerce sends the parent's count with it.
const docs = variations.documents.map(({ payload }) => payload.id === 105 ? { ...payload, manage_stock: 'parent', stock_quantity: 33 } : payload);
const shirt = { ...products[2], variation_docs: docs };
const session = { site: { wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2/' },
  tokens: { accessToken: 'token', user: { id: 3, uuid: 'u', displayName: 'Ada' } } } as Session;

const snapshot = (quantity: number | null, value: 'on' | 'off' = 'on') => ({ stockOnHand: { quantity }, manageStock: { value } });
const read = vi.fn(), update = vi.fn();
const connector = { ...createWooCommerceConnector(), productEdit: { read, update } };

function Harness({ catalogue, items, plain }: { catalogue: Catalogue; items: any[]; plain?: boolean }) {
  const stock = useStockEdit(catalogue, session);
  return <ProductsScreen products={items} connector={connector} currency="USD" locale="en_US" stock={plain ? undefined : stock} onBack={vi.fn()} />;
}

function renderScreen({ granted = [...NO_VARIATIONS, 'edit_product'], plain = false } = {}) {
  const catalogue = { connector, cashier: { known: true, granted }, replication: { reSync: vi.fn() } } as unknown as Catalogue;
  const ui = (items: any[]) => <Harness catalogue={catalogue} items={items} plain={plain} />;
  const { rerender } = render(ui([espresso, shirt]), { wrapper: ({ children }) => <>{children}<PortalHost /></> });
  return (items: any[]) => rerender(ui(items));
}

const setWidth = (width: number) => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
const cell = (id: number) => within(screen.getByTestId(`product-cell-stock_quantity-${id}`));
const field = (id: number) => cell(id).getByTestId<HTMLInputElement>('product-edit-stockOnHand');
const openVariations = () => fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
const inline = () => localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ variationsStyle: 'inline' }));

/** Focus reads the store's value; the text is typed once it is in. */
async function type(id: number, text: string) {
  await act(async () => field(id).focus());
  fireEvent.change(field(id), { target: { value: text } });
}
const leave = (id: number) => act(async () => field(id).blur());

beforeEach(() => {
  setWidth(1000);
  vi.stubGlobal('localStorage', memoryStorage());
  read.mockReset().mockResolvedValue(snapshot(10));
  update.mockReset().mockResolvedValue({ status: 'saved', snapshot: snapshot(7) });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const change = { field: 'stockOnHand', from: 10, to: 7, locationId: null };

test('S1: a count typed on a simple product is sent once when the field is left, and prices stay text', async () => {
  renderScreen();
  expect(field(80).value).toBe('10');
  await type(80, '7');
  expect(update).not.toHaveBeenCalled();
  await leave(80);
  expect(update.mock.calls.map(([, ...sent]) => sent)).toEqual([[{ productId: '80' }, change]]);
  expect(field(80).value).toBe('7');
  const price = screen.getByTestId('product-cell-price-80');
  expect(price.textContent).toBe('$3.00');
  expect(price.querySelector('input')).toBeNull();
});

test('S1: when a sale came between, the row shows the store\'s count and not the typed one', async () => {
  update.mockResolvedValue({ status: 'saved', snapshot: snapshot(6) });
  const rerender = renderScreen();
  await type(80, '7');
  await leave(80);
  expect(update.mock.calls.map(([, ...sent]) => sent)).toEqual([[{ productId: '80' }, change]]);
  rerender([{ ...espresso, stock_quantity: 6 }, shirt]);
  expect(field(80).value).toBe('6');
});

test.each(['inline', 'drill'])('S2: a variation is sent with its parent (%s style)', async style => {
  if (style === 'inline') inline();
  renderScreen();
  openVariations();
  expect(screen.queryByTestId('products-variations-surface') !== null).toBe(style === 'drill');
  await type(104, '7');
  await leave(104);
  expect(update.mock.calls.map(([, ...sent]) => sent)).toEqual([[{ productId: '102', variantId: '104' }, change]]);
  expect(field(104).value).toBe('7');
});

test('S3: the switch on a variable parent reads first, then turns stock management off', async () => {
  update.mockResolvedValue({ status: 'saved', snapshot: snapshot(null, 'off') });
  renderScreen();
  const tap = () => act(async () => { fireEvent.click(cell(102).getByTestId('product-manage-stock')); });
  await tap();
  expect(read.mock.calls.map(([, target]) => target)).toEqual([{ productId: '102' }]);
  expect(update).not.toHaveBeenCalled();
  await tap();
  expect(update.mock.calls.map(([, ...sent]) => sent)).toEqual([[{ productId: '102' }, { field: 'manageStock', from: 'on', to: 'off' }]]);
});

test('S4: a pull while typing leaves the focus and the typed text', async () => {
  const rerender = renderScreen();
  await type(80, '7');
  const typed = field(80);
  rerender([{ ...espresso, stock_quantity: 9 }, { ...shirt }]);
  expect(field(80)).toBe(typed);
  expect(document.activeElement).toBe(typed);
  expect(typed.value).toBe('7');
});

test('S5: a fraction is not sent', async () => {
  renderScreen();
  await type(80, '1.5');
  await leave(80);
  expect(update).not.toHaveBeenCalled();
  expect(cell(80).getByTestId('product-edit-error').textContent).toBe('Enter a whole number.');
});

test('S6: a refused count shows the store\'s reason and goes back', async () => {
  update.mockResolvedValue({ status: 'refused', code: 'invalid', message: 'Stock is locked.' });
  renderScreen();
  await type(80, '7');
  await leave(80);
  expect(cell(80).getByTestId('product-edit-notice').textContent).toContain('Stock is locked.');
  expect(field(80).value).toBe('10');
});

test('S7: a variation on its parent\'s stock shows no count before it is read', () => {
  inline();
  renderScreen();
  openVariations();
  expect(field(105).value).toBe('');
  expect(field(104).value).toBe('10');
});

test('S8: without edit_product a variation is text with the reason, and its parent has the field', () => {
  inline();
  renderScreen({ granted: NO_VARIATIONS });
  openVariations();
  expect(field(102)).toBeTruthy();
  expect(cell(104).queryByTestId('product-edit-stockOnHand')).toBeNull();
  expect(cell(104).queryByTestId('product-manage-stock')).toBeNull();
  expect(cell(104).getByTestId('product-stock-quantity-104').textContent).toBe('10');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fireEvent.pointerEnter(cell(104).getByTestId('product-stock-trigger-104'));
  act(() => { vi.advanceTimersByTime(700); });
  expect(screen.getByRole('tooltip').textContent).toBe(EDIT_PRODUCTS_DENIED);
});

const noEditor = () => {
  expect(screen.queryByTestId('product-edit-stockOnHand')).toBeNull();
  expect(screen.queryByTestId('product-manage-stock')).toBeNull();
};

test('S9: without the prop the column is text', () => {
  renderScreen({ plain: true });
  expect(cell(80).getByTestId('product-stock-quantity-80').textContent).toBe('10');
  expect(cell(102).getByTestId('product-stock-quantity-102').textContent).toBe('—');
  expect(screen.queryByTestId('product-stock-trigger-80')).toBeNull();
  noEditor();
});

test('S10: the narrow list has no field and no switch', () => {
  setWidth(390);
  renderScreen();
  expect(screen.getByText('Espresso')).toBeTruthy();
  noEditor();
});
