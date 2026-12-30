import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeLeg } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';

let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];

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
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  return <span>Order store ready</span>;
}

const BOTH = [{ name: 'single', multi: false }, { name: 'split', multi: true }];
let split = false;

/** One Espresso ($3.00) in the cart and the checkout open on Cash. */
async function startTender(multi: boolean, status: OnlineStatus = 'online-website-available', shown = `${multi ? 'tender' : 'checkout'}-keypad`) {
  split = multi;
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const fakeTransport = { send };
  render(
    <OnlineStatusContext.Provider value={{ status }}>
      <SessionProvider>
        <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
          <OrderStoreReady />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
            multiplePayments={multi} />
          <PortalHost />
        </OutboxProvider>
      </SessionProvider>
    </OnlineStatusContext.Provider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId(shown);
}

const pane = () => screen.getByTestId(split ? 'split-tender' : 'checkout-tender');
const take = () => screen.getByTestId(split ? 'tender-take' : 'checkout-commit');
const amount = () => screen.getByTestId(split ? 'tender-entry-amount' : 'checkout-entry').textContent;
const legs = () => within(screen.getByTestId('checkout-ledger')).queryAllByTestId(/^checkout-leg-/);
const tick = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
/** A browser focuses the button it presses; `fireEvent.click` alone does not. */
const press = (button: HTMLElement) => { act(() => button.focus()); fireEvent.click(button); };
const type = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const paneHasFocus = () => waitFor(() => expect(document.activeElement).toBe(pane()));
/** Offline, Take is pressed and its question is open, with the focus on `answer`. */
async function ask(multi: boolean, answer: 'cancel' | 'confirm' = 'cancel') {
  await startTender(multi, 'offline');
  if (answer === 'confirm') for (const key of ['clear', '1', '0', '0']) fireEvent.click(screen.getByTestId(`tender-keypad-key-${key}`));
  press(take());
  const button = screen.getByTestId(`checkout-offline-${answer}`);
  act(() => button.focus());
  return button;
}
/** Alt+/ on the element that has the focus opens the keyboard shortcuts sheet. */
async function openShortcuts() {
  fireEvent.keyDown(document.activeElement!, { altKey: true, code: 'Slash', key: '÷' });
  expect(await screen.findByTestId('hotkeys-help-sheet')).not.toBeNull();
}
/** A button of the test's own on the page, focused and then removed. */
async function loseOwnButton(testId: string) {
  const area = document.body.appendChild(document.createElement('div'));
  area.dataset.testid = testId;
  const button = area.appendChild(document.createElement('button'));
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
  area.remove();
  await tick();
}

test.each(BOTH.flatMap(row => ['Cancel', 'Escape'].map(way => ({ ...row, way }))))(
  '$name: the offline question closed with $way gives the keyboard back to the payment', async ({ multi, way }) => {
    const cancel = await ask(multi);
    if (way === 'Cancel') fireEvent.click(cancel);
    else fireEvent.keyDown(cancel, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull());
    await tick();
    expect(pane().contains(document.activeElement)).toBe(true);
    expect(document.activeElement!.matches(':disabled')).toBe(false);
    type('5');
    expect(amount()).toBe('$0.05');
  }, 20_000);

test('split: a part payment confirmed offline leaves the keyboard on the pane', async () => {
  fireEvent.click(await ask(true, 'confirm'));
  await waitFor(() => expect(legs()).toHaveLength(1));
  await waitFor(() => expect(amount()).toBe('$2.00'));
  await paneHasFocus();
  type('5');
  expect(amount()).toBe('$0.05');
}, 20_000);

test('split: a part payment taken online leaves the keyboard on the pane', async () => {
  await startTender(true);
  for (const key of ['clear', '1', '0', '0']) fireEvent.click(screen.getByTestId(`tender-keypad-key-${key}`));
  press(take());
  await waitFor(() => expect(legs()).toHaveLength(1));
  await waitFor(() => expect(amount()).toBe('$2.00'));
  await paneHasFocus();
  type('5');
  expect(amount()).toBe('$0.05');
}, 20_000);

test('split: a press on the Take that already has the focus leaves the keyboard on the pane', async () => {
  await startTender(true);
  for (const key of ['clear', '1', '0', '0']) fireEvent.click(screen.getByTestId(`tender-keypad-key-${key}`));
  act(() => take().focus());
  // The focus does not move, so the browser sends no `focusin` between the two.
  fireEvent.pointerDown(take());
  fireEvent.click(take());
  await waitFor(() => expect(legs()).toHaveLength(1));
  await waitFor(() => expect(amount()).toBe('$2.00'));
  await paneHasFocus();
  type('5');
  expect(amount()).toBe('$0.05');
}, 20_000);

test('split: a press beside the open offline question, then Cancel, gives the keyboard back to the payment', async () => {
  const cancel = await ask(true);
  // The library's backdrop has no handle: it stands in the wrapper before the dialog's own, and a press focuses it.
  const wrapper = screen.getByTestId('checkout-offline-dialog').parentElement!;
  const backdrop = wrapper.previousElementSibling!.querySelector<HTMLElement>('[tabindex="-1"]')!;
  expect(backdrop).not.toBeNull();
  expect(backdrop.closest('[aria-modal]')).toBeNull();
  // A browser does not focus a disabled element. jsdom does: the closing dialog's focus on the disabled Take would hide a loss.
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
    if (!this.matches(':disabled')) focus.call(this, options);
  });
  fireEvent.pointerDown(backdrop);
  // The dialog may take the focus back at once: which of the two has it now does not matter.
  act(() => backdrop.focus());
  fireEvent.pointerDown(cancel);
  press(cancel);
  await waitFor(() => expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull());
  await paneHasFocus();
  type('5');
  expect(amount()).toBe('$0.05');
}, 20_000);

