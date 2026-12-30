// #817: a sale another order finished takes no more money. The row numbers are the money table of its spec; total $12.00.
import { setLineQuantity } from './cart-line-helpers';
import { takeLeg } from './tender-helpers';
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { legStatus, type CommandTransport, type Order, type useSale } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen, type SaleScreenProps } from '../components/sale-screen';
import { Toaster } from '../components/toaster';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { dismissToast } from '../lib/toast/toast';
import { parkedTabs } from './open-orders-helpers';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';

type Sale = ReturnType<typeof useSale>;
const FINISHED = 'Order 115 finished this sale.';

/** `over` lies on the real sale, for the app and the library pane alike; `real` is the sale under it, with spies on its money calls. */
const till = vi.hoisted(() => ({
  over: {} as Partial<Sale>, listeners: new Set<() => void>(), real: undefined as Sale | undefined, skipComplete: false,
  setTender: vi.fn(), addTender: vi.fn(), cancelTender: vi.fn(), complete: vi.fn(),
}));
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => { till.listeners.add(listener); return () => { till.listeners.delete(listener); }; };
  const useSale: typeof pos.useSale = (settings, opts) => {
    const sale = pos.useSale(settings, opts);
    const over = useSyncExternalStore(subscribe, () => till.over);
    till.real = sale;
    return { ...sale, ...over,
      setTender: tender => { till.setTender(tender); return sale.setTender(tender); },
      addTender: tender => { till.addTender(tender); return sale.addTender(tender); },
      cancelTender: () => { till.cancelTender(); return sale.cancelTender(); },
      complete: () => { till.complete(); return till.skipComplete ? Promise.resolve() : sale.complete(); },
    };
  };
  return { ...pos, useSale };
});
const lay = (over: Partial<Sale>) => act(() => { till.over = over; till.listeners.forEach(listener => listener()); });
const forget = () => [till.setTender, till.addTender, till.cancelTender, till.complete].forEach(spy => spy.mockClear());

beforeEach(() => {
  till.over = {}; till.skipComplete = false; forget();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
});
afterEach(() => { vi.useRealTimers(); act(() => dismissToast()); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

const panes = ['single', 'split'] as const;
type Pane = (typeof panes)[number];
const ids = { single: { pane: 'checkout-tender', keys: 'checkout', take: 'checkout-commit' }, split: { pane: 'split-tender', keys: 'tender', take: 'tender-take' } };

/** Four Espresso ($12.00) at checkout, or still in the cart, with the toasts drawn, when `checkout` is false. `held`, one payment or a list, is taken in cash in the split pane first, since the single pane takes no part payment. */
async function openTill(pane: Pane, { held = 0, before = {}, status = 'online-website-available', checkout = true, sold = 1200, handOver }: { held?: number | number[]; before?: Partial<Sale>; status?: OnlineStatus; checkout?: boolean; sold?: number; handOver?: Pick<SaleScreenProps, 'cashiers' | 'onSwitchCashier'> } = {}) {
  const legs = [held].flat().filter(minor => minor > 0);
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: sold } })),
  }));
  const transport = { send }, transportFor = () => transport, storage = getRxStorageMemory(), connector = createWooCommerceConnector();
  const ui = (split: boolean) => <OnlineStatusContext.Provider value={{ status }}>
    <SessionProvider>
      <OutboxProvider transportFor={transportFor} storage={storage}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments={split} {...handOver} />
        <PortalHost />
        {checkout ? null : <Toaster />}
      </OutboxProvider>
    </SessionProvider>
  </OnlineStatusContext.Provider>;
  const { rerender } = render(ui(pane === 'split' || legs.length > 0));
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  setLineQuantity('Espresso', 4);
  lay(before);
  if (!checkout) return send;
  fireEvent.click(screen.getByTestId('cart-checkout'));
  if (legs.length) {
    till.skipComplete = held === 1200; // Paid in full, the split pane would complete the sale by itself.
    for (const [i, minor] of legs.entries()) {
      await takeLeg(minor);
      await waitFor(() => expect(taken()).toEqual(legs.slice(0, i + 1)));
    }
    till.skipComplete = false;
    rerender(ui(pane === 'split'));
  }
  await screen.findByTestId(ids[pane].pane);
  forget();
  return send;
}

