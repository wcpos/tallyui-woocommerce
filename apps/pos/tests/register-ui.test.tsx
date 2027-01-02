import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { formatClosureDate, type CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { RegisterControls } from '../components/register-controls';
import { SaleScreen } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { parkedCartMigrationStrategies, parkedCartSchema, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { pressChord } from '../lib/sale/till-chords';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash } from './tender-helpers';
import { openRegisterPanel, sessionsOff, toggleRegisterSessions } from './cart-head-helpers';
import { parkedTabs } from './open-orders-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { REGISTER_SESSIONS_KEY } from '../lib/register/register-setting';
import { cartPane, openCartTab, openProductsTab } from './phone-tabs-helpers';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { classesOf } from './classes-of';

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  sessionsOff();
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => { cleanup(); dismissToast(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function setup(online?: OnlineStatus, parkedCarts?: ParkedCartCollection) {
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const tree = (
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <RegisterProvider>
          <Probe />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
            onSwitchCashier={async () => null} cashiers={[]} parkedCarts={parkedCarts} />
          <PortalHost />
        </RegisterProvider>
      </OutboxProvider>
    </SessionProvider>
  );
  render(online ? <OnlineStatusContext.Provider value={{ status: online }}>{tree}</OnlineStatusContext.Provider> : tree);
  await waitFor(() => expect(register.boundRegisterId).not.toBeNull());
  if (!outbox.enabled || !outbox.orders) throw new Error('Order store not ready');
  return { get register() { return register; }, orders: outbox.orders, send };
}

async function payCash() {
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}

test.each([900, 390])('Offline shows once, in the bar\'s own pill, with sessions off and on at width %s', async width => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  await setup('online-website-unavailable');
  expect(screen.getByTestId('register-bar-pill').textContent).toBe('Offline');
  if (width < 900) {
    fireEvent.click(screen.getByText('Espresso'));
    openCartTab();
  }
  await toggleRegisterSessions();
  await screen.findByTestId('open-register-card');
  // One pill in the window, the bar's: the cart draws no register row of its own.
  expect(screen.getAllByTestId('register-bar-pill').map(pill => pill.textContent)).toEqual(['Offline']);
  expect(within(screen.getByTestId('register-bar-shell')).getByTestId('register-bar-pill')).not.toBeNull();
  if (width < 900) {
    openProductsTab();
    expect(screen.getAllByTestId('register-bar-pill').map(pill => pill.textContent)).toEqual(['Offline']);
  }
});

test('sessions saved off: no register UI and the cart completes a cash sale', async () => {
  const app = await setup();
  // The switch sits in Cart Settings, not under the cart.
  expect(screen.queryByRole('switch', { name: 'Use register sessions' })).toBeNull();
  fireEvent.click(screen.getByTestId('cart-settings-button'));
  expect(within(screen.getByTestId('cart-settings')).getByRole('switch', { name: 'Use register sessions' })
    .getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByTestId('ui-settings-close'));
  expect(screen.queryByTestId('register-bar-pill')).toBeNull();
  expect(screen.queryByTestId('open-register-card')).toBeNull();
  await payCash();
  await waitFor(() => expect(app.send).toHaveBeenCalledTimes(1));
  expect((await app.orders.find().exec())[0].toJSON()).not.toHaveProperty('sessionId');
}, 20_000);

test.each([900, 390])('the switch enables the register and replaces the cart at width %s', async width => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  const app = await setup();
  if (width < 900) {
    fireEvent.click(screen.getByText('Espresso'));
    openCartTab();
  }
  fireEvent.click(screen.getByTestId('cart-settings-button'));
  const settings = within(screen.getByTestId('cart-settings'));
  expect(settings.getByText('Register sessions')).not.toBeNull();
  expect(settings.getByText('A session starts with a counted float, records cash paid in and out, and closes with a count that shows any difference.')).not.toBeNull();
  const toggle = settings.getByRole('switch', { name: 'Use register sessions' });
  fireEvent.click(toggle);
  expect(app.register.setting).toBe(true);
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  expect(within(screen.getByTestId('register-bar-shell')).getByTestId('register-bar-pill').textContent).toBe('Register closed');
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
});

test("the register panel is v2's right-hand sheet, names the store and opener, and prints an X-report", async () => {
  let printed: string | null | undefined;
  const print = vi.fn(() => { printed = screen.queryByTestId('closure-print-document')?.textContent ?? null; });
  vi.stubGlobal('print', print);
  const app = await setup();
  await toggleRegisterSessions();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  await act(async () => {});
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await openRegisterPanel();
  expect(classesOf('register-panel')).toContain('right-0');
  expect(classesOf('register-panel')).toContain('border-l');
  expect(screen.getByTestId('register-panel-description').textContent).toContain(stores[0].name);
  expect(screen.getByTestId('register-panel-description').textContent).toContain('Paul');
  expect(screen.getByTestId('register-panel-opened-by')).not.toBeNull();
  fireEvent.click(screen.getByTestId('register-panel-print'));
  expect(await screen.findByTestId('register-panel-print-sheet')).not.toBeNull();
  expect((await screen.findByTestId('closure-print-document')).textContent).toContain('X report');
  expect(print).not.toHaveBeenCalled();
  const preview = screen.getByTestId('closure-preview-document');
  expect(preview.textContent).toContain('X report');
  expect(preview.textContent).toContain('Paul');
  expect(getComputedStyle(preview).display).not.toBe('none');
  expect(preview.hasAttribute('data-print')).toBe(false);
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(printed).toContain('X report');
  expect(printed).toContain('Paul');
  await waitFor(() => expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print again'));
  expect(screen.getByTestId('register-panel-print-sheet')).not.toBeNull();
  expect(screen.getByTestId('closure-print-document')).not.toBeNull();
}, 20_000);

test('the X-report preview and printed document agree apart from the Printed line', async () => {
  let printed: (string | null)[] = [];
  vi.stubGlobal('print', () => {
    printed = Array.from(screen.getByTestId('closure-print-document').children, line => line.textContent);
  });
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  await setup();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-print'));
  const preview = Array.from((await screen.findByTestId('closure-preview-document')).children, line => line.textContent);
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await waitFor(() => expect(printed.length).toBeGreaterThan(0));
  expect(preview.filter(line => !line?.startsWith('Printed:'))).toEqual(printed.filter(line => !line?.startsWith('Printed:')));
}, 20_000);

test("closing the X-report's sheet takes its print document away", async () => {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  await setup();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-print'));
  await screen.findByTestId('closure-print-document');
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
}, 20_000);

test('closing the X-report leaves the register panel open and reopening resets the print button', async () => {
  vi.stubGlobal('print', vi.fn());
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  await setup();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-print'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print again'));
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('register-panel-print-sheet')).toBeNull());
  expect(screen.getByTestId('register-panel')).not.toBeNull();
  fireEvent.click(screen.getByTestId('register-panel-print'));
  expect((await screen.findByTestId('print-sheet-print')).textContent).toBe('Print X-report');
}, 20_000);