test('single: a digit that disables the focused Take leaves the keyboard on the pane', async () => {
  await startTender(false);
  act(() => take().focus());
  type('5');
  expect(take().matches(':disabled')).toBe(true);
  await paneHasFocus();
  type('5');
  expect(amount()).toBe('$0.55');
}, 20_000);

test('split, wide: Remove on a payment in the ledger leaves the keyboard on the pane', async () => {
  await startTender(true);
  await takeLeg(100);
  press(screen.getByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(screen.queryByTestId(/^checkout-remove-leg-/)).toBeNull());
  await paneHasFocus();
}, 20_000);

test.each(BOTH)('$name: the pane takes nothing while the offline question is open', async ({ multi }) => {
  const cancel = await ask(multi);
  await tick();
  expect(document.activeElement).toBe(cancel);
  const focus = vi.spyOn(pane(), 'focus');
  act(() => cancel.blur());
  // The single pane leaves Take enabled under the question, so nothing would be lost there.
  if (!multi) take().setAttribute('disabled', '');
  expect(take().matches(':disabled')).toBe(true);
  document.body.appendChild(document.createElement('div')).remove();
  await tick();
  expect(document.activeElement).toBe(document.body);
  expect(focus).not.toHaveBeenCalled();
}, 20_000);

test('split: a focus outside the checkout stays where it is when the offline question closes', async () => {
  const cancel = await ask(true);
  // Disabled under the question, so the payment has lost the button that had the focus.
  expect(take().matches(':disabled')).toBe(true);
  const own = document.body.appendChild(document.createElement('button'));
  act(() => own.focus());
  expect(document.activeElement).toBe(own);
  const focus = vi.spyOn(pane(), 'focus');
  fireEvent.click(cancel);
  await waitFor(() => expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull());
  await tick();
  expect(document.activeElement).toBe(own);
  expect(focus).not.toHaveBeenCalled();
  own.remove();
}, 20_000);

test.each(BOTH)('$name: a Terminal reference field that goes does not hand its keys to the amount', async ({ multi }) => {
  await startTender(multi);
  const tile = `${multi ? 'tender' : 'checkout'}-method-pos_`;
  fireEvent.click(await screen.findByTestId(`${tile}card`));
  const field = screen.getByLabelText('Terminal reference');
  act(() => field.focus());
  expect(document.activeElement).toBe(field);
  fireEvent.click(screen.getByTestId(`${tile}cash`));
  expect(field.isConnected).toBe(false);
  await tick();
  expect(document.activeElement).toBe(document.body);
}, 20_000);

