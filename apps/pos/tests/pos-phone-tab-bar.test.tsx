import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PosPhoneTabBar } from '../components/pos-phone-tab-bar';
import { SaleScreen } from '../components/sale-screen';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import products from './fixtures/products.json';
import { noTaxSettings } from './fixtures/store-settings';
import stores from './fixtures/stores.json';
import { resumeFromList } from './open-orders-helpers';
import { cartTabCount, openCartTab, productsPane } from './phone-tabs-helpers';

// react-native-web swaps Animated for a mock that ends every animation at once when it loads under NODE_ENV=test.
vi.hoisted(() => { vi.stubEnv('NODE_ENV', 'development'); });
vi.unstubAllEnvs();

afterEach(cleanup);

test('the Cart badge reads New for an empty cart and the count otherwise', () => {
  const view = render(<PosPhoneTabBar active="products" onSelect={() => {}} cartCount={0} />);
  expect(screen.getByTestId('pos-tab-cart-count').textContent).toBe('New');
  expect(screen.getByRole('tab', { name: 'Cart, New' })).not.toBeNull();
  view.rerender(<PosPhoneTabBar active="products" onSelect={() => {}} cartCount={3} />);
  expect(screen.getByTestId('pos-tab-cart-count').textContent).toBe('3');
  expect(screen.getByRole('tab', { name: 'Cart, 3' })).not.toBeNull();
});

test('the active tab is selected and the other is not, in a tablist', () => {
  const view = render(<PosPhoneTabBar active="products" onSelect={() => {}} cartCount={0} />);
  expect(screen.getByRole('tablist')).not.toBeNull();
  expect(screen.getByTestId('pos-tab-products').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('pos-tab-cart').getAttribute('aria-selected')).toBe('false');
  view.rerender(<PosPhoneTabBar active="cart" onSelect={() => {}} cartCount={0} />);
  expect(screen.getByTestId('pos-tab-products').getAttribute('aria-selected')).toBe('false');
  expect(screen.getByTestId('pos-tab-cart').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByText('Products')).not.toBeNull();
  expect(screen.getByText('Cart')).not.toBeNull();
});

test('pressing a tab calls onSelect with that tab', () => {
  const onSelect = vi.fn();
  render(<PosPhoneTabBar active="products" onSelect={onSelect} cartCount={2} />);
  fireEvent.click(screen.getByTestId('pos-tab-cart'));
  expect(onSelect).toHaveBeenLastCalledWith('cart');
  fireEvent.click(screen.getByTestId('pos-tab-products'));
  expect(onSelect).toHaveBeenLastCalledWith('products');
  expect(onSelect).toHaveBeenCalledTimes(2);
});

test('the count beats when the same cart changes, and not when another cart comes to the front', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  try {
    const bar = (cartId: string, cartCount: number) => <PosPhoneTabBar active="products" onSelect={() => {}} cartId={cartId} cartCount={cartCount} />;
    // The badge is the count's grandparent: the number sits in its own layer.
    const badge = () => screen.getByTestId('pos-tab-cart-count').parentElement!.parentElement!.style.transform;
    const step = () => act(() => { vi.advanceTimersByTime(64); });
    const view = render(bar('cart-1', 1));
    const rest = badge();
    view.rerender(bar('cart-2', 4));
    step();
    expect(badge()).toBe(rest);
    expect(screen.getByTestId('pos-tab-cart-count').textContent).toBe('4');
    view.rerender(bar('cart-2', 5));
    step();
    expect(badge()).not.toBe(rest);
    expect(screen.getByRole('tab', { name: 'Cart, 5' })).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('a parked cart comes back line by line with the badge at rest, and the next add beats', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === CATALOGUE_VIEW_KEY ? JSON.stringify({ browseBy: 'all' }) : null, setItem: () => {}, removeItem: () => {} });
  try {
    const badge = () => screen.getByTestId('pos-tab-cart-count').parentElement!.parentElement!.style.transform;
    let seen: { count: string | null; transform: string }[] = [];
    const see = () => { seen.push({ count: cartTabCount(), transform: badge() }); };
    const play = () => { for (let frame = 0; frame < 125; frame += 1) { act(() => { vi.advanceTimersByTime(16); }); see(); } };
    // The profiler sees every commit, so the renders between two lines count too.
    render(<Profiler id="till" onRender={see}><SaleScreen connector={createWooCommerceConnector()} currency={stores[0].currency}
      products={products} storeSettings={noTaxSettings} storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} /></Profiler>);
    const rest = badge();
    fireEvent.click(productsPane().getByText('Espresso'));
    fireEvent.click(productsPane().getByText('Cold Brew'));
    openCartTab();
    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    play();
    expect(seen.at(-1)).toEqual({ count: 'New', transform: rest });
    seen = [];
    await resumeFromList();
    play();
    expect([...new Set(seen.map(({ count }) => count))]).toEqual(['New', '1', '2']);
    expect(seen.filter(({ transform }) => transform !== rest)).toEqual([]);
    fireEvent.click(productsPane().getByText('Espresso'));
    play();
    expect(cartTabCount()).toBe('3');
    expect(seen.some(({ transform }) => transform !== rest)).toBe(true);
  } finally {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
}, 20_000);