test("closing the X-report's sheet right after Print cancels that print; the next one prints once", async () => {
  const print = vi.fn();
  vi.stubGlobal('print', print);
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  await setup();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  await openRegisterPanel();
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  fireEvent.click(await screen.findByTestId('register-panel-print'));
  // The print's timer cannot run between two synchronous events.
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  fireEvent.click(screen.getByTestId('print-sheet-close'));
  await settle();
  expect(screen.queryByTestId('register-panel-print-sheet')).toBeNull();
  expect(print).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('register-panel-print'));
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await settle();
  expect(print).toHaveBeenCalledTimes(1);
}, 20_000);

test.each([
  ['throws', () => { throw new Error('blocked'); }, 'The report did not print: blocked'],
  ['is missing', undefined, 'This browser cannot open the print dialog.'],
])('the X-report sheet: a window.print that %s leaves the first label and says why; a print that ran says Print again', async (_, broken, title) => {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  await setup();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-print'));
  dismissToast();
  vi.stubGlobal('print', broken);
  fireEvent.click(await screen.findByTestId('print-sheet-print'));
  await waitFor(() => expect(getToasts()).toEqual([expect.objectContaining({ title, type: 'error' })]));
  await act(async () => {});
  expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print X-report');
  expect(screen.getByTestId('closure-print-document')).not.toBeNull();
  dismissToast();
  const print = vi.fn();
  vi.stubGlobal('print', print);
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await waitFor(() => expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print again'));
  expect(print).toHaveBeenCalledTimes(1);
  expect(getToasts()).toEqual([]);
}, 20_000);

test('open, pay out, sell, count and close, then reuse the counted float', async () => {
  const app = await setup();
  await toggleRegisterSessions();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  // The open's render comes from the session subscription, outside act, and RNW's Pressable takes its new onPress in a
  // passive effect: under CI load a tile tapped now still holds the closed till's refusal. The empty act waits a task.
  await act(async () => {});
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-paid-out'));
  fireEvent.change(await screen.findByTestId('movement-amount'), { target: { value: '20.00' } });
  fireEvent.change(screen.getByTestId('movement-reason'), { target: { value: 'Milk' } });
  fireEvent.click(screen.getByTestId('movement-confirm'));
  await waitFor(() => expect(within(screen.getByTestId('register-panel-expected')).getByText('$80.00')).not.toBeNull());
  await waitFor(() => expect(screen.queryByTestId('movement-confirm')).toBeNull());
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  await payCash();
  await openRegisterPanel();
  await waitFor(() => expect(screen.getByTestId('register-panel-session-sales').textContent).toContain('1 sale'));
  expect(within(screen.getByTestId('register-panel-expected')).getByText('$83.00')).not.toBeNull();
  fireEvent.click(screen.getByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '83.00' } });
  expect(screen.queryByTestId('cart-checkout')).toBeNull();
  fireEvent.click(screen.getByTestId('count-close'));
  expect((await screen.findByTestId('closure-title')).textContent).toBe('Closure #1 written');
  expect(screen.getByTestId('closure-counted-cash').textContent).toBe('$83.00');
  expect(screen.getByTestId('closure-expected-cash').textContent).toBe('$83.00');
  expect(screen.getByTestId('closure-variance-cash').textContent).toBe('$0.00');
  expect(screen.getByTestId('closure-print')).not.toBeNull();
  fireEvent.click(screen.getByTestId('closure-done'));
  await waitFor(() => expect(screen.queryByTestId('closure-sheet')).toBeNull());
  expect(screen.getByTestId('open-register-card')).not.toBeNull();
  expect((screen.getByTestId('open-register-amount') as HTMLInputElement).value).toBe('83.00');
}, 20_000);

