import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { wedgeRule, type CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { SCAN_SETTINGS_KEY } from '../lib/scan/scan-settings';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { openLineQuantity } from './cart-line-helpers';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { cartTabCount } from './phone-tabs-helpers';

// v2 packages/core/src/screens/main/pos/products/use-barcode.ts:115-117: "The POS section owns scans (#1438 ruling)",
// useBarcodeDetection({ isActive: posSectionActive }). The web stack keeps the till mounted (display none) under a
// pushed screen, so the till claims the wedge only while its route shows (app/catalogue.tsx passes scanActive).

const ESPRESSO = '2000000000015';

const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
};

function width(value: number) {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: value, height: 800, scale: 1, fontScale: 1 });
}

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  const data = new Map([[CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The screen pushed over the till (Settings > Barcode Scanning, Products, Orders): it claims the wedge itself. */
function Area({ onScan }: { onScan(code: string): void }) {
  useWedgeScanner(onScan, true);
  return null;
}

function wedge(code: string) {
  vi.useFakeTimers();
  try {
    act(() => {
      for (const key of [...code, 'Enter']) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      }
    });
  } finally {
    vi.useRealTimers();
  }
}

test('a remount across the split width under a pushed screen does not take the wedge back', () => {
  width(1000);
  const area = vi.fn();
  const view = render(<><SaleScreen {...props} scanActive={false} /><Area onScan={area} /><PortalHost /></>);
  expect(screen.queryByTestId('pos-pane-products')).toBeNull();
  // Crossing 900 px moves the catalogue from the split's products panel into the phone pane: it remounts.
  width(600);
  view.rerender(<><SaleScreen {...props} scanActive={false} /><Area onScan={area} /><PortalHost /></>);
  expect(screen.getByTestId('pos-pane-products')).not.toBeNull();
  wedge(ESPRESSO);
  expect(area.mock.calls).toEqual([[ESPRESSO]]);
  expect(cartTabCount()).toBe('New');
});

test('while the till route shows, a scan rings up on the till', () => {
  render(<><SaleScreen {...props} scanActive={true} /><PortalHost /></>);
  wedge(ESPRESSO);
  expect(cartTabCount()).toBe('1');
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

test('the split-tender claim stays off while the till is hidden', async () => {
  width(900);
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const area = vi.fn();
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <Area onScan={area} />
        <OrderStoreReady />
        <SaleScreen {...props} multiplePayments={true} scanActive={false} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  // Checkout starts the two-pane tender: its claim would push on top of the Area's here.
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(within(screen.getByTestId('pos-cart-panel')).getByTestId('checkout-ledger-pane')).not.toBeNull();
  wedge(ESPRESSO);
  expect(area.mock.calls).toEqual([[ESPRESSO]]);
  expect(screen.getByTestId('checkout-ledger-remaining').textContent).toBe('$3.00');
});

test('returning to the till gives it the wedge back once the pushed screen unmounts', () => {
  const area = vi.fn();
  const view = render(<><SaleScreen {...props} scanActive={false} /><Area onScan={area} /><PortalHost /></>);
  view.rerender(<><SaleScreen {...props} scanActive={true} /><PortalHost /></>);
  wedge(ESPRESSO);
  expect(area).not.toHaveBeenCalled();
  expect(cartTabCount()).toBe('1');
});

test('a scan while a cart line\'s quantity keypad is open rings up once and types nothing into the line', () => {
  width(1000);
  render(<><SaleScreen {...props} scanActive={true} /><PortalHost /></>);
  fireEvent.click(screen.getByText('Cold Brew'));
  openLineQuantity('Cold Brew');
  expect(screen.getByTestId('quantity-popover').contains(document.activeElement)).toBe(true);
  vi.useFakeTimers();
  try {
    // One act per key: the keypad closes partway through the code, and the focus moves with it.
    for (const key of [...ESPRESSO, 'Enter']) {
      act(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      });
    }
    // The keypad swallows the rest of a burst until 150 ms after its last key.
    act(() => { vi.advanceTimersByTime(200); });
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getAllByLabelText(/^Edit quantity of /).map(line => [line.getAttribute('aria-label'), line.textContent]))
    .toEqual([['Edit quantity of Espresso', '1'], ['Edit quantity of Cold Brew', '1']]);
});

/** Each key goes down and up on what has the focus at that moment, `gapMs` apart; then the 150 ms end of a scan passes. */
function typeKeys(keys: string[], gapMs = 5) {
  vi.useFakeTimers();
  try {
    for (const key of keys) {
      for (const type of ['keydown', 'keyup']) {
        act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); });
      }
      act(() => { vi.advanceTimersByTime(gapMs); });
    }
    act(() => { vi.advanceTimersByTime(200); });
  } finally {
    vi.useRealTimers();
  }
}

const quantities = () => screen.getAllByLabelText(/^Edit quantity of /).map(line => [line.getAttribute('aria-label'), line.textContent]);
const BOTH_ONCE = [['Edit quantity of Espresso', '1'], ['Edit quantity of Cold Brew', '1']];

test('a scan while a table row has the focus never presses that row (#795)', () => {
  width(1000);
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all', view: 'table' }));
  render(<><SaleScreen {...props} scanActive={true} /><PortalHost /></>);
  const row = screen.getByTestId('product-row-84');
  fireEvent.click(row);
  act(() => row.focus());
  expect(document.activeElement).toBe(row);
  const pressed: string[] = [];
  const listen = (event: KeyboardEvent) => { pressed.push(event.key); };
  document.addEventListener('keydown', listen);
  typeKeys([...ESPRESSO, 'Enter']);
  document.removeEventListener('keydown', listen);
  expect(quantities()).toEqual(BOTH_ONCE);
  // With no keypad open the scan sends no Escape, which would close a menu or a dialog of the app.
  expect(pressed).toEqual([...ESPRESSO]);
});