test.each(BOTH)('$name: a press on nothing keeps the focus off the pane when Take is disabled after it', async ({ multi }) => {
  await startTender(multi);
  act(() => take().focus());
  fireEvent.pointerDown(document.body);
  act(() => take().blur());
  fireEvent.keyDown(pane(), { key: 'Clear' });
  expect(take().matches(':disabled')).toBe(true);
  await tick();
  expect(document.activeElement).toBe(document.body);
}, 20_000);

test.each(BOTH)('$name: a button outside the checkout that goes does not move the focus to the pane', async ({ multi }) => {
  await startTender(multi);
  await loseOwnButton('orders-screen');
  expect(document.activeElement).toBe(document.body);
}, 20_000);

test.each(BOTH)('$name: a closed checkout watches nothing and never focuses its old pane', async ({ multi }) => {
  await startTender(multi);
  const focus = vi.spyOn(pane(), 'focus');
  // Read right after the click: Testing Library's own waits disconnect an observer too.
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(disconnect).toHaveBeenCalledTimes(1);
  await screen.findByTestId('cart-checkout');
  await loseOwnButton('checkout-scroll');
  expect(focus).not.toHaveBeenCalled();
}, 20_000);

test.each(BOTH)('$name: a save that fails leaves the focus on the pane, with the retry ready', async ({ multi }) => {
  await startTender(multi);
  vi.spyOn(orders!, 'insert').mockRejectedValue(new Error('disk full'));
  press(take());
  await screen.findAllByText(/disk full/);
  await paneHasFocus();
  expect(screen.getByTestId(multi ? 'tender-complete' : 'checkout-commit').matches(':disabled')).toBe(false);
}, 20_000);

test.each(BOTH)('$name: the shortcuts sheet opened on Take has the focus on its ×, and a digit stays off the amount', async ({ multi }) => {
  await startTender(multi);
  act(() => take().focus());
  const before = amount();
  await openShortcuts();
  // Soft, so that the digit is tried also when the focus did not move.
  expect.soft(document.activeElement).toBe(screen.getByTestId('hotkeys-help-x'));
  expect.soft(document.activeElement).not.toBe(take());
  type('5');
  await tick();
  expect(amount()).toBe(before);
}, 20_000);

test.each(BOTH.flatMap(row => ['×', 'Close', 'Escape'].map(way => ({ ...row, way }))))(
  '$name: the shortcuts sheet closed with $way gives the focus back to Take', async ({ multi, way }) => {
    await startTender(multi);
    act(() => take().focus());
    await openShortcuts();
    if (way === 'Escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    else press(screen.getByTestId(way === '×' ? 'hotkeys-help-x' : 'hotkeys-help-close'));
    await waitFor(() => expect(screen.queryByTestId('hotkeys-help-sheet')).toBeNull());
    await tick();
    expect(document.activeElement).toBe(take());
  }, 20_000);

test.each(BOTH)('$name: the shortcuts sheet opened on the pane gives the keyboard back to the amount', async ({ multi }) => {
  await startTender(multi);
  await paneHasFocus();
  await openShortcuts();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('hotkeys-help-sheet')).toBeNull());
  await paneHasFocus();
  type('5');
  expect(amount()).toBe('$0.05');
}, 20_000);

/** Split checkout before the store has answered `/payment-methods`; the result lets the answer in and waits for the pane. */
async function startBeforeMethods() {
  let letIn!: () => void;
  const hold = new Promise<void>(resolve => { letIn = resolve; });
  const { fetch } = globalThis;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/payment-methods')) await hold;
    return fetch(input);
  });
  await startTender(true, undefined, 'tender-methods-loading');
  expect(screen.queryByTestId('split-tender')).toBeNull();
  return async () => {
    letIn();
    await screen.findByTestId('split-tender');
    await tick();
  };
}

