import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { memoryStorage } from './memory-storage';

// v2 device.ts: two columns from 768 wide AND 480 tall; anything smaller gets the phone tabs.
const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

const innerHeight = window.innerHeight;

// useIsWide reads window.innerHeight on web, so a window size sets both it and the mocked dimensions.
function windowOf(width: number, height: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  window.innerHeight = height;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.innerHeight = innerHeight;
});

function expectColumns() {
  expect(screen.getByTestId('pos-products-panel')).toBeTruthy();
  expect(screen.getByTestId('pos-cart-panel')).toBeTruthy();
  expect(screen.queryByTestId('pos-pane-products')).toBeNull();
}

function expectPhoneTabs() {
  expect(screen.getByTestId('pos-pane-products')).toBeTruthy();
  expect(screen.queryByTestId('pos-products-panel')).toBeNull();
}

test('B1: 800 × 600 shows products and cart side by side', () => {
  windowOf(800, 600);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectColumns();
});

test('B2: 768 × 480, the boundary itself, shows the two columns', () => {
  windowOf(768, 480);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectColumns();
});

test('B3: 767 × 800 shows the phone tabs', () => {
  windowOf(767, 800);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});

test('B4: 844 × 390, a phone on its side, shows the phone tabs', () => {
  windowOf(844, 390);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});
