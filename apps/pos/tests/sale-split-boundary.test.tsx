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

// The till's two columns from 900 wide AND 480 tall (v2's 480 height rule, the app's recorded 900 width); anything
// smaller gets the phone tabs.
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

test('B1: 1024 × 600 shows products and cart side by side', () => {
  windowOf(1024, 600);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectColumns();
});

test('B2: 900 × 480, the boundary itself, shows the two columns', () => {
  windowOf(900, 480);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectColumns();
});

test('B3: 899 × 800 shows the phone tabs (the 900 width)', () => {
  windowOf(899, 800);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});

test('B4: 932 × 430, a large phone on its side, shows the phone tabs', () => {
  windowOf(932, 430);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});

test('B5: 1280 × 479 shows the phone tabs (the 480 height)', () => {
  windowOf(1280, 479);
  render(<><SaleScreen {...props} /><PortalHost /></>);
  expectPhoneTabs();
});