/** RegisterControls by itself: SaleScreen always controls the panel. */
async function setupControls(panel: { panelOpen?: boolean; onPanelOpenChange?: (open: boolean) => void } = {}) {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  let register!: ReturnType<typeof useRegister>;
  function Probe() { register = useRegister(); return null; }
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send: vi.fn() })} storage={getRxStorageMemory()}>
        <RegisterProvider>
          <Probe />
          <RegisterControls currency="USD" storeName={stores[0].name} cartEmpty {...panel}>{null}</RegisterControls>
          <PortalHost />
        </RegisterProvider>
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByTestId('open-register-card');
  return { get register() { return register; } };
}

/** Opens the till on $100.00 and closes it once on `counted`, and leaves its closure sheet: the opening card is back with its last closure. */
async function closeOnce(app: Awaited<ReturnType<typeof setupControls>>, counted = '100.00') {
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await act(async () => { await app.register.actions.startCounting(); });
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: counted } });
  fireEvent.click(screen.getByTestId('count-close'));
  fireEvent.click(await screen.findByTestId('closure-done'));
  await waitFor(() => expect(screen.queryByTestId('closure-sheet')).toBeNull());
  const row = await screen.findByTestId('open-register-last-closure');
  await act(async () => {});
  return row;
}

test('the last closure on the opening card opens the register panel, which shows it', async () => {
  const row = await closeOnce(await setupControls());
  expect(row.getAttribute('role')).toBe('button');
  expect(screen.queryByTestId('register-panel')).toBeNull();
  fireEvent.click(row);
  expect(within(await screen.findByTestId('register-panel')).getByTestId('register-panel-last-closure').textContent).toContain('Closure 1');
}, 20_000);