test('918: the pane that appears behind the open shortcuts sheet leaves the focus and a digit to the sheet', async () => {
  const answer = await startBeforeMethods();
  await openShortcuts();
  const x = screen.getByTestId('hotkeys-help-x');
  expect(document.activeElement).toBe(x);
  await answer();
  // Soft, so that the digit is tried also when the focus did move.
  expect.soft(document.activeElement).toBe(x);
  const before = amount();
  type('7');
  expect(amount()).toBe(before);
}, 20_000);

test.each(['×', 'Close', 'Escape'])('918: the pane that appeared behind the sheet has the keyboard once %s closes it', async way => {
  const answer = await startBeforeMethods();
  await openShortcuts();
  await answer();
  expect(document.activeElement).toBe(screen.getByTestId('hotkeys-help-x'));
  if (way === 'Escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  else {
    const button = screen.getByTestId(way === '×' ? 'hotkeys-help-x' : 'hotkeys-help-close');
    fireEvent.pointerDown(button);
    press(button);
  }
  await waitFor(() => expect(screen.queryByTestId('hotkeys-help-sheet')).toBeNull());
  await paneHasFocus();
  type('7');
  expect(amount()).toBe('$0.07');
}, 20_000);

test('918: without a sheet the pane has the focus as soon as it is drawn', async () => {
  const answer = await startBeforeMethods();
  await answer();
  expect(document.activeElement).toBe(pane());
}, 20_000);

test('918: a focus moved to Close inside the sheet stays there, and Escape then gives the pane the keyboard', async () => {
  const answer = await startBeforeMethods();
  await openShortcuts();
  const close = screen.getByTestId('hotkeys-help-close');
  act(() => close.focus());
  await answer();
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('hotkeys-help-sheet')).toBeNull());
  await paneHasFocus();
}, 20_000);

test('918: a control that kept the focus when the sheet closed ends the late focus: its later removal gives the pane nothing', async () => {
  const answer = await startBeforeMethods();
  const button = document.body.appendChild(document.createElement('button'));
  const modal = document.body.appendChild(document.createElement('div'));
  modal.setAttribute('aria-modal', 'true');
  try {
    act(() => button.focus());
    await answer();
    expect(document.activeElement).toBe(button);
    const before = amount();
    modal.remove();
    await tick();
    button.remove();
    await tick();
    // Soft, so that the digit is tried also when the pane did take the focus.
    expect.soft(document.activeElement).toBe(document.body);
    type('7');
    expect(amount()).toBe(before);
  } finally {
    button.remove();
    modal.remove();
  }
}, 20_000);

// jsdom does not turn an Enter into a click: a keydown that returns `false` is one the browser does not click on.
const enter = (repeat: boolean) => fireEvent.keyDown(document.activeElement!, { key: 'Enter', repeat });

test.each(BOTH)('918c: $name: the first Enter on Take presses it, a repeated one does not', async ({ multi }) => {
  await startTender(multi);
  act(() => take().focus());
  expect(take().matches(':disabled')).toBe(false);
  expect(document.activeElement).toBe(take());
  expect(enter(false)).toBe(true);
  expect(enter(true)).toBe(false);
}, 20_000);

test('918c: single: an Enter held on the × of the shortcuts sheet does not go on to press Take', async () => {
  await startTender(false);
  act(() => take().focus());
  await openShortcuts();
  const x = screen.getByTestId('hotkeys-help-x');
  act(() => x.focus());
  expect(document.activeElement).toBe(x);
  expect(enter(false)).toBe(true);
  fireEvent.click(x);
  await waitFor(() => {
    expect(screen.queryByTestId('hotkeys-help-sheet')).toBeNull();
    expect(document.activeElement).toBe(take());
  });
  expect(enter(true)).toBe(false);
}, 20_000);

test('918c: single: a repeated Enter in the Terminal reference field is left alone', async () => {
  await startTender(false);
  fireEvent.click(await screen.findByTestId('checkout-method-pos_card'));
  const field = screen.getByLabelText('Terminal reference');
  act(() => field.focus());
  expect(document.activeElement).toBe(field);
  expect(enter(true)).toBe(true);
}, 20_000);