/** What the sale itself holds, not what the screen says. */
const taken = () => till.real!.order.payments.filter(p => p.takenAt !== undefined && legStatus(p) !== 'voided').map(p => p.amountMinor);
function enter(pane: Pane, minor: number) {
  for (const key of ['clear', ...String(minor)]) fireEvent.click(screen.getByTestId(`${ids[pane].keys}-keypad-key-${key}`));
}
/** Picks the method when its tile is there, types `minor` and presses the button that takes, when it is there. */
async function tryTake(pane: Pane, minor: number, method = 'pos_cash') {
  const tile = screen.queryByTestId(`${ids[pane].keys}-method-${method}`);
  if (tile) fireEvent.click(tile);
  enter(pane, minor);
  const button = screen.queryByTestId(ids[pane].take);
  if (button) fireEvent.click(button);
  await act(async () => {});
}
/** Nothing was put on the sale since checkout opened, it is still in checkout, and nothing went to the store. */
async function expectNothingTaken(send: Awaited<ReturnType<typeof openTill>>, held: number[] = []) {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(till.addTender).not.toHaveBeenCalled();
  expect(till.setTender.mock.calls.filter(([tender]) => tender !== null)).toEqual([]);
  expect(taken()).toEqual(held);
  expect(till.real!.stage.kind).toBe('tender');
  expect(send).not.toHaveBeenCalled();
}
async function expectSold(send: Awaited<ReturnType<typeof openTill>>, amountMinor = 1200, cash: { tenderedMinor?: number; changeMinor?: number } = {}) {
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0]).toHaveLength(1);
  expect(send.mock.calls[0][0][0].payload.payments).toEqual([expect.objectContaining({ method: 'cash', amountMinor, ...cash })]);
}
const disabled = (testID: string) => { const button = screen.getByTestId(testID); return button.getAttribute('aria-disabled') === 'true' || button.hasAttribute('disabled'); };
const escape = () => act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });

test.each(panes)('row 1, %s: finished elsewhere before checkout opens says so once and takes nothing', async pane => {
  // A refused press leaves the same sentence as the sale's error.
  const send = await openTill(pane, { before: { finishedElsewhere: FINISHED, error: FINISHED } });
  const alerts = screen.getAllByText(FINISHED);
  expect(alerts).toHaveLength(1);
  expect(alerts[0].getAttribute('role')).toBe('alert');
  if (pane === 'single') {
    expect(screen.getByTestId('checkout-tender').firstElementChild).toBe(screen.getByTestId('checkout-finished-elsewhere'));
    expect(disabled('checkout-commit')).toBe(true);
    // Any other error still shows.
    lay({ finishedElsewhere: FINISHED, error: 'Another error.' });
    expect(screen.getByText('Another error.')).not.toBeNull();
  } else expect(screen.queryByTestId('tender-take')).toBeNull();
  await tryTake(pane, 1200);
  await expectNothingTaken(send);
}, 20_000);

test('row 1, split: a press that began before the sale was finished elsewhere takes nothing', async () => {
  const send = await openTill('split');
  // The press handler as drawn, kept past the redraw that takes the button away.
  const button = screen.getByTestId('tender-take');
  const key = Object.keys(button).find(name => name.startsWith('__reactProps$'))!;
  const { onClick } = (button as unknown as Record<string, { onClick(event: object): void }>)[key];
  lay({ finishedElsewhere: FINISHED });
  await act(async () => { onClick({ altKey: false, currentTarget: button, stopPropagation() {}, preventDefault() {} }); });
  await expectNothingTaken(send);
}, 20_000);