test('a press on the last closure asks a parent that controls the panel to open it', async () => {
  const onPanelOpenChange = vi.fn();
  const row = await closeOnce(await setupControls({ panelOpen: false, onPanelOpenChange }));
  onPanelOpenChange.mockClear();
  fireEvent.click(row);
  expect(onPanelOpenChange.mock.calls).toEqual([[true]]);
}, 20_000);

test('a register that was never closed has no last closure on its opening card', async () => {
  await setupControls();
  expect(screen.queryByTestId('open-register-last-closure')).toBeNull();
}, 20_000);

/** The panel's own row to the last closure, as v2 writes it. */
async function closureRow(app: Awaited<ReturnType<typeof setupControls>>) {
  const { time } = formatClosureDate(app.register.lastClosure!.closed_at, { timezone: app.register.timezone, locale: 'en-US' });
  const row = await within(await screen.findByTestId('register-panel')).findByTestId('register-panel-open-closure');
  expect(row.textContent).toBe(`Closure 1 · Today ${time} · $100.00Exact`);
  expect(within(row).getByTestId('register-panel-closure-result').textContent).toBe('Exact');
  return row;
}

test('0102c U-1: a drawer counted $2.00 below what is expected reads short in the register panel', async () => {
  fireEvent.click(await closeOnce(await setupControls(), '98.00'));
  const row = await within(await screen.findByTestId('register-panel')).findByTestId('register-panel-open-closure');
  expect(within(row).getByTestId('register-panel-closure-result').textContent).toBe('$2.00 short');
}, 20_000);

test('#1008 L-1: the register panel opens the last closure over itself, and Close and Escape each lead back to the panel', async () => {
  const app = await setupControls();
  fireEvent.click(await closeOnce(app));
  const row = await closureRow(app);
  expect(row.getAttribute('role')).toBe('button');
  expect(classesOf('register-panel-open-closure')).toContain('min-h-11');
  expect(screen.queryByTestId('register-panel-closure-note')).toBeNull();
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  for (const leave of [
    () => fireEvent.click(screen.getByTestId('closure-panel-close')),
    () => fireEvent.click(screen.getByTestId('closure-panel-x')),
    () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }),
  ]) {
    fireEvent.click(screen.getByTestId('register-panel-open-closure'));
    expect((await screen.findByTestId('closure-panel-title')).textContent).toBe('Closure 1');
    await act(async () => {});
    leave();
    await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
    expect(screen.getByTestId('register-panel')).not.toBeNull();
  }
}, 20_000);

test('#1008 L-2: with the next session open the panel still opens the last closure', async () => {
  const app = await setupControls();
  fireEvent.click(await closeOnce(app));
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  expect(await screen.findByTestId('register-panel-close')).not.toBeNull();
  fireEvent.click(await closureRow(app));
  expect((await screen.findByTestId('closure-panel-title')).textContent).toBe('Closure 1');
}, 20_000);

test('#1008 L-3: the panel of a register that was never closed has no row and no empty box for it', async () => {
  const app = await setupControls({ panelOpen: true, onPanelOpenChange: () => {} });
  // The library draws no panel at all before the first session.
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  expect(await screen.findByTestId('register-panel')).not.toBeNull();
  expect(screen.queryByTestId('register-panel-open-closure')).toBeNull();
  expect(screen.queryByTestId('register-panel-notices')).toBeNull();
}, 20_000);

const pressKeys = (pad: string, keys: string) => {
  for (const key of keys) fireEvent.click(screen.getByTestId(`${pad}-key-${key}`));
};
const toastTitles = () => getToasts().map(item => item.title);

