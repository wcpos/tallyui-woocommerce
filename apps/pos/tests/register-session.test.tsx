import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { getBoundRegisterId, readRegister, RegisterSaleSavingError, RegisterSessionClosedError, RegisterTenderInProgressError, type CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { REGISTER_SESSIONS_DEFAULT, REGISTER_SESSIONS_KEY, useRegisterSessionsSetting } from '../lib/register/register-setting';
import { dismissToast } from '../lib/toast/toast';
import { sessionsOff } from './cart-head-helpers';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { parkedTabs } from './open-orders-helpers';
import { takeCash, takeLeg } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';

vi.mock('@tallyui/components', async importOriginal => ({
  ...await importOriginal<typeof import('@tallyui/components')>(),
  RegisterColumn: ({ children }: { children: import('react').ReactNode }) => children,
}));

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => { act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function setup(options: { multiplePayments?: boolean } = {}) {
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <RegisterProvider>
          <Probe />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            multiplePayments={options.multiplePayments}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} />
          <PortalHost />
          <Toaster />
        </RegisterProvider>
      </OutboxProvider>
    </SessionProvider>,
  );
  expect(register.enabled).toBe(false);
  expect(register.session).toBeNull();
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

test('sessions saved off: cash completes, stores and sends without a sessionId', async () => {
  sessionsOff();
  const app = await setup();
  expect(app.register.setting).toBe(false);
  expect(app.register.enabled).toBe(false);
  await payCash();
  await waitFor(() => expect(app.send).toHaveBeenCalledTimes(1));
  const rows = await app.orders.find().exec();
  expect(rows).toHaveLength(1);
  expect(rows[0].toJSON()).not.toHaveProperty('sessionId');
  expect(app.send.mock.calls[0][0][0].payload).not.toHaveProperty('sessionId');
}, 20_000);

test('sessions on: Cash refuses without an open session and the sale waits in the strip (#1057)', async () => {
  const app = await setup();
  expect(app.register.setting).toBe(true);
  expect(app.register.enabled).toBe(true);
  // The gate refuses an add to a closed till, so the line goes in with sessions off, then they come back on.
  act(() => app.register.setSetting(false));
  fireEvent.click(screen.getByText('Espresso'));
  act(() => app.register.setSetting(true));
  expect(app.register.enabled).toBe(true);
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect(within(await screen.findByTestId('warning-toast')).getByText('Open the register to take payment.')).not.toBeNull();
  await waitFor(() => expect(parkedTabs().map(tab => tab.textContent)).toEqual([expect.stringContaining('$3.00')]));
  expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  expect(await app.orders.find().exec()).toEqual([]);
  expect(app.send).not.toHaveBeenCalled();
});

test('an opened session stamps the cash sale and envelope and still shows its receipt', async () => {
  const app = await setup();
  expect(app.register.setting).toBe(true);
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  const sessionId = app.register.session!.id;
  expect(app.register.session).toMatchObject({ counted_float_minor: 10000, opened_by: '2', register_id: app.register.boundRegisterId });
  const doc = await readRegister(app.orders.database.collections.register_sessions);
  expect(app.register.boundRegisterId).toBe(doc!.id);
  expect(getBoundRegisterId(doc, app.orders.database.name)).toBe(doc!.id);
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-keypad');
  await expect(app.register.actions.startCounting()).rejects.toBeInstanceOf(RegisterTenderInProgressError);
  await takeCash(1000);
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await waitFor(() => expect(app.send).toHaveBeenCalledTimes(1));
  const rows = await app.orders.find().exec();
  expect(rows).toHaveLength(1);
  expect(rows[0].toJSON()).toMatchObject({ sessionId, registerId: 'web' });
  expect(app.send.mock.calls[0][0]).toEqual([expect.objectContaining({ type: 'order.create', payload: expect.objectContaining({ sessionId }) })]);
}, 20_000);

test.each(['startCounting', 'closeSession'])('row 39: %s explains how to clear the payment', async action => {
  const app = await setup();
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-keypad');
  const { actions } = app.register;
  const attempt = action === 'startCounting' ? actions.startCounting() : actions.closeSession({ counted: { cash: 10000 } });
  await expect(attempt).rejects.toBeInstanceOf(RegisterTenderInProgressError);
  await expect(attempt).rejects.toHaveProperty('message', 'Finish the open sale or cancel its payment first.');
});

test.each(['startCounting', 'closeSession'])('row 40: %s keeps the sale saving message', async action => {
  const app = await setup();
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  act(() => app.register.bindLiveSale(() => ({ takenLegs: [], saving: true })));
  const { actions } = app.register;
  const attempt = action === 'startCounting' ? actions.startCounting() : actions.closeSession({ counted: { cash: 10000 } });
  await expect(attempt).rejects.toBeInstanceOf(RegisterSaleSavingError);
  await expect(attempt).rejects.toHaveProperty('message', new RegisterSaleSavingError().message);
});

test.each(['empty cart', 'unpaid line'])('row 41: counting starts with an %s', async cart => {
  const app = await setup();
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  if (cart === 'unpaid line') fireEvent.click(screen.getByText('Espresso'));
  await act(async () => { await app.register.actions.startCounting(); });
  await waitFor(() => expect(app.register.session?.status).toBe('counting'));
});

test.each(['startCounting', 'closeSession'])('row 42: %s preserves the register write error and its message', async action => {
  const app = await setup();
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  const session = await app.orders.database.collections.register_sessions.findOne(app.register.session!.id).exec();
  const error = new RegisterSessionClosedError();
  vi.spyOn(session!, 'incrementalModify').mockRejectedValueOnce(error);
  const { actions } = app.register;
  const attempt = action === 'startCounting' ? actions.startCounting() : actions.closeSession({ counted: { cash: 10000 } });
  await expect(attempt).rejects.toBe(error);
  await expect(attempt).rejects.toHaveProperty('message', new RegisterSessionClosedError().message);
});

test("the open session's expected cash counts a cash leg taken in the live sale", async () => {
  const app = await setup({ multiplePayments: true });
  await act(async () => { await app.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await waitFor(() => expect(app.register.expected.cash).toBe(10000));
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  await takeLeg(200);
  await waitFor(() => expect(app.register.expected.cash).toBe(10200));
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  expect(app.send).not.toHaveBeenCalled();
}, 20_000);

test('no saved choice reads as on, the default', () => {
  expect(REGISTER_SESSIONS_DEFAULT).toBe(true);
  expect(localStorage.getItem(REGISTER_SESSIONS_KEY)).toBeNull();
  expect(renderHook(useRegisterSessionsSetting).result.current[0]).toBe(true);
});

test("a saved 'true' reads as on", () => {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'true');
  expect(renderHook(useRegisterSessionsSetting).result.current[0]).toBe(true);
});

test("a saved 'false' reads as off and stays off after a remount", () => {
  localStorage.setItem(REGISTER_SESSIONS_KEY, 'false');
  const first = renderHook(useRegisterSessionsSetting);
  expect(first.result.current[0]).toBe(false);
  first.unmount();
  expect(renderHook(useRegisterSessionsSetting).result.current[0]).toBe(false);
  expect(localStorage.getItem(REGISTER_SESSIONS_KEY)).toBe('false');
});

test("switching off stores 'false', and a fresh hook reads it back", () => {
  const first = renderHook(useRegisterSessionsSetting);
  act(() => first.result.current[1](false));
  expect(first.result.current[0]).toBe(false);
  expect(localStorage.getItem(REGISTER_SESSIONS_KEY)).toBe('false');
  first.unmount();
  const fresh = renderHook(useRegisterSessionsSetting);
  expect(fresh.result.current[0]).toBe(false);
  act(() => fresh.result.current[1](true));
  expect(localStorage.getItem(REGISTER_SESSIONS_KEY)).toBe('true');
});

test.each(['missing', 'throwing'])('unavailable storage (%s) reads as on, and the switch still follows the cashier', kind => {
  vi.stubGlobal('localStorage', kind === 'missing' ? undefined : {
    getItem: () => { throw new Error('unavailable'); },
    setItem: () => { throw new Error('unavailable'); },
  });
  const hook = renderHook(useRegisterSessionsSetting);
  expect(hook.result.current[0]).toBe(true);
  act(() => hook.result.current[1](false));
  expect(hook.result.current[0]).toBe(false);
  act(() => hook.result.current[1](true));
  expect(hook.result.current[0]).toBe(true);
});

test('with setItem throwing, switching off gives off and switching on gives on for the life of the hook', () => {
  const setItem = vi.fn(() => { throw new Error('quota'); });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem });
  const hook = renderHook(useRegisterSessionsSetting);
  expect(hook.result.current[0]).toBe(true);
  act(() => hook.result.current[1](false));
  expect(hook.result.current[0]).toBe(false);
  act(() => hook.result.current[1](true));
  expect(hook.result.current[0]).toBe(true);
  act(() => hook.result.current[1](false));
  expect(hook.result.current[0]).toBe(false);
  expect(setItem).toHaveBeenCalledTimes(3);
});