interface Fiber { memoizedProps: { onPress?: () => void }; return: Fiber | null }
test('row 1, single: a press that began before the sale was finished elsewhere takes nothing', async () => {
  const send = await openTill('single');
  // This button stays, disabled, and its DOM handler would see that: the pane's own press is kept as it was drawn before the mark.
  const button = screen.getByTestId('checkout-commit');
  const key = Object.keys(button).find(name => name.startsWith('__reactFiber$'))!;
  let fiber = (button as unknown as Record<string, Fiber>)[key];
  while (!fiber.memoizedProps.onPress) fiber = fiber.return!;
  const { onPress } = fiber.memoizedProps;
  lay({ finishedElsewhere: FINISHED });
  await act(async () => { onPress(); });
  await expectNothingTaken(send);
}, 20_000);

test.each(panes.flatMap(pane => ['pos_cash', 'pos_card'].map(method => [pane, method] as const)))('row 2, %s: $4.00 held, %s adds nothing', async (pane, method) => {
  const send = await openTill(pane, { held: 400 });
  await screen.findByTestId(`${ids[pane].keys}-method-${method}`);
  lay({ finishedElsewhere: FINISHED });
  await tryTake(pane, 800, method);
  await expectNothingTaken(send, [400]);
}, 20_000);

test.each([
  ['single', 'checkout-close'], ['split', 'checkout-cancel-payment'], ['split', 'remove'],
] as const)('row 3, %s: the $4.00 is given back by %s, and nothing is taken after it', async (pane, way) => {
  const send = await openTill(pane, { held: 400 });
  lay({ finishedElsewhere: FINISHED });
  if (way === 'remove') fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
  else {
    for (const id of [way, 'checkout-cancel-confirm']) fireEvent.click(screen.getByTestId(id));
    fireEvent.click(await screen.findByTestId('cart-checkout'));
    await screen.findByTestId(ids[pane].pane);
  }
  await waitFor(() => expect(taken()).toEqual([]));
  await tryTake(pane, 1200);
  await expectNothingTaken(send);
}, 20_000);

test.each([
  ['row 4', 'single', { finishedElsewhere: FINISHED }], ['row 4', 'split', { finishedElsewhere: FINISHED }], ['row 7', 'split', { saving: true }],
] as const)('%s, %s: %o while the offline question is open, then its confirm, takes nothing', async (_row, pane, over) => {
  const send = await openTill(pane, { status: 'offline' });
  await tryTake(pane, 1200);
  expect(screen.getByTestId('checkout-offline-dialog')).not.toBeNull();
  lay(over);
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  await expectNothingTaken(send);
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  // The app refused it: the library, let through, would say that the sale changed.
  expect(screen.queryByTestId('tender-sale-changed')).toBeNull();
}, 20_000);

test.each(panes)('row 5, %s: finished elsewhere comes and goes, then $12.00 completes the sale', async pane => {
  const send = await openTill(pane);
  lay({ finishedElsewhere: FINISHED });
  lay({ finishedElsewhere: null });
  await tryTake(pane, 1200);
  await expectSold(send);
}, 20_000);

test.each([
  // Neither is the $12.00 the pane fills in by itself, so an entry that was reset shows.
  ['single', 2000, 'checkout-entry', '$20.00', 800], ['split', 1500, 'tender-entry-amount', '$15.00', 300],
] as const)('row 5, %s: %d entered before the sale was finished elsewhere still stands after it, and completes the sale', async (pane, minor, entry, shown, changeMinor) => {
  const send = await openTill(pane);
  enter(pane, minor);
  lay({ finishedElsewhere: FINISHED });
  lay({ finishedElsewhere: null });
  expect(screen.getByTestId(entry).textContent).toBe(shown);
  fireEvent.click(screen.getByTestId(ids[pane].take));
  await expectSold(send, 1200, { tenderedMinor: minor, changeMinor });
}, 20_000);

test.each(panes)('row 6, %s: a sale paid in full can still be completed, with no payment added', async pane => {
  const send = await openTill(pane, { held: 1200 });
  lay({ finishedElsewhere: FINISHED });
  const complete = pane === 'single' ? 'checkout-commit' : 'tender-complete';
  expect(disabled(complete)).toBe(false);
  await expectNothingTaken(send, [1200]);
  fireEvent.click(screen.getByTestId(complete));
  await expectSold(send);
}, 20_000);