test('the opening card takes the float from its keypad as from typing, and the open toast names it', async () => {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  const app = await setup();
  const amount = await screen.findByTestId('open-register-amount') as HTMLInputElement;
  fireEvent.change(amount, { target: { value: '150' } });
  const typed = amount.value;
  fireEvent.change(amount, { target: { value: '' } });
  pressKeys('open-register-keypad', '150');
  expect(amount.value).toBe(typed);
  fireEvent.click(screen.getByTestId('open-register-button'));
  await waitFor(() => expect(toastTitles()).toEqual(['✓ Register open · float $150.00']));
  await waitFor(() => expect(app.register.session?.counted_float_minor).toBe(15000));
}, 20_000);

test('only the opening card stands in a scroller of its own, not the open cart or the count', async () => {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  const app = await setup();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(within(screen.getByTestId('open-register-scroll')).getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  expect(screen.queryByTestId('open-register-scroll')).toBeNull();
  await act(async () => {});
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  await screen.findByTestId('count-amount');
  expect(screen.queryByTestId('open-register-scroll')).toBeNull();
}, 20_000);

test("cash paid in by keys raises the drawer's expected amount, and its toast's Undo takes it back", async () => {
  await openRegister();
  await openRegisterPanel();
  render(<Toaster />);
  act(() => dismissToast());
  const expected = () => screen.getByTestId('register-panel-expected').textContent;
  await waitFor(() => expect(expected()).toContain('$100.00'));
  fireEvent.click(screen.getByTestId('register-panel-paid-in'));
  await screen.findByTestId('movement-keypad');
  pressKeys('movement-keypad', '20');
  fireEvent.change(screen.getByTestId('movement-reason'), { target: { value: 'Change' } });
  fireEvent.click(screen.getByTestId('movement-confirm'));
  await waitFor(() => expect(expected()).toContain('$120.00'));
  await waitFor(() => expect(toastTitles()).toEqual(['Paid in $20.00']));
  fireEvent.click(screen.getByTestId('toast-action'));
  await waitFor(() => expect(expected()).toContain('$100.00'));
  expect(getToasts()).toEqual([]);
}, 20_000);

test('a no sale has no amount, so its sheet has no keypad', async () => {
  await openRegister();
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-no-sale'));
  await screen.findByTestId('movement-confirm');
  expect(screen.queryByTestId('movement-keypad')).toBeNull();
}, 20_000);

// The count's notices (v2 register-count.tsx:448-461).
const ONE_UNSYNCED = '1 record not yet on the server — the closure will carry it';
const ONE_OPEN_CART = '1 cart still open · it waits for its cashier';
type App = Awaited<ReturnType<typeof setup>>;

async function openRegister(parkedCarts?: ParkedCartCollection) {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  const app = await setup(undefined, parkedCarts);
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  // As above: a tile tapped before the open's passive effects still holds the closed till's refusal.
  await act(async () => {});
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  return app;
}

async function parkEspresso() {
  fireEvent.click(screen.getByText('Espresso'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  await screen.findByTestId('cart-empty');
}

/** The store does not answer until the returned function is called. */
function holdStore(app: App) {
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const applied = app.send.getMockImplementation()!;
  app.send.mockImplementation(async (...args) => { await answered; return applied(...args); });
  return answer;
}

async function startCount() {
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  await screen.findByTestId('count-amount');
}

const syncStatuses = async (app: App) => (await app.orders.find().exec()).map(order => order.syncStatus);

describe('#1062 cart shortcuts while the cart is hidden', () => {
  let parkedCarts: ParkedCartCollection;
  const stored = async () => (await parkedCarts.find().exec()).map(cart => cart.toJSON());
  beforeEach(async () => {
    addRxPlugin(RxDBMigrationSchemaPlugin);
    const db = await createRxDatabase({ name: `parked_${crypto.randomUUID()}`, storage: getRxStorageMemory(), multiInstance: false });
    await db.addCollections({ parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies } });
    parkedCarts = db.collections.parked_carts as ParkedCartCollection;
    await openRegister(parkedCarts);
  });
  afterEach(async () => { await parkedCarts.database.close(); });

  test.each([['U-6', 'counting'], ['U-8', 'closed']])('%s: Alt+Right and Alt+Left leave both sales parked while %s', async (_id, state) => {
    await parkEspresso();
    await parkEspresso();
    await waitFor(() => expect(parkedTabs()).toHaveLength(2));
    const before = await stored();
    expect(before).toHaveLength(2);
    await startCount();
    if (state === 'closed') {
      fireEvent.change(screen.getByTestId('count-amount'), { target: { value: '100.00' } });
      fireEvent.click(screen.getByTestId('count-close'));
      fireEvent.click(await screen.findByTestId('closure-done'));
      await screen.findByTestId('open-register-card');
    }
    for (const code of ['ArrowRight', 'ArrowLeft']) {
      await act(async () => pressChord(code));
      await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
      expect(await stored()).toEqual(before);
    }
    if (state === 'counting') {
      fireEvent.click(screen.getByTestId('count-back'));
      await screen.findByTestId('cart-empty');
      await act(async () => pressChord('ArrowRight'));
      await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
      expect(await stored()).toHaveLength(1);
      expect(parkedTabs()).toHaveLength(1);
      expect(screen.getByLabelText('Edit quantity of Espresso').textContent).toContain('1');
    }
  }, 20_000);

  test('S: shortcut help disables the cart rows during the count', async () => {
    await parkEspresso();
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    fireEvent.click(screen.getByText('Espresso'));
    await screen.findByLabelText('Edit quantity of Espresso');
    await act(async () => pressChord('Slash'));
    expect(screen.getByTestId('hotkeys-help-row-pos.checkout.open').getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(screen.getByTestId('hotkeys-help-close'));

    await startCount();
    await act(async () => pressChord('Slash'));
    for (const id of ['pos.checkout.open', 'pos.cart.discount', 'pos.cart.void', 'pos.cart.previous', 'pos.cart.next']) {
      expect(screen.getByTestId(`hotkeys-help-row-${id}`).getAttribute('aria-disabled')).toBe('true');
    }
    expect(screen.getByTestId('hotkeys-help-row-pos.help.open').getAttribute('aria-disabled')).not.toBe('true');
  }, 20_000);

  test.each(['KeyN', 'KeyV'])('U-7: %s leaves the open sale alone during the count', async code => {
    fireEvent.click(screen.getByText('Espresso'));
    await screen.findByLabelText('Edit quantity of Espresso');
    const before = await stored();
    expect(before).toEqual([]);
    await startCount();
    await act(async () => pressChord(code));
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
    expect(await stored()).toEqual(before);
    expect(toastTitles()).not.toContain('Order removed');
    fireEvent.click(screen.getByTestId('count-back'));
    expect((await screen.findByLabelText('Edit quantity of Espresso')).textContent).toContain('1');
  }, 20_000);
});

test('the count names one parked cart, and the empty open sale is not one', async () => {
  await openRegister();
  await parkEspresso();
  await startCount();
  expect((await screen.findByTestId('count-open-carts')).textContent).toBe(ONE_OPEN_CART);
  expect(screen.queryByTestId('count-unsynced')).toBeNull();
}, 20_000);

test('the count names two parked carts and the open sale with a product as three', async () => {
  await openRegister();
  await parkEspresso();
  await parkEspresso();
  fireEvent.click(screen.getByText('Espresso'));
  await startCount();
  expect((await screen.findByTestId('count-open-carts')).textContent).toBe('3 carts still open · they wait for their cashier');
}, 20_000);

test('with no cart open and every sale sent the count has no notice, and closes', async () => {
  const app = await openRegister();
  await payCash();
  await waitFor(async () => expect(await syncStatuses(app)).toEqual(['applied']));
  await startCount();
  await act(async () => {});
  expect(screen.queryByTestId('count-unsynced')).toBeNull();
  expect(screen.queryByTestId('count-open-carts')).toBeNull();
  expect(screen.queryByTestId('count-notices')).toBeNull();
  fireEvent.change(screen.getByTestId('count-amount'), { target: { value: '103.00' } });
  fireEvent.click(screen.getByTestId('count-close'));
  expect((await screen.findByTestId('closure-title')).textContent).toBe('Closure #1 written');
}, 20_000);

test('the count names a sale the store has not answered, until it answers', async () => {
  const app = await openRegister();
  const answer = holdStore(app);
  await payCash();
  await startCount();
  expect((await screen.findByTestId('count-unsynced')).textContent).toBe(ONE_UNSYNCED);
  expect(screen.queryByTestId('count-open-carts')).toBeNull();
  answer();
  await waitFor(() => expect(screen.queryByTestId('count-unsynced')).toBeNull());
  expect(screen.queryByTestId('count-notices')).toBeNull();
  expect(await syncStatuses(app)).toEqual(['applied']);
  expect(screen.getByTestId('count-amount')).not.toBeNull();
}, 20_000);

test('the count names only the pending sales of its own session', async () => {
  const app = await openRegister();
  holdStore(app);
  await payCash();
  await waitFor(async () => expect(await syncStatuses(app)).toEqual(['pending']));
  const sold = (await app.orders.findOne().exec())!.toMutableJSON();
  const copy = (changes: Partial<typeof sold>) => {
    const id = crypto.randomUUID();
    return app.orders.insert({ ...sold, id, saleId: id, ...changes });
  };
  await copy({});
  await copy({ sessionId: crypto.randomUUID() });
  await copy({ syncStatus: 'rejected' });
  await startCount();
  await waitFor(() => expect(screen.getByTestId('count-unsynced').textContent)
    .toBe('2 records not yet on the server — the closure will carry them'));
}, 20_000);

test('the count names the unsent sale before the open cart', async () => {
  const app = await openRegister();
  holdStore(app);
  await parkEspresso();
  await payCash();
  await startCount();
  const unsynced = await screen.findByTestId('count-unsynced');
  const carts = screen.getByTestId('count-open-carts');
  expect([unsynced.textContent, carts.textContent]).toEqual([ONE_UNSYNCED, ONE_OPEN_CART]);
  expect(unsynced.compareDocumentPosition(carts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}, 20_000);

test('switching sessions off removes the register UI and allows a sale without a session', async () => {
  const app = await setup();
  await toggleRegisterSessions();
  expect(await screen.findByTestId('open-register-card')).not.toBeNull();
  // The open-register card replaces the cart and its head, so Cart Settings is reached again once a session is open.
  expect(screen.queryByTestId('cart-settings-button')).toBeNull();
  fireEvent.change(screen.getByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  // The open's render comes from the session subscription, outside act, and RNW's Pressable takes its new onPress in a
  // passive effect: under CI load a tile tapped now still holds the closed till's refusal. The empty act waits a task.
  await act(async () => {});
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await toggleRegisterSessions();
  expect(app.register.setting).toBe(false);
  await waitFor(() => expect(app.register.session).toBeNull());
  expect(screen.queryByTestId('register-bar-pill')).toBeNull();
  expect(screen.queryByTestId('open-register-card')).toBeNull();
  expect(screen.queryByTestId('register-panel')).toBeNull();
  expect(screen.queryByTestId('register-count')).toBeNull();
  expect(screen.queryByTestId('closure-sheet')).toBeNull();
  await payCash();
  await waitFor(() => expect(app.send).toHaveBeenCalledTimes(1));
  expect((await app.orders.find().exec())[0].toJSON()).not.toHaveProperty('sessionId');
}, 20_000);

test('phone (B12): with sessions on and the register open, the Cart tab has one menu button and one bar, with no register row under it', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  await setup();
  openCartTab();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  expect(screen.getAllByTestId('pos-drawer-open-button')).toHaveLength(1);
  expect(screen.getAllByTestId('register-bar-shell')).toHaveLength(1);
  expect(cartPane().queryByTestId('register-bar')).toBeNull();
  expect(screen.queryByText('Register ›')).toBeNull();
  await openRegisterPanel();
  expect(await screen.findByTestId('register-panel')).not.toBeNull();
}, 20_000);