/** Cold Brew in the cart, and Espresso with a four-digit code: too short for the keypad's own scan guard. */
function openShortCodeTill() {
  width(1000);
  localStorage.setItem(SCAN_SETTINGS_KEY, JSON.stringify({ threshold: 24, minChars: 4, prefix: '', suffix: '' }));
  const coded = products.map(product => product.id === 80 ? { ...product, global_unique_id: '4711' } : product);
  render(<><SaleScreen {...props} products={coded} scanActive={true} /><PortalHost /></>);
  fireEvent.click(screen.getByText('Cold Brew'));
}

test.each([
  { end: 'Enter', keys: [...'4711', 'Enter'] },
  { end: 'no Enter', keys: [...'4711'] },
])('a four-digit scan with $end closes the quantity keypad and types nothing into the line (#794)', ({ keys }) => {
  openShortCodeTill();
  openLineQuantity('Cold Brew');
  expect(screen.getByTestId('quantity-popover').contains(document.activeElement)).toBe(true);
  typeKeys(keys);
  expect(screen.queryByTestId('quantity-popover-keypad')).toBeNull();
  expect(quantities()).toEqual(BOTH_ONCE);
});

test('a four-digit scan closes the price keypad and leaves the line at its price (#794)', () => {
  openShortCodeTill();
  const price = () => screen.getByLabelText('Edit price of Cold Brew').textContent;
  const before = price();
  fireEvent.click(screen.getByLabelText('Edit price of Cold Brew'));
  expect(screen.getByTestId('price-popover').contains(document.activeElement)).toBe(true);
  typeKeys([...'4711', 'Enter']);
  expect(screen.queryByTestId('price-popover-keypad')).toBeNull();
  expect(quantities()).toEqual(BOTH_ONCE);
  expect(price()).toBe(before);
});

test('a quantity typed by hand on the open keypad still applies with Enter (#794)', () => {
  openShortCodeTill();
  openLineQuantity('Cold Brew');
  typeKeys([...'4711', 'Enter'], 100);
  expect(screen.queryByTestId('quantity-popover-keypad')).toBeNull();
  expect(quantities()).toEqual([['Edit quantity of Cold Brew', '4711']]);
});

test('a four-digit scan closes the quantity keypad before its Enter (6.60.0)', () => {
  openShortCodeTill();
  openLineQuantity('Cold Brew');
  expect(screen.getByTestId('quantity-popover').contains(document.activeElement)).toBe(true);
  vi.useFakeTimers();
  const press = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  });
  for (const key of '4711') press(key);
  const keypadBeforeEnter = screen.queryByTestId('quantity-popover-keypad');
  press('Enter');
  // The closed keypad swallows keys for 150 ms: let that end before the next test.
  act(() => { vi.advanceTimersByTime(200); });
  expect(keypadBeforeEnter).toBeNull();
  expect(quantities()).toEqual(BOTH_ONCE);
});

test('the keypads\' scan rule follows this till\'s settings without a render, until the scanner unmounts (6.60.0)', () => {
  const view = render(<Area onScan={() => {}} />);
  expect(wedgeRule()).toMatchObject({ threshold: 24, minChars: 8 });
  localStorage.setItem(SCAN_SETTINGS_KEY, JSON.stringify({ threshold: 40, minChars: 5, prefix: '', suffix: '' }));
  expect(wedgeRule()).toMatchObject({ threshold: 40, minChars: 5 });
  view.unmount();
  expect(wedgeRule()).toMatchObject({ threshold: 24, minChars: 8 });
});

const FADING_KEYPAD = <div style={{ pointerEvents: 'none' }}><div data-testid="quantity-popover-keypad" /></div>;
const OPEN_KEYPAD = <div><div data-testid="price-popover-keypad" /></div>;

/** What happened during `run`, in order: every Escape on the page, and what `run` logs itself. */
function logWithEscapes(run: (log: string[]) => void) {
  const log: string[] = [];
  const listen = (event: KeyboardEvent) => { if (event.key === 'Escape') log.push('Escape'); };
  // An open library keypad stops its Escape in the capture phase.
  document.addEventListener('keydown', listen, true);
  try {
    run(log);
  } finally {
    document.removeEventListener('keydown', listen, true);
  }
  return log;
}

test.each([
  { page: 'only a keypad that is fading out', keypads: FADING_KEYPAD, expected: [ESPRESSO] },
  { page: 'a keypad fading out and another one open', keypads: <>{FADING_KEYPAD}{OPEN_KEYPAD}</>, expected: ['Escape', ESPRESSO] },
])('a scan with $page sends Escape only to an open keypad (#794)', ({ keypads, expected }) => {
  expect(logWithEscapes(log => {
    render(<>{keypads}<Area onScan={code => log.push(code)} /></>);
    wedge(ESPRESSO);
  })).toEqual(expected);
});

test('a scan whose scanner lost the claim before the scan ended sends no Escape (#794)', () => {
  const next = vi.fn();
  vi.useFakeTimers();
  expect(logWithEscapes(log => {
    const first = <Area onScan={code => log.push(code)} />;
    const view = render(<>{OPEN_KEYPAD}{first}</>);
    act(() => {
      for (const key of ESPRESSO) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(5);
      }
    });
    view.rerender(<>{OPEN_KEYPAD}{first}<Area onScan={next} /></>);
    act(() => { vi.advanceTimersByTime(200); });
  })).toEqual([]);
  expect(next).not.toHaveBeenCalled();
});