test.each(panes.flatMap(pane => [0, 400].map(held => [pane, held] as const)))('row 8, %s: Escape does nothing while the sale saves, %d held', async (pane, held) => {
  const send = await openTill(pane, { held });
  lay({ saving: true });
  await escape();
  expect(screen.getByTestId(ids[pane].pane)).not.toBeNull();
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  expect([...till.cancelTender.mock.calls, ...till.setTender.mock.calls]).toEqual([]);
  await expectNothingTaken(send, held ? [held] : []);
}, 20_000);

test.each(panes)('row 10, %s: Escape goes back to the cart, and checkout then takes $12.00', async pane => {
  const send = await openTill(pane);
  await escape();
  expect(till.cancelTender).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await screen.findByTestId(ids[pane].pane);
  await tryTake(pane, 1200);
  await expectSold(send);
}, 20_000);

test('split: a payment the store refuses can still be given back', async () => {
  await openTill('split', { held: 400 });
  const { order } = till.real!, [leg] = order.payments;
  const reopened: Order = { ...order, balanceDueMinor: 0, storeOrder: { id: '115', revision: '1' }, payments: [{ ...leg, id: 'store', amountMinor: 1200, locked: true }, leg] };
  lay({ finishedElsewhere: FINISHED, order: reopened });
  expect(screen.getByTestId(`tender-leg-${leg.id}-refused-void`)).not.toBeNull();
}, 20_000);

test.each([
  ['finished elsewhere: clears it, parks nothing', FINISHED, 0], ['not finished: parks it', null, 1],
] as const)('817b, New order over a sale %s, and the next sale goes out once', async (_name, finishedElsewhere, parked) => {
  const send = await openTill('single', { before: { finishedElsewhere }, checkout: false, sold: 300 });
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  await waitFor(() => expect(till.real!.order.lineItems).toEqual([]));
  expect(screen.queryAllByText('This sale was already finished as another order, so it was cleared.')).toHaveLength(finishedElsewhere ? 1 : 0);
  await waitFor(() => expect(parkedTabs()).toHaveLength(parked));
  expect(send).not.toHaveBeenCalled();
  lay({ finishedElsewhere: null });
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-tender');
  await tryTake('single', 300);
  await expectSold(send, 300);
}, 20_000);

// PARITY 5: a hand-over clears this sale and keeps no copy, so the question does not promise it.
test('5: the hand-over question does not count a sale finished elsewhere as an open cart', async () => {
  await openTill('single', { before: { finishedElsewhere: FINISHED }, checkout: false,
    handOver: { cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitchCashier: async () => null } });
  expect(till.real!.order.lineItems).toHaveLength(1);
  expect(parkedTabs()).toHaveLength(0);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  expect(screen.getByTestId('switch-confirm').textContent).toContain('Hand the till to Sam?');
  expect(screen.queryByText('Waits here for you')).toBeNull();
  lay({ finishedElsewhere: null });
  expect(screen.getByTestId('switch-confirm-waits').textContent).toBe('Waits here for you1 open cart');
}, 20_000);

/** The open question: its title, whether it says that money has to go back, its lines, and the confirm and the other button. */
function question() {
  const text = (id: string) => screen.getByTestId(id).textContent;
  return {
    title: screen.getByTestId('cancel-payment').firstElementChild!.textContent,
    goesBack: screen.queryByText('Money already taken has to go back to the customer:') !== null,
    lines: screen.getAllByTestId(/^checkout-cancel-leg-/).map(line => line.textContent),
    confirm: text('checkout-cancel-confirm'), keep: text('checkout-cancel-keep-going'),
  };
}
const HELD_LINE = '$4.00 is in the finished order. Do not give it back.';
const CANCEL_TEXTS = { title: 'Cancel this payment?', confirm: 'Cancel payments', keep: 'Keep taking payment' };

test.each(panes.flatMap(pane => [
  { row: 1, pane, held: [400], asked: { title: 'Clear this sale?', goesBack: false, lines: [HELD_LINE], confirm: 'Clear this sale', keep: 'Go back' } },
  { row: 2, pane, held: [400, 300], asked: { ...CANCEL_TEXTS, goesBack: true, lines: [HELD_LINE, 'Return $3.00 cash to the customer'] } },
]))('817c row $row, $pane: the $4.00 the finished order holds is not given back', async ({ pane, held, asked }) => {
  const send = await openTill(pane, { held });
  lay({ finishedElsewhere: FINISHED, heldElsewhere: [till.real!.order.payments[0].id] });
  fireEvent.click(screen.getByTestId(pane === 'single' ? 'checkout-close' : 'checkout-cancel-payment'));
  expect(question()).toEqual(asked);
  till.skipComplete = true;
  fireEvent.click(screen.getByTestId('checkout-cancel-confirm'));
  await waitFor(() => expect(till.complete).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  await expectNothingTaken(send, [400]);
  expect(till.real!.order.payments.map(p => [p.amountMinor, legStatus(p)])).toEqual([[400, 'captured'], [300, 'voided']].slice(0, held.length));
  expect(till.complete).toHaveBeenCalledTimes(1);
  expect(till.cancelTender).not.toHaveBeenCalled();
}, 20_000);

test.each(panes.flatMap(pane => [{ row: 4, pane, heldElsewhere: [] }, { row: 5, pane, heldElsewhere: ['u'] }]))(
  '817c row $row, $pane: Remove on a payment without a time asks to check the finished order', async ({ pane, heldElsewhere }) => {
    await openTill(pane);
    // The single pane's Close asks only about payments with a time, so Remove is the way to the question in both.
    lay({ finishedElsewhere: FINISHED, heldElsewhere, order: { ...till.real!.order, payments: [{ id: 'u', method: 'cash', amountMinor: 400, status: 'captured' }] } });
    fireEvent.click(screen.getByTestId('checkout-remove-leg-u'));
    expect(question()).toEqual({ ...CANCEL_TEXTS, goesBack: false, lines: ['$4.00 Cash. Check the finished order before giving this back.'] });
  }, 20_000);

/** The digits of a scan of $15.00 on the pane, 5 ms apart, on a clock that only the test moves. */
function scanOnPane(pane: Pane) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  for (const key of '00001500') {
    fireEvent.keyDown(screen.getByTestId(ids[pane].pane), { key });
    act(() => { vi.advanceTimersByTime(5); });
  }
}
/** The amount drawn, and whether the scan's notice is. */
const entered = (pane: Pane) => [screen.getByTestId(pane === 'single' ? 'checkout-entry' : 'tender-entry-amount').textContent,
  screen.queryByTestId('checkout-scan-cleared') !== null];

test.each(panes)('#876 a scan that ends while the sale is saving clears the amount only after the save, %s', async pane => {
  await openTill(pane);
  scanOnPane(pane);
  expect(entered(pane)).toEqual(['$15.00', false]);
  lay({ saving: true });
  // Swallowed: the keys were a scan.
  expect(fireEvent.keyDown(screen.getByTestId(ids[pane].pane), { key: 'Enter' })).toBe(false);
  expect(entered(pane)).toEqual(['$15.00', false]);
  lay({});
  expect(entered(pane)).toEqual(['$0.00', true]);
}, 20_000);

test('#876 a yes the till refused leaves the scan to clear the amount', async () => {
  const send = await openTill('split', { status: 'offline' });
  scanOnPane('split');
  expect(entered('split')).toEqual(['$15.00', false]);
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).not.toBeNull();
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(screen.queryByTestId('checkout-offline-dialog')).not.toBeNull();
  lay({ saving: true });
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  expect(entered('split')).toEqual(['$15.00', false]);
  lay({});
  expect(entered('split')).toEqual(['$0.00', true]);
  vi.useRealTimers();
  await expectNothingTaken(send);
}, 20_000);
