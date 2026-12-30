import { noTaxSettings } from './fixtures/store-settings';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { catalogueEntries, initTenderState, TAX_IDS_INVALID, TaxProvider, useSale, type CommandTransport, type PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { SplitTenderPane, TAKE_CONFIRM_TIMEOUT_MS } from '../components/split-tender-pane';
import { TenderPane, useElapsed, useSingleSave } from '../components/tender-pane';
import { SessionProvider } from '../lib/auth/session-context';
import { loadSession, saveSession } from '../lib/auth/session';
import { orderTransport } from '../lib/sale/order-transport';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods, useTillPaymentMethods } from '../lib/sale/till-payment-methods';
import { useSplitTender } from '../lib/sale/use-split-tender';
import * as TenderStart from '../lib/sale/use-tender-start';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import forkList from './fixtures/fork-payment-methods.json';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { SCAN_SETTINGS_KEY } from '../lib/scan/scan-settings';
import { heldFor } from '../lib/till-hold';
import { DEFAULT_SCAN_SETTINGS, WEDGE_END_OF_SCAN_MS } from '../lib/scan/wedge';
import { takeLeg } from './tender-helpers';

let home: string;
beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  forgetPaymentMethods();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  return <span>Order store ready</span>;
}

/** Draws `openCart`'s tree again, with `next` as the store's capabilities: a changed window width takes effect only then. */
let redraw: (next?: ComponentProps<typeof SaleScreen>['capabilities']) => void;

/** One Espresso ($3.00, or `price`) in the cart of a store that takes one payment per order. */
async function openCart(status: OnlineStatus = 'online-website-available', multi = false, price?: string,
  defaultCustomer?: ComponentProps<typeof SaleScreen>['defaultCustomer'],
  capabilities?: ComponentProps<typeof SaleScreen>['capabilities']) {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const fakeTransport = { send, ...(capabilities ? { readCapabilities: async () => capabilities } : {}) };
  const storage = getRxStorageMemory();
  const connector = createWooCommerceConnector();
  const catalogue = price ? products.map(p => p.name === 'Espresso' ? { ...p, price, regular_price: price } : p) : products;
  const tree = () => (
    <OnlineStatusContext.Provider value={{ status }}>
      <SessionProvider>
        <OutboxProvider transportFor={() => fakeTransport} storage={storage}>
          <OrderStoreReady />
          <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={catalogue}
            storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
            multiplePayments={multi} defaultCustomer={defaultCustomer} capabilities={capabilities} />
          <PortalHost />
        </OutboxProvider>
      </SessionProvider>
    </OnlineStatusContext.Provider>
  );
  const { rerender } = render(tree());
  redraw = (next = capabilities) => { capabilities = next; rerender(tree()); };
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  return send;
}

/** The cart of `openCart`, then the cart's `button`. */
async function startTender(button: 'Cash' | 'Card terminal', status: OnlineStatus = 'online-website-available', multi = false, price?: string) {
  const send = await openCart(status, multi, price);
  // v2's foot: Checkout opens the tender on Cash; Card is picked on the tender pane's tiles.
  fireEvent.click(screen.getByTestId('cart-checkout'));
  // The split path is the library TenderPane (ADR-094 B-2b); its ids start tender-.
  await screen.findByTestId(multi ? 'tender-keypad' : 'checkout-keypad');
  if (button === 'Card terminal') fireEvent.click(await screen.findByTestId(multi ? 'tender-method-pos_card' : 'checkout-method-pos_card'));
  return send;
}

const press = (...keys: string[]) => { for (const key of keys) fireEvent.click(screen.getByTestId(`checkout-keypad-key-${key}`)); };
const text = (testId: string) => screen.getByTestId(testId).textContent;
const disabled = () => screen.getByTestId('checkout-commit').getAttribute('aria-disabled');

// react-native-web drops className from the DOM, so read it off the component that took the testID (as coupons-screen.test).
type Fiber = { memoizedProps?: { testID?: string; className?: unknown }; return?: Fiber; alternate?: Fiber };
function classesOf(testID: string): string[] {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  const key = (prefix: string) => Object.keys(node).find(name => name.startsWith(prefix))!;
  const created = node[key('__reactFiber$')] as Fiber;
  let fiber: Fiber | undefined = created.memoizedProps === node[key('__reactProps$')] ? created : created.alternate;
  const found: string[] = [];
  for (; fiber; fiber = fiber.return) {
    const { className, testID: id } = fiber.memoizedProps ?? {};
    if (id === testID && typeof className === 'string') found.push(...className.split(/\s+/));
  }
  return found;
}

/** What the one order sent carries, once the receipt shows. */
async function sentOrder(send: Awaited<ReturnType<typeof startTender>>) {
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const envelopes = send.mock.calls.flatMap(([batch]) => batch);
  expect(envelopes).toHaveLength(1);
  return envelopes[0].payload;
}
const sentPayments = async (send: Awaited<ReturnType<typeof startTender>>) => (await sentOrder(send)).payments;

test('cash: a keypad entry above the total shows the change and takes the total in cash', async () => {
  const send = await startTender('Cash');
  expect(screen.getByTestId('checkout-method-pos_cash').getAttribute('aria-selected')).toBe('true');
  expect(text('checkout-entry')).toBe('$3.00');
  expect(text('checkout-commit')).toBe('Take $3.00 in Cash');
  press('clear', '1', '0', '0', '0');
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  expect(text('checkout-tendered-line')).toBe('Tendered $10.00');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 })]);
}, 20_000);

test('keypad clear and backspace edit the entry in minor units and an entry under the total cannot be taken', async () => {
  await startTender('Cash');
  press('clear');
  expect(text('checkout-entry')).toBe('$0.00');
  expect(disabled()).toBe('true');
  press('2', '5');
  expect(text('checkout-entry')).toBe('$0.25');
  press('backspace');
  expect(text('checkout-entry')).toBe('$0.02');
  expect(text('checkout-entry-hint')).toBe('Part payment · $2.98 left after this');
  expect(disabled()).toBe('true');
}, 20_000);

test('the single-payment keypad explains an over-limit entry until C clears it and digits work again', async () => {
  await startTender('Cash');
  press(...'1000000000');
  expect(text('checkout-entry-hint')).toBe('That number is too large. Clear it to type an amount.');
  press('clear');
  expect(text('checkout-entry-hint')).toBe('');
  press('2');
  expect(text('checkout-entry')).toBe('$0.02');
}, 20_000);

test.each([
  // Ten quick digits are a scan (#802): its end clears the amount, and only the scan's own Enter is blocked.
  { multi: false, digits: '1000000000', gap: 5, after: 'Tab', blocked: false, amount: '$0.00' },
  { multi: false, digits: '1000000000', gap: 5, after: '', blocked: true, amount: '$0.00' },
  { multi: false, digits: '1000000000', gap: 5, after: 'A', blocked: true, amount: '$0.00' },
  // The scan's end would clear this amount without the C button too; the rows typed by hand prove the button.
  { multi: false, digits: '1000000000', gap: 5, after: 'C button', blocked: false, amount: '$0.00' },
  { multi: false, digits: '25', gap: 5, after: '', blocked: false, amount: '$0.25' },
  { multi: true, digits: '1000000000', gap: 5, after: '', blocked: true, amount: '$0.00' },
  // Typed by hand they are a refused amount, which stays refused.
  { multi: false, digits: '1000000000', gap: 100, after: 'Tab', blocked: false, amount: '$3.00' },
  { multi: false, digits: '1000000000', gap: 100, after: '', blocked: true, amount: '$0.00' },
  { multi: false, digits: '1000000000', gap: 100, after: 'A', blocked: true, amount: '$0.00' },
  { multi: false, digits: '1000000000', gap: 100, after: 'C button', blocked: false, amount: '$0.00' },
  { multi: true, digits: '1000000000', gap: 100, after: '', blocked: true, amount: '$0.00' },
  { multi: true, digits: '1000000000', gap: 100, after: 'C button', blocked: false, amount: '$0.00' },
])('web: multi $multi, Cash tile after $digits $after $gap ms apart, Enter blocked: $blocked', async ({ multi, digits, gap, after, blocked, amount }) => {
  await startTender('Cash', 'online-website-available', multi);
  const prefix = multi ? 'tender' : 'checkout';
  const tile = screen.getByTestId(`${prefix}-method-pos_cash`);
  const entry = multi ? 'tender-entry-amount' : 'checkout-entry';
  const take = multi ? 'tender-take' : 'checkout-commit';
  const refused = () => multi ? screen.queryByTestId('tender-entry-refused') !== null : text('checkout-entry-hint')?.includes('too large');
  tile.focus();
  fakeClock();
  typeKeys(digits, gap);
  expect(refused()).toBe(digits !== '25');
  if (after === 'C button') {
    fireEvent.click(screen.getByTestId(`${prefix}-keypad-key-clear`));
    // A person's Enter comes after the burst of digits has ended; sooner, it is a scanner's.
    advance(WEDGE_END_OF_SCAN_MS + 50);
    tile.focus();
  } else if (after) typeKeys([after], gap);
  if (after === 'Tab') expect([refused(), text(entry), scanLine()]).toEqual(gap === 5 ? [false, '$0.00', SCANNED] : [true, '$0.00', undefined]);
  expect(document.activeElement).toBe(tile);
  const allowed = fireEvent.keyDown(tile, { key: 'Enter' });
  // A browser turns an unprevented Enter on a button into its click; jsdom does not.
  if (allowed) { fireEvent.keyUp(tile, { key: 'Enter' }); fireEvent.click(tile); }
  expect(allowed).toBe(!blocked);
  expect(text(entry)).toBe(amount);
  expect(refused()).toBe(blocked && gap === 100);
  expect(scanLine()).toBe(blocked && gap === 5 ? SCANNED : undefined);
  if (blocked) expect(screen.getByTestId(take).getAttribute('aria-disabled')).toBe('true');
}, 20_000);

test('web: the tender pane takes focus and typed digits, Backspace and Clear drive the keypad', async () => {
  await startTender('Cash');
  const pane = screen.getByTestId('checkout-tender');
  expect(document.activeElement).toBe(pane);
  expect(fireEvent.keyDown(pane, { key: 'Clear' })).toBe(false);
  expect(text('checkout-entry')).toBe('$0.00');
  expect(fireEvent.keyDown(pane, { key: '2' })).toBe(false);
  expect(fireEvent.keyDown(pane, { key: '5' })).toBe(false);
  expect(text('checkout-entry')).toBe('$0.25');
  expect(fireEvent.keyDown(pane, { key: 'Backspace' })).toBe(false);
  expect(text('checkout-entry')).toBe('$0.02');
  expect(fireEvent.keyDown(screen.getByTestId('checkout-entry'), { key: '5' })).toBe(false);
  expect(text('checkout-entry')).toBe('$0.25');
  expect(fireEvent.keyDown(screen.getByTestId('checkout-tender'), { key: '0' })).toBe(false);
  expect(text('checkout-entry')).toBe('$2.50');
}, 20_000);

test('web: modifier shortcuts, Enter and other keys are left to the browser', async () => {
  const send = await startTender('Cash');
  const pane = screen.getByTestId('checkout-tender');
  for (const event of [{ key: '5', metaKey: true }, { key: '5', ctrlKey: true }, { key: '5', altKey: true }, { key: 'Enter' }, { key: 'a' }]) {
    expect(fireEvent.keyDown(pane, event)).toBe(true);
    expect(text('checkout-entry')).toBe('$3.00');
  }
  expect(send).not.toHaveBeenCalled();
}, 20_000);

test('web: keys typed in the terminal reference field stay in the field', async () => {
  await startTender('Card terminal');
  expect(fireEvent.keyDown(screen.getByLabelText('Terminal reference'), { key: '5' })).toBe(true);
  expect(text('checkout-entry')).toBe('$3.00');
}, 20_000);

test('while the sale saves, typed keys and the on-screen keypad do nothing', async () => {
  await startTender('Cash');
  const release = holdSave();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(fireEvent.keyDown(screen.getByTestId('checkout-tender'), { key: 'Clear' })).toBe(true);
  expect(text('checkout-entry')).toBe('$3.00');
  for (const key of screen.getAllByTestId(/^checkout-keypad-key-/)) {
    expect(key.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(key);
    expect(text('checkout-entry')).toBe('$3.00');
  }
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);

test('card refuses an over-tender and takes the total with the terminal reference', async () => {
  const send = await startTender('Card terminal');
  expect(screen.getByTestId('checkout-method-pos_card').getAttribute('aria-selected')).toBe('true');
  press('clear', '4', '0', '0');
  expect(text('checkout-entry-hint')).toBe("Only $3.00 is due — Card can't give change");
  // v2 tone.ts:23: a warning word takes text-warning-text, the darker ink on light themes.
  expect(classesOf('checkout-entry-hint')).toContain('text-warning-text');
  expect(disabled()).toBe('true');
  press('clear', '3', '0', '0');
  expect(text('checkout-commit')).toBe('Take $3.00 in Card');
  expect(disabled()).not.toBe('true');
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-9' } });
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300, reference: 'T-9' })]);
}, 20_000);

test('switching tiles changes the method the commit takes', async () => {
  await startTender('Cash');
  fireEvent.click(await screen.findByTestId('checkout-method-pos_card'));
  expect(text('checkout-commit')).toBe('Take $3.00 in Card');
  expect(screen.getByLabelText('Terminal reference')).not.toBeNull();
  fireEvent.click(screen.getByTestId('checkout-method-pos_cash'));
  expect(text('checkout-commit')).toBe('Take $3.00 in Cash');
  expect(screen.queryByLabelText('Terminal reference')).toBeNull();
}, 20_000);

test('switching tiles then taking sends one payment in the chosen method', async () => {
  const send = await startTender('Cash');
  fireEvent.click(await screen.findByTestId('checkout-method-pos_card'));
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-1' } });
  fireEvent.click(screen.getByTestId('checkout-commit'));
  const payments = await sentPayments(send);
  expect(payments).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300, reference: 'T-1' })]);
  expect(payments.some(payment => payment.method === 'cash')).toBe(false);
}, 20_000);

test('switching from card to cash then taking sends the cash tendered and its change', async () => {
  const send = await startTender('Card terminal');
  fireEvent.click(screen.getByTestId('checkout-method-pos_cash'));
  press('clear', '5', '0', '0');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300, tenderedMinor: 500, changeMinor: 200 })]);
}, 20_000);

test('cash shows quick amounts in order and takes the selected tender with change', async () => {
  const send = await startTender('Cash');
  expect(within(screen.getByTestId('checkout-helpers')).getAllByRole('button').map(chip => [chip.dataset.testid, chip.textContent])).toEqual([
    ['checkout-quick-3', '$3.00'],
    ['checkout-quick-5', '$5.00'],
    ['checkout-quick-10', '$10.00'],
    ['checkout-quick-50', '$50.00'],
    ['checkout-quick-exact', 'Exact $3.00'],
  ]);
  fireEvent.click(screen.getByTestId('checkout-quick-10'));
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  expect(text('checkout-tendered-line')).toBe('Tendered $10.00');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 })]);
}, 20_000);

test('Exact restores the amount due after a keypad edit', async () => {
  await startTender('Cash');
  press('clear', '1');
  expect(text('checkout-entry')).toBe('$0.01');
  fireEvent.click(screen.getByTestId('checkout-quick-exact'));
  expect(text('checkout-entry')).toBe('$3.00');
  expect(text('checkout-commit')).toBe('Take $3.00 in Cash');
}, 20_000);

/** The `ids` present under the tender pane, in document order (the DOM react-native-web renders). */
function order(ids: string[]) {
  return Array.from(screen.getByTestId('checkout-tender').querySelectorAll<HTMLElement>('[data-testid]'))
    .map(node => node.dataset.testid!).filter(id => ids.includes(id));
}

test('the tender pane reads To pay, the figure, its hint, then the method tiles, then the quick amounts (v2 :395-483)', async () => {
  await startTender('Cash');
  await screen.findByTestId('checkout-method-pos_card');
  const ids = ['checkout-label', 'checkout-entry', 'checkout-entry-hint', 'checkout-method-pos_cash', 'checkout-method-pos_card', 'checkout-helpers'];
  expect(order(ids)).toEqual(ids);
}, 20_000);

test('once change is due, Change and the Tendered line still come before the method tiles', async () => {
  await startTender('Cash');
  await screen.findByTestId('checkout-method-pos_card');
  press('clear', '1', '0', '0', '0');
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  const ids = ['checkout-label', 'checkout-entry-hint', 'checkout-tendered-line', 'checkout-method-pos_cash', 'checkout-method-pos_card', 'checkout-helpers'];
  expect(order(ids)).toEqual(ids);
}, 20_000);

test('card has no quick amounts and Full balance restores the amount due', async () => {
  await startTender('Card terminal');
  expect(screen.queryAllByTestId(/^checkout-quick-\d/)).toHaveLength(0);
  expect(screen.queryByTestId('checkout-quick-exact')).toBeNull();
  expect(text('checkout-quick-balance')).toBe('Full balance');
  press('clear', '1');
  expect(text('checkout-entry')).toBe('$0.01');
  expect(text('checkout-quick-balance')).toBe('Full balance $3.00');
  fireEvent.click(screen.getByTestId('checkout-quick-balance'));
  expect(text('checkout-entry')).toBe('$3.00');
}, 20_000);

test('cash quick amounts follow the applied entry', async () => {
  await startTender('Cash');
  press('clear', '2', '0', '0');
  expect(text('checkout-entry')).toBe('$2.00');
  expect(screen.getAllByTestId(/^checkout-quick-\d/).map(chip => chip.textContent)).toEqual(['$2.00', '$5.00', '$10.00', '$50.00']);
}, 20_000);

test('offline, both tiles say the payment is sent when back online and the store may refuse', async () => {
  await startTender('Cash', 'offline');
  await screen.findByTestId('checkout-method-pos_card');
  expect(screen.getByTestId('checkout-method-sent-later-pos_cash').textContent).toBe('Sent when back onlineStore may refuse');
  expect(screen.getByTestId('checkout-method-sent-later-pos_card').textContent).toBe('Sent when back onlineStore may refuse');
  expect(disabled()).not.toBe('true');
}, 20_000);

test('a store that cannot be reached counts as offline for the tiles', async () => {
  await startTender('Card terminal', 'online-website-unavailable');
  expect(screen.getByTestId('checkout-method-sent-later-pos_card')).not.toBeNull();
}, 20_000);

test('online, the tiles carry no sent-later line', async () => {
  await startTender('Cash');
  expect(screen.queryByTestId('checkout-method-sent-later-pos_cash')).toBeNull();
  expect(screen.queryByTestId('checkout-method-sent-later-pos_card')).toBeNull();
  expect(screen.queryByTestId('checkout-offline')).toBeNull();
}, 20_000);

// WCPOS v2: tender-pane.tsx:280, :1030 (methodIcon), tabler register.svg and card.svg.
const glyphPaths = (glyph: HTMLElement) => Array.from(glyph.querySelectorAll('path')).map(path => path.getAttribute('d')?.slice(0, 14));

test('the Cash tile draws v2\'s register glyph and the Card tile its card glyph', async () => {
  await startTender('Cash');
  const cash = within(screen.getByTestId('checkout-method-pos_cash'));
  const card = within(await screen.findByTestId('checkout-method-pos_card'));
  expect(glyphPaths(cash.getByTestId('checkout-method-icon-pos_cash-register'))).toEqual(['M21 15h-2.5a1.', 'M16 10V4a2 2 0']);
  expect(glyphPaths(card.getByTestId('checkout-method-icon-pos_card-card'))).toEqual(['M3 8a3 3 0 0 1']);
  expect(cash.queryByTestId('checkout-method-icon-pos_cash-card')).toBeNull();
  expect(card.queryByTestId('checkout-method-icon-pos_card-register')).toBeNull();
}, 20_000);

test('each method glyph comes before its title inside the tile', async () => {
  await startTender('Cash');
  await screen.findByTestId('checkout-method-pos_card');
  for (const [id, glyph, title] of [['pos_cash', 'register', 'Cash'], ['pos_card', 'card', 'Card']] as const) {
    const tile = within(screen.getByTestId(`checkout-method-${id}`));
    const icon = tile.getByTestId(`checkout-method-icon-${id}-${glyph}`);
    expect(icon.compareDocumentPosition(tile.getByText(title)) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  }
}, 20_000);

// WCPOS v2: tender-pane.tsx:284-299, core.json pos_checkout.part_payment_left.
test('a cash entry below the total is a part payment with what is left after it', async () => {
  await startTender('Cash');
  press('clear', '1', '0', '0');
  expect(text('checkout-entry-hint')).toBe('Part payment · $2.00 left after this');
}, 20_000);

// WCPOS v2: tender-pane.tsx:437-440, AmountFigure tone="ok".
test('change due reads in the success ink', async () => {
  await startTender('Cash');
  press('clear', '1', '0', '0', '0');
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  expect(classesOf('checkout-entry-hint')).toContain('text-success');
  expect(classesOf('checkout-entry-hint')).not.toContain('text-foreground');
}, 20_000);

// WCPOS v2: tender-pane.tsx:430-434, core.json pos_checkout.offline.
test('offline, the To pay row ends with an Offline caption', async () => {
  await startTender('Cash', 'offline');
  expect(text('checkout-offline')).toBe('Offline');
  expect(classesOf('checkout-offline')).toEqual(expect.arrayContaining(['text-xs', 'text-warning-text']));
}, 20_000);

/** Holds the next order save until the returned release is called, so a test reads the pane while it saves. */
function holdSave(): () => void {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const insert = orders!.insert.bind(orders!);
  vi.spyOn(orders!, 'insert').mockImplementationOnce(async doc => { await gate; return insert(doc); });
  return release;
}

test('an open checkout keeps the till in this tab until the order is saved', async () => {
  await openCart();
  expect(heldFor()).toBeUndefined();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-keypad');
  expect(heldFor()).toBe('payment');
  const release = holdSave();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  await waitFor(() => expect(text('checkout-commit')).toBe('Saving order…'));
  expect(heldFor()).toBe('payment');
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await waitFor(() => expect(heldFor()).toBeUndefined());
}, 20_000);

test('#928 a held Enter outside the till presses nothing during a payment, and still does in the cart', async () => {
  await openCart();
  const outside = document.body.appendChild(document.createElement('button'));
  try {
    expect(fireEvent.keyDown(outside, { key: 'Enter', repeat: true })).toBe(true);
    fireEvent.click(screen.getByTestId('cart-checkout'));
    await screen.findByTestId('checkout-keypad');
    expect(fireEvent.keyDown(outside, { key: 'Enter', repeat: true })).toBe(false);
  } finally {
    outside.remove();
  }
}, 20_000);

test('a part payment keeps the till in this tab', async () => {
  await startTender('Cash', 'online-website-available', true);
  await takeLeg(100);
  await waitFor(() => expect(text('checkout-ledger-remaining')).toBe('$2.00'));
  expect(heldFor()).toBe('payment');
}, 20_000);

test('a checkout closed with nothing taken lets the till go', async () => {
  await startTender('Cash', 'online-website-available', true);
  expect(heldFor()).toBe('payment');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  expect(heldFor()).toBeUndefined();
}, 20_000);

// WCPOS v2: tender-pane.tsx:1055-1072 (the commit is `loading` while it saves) and button/index.tsx:258-266 (a Loader before
// the label); tender-pane.tsx:120-125, 437-449 (the keypad keeps the entry it had, so its change still reads while it saves).
test('the commit spins while the take saves and still reads Saving order…', async () => {
  await startTender('Cash');
  press('clear', '5', '0', '0');
  const release = holdSave();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  await waitFor(() => expect(text('checkout-commit')).toBe('Saving order…'));
  expect(within(screen.getByTestId('checkout-commit')).getByTestId('checkout-commit-spinner')).not.toBeNull();
  expect(text('checkout-entry-hint')).toBe('Change $2.00');
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);

test('the commit does not spin before the press, enabled or disabled', async () => {
  await startTender('Cash');
  expect(disabled()).not.toBe('true');
  expect(screen.queryByTestId('checkout-commit-spinner')).toBeNull();
  press('clear');
  expect(disabled()).toBe('true');
  expect(screen.queryByTestId('checkout-commit-spinner')).toBeNull();
}, 20_000);

// WCPOS v2: tender-pane.tsx:46-58, 106, 587-591; core.json pos_checkout.store_not_answering.
const SLOW = "The store isn't answering. Keep waiting.";
/** Only setTimeout is faked, from before the press, so the pane's slow-save timer is the one these tests move. */
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** `fakeTimers` with a clock that moves too: the scan detector reads the time between two keys. */
const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
/** Presses each key on the focused element, `gap` ms apart. False when the last one was prevented. */
function typeKeys(keys: Iterable<string>, gap: number): boolean {
  let allowed = true;
  for (const key of keys) {
    allowed = fireEvent.keyDown(document.activeElement!, { key });
    advance(gap);
  }
  return allowed;
}
const SCANNED = 'A barcode was scanned. Enter the amount again.';
const scanLine = () => screen.queryByTestId('checkout-scan-cleared')?.textContent;

test("a save held past 4 s says the store isn't answering, and the line goes with the save", async () => {
  await startTender('Cash');
  const release = holdSave();
  fakeTimers();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(text('checkout-commit')).toBe('Saving order…');
  advance(3_900);
  expect(screen.queryByTestId('checkout-save-slow')).toBeNull();
  advance(100);
  expect(text('checkout-save-slow')).toBe(SLOW);
  expect(classesOf('checkout-save-slow')).toEqual(expect.arrayContaining(['text-center', 'text-sm', 'text-warning-text']));
  vi.useRealTimers();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  expect(screen.queryByTestId('checkout-save-slow')).toBeNull();
}, 20_000);

test("multi: the paying leg's save says the store isn't answering after 4 s", async () => {
  await startTender('Cash', 'online-website-available', true);
  const release = holdSave();
  fakeTimers();
  await takeLeg(300);
  // D1: the paying leg completes the sale from the render that holds it; let that save start.
  await act(async () => {});
  advance(3_900);
  expect(screen.queryByTestId('checkout-save-slow')).toBeNull();
  advance(100);
  expect(text('checkout-save-slow')).toBe(SLOW);
  vi.useRealTimers();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  expect(screen.queryByTestId('checkout-save-slow')).toBeNull();
}, 20_000);

// The failing insert is ledger-pane.test's pattern; this file had none of its own.
test("a failed save does not say the store isn't answering", async () => {
  await startTender('Cash');
  vi.spyOn(orders!, 'insert').mockRejectedValueOnce(new Error('disk full'));
  // The failed save waits on a timer of its own before the error lands, so fake time also follows the clock here.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  fireEvent.click(screen.getByTestId('checkout-commit'));
  await screen.findByText('The sale could not be saved: disk full');
  advance(4_000);
  expect(screen.queryByTestId('checkout-save-slow')).toBeNull();
}, 20_000);

// #763: the library keeps the finished sale after a failed save and sends that same one again.
const NOT_SAVED = 'The sale could not be saved: disk full';
const commit = () => { fireEvent.click(screen.getByTestId('checkout-commit')); };
const stored = async () => (await orders!.find().exec()).map(row => row.toJSON() as PosOrder);
function commitIsSaving() {
  expect(text('checkout-commit')).toBe('Saving order…');
  expect(disabled()).toBe('true');
  expect(screen.queryByTestId('checkout-commit-spinner')).not.toBeNull();
}
async function commitOffersRetry() {
  await waitFor(() => expect(text('checkout-commit')).toBe('Try again'));
  expect(disabled()).not.toBe('true');
  expect(screen.queryByTestId('checkout-commit-spinner')).toBeNull();
  expect(screen.getByText(NOT_SAVED)).not.toBeNull();
  expect(await stored()).toEqual([]);
}
/** $3.00 in cash (`typed` on the keypad), taken, whose save failed: `insert` has the order of the first try. */
async function failedSave(status?: OnlineStatus, typed = '') {
  const send = await startTender('Cash', status);
  if (typed) press(...typed);
  const insert = vi.spyOn(orders!, 'insert').mockRejectedValueOnce(new Error('disk full'));
  commit();
  if (status === 'offline') fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  await commitOffersRetry();
  return { send, insert, first: insert.mock.calls[0][0] as PosOrder };
}
/** The one stored sale is the first try's: its id, and its one payment of $3.00. */
async function storedOnce(first: PosOrder) {
  expect((await stored()).map(({ id, payments }) => ({ id, payments: payments.map(p => [p.id, p.method, p.amountMinor]) })))
    .toEqual([{ id: first.id, payments: [[first.payments[0].id, 'cash', 300]] }]);
}

test('a failed save can be tried again and stores one sale', async () => {
  const { send, first } = await failedSave();
  for (const id of ['checkout-keypad-key-1', 'checkout-quick-exact', 'checkout-close']) {
    expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
  }
  commit();
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300 })]);
  await storedOnce(first);
}, 20_000);

test('Try again pressed twice quickly runs one save, and the commit reads Saving order… until it ends', async () => {
  const { insert, first } = await failedSave();
  const release = holdSave();
  // One act for both presses: the second lands before the pane is drawn again.
  act(() => { commit(); commit(); });
  commitIsSaving();
  await act(async () => {});
  commitIsSaving();
  expect(insert).toHaveBeenCalledTimes(2);
  // Only complete() ran: a setTender on the finished sale would put its own refusal here.
  expect(screen.getByText(NOT_SAVED)).not.toBeNull();
  expect(await stored()).toEqual([]);
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await storedOnce(first);
}, 20_000);

test('a second save that fails too can be tried again', async () => {
  const { insert, first } = await failedSave();
  insert.mockRejectedValueOnce(new Error('disk full'));
  commit();
  commitIsSaving();
  await commitOffersRetry();
  expect(insert).toHaveBeenCalledTimes(2);
  commit();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await storedOnce(first);
}, 20_000);

test('offline, Try again asks no second question', async () => {
  const { first } = await failedSave('offline');
  commit();
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await storedOnce(first);
}, 20_000);

test('a save that failed after the order was stored offers Continue, not Try again', async () => {
  await startTender('Cash');
  const insert = orders!.insert.bind(orders!);
  const failing = vi.spyOn(orders!, 'insert').mockImplementationOnce(async doc => { await insert(doc); throw new Error('disk full'); });
  commit();
  await screen.findByRole('button', { name: 'Continue' });
  await act(async () => {});
  expect(screen.getByText(NOT_SAVED)).not.toBeNull();
  commitIsSaving();
  await storedOnce(failing.mock.calls[0][0] as PosOrder);
}, 20_000);

test('an error that stands while the first save runs does not offer Try again', async () => {
  await startTender('Card terminal');
  // The library drops a reference with a NUL character, says so, and the sale is saved without it.
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-9\0' } });
  const release = holdSave();
  commit();
  expect(screen.getByText(/^The terminal's payment reference couldn't be kept/)).not.toBeNull();
  commitIsSaving();
  expect(await stored()).toEqual([]);
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);

/** Crosses the width limit (phone below 900, which alone has the tab bar): the pane keeps its place and its state (#907). */
function changeLayout(width: number) {
  const old = screen.getByTestId('checkout-tender');
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  const phone = width < 900;
  expect(screen.queryByTestId('pos-tab-cart') !== null).toBe(!phone);
  redraw();
  expect(screen.queryByTestId('pos-tab-cart') !== null).toBe(phone);
  expect(screen.getByTestId('checkout-tender')).toBe(old);
}
function showsTenDollarsCash() {
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  expect(text('checkout-tendered-line')).toBe('Tendered $10.00');
  expect(screen.getByTestId('checkout-method-pos_cash').getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByLabelText('Terminal reference')).toBeNull();
}
const tileStates = () => screen.getAllByTestId(/^checkout-method-pos_(cash|card)$/).map(tile => tile.getAttribute('aria-disabled'));

test('$10.00 tendered stays shown through a failed save and a layout change, and Try again stores its change', async () => {
  const { send, first } = await failedSave(undefined, '1000');
  showsTenDollarsCash();
  for (const width of [600, 900]) {
    changeLayout(width);
    showsTenDollarsCash();
    await commitOffersRetry();
  }
  commit();
  await sentPayments(send);
  await storedOnce(first);
  expect((await stored())[0].payments[0]).toMatchObject({ tenderedMinor: 1000, changeMinor: 700 });
}, 20_000);

test('the tiles and the keypad change nothing after a failed save, nor while the retry saves', async () => {
  const { first } = await failedSave(undefined, '1000');
  const nothingChanges = () => {
    expect(tileStates()).toEqual(['true', 'true']);
    fireEvent.click(screen.getByTestId('checkout-method-pos_card'));
    press('clear');
    showsTenDollarsCash();
  };
  nothingChanges();
  const release = holdSave();
  commit();
  commitIsSaving();
  nothingChanges();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await storedOnce(first);
}, 20_000);

test('a card reference is read-only after a failed save, stays through a layout change and is stored', async () => {
  await startTender('Card terminal');
  const field = () => screen.getByLabelText<HTMLInputElement>('Terminal reference');
  expect(field().readOnly).toBe(false);
  fireEvent.change(field(), { target: { value: 'T-9' } });
  vi.spyOn(orders!, 'insert').mockRejectedValueOnce(new Error('disk full'));
  commit();
  await commitOffersRetry();
  expect([field().readOnly, field().value]).toEqual([true, 'T-9']);
  changeLayout(600);
  expect([field().readOnly, field().value]).toEqual([true, 'T-9']);
  expect(screen.getByTestId('checkout-method-pos_card').getAttribute('aria-selected')).toBe('true');
  commit();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  expect((await stored()).map(({ payments }) => payments)).toEqual([[expect.objectContaining({ method: 'external', amountMinor: 300, reference: 'T-9' })]]);
}, 20_000);

test('a layout change while the retry saves keeps Saving order… and starts no other save', async () => {
  const { insert, first } = await failedSave(undefined, '1000');
  const release = holdSave();
  commit();
  changeLayout(600);
  commitIsSaving();
  showsTenDollarsCash();
  commit();
  await act(async () => {});
  // Read before the release: holdSave's own pass to the store counts as a call too.
  expect(insert).toHaveBeenCalledTimes(2);
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  await storedOnce(first);
}, 20_000);

test('the sale after a stored retry starts at its own balance with the tiles on', async () => {
  await failedSave(undefined, '1000');
  commit();
  await screen.findByTestId('receipt-order');
  fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
  fireEvent.click(await screen.findByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-keypad');
  expect([text('checkout-entry'), text('checkout-entry-hint'), text('checkout-commit')]).toEqual(['$3.00', '', 'Take $3.00 in Cash']);
  expect(disabled()).not.toBe('true');
  expect(tileStates()).toEqual([null, null]);
}, 20_000);

test('useSingleSave: a save that never ends marks only its own sale, and one that ends late leaves the next mark', async () => {
  const ends: (() => void)[] = [];
  const saleOf = (id: string) => ({ order: { id }, saving: true, complete: () => new Promise<void>(resolve => { ends.push(resolve); }) }) as never;
  const { result, rerender } = renderHook(({ id }) => useSingleSave(saleOf(id)), { initialProps: { id: 'a' } });
  const entry = { state: initTenderState({ methodId: 'pos_card', balanceMinor: 300 }), reference: 'T-9' };
  act(() => result.current.complete(entry));
  expect(result.current).toMatchObject({ completing: true, kept: entry });
  rerender({ id: 'b' });
  expect(result.current).toMatchObject({ completing: false, kept: undefined });
  act(() => result.current.complete(entry));
  await act(async () => { ends[0](); });
  expect(result.current.completing).toBe(true);
  await act(async () => { ends[1](); });
  expect(result.current.completing).toBe(false);
});

// In the pane a failed save keeps its error until success, which unmounts it, so the reset is read at the hook.
test('useElapsed resets when active changes, so a second save waits the full delay again', () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(({ active }) => useElapsed(active, 4_000), { initialProps: { active: true } });
  advance(4_000);
  expect(result.current).toBe(true);
  rerender({ active: false });
  expect(result.current).toBe(false);
  rerender({ active: true });
  expect(result.current).toBe(false);
  advance(3_900);
  expect(result.current).toBe(false);
  advance(100);
  expect(result.current).toBe(true);
});

// WCPOS v2: tender-pane.tsx:171, 732-812. The library pane's `percentSplit` draws the tile and the chips (B-2b parity P5-P7).
test('P5-P7: the Split strip offers the Percent tile, and Percent shows the four shares and Type', async () => {
  await startTender('Cash', 'online-website-available', true, '20.00');
  expect(screen.queryByTestId('tender-percent')).toBeNull();
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  expect(text('tender-percent')).toBe('Percenta share');
  expect([2, 3, 4, 5, 6].map(ways => screen.queryByTestId(`tender-split-even-${ways}`) !== null)).toEqual([true, true, true, true, true]);
  fireEvent.click(screen.getByTestId('tender-percent'));
  expect(screen.getByText('Percent of the rest')).not.toBeNull();
  expect([10, 20, 25, 50].map(value => text(`tender-percent-${value}`))).toEqual(['10 %', '20 %', '25 %', '50 %']);
  expect(text('tender-percent-type')).toBe('Type');
  expect(screen.getByTestId('tender-percent-type').getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByTestId('tender-percent')).toBeNull();
  expect(text('tender-entry-amount')).toBe('$0.00');
}, 20_000);

// WCPOS v2: tender-state.ts:298-300 and :198-213, tender-figures.ts:111-113 (a share of the balance still due).
test('P6: 50 % of a 20.00 balance is a 10.00 leg, and 50 % of the rest after it is 5.00', async () => {
  await startTender('Cash', 'online-website-available', true, '20.00');
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-percent'));
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  expect(screen.getByTestId('tender-percent-50').getAttribute('aria-pressed')).toBe('true');
  expect(text('tender-entry-amount')).toBe('$10.00');
  expect(text('tender-entry-hint')).toBe('50 % of $20.00 · type another share');
  expect(text('tender-take')).toContain('$10.00');
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  await waitFor(() => expect(text('checkout-ledger-remaining')).toBe('$10.00'));
  expect(screen.queryByTestId('tender-percent-type')).toBeNull();
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  if (!screen.queryByTestId('tender-percent')) fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-percent'));
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  expect(text('tender-entry-amount')).toBe('$5.00');
  expect(text('tender-entry-hint')).toBe('50 % of $10.00 · type another share');
}, 20_000);

// The keypad has no decimal key for a share. The tender reducer refuses a whole percent above 100.
test('P7: a typed share is a whole percent of the balance and a share above 100 % is refused', async () => {
  await startTender('Cash', 'online-website-available', true, '20.00');
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-percent'));
  fireEvent.click(screen.getByTestId('tender-percent-25'));
  fireEvent.click(screen.getByTestId('tender-percent-type'));
  expect(text('tender-entry-amount')).toBe('$0.00');
  fireEvent.click(screen.getByTestId('tender-keypad-key-1'));
  fireEvent.click(screen.getByTestId('tender-keypad-key-2'));
  expect(text('tender-entry-amount')).toBe('$2.40');
  expect(text('tender-entry-hint')).toBe('12 % of $20.00 · type another share');
  expect(screen.getByTestId('tender-percent-type').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByTestId('tender-keypad-key-5'));
  expect(text('tender-entry-amount')).toBe('$0.00');
  expect(screen.getByTestId('tender-entry-refused')).not.toBeNull();
  expect(screen.getByTestId('tender-take').getAttribute('aria-disabled')).toBe('true');
}, 20_000);

// WCPOS v2: tender-state.ts `pick-method` keeps the percent.
test('P6: a method tile keeps the percent, as v2', async () => {
  await startTender('Cash', 'online-website-available', true, '20.00');
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-percent'));
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  expect(text('tender-entry-amount')).toBe('$10.00');
  expect(text('tender-take')).toContain('Cash');
  fireEvent.click(screen.getByTestId('tender-method-pos_card'));
  expect(text('tender-take')).not.toContain('Cash');
  expect(text('tender-take')).toContain('Card');
  expect(screen.getByTestId('tender-percent-50').getAttribute('aria-pressed')).toBe('true');
  expect(text('tender-entry-amount')).toBe('$10.00');
  expect(text('tender-take')).toContain('$10.00');
}, 20_000);

test.each([false, true])('multi %s: the tender has the Checkout title bar with an X labelled Close, and no Back', async multi => {
  await startTender('Cash', 'online-website-available', multi);
  const bar = screen.getByTestId('checkout-title-bar');
  expect(within(bar).getByTestId('checkout-title').textContent).toBe('Checkout');
  expect(within(bar).getByTestId('checkout-close').getAttribute('aria-label')).toBe('Close');
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
}, 20_000);

test('single: the X returns to the cart', async () => {
  await startTender('Cash');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.queryByTestId('checkout-tender')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
}, 20_000);

test('single: the X is disabled while the sale saves, and a press keeps the tender', async () => {
  await startTender('Cash');
  const release = holdSave();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(screen.getByTestId('checkout-close').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.getByTestId('checkout-tender')).not.toBeNull();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);

// PARITY 95: the single pane's tiles are the store's own list.
const [cashRow, cardRow] = forkList.methods;
const off = (row: object) => ({ ...row, pos_enabled: false });
const cod = { ...cardRow, id: 'cod', title: 'Cash on delivery', kind: 'other' };
const NO_METHOD = "This store has no payment method the till can use. Switch one on in the store's POS settings.";

/** The store answers `/payment-methods` with these rows (null: a 404); the result changes them, and `hold` keeps the answer back. */
function storeSends(rows: object[] | null, hold?: Promise<unknown>) {
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/stores')) return Response.json(stores);
    if (!String(input).endsWith('/payment-methods')) return fetch(input);
    await hold;
    return rows ? Response.json({ ...forkList, methods: rows }) : new Response(null, { status: 404 });
  });
  return (next: object[]) => { rows = next; };
}
// The till stores each readable answer, so a stored list means the answer is in.
const listRead = () => waitFor(() => expect(localStorage.getItem('tallywoo.payment_methods.v1')).not.toBeNull());

/** Checkout on a till that has the store's list. `started` has the method of each checkout press, `stage` the sale's stage. */
async function checkoutWith(rows: object[] | null, status?: OnlineStatus, multi = false, hold?: Promise<unknown>, price?: string,
  capabilities?: ComponentProps<typeof SaleScreen>['capabilities']) {
  const started: string[] = [];
  let sale!: Parameters<typeof TenderStart.useTenderStart>[0];
  const { useTenderStart } = TenderStart;
  vi.spyOn(TenderStart, 'useTenderStart').mockImplementation((...args) => {
    [sale] = args;
    const start = useTenderStart(...args);
    return method => { started.push(method); return start(method); };
  });
  const change = storeSends(rows, hold);
  const send = await openCart(status, multi, price, undefined, capabilities);
  if (!hold) await listRead();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  return { send, change, started, stage: () => sale.stage, sale: () => sale };
}
const tiles = () => screen.queryAllByTestId(/^checkout-method-pos_(cash|card)$/).map(tile => tile.dataset.testid);
const CASH_TILE = 'checkout-method-pos_cash';
const CARD_TILE = 'checkout-method-pos_card';
/** No payment is on the sale: the whole total is due, nothing reads as taken and there is nothing to remove. */
function emptyLedger(due = '$3.00') {
  expect(text('checkout-ledger-empty')).toBe('No payments yet');
  expect(screen.queryAllByTestId(/^checkout-(remove-)?leg-/)).toEqual([]);
  expect(screen.queryByTestId('checkout-ledger-paid-in-full')).toBeNull();
  expect(text('checkout-ledger-remaining')).toBe(due);
}

test('row 46: a $0.00 sale without a payment offers Complete sale (#809)', async () => {
  storeSends([cashRow]);
  await openCart(undefined, false, '0.00');
  await listRead();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  expect(text('checkout-commit')).toBe('Complete sale');
  expect(disabled()).not.toBe('true');
});

test('#793 row 4: a $0.00 sale takes no typed amount and shows no change', async () => {
  storeSends([cashRow]);
  await openCart(undefined, false, '0.00');
  await listRead();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  for (const key of '1000') fireEvent.keyDown(screen.getByTestId('checkout-tender'), { key });
  expect(screen.queryByText(/^Change/)).toBeNull();
  expect(screen.queryByTestId('checkout-keypad')).toBeNull();
  expect(tiles()).toEqual([]);
  expect([text('checkout-entry'), text('checkout-commit')]).toEqual(['$0.00', 'Complete sale']);
  expect(disabled()).not.toBe('true');
});

test('row 47: a $0.00 sale without a payment or methods offers Complete sale, with no message and no tile (#809)', async () => {
  storeSends([off(cashRow), off(cardRow)]);
  await openCart(undefined, false, '0.00');
  await listRead();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  expect(tiles()).toEqual([]);
  expect(screen.queryByTestId('tender-methods-problem')).toBeNull();
  expect(text('checkout-commit')).toBe('Complete sale');
  expect(disabled()).not.toBe('true');
});

const completeId = (multi: boolean) => multi ? 'tender-complete' : 'checkout-commit';
/** Presses Complete sale of a free sale: it is stored and sent once, with a total of 0 and no payment, and asks nothing. */
async function completesFree(send: Awaited<ReturnType<typeof openCart>>, multi: boolean) {
  const button = await screen.findByTestId(completeId(multi));
  expect([button.textContent, button.getAttribute('aria-disabled') === 'true']).toEqual(['Complete sale', false]);
  fireEvent.click(button);
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  const { totalMinor, payments } = await sentOrder(send);
  expect({ totalMinor, payments }).toEqual({ totalMinor: 0, payments: [] });
  expect((await stored()).map(({ totalMinor, payments }) => ({ totalMinor, payments }))).toEqual([{ totalMinor: 0, payments: [] }]);
}

// Before #809 the single pane's button was off and read "Take $0.00 in Cash" (or Card); with no method on, NO_METHOD stood in its place.
test.each([
  { row: '1 single, cash', rows: [cashRow, cardRow], multi: false, started: 'cash' },
  { row: '2 single, card', rows: [off(cashRow), cardRow], multi: false, started: 'external' },
  // Guard: the split pane completed such a sale before too.
  { row: '3 split', rows: [cashRow, cardRow], multi: true, started: 'cash' },
  { row: '4 single, no method on', rows: [off(cashRow), off(cardRow)], multi: false, started: 'cash' },
  { row: '4 split, no method on', rows: [off(cashRow), off(cardRow)], multi: true, started: 'cash' },
  { row: '1 offline, which asks nothing', rows: [cashRow, cardRow], multi: false, started: 'cash', status: 'offline' as const },
])('#809 row $row: a free sale completes with no payment', async ({ rows, multi, started, status }) => {
  const till = await checkoutWith(rows, status, multi, undefined, '0.00');
  expect(till.started).toEqual([started]);
  await completesFree(till.send, multi);
}, 20_000);

/** Split checkout of a free sale before the store has answered; `answer` lets its list in. */
async function freeSplitBeforeAnswer() {
  let letIn!: () => void;
  const till = await checkoutWith([cashRow, cardRow], undefined, true, new Promise<void>(resolve => { letIn = resolve; }), '0.00');
  expect(localStorage.getItem('tallywoo.payment_methods.v1')).toBeNull();
  return { ...till, answer: async () => { letIn(); await listRead(); } };
}
/** Adds a Cold Brew of $12.00 to the open sale. */
function addTwelve(sale: ReturnType<typeof useSale>) {
  const { product } = createWooCommerceConnector().traits;
  sale.add(catalogueEntries([{ ...products[1], price: '12.00', regular_price: '12.00', sale_price: '', on_sale: false }], product, { currency: 'USD' })[0], product);
}

// Before #809 "Loading payment methods…" stood in place of the pane.
test('#809 row 5: a free sale completes in the split pane before the store has answered', async () => {
  const { send } = await freeSplitBeforeAnswer();
  expect(screen.queryByTestId('tender-methods-loading')).toBeNull();
  await completesFree(send, true);
}, 20_000);

// The store's answer starts the tender. Started before it, the tender keeps a method no tile of the store has, so there is no Take.
test("#809 the split pane opened before the store has answered takes the store's Cash once the sale has a price", async () => {
  const { send, sale, answer } = await freeSplitBeforeAnswer();
  await screen.findByTestId('tender-complete');
  await answer();
  act(() => addTwelve(sale()));
  expect((await screen.findByTestId('tender-method-pos_cash')).getAttribute('aria-selected')).toBe('true');
  expect(text('tender-take')).toBe('Take $12.00 in Cash');
  await pressTake(true);
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 1200, tenderedMinor: 1200, changeMinor: 0 })]);
  expect((await stored()).map(({ payments }) => payments)).toEqual([[expect.objectContaining({ method: 'cash', methodId: 'pos_cash' })]]);
}, 20_000);

test('a free sale given a price before the store has answered waits for its list, then takes its Cash', async () => {
  const { send, sale, answer } = await freeSplitBeforeAnswer();
  await screen.findByTestId('tender-complete');
  act(() => addTwelve(sale()));
  expect(screen.queryByTestId('tender-methods-loading')).not.toBeNull();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  await answer();
  expect((await screen.findByTestId('tender-method-pos_cash')).getAttribute('aria-selected')).toBe('true');
  expect(text('tender-take')).toBe('Take $12.00 in Cash');
  await pressTake(true);
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 1200, tenderedMinor: 1200, changeMinor: 0 })]);
  expect((await stored()).map(({ payments }) => payments)).toEqual([[expect.objectContaining({ method: 'cash', methodId: 'pos_cash' })]]);
}, 20_000);

// Single: before #809 the free frame's button was off, so nothing reached the library and it refused nothing. Split: guard.
test.each([false, true])('#809 row 6, split %s: a price that arrives as Complete sale is pressed leaves no payment, and the button asks for the money', async multi => {
  const { send, sale, stage } = await checkoutWith([cashRow, cardRow], undefined, multi, undefined, '0.00');
  const button = await screen.findByTestId(completeId(multi));
  // One act: the press runs on the free frame, before the price is drawn.
  act(() => { addTwelve(sale()); fireEvent.click(button); });
  expect(await screen.findAllByText(/underpaid/)).not.toEqual([]);
  emptyLedger('$12.00');
  expect(stage()).toEqual({ kind: 'tender', method: 'cash' });
  expect(await stored()).toEqual([]);
  expect(send).not.toHaveBeenCalled();
  if (!multi) {
    // The single pane opened on nothing due and does not follow the balance.
    expect([text('checkout-commit'), disabled()]).toEqual(['Take $0.00 in Cash', 'true']);
    fireEvent.click(screen.getByTestId('checkout-quick-exact'));
  }
  expect(text(multi ? 'tender-take' : 'checkout-commit')).toBe('Take $12.00 in Cash');
  await pressTake(multi);
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 1200 })]);
}, 20_000);

test('only pos_card switched on: Card is the one tile, selected at once, and Take sends one external payment', async () => {
  const { send, started } = await checkoutWith([off(cashRow), cardRow]);
  expect(tiles()).toEqual([CARD_TILE]);
  expect(screen.getByTestId(CARD_TILE).getAttribute('aria-selected')).toBe('true');
  expect(started).toEqual(['external']);
  emptyLedger();
  expect(text('checkout-commit')).toBe('Take $3.00 in Card');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300 })]);
}, 20_000);

test('a Card tile pressed and not taken is no payment, and Close goes back at once with no void', async () => {
  const { send } = await checkoutWith([cashRow, cardRow]);
  fireEvent.click(screen.getByTestId(CARD_TILE));
  expect(screen.getByTestId(CARD_TILE).getAttribute('aria-selected')).toBe('true');
  emptyLedger();
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
  expect(screen.getByTestId('cart-checkout')).not.toBeNull();
  expect(await orders!.database.collections.tender_voids.find().exec()).toEqual([]);
  expect(send).not.toHaveBeenCalled();
}, 20_000);

test('Card, then Cash, then Card again, and Take sends one external payment of the total', async () => {
  const { send } = await checkoutWith([cashRow, cardRow]);
  for (const tile of [CARD_TILE, CASH_TILE, CARD_TILE]) {
    fireEvent.click(screen.getByTestId(tile));
    emptyLedger();
  }
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300 })]);
}, 20_000);

test('multi: with only pos_card switched on, Checkout starts on cash and no tile is selected', async () => {
  const { started } = await checkoutWith([off(cashRow), cardRow], undefined, true);
  const tile = await screen.findByTestId('tender-method-pos_card');
  expect(screen.getAllByTestId(/^tender-method-pos_(cash|card)$/)).toEqual([tile]);
  expect(started).toEqual(['cash']);
  expect(tile.getAttribute('aria-selected')).toBe('false');
  emptyLedger();
}, 20_000);

const splitTiles = () => screen.queryAllByTestId(/^tender-method-(pos_cash|pos_card|cod)$/).map(tile => tile.dataset.testid);
const splitWith = (rows: object[], orderCreate: number) => checkoutWith(rows, undefined, true, undefined, undefined, { orderCreate });

test('split, order.create 6: cod is not offered', async () => {
  await splitWith([cashRow, cardRow, cod], 6);
  await screen.findByTestId('tender-method-pos_cash');
  expect(splitTiles()).toEqual(['tender-method-pos_cash', 'tender-method-pos_card']);
}, 20_000);

test('split, order.create 14: cod is offered, and the order sent names cod', async () => {
  const { send } = await splitWith([cashRow, cardRow, cod], 14);
  await screen.findByTestId('tender-method-cod');
  expect(splitTiles()).toEqual(['tender-method-pos_cash', 'tender-method-pos_card', 'tender-method-cod']);
  fireEvent.click(screen.getByTestId('tender-method-cod'));
  await pressTake(true);
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', methodId: 'cod', amountMinor: 300 })]);
}, 20_000);

/** The same send again, through the app's real transport to a WCPOS 2.0.11 store whose list is `rows`: the payments it is asked to record. */
async function postedTo(rows: object[], send: Awaited<ReturnType<typeof startTender>>) {
  const [batch, context] = send.mock.calls[0];
  const posted: { revision: string; payment: { amount: string } }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = `${init?.method} ${String(input).replace(`${home}/wp-json/wcpos/v2`, '')}`;
    if (request === 'GET /site') return Response.json({ wcpos_version: '2.0.11' });
    if (request === 'GET /stores') return Response.json(stores);
    if (request === 'GET /payment-methods') return Response.json({ ...forkList, methods: rows });
    if (request === 'POST /push/orders') {
      return Response.json({ document: { id: 410, number: '410', total: '3.00' }, currentRevision: 'r1' }, { status: 201 });
    }
    if (request !== 'POST /orders/410/payments') throw new Error(`unexpected fetch ${request}`);
    const body = JSON.parse(String(init?.body));
    posted.push(body);
    return Response.json({ revision: `r${posted.length + 1}`, payment: { amount: body.payment.amount } }, { status: 201 });
  });
  expect(await orderTransport(loadSession()!, () => 'test').send(batch, context)).toEqual({ kind: 'results',
    results: [{ id: batch[0].id, status: 'applied', serverRefs: { orderId: '410', displayId: '410', totalMinor: 300 } }] });
  return posted;
}

// Today's behaviour, not wanted: the till drops the method id `external` and any id over 64 characters, and the
// connector then records Card. When TallyUI#3550 is cured, rows 1 and 2 change.
test.each([
  { row: 'cod (control)', id: 'cod', sent: { methodId: 'cod' }, method_id: 'cod' },
  { row: '1 external', id: 'external', sent: {}, method_id: 'pos_card' },
  { row: '2 an id of 65 characters', id: 'x'.repeat(65), sent: {}, method_id: 'pos_card' },
])('TallyUI#3550, a limit: a payment by $row reaches the store as $method_id', async ({ id, sent, method_id }) => {
  const rows = [cashRow, cardRow, { ...cod, id, title: 'Shop credit' }];
  const { send } = await splitWith(rows, 14);
  fireEvent.click(await screen.findByTestId(`tender-method-${id}`));
  await pressTake(true);
  const payments = await sentPayments(send);
  expect(payments).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300, ...sent })]);
  expect('methodId' in payments[0]).toBe('methodId' in sent);

  expect(await postedTo(rows, send)).toEqual([{ revision: 'r1', payment: expect.objectContaining({ method_id, amount: '3.00' }) }]);
}, 20_000);

test('split, order.create 14: with cod gone from the list before the rest is taken, the order sent and stored still names cod, and the store is asked to record pos_card', async () => {
  const { send, change } = await splitWith([cashRow, cardRow, cod], 14);
  fireEvent.click(await screen.findByTestId('tender-method-cod'));
  for (const key of ['clear', '1', '0', '0']) fireEvent.click(screen.getByTestId(`tender-keypad-key-${key}`));
  await pressTake(true);
  change([cashRow, cardRow]);
  const connector = createWooCommerceConnector();
  const context = () => ({ connectorId: 'woo', baseUrl: `${home}/wp-json/wcpos/v2`, headers: {} });
  const orders = renderHook(() => useTillPaymentMethods(connector, context));
  await waitFor(() => expect(orders.result.current.methods.map(method => method.id)).toEqual(['pos_cash', 'pos_card']));
  await takeLeg(200);
  const payments = [{ method: 'external', methodId: 'cod', amountMinor: 100 }, { method: 'cash', methodId: 'pos_cash', amountMinor: 200 }];
  expect(await sentPayments(send)).toMatchObject(payments);
  expect(await stored()).toMatchObject([{ totalMinor: 300, payments }]);
  // The connector reads the list at the send, and names Card for an id that is not on it.
  expect(await postedTo([cashRow, cardRow], send)).toMatchObject([
    { payment: { method_id: 'pos_card', amount: '1.00' } }, { payment: { method_id: 'pos_cash', amount: '2.00' } }]);
}, 20_000);

test.each([false, true])('cash above what is due stores the amount handed over and the change, split %s', async multi => {
  await startTender('Cash', undefined, multi);
  if (multi) await takeLeg(1000);
  else { press('clear', ...'1000'); await pressTake(false); }
  await screen.findByTestId('receipt-order');
  expect(await stored()).toMatchObject([{ payments: [{ method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 }] }]);
}, 20_000);

test('split, order.create 6 with only cod on: a message in place of the pane, until Try again brings Card', async () => {
  const { change } = await splitWith([off(cashRow), off(cardRow), cod], 6);
  await screen.findByTestId('tender-methods-problem');
  expect(text('tender-methods-problem')).toBe(NO_METHOD);
  expect(screen.queryByTestId('tender-take')).toBeNull();
  change([off(cashRow), cardRow, cod]);
  fireEvent.click(screen.getByTestId('tender-methods-retry'));
  await screen.findByTestId('tender-method-pos_card');
  expect(splitTiles()).toEqual(['tender-method-pos_card']);
  expect(screen.queryByTestId('tender-methods-problem')).toBeNull();
}, 20_000);

test('held list: with only cod held, order.create 14 becomes 6: the open split pane offers the Card switched on since', async () => {
  const { change } = await splitWith([off(cashRow), off(cardRow), cod], 14);
  await screen.findByTestId('tender-method-cod');
  change([off(cashRow), cardRow, cod]);
  const connector = createWooCommerceConnector();
  const context = () => ({ connectorId: 'woo', baseUrl: `${home}/wp-json/wcpos/v2`, headers: {} });
  const orders = renderHook(() => useTillPaymentMethods(connector, context));
  await waitFor(() => expect(orders.result.current.methods.map(method => method.id)).toEqual(['pos_card', 'cod']));
  expect(splitTiles()).toEqual(['tender-method-cod']);
  redraw({ orderCreate: 6 });
  await screen.findByTestId('tender-method-pos_card');
  expect(splitTiles()).toEqual(['tender-method-pos_card']);
  expect(screen.queryByTestId('tender-methods-problem')).toBeNull();
}, 20_000);

test('only pos_cash switched on: Cash is the one tile, and cash with change is recorded as before', async () => {
  const { send, started } = await checkoutWith([cashRow, off(cardRow), cod]);
  expect(tiles()).toEqual([CASH_TILE]);
  expect(started).toEqual(['cash']);
  press('clear', '1', '0', '0', '0');
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 })]);
}, 20_000);

test("the store's titles are in the tiles, the hint, the Take button and the offline question", async () => {
  await checkoutWith([{ ...cardRow, title: 'Kort' }, { ...cashRow, title: 'Kontant' }], 'offline');
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  expect(within(screen.getByTestId(CASH_TILE)).getByText('Kontant')).not.toBeNull();
  expect(text('checkout-commit')).toBe('Take $3.00 in Kontant');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(within(screen.getByTestId('checkout-offline-dialog')).getByRole('heading').textContent).toBe('Take $3.00 in Kontant while offline?');
  expect(text('checkout-offline-confirm')).toBe('Take $3.00 in Kontant');
  fireEvent.click(screen.getByTestId('checkout-offline-cancel'));
  fireEvent.click(screen.getByTestId(CARD_TILE));
  press('clear', '4', '0', '0');
  expect(text('checkout-entry-hint')).toBe("Only $3.00 is due — Kort can't give change");
}, 20_000);

test.each([
  { row: 'everything off', rows: [off(cashRow), off(cardRow)] },
  { row: 'only cod on', rows: [off(cashRow), off(cardRow), cod] },
  { row: 'a Card reader beside cod', rows: [off(cashRow), { ...cardRow, capture: { mode: 'reader' } }, cod] },
])('$row: a message in place of the pane, until Try again brings Card', async ({ rows }) => {
  const { send, change, stage } = await checkoutWith(rows);
  const nothingToTake = () => {
    expect(text('tender-methods-problem')).toBe(NO_METHOD);
    expect(tiles()).toEqual([]);
    expect(screen.queryByTestId('checkout-commit')).toBeNull();
  };
  nothingToTake();
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.queryByTestId('tender-methods-problem')).toBeNull();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  nothingToTake();
  change([rows[0], cardRow, ...rows.slice(2)]);
  fireEvent.click(screen.getByTestId('tender-methods-retry'));
  expect((await screen.findByTestId(CARD_TILE)).getAttribute('aria-selected')).toBe('true');
  expect(tiles()).toEqual([CARD_TILE]);
  // The sale is on Card too, as after a tile press, and nothing is taken yet.
  expect(stage()).toEqual({ kind: 'tender', method: 'external' });
  emptyLedger();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300 })]);
}, 20_000);

const realTimeout = setTimeout;
/** The time the store's answer takes, also on a clock the test moves. */
const answerTime = () => new Promise(resolve => { realTimeout(resolve, 50); });
/** Checkout before the store has answered; `answer` lets these rows (null: a 404) in. `cardShown` is true once a Card tile was ever on the page. */
async function checkoutBeforeAnswer(rows: object[] | null, status?: OnlineStatus) {
  let letIn!: () => void;
  let cardShown = false;
  new MutationObserver(() => { cardShown ||= document.querySelector(`[data-testid="${CARD_TILE}"]`) !== null; })
    .observe(document.body, { childList: true, subtree: true });
  const till = await checkoutWith(rows, status, false, new Promise<void>(resolve => { letIn = resolve; }));
  return { ...till, answer: () => act(async () => { letIn(); await answerTime(); }), cardShown: () => cardShown };
}
const reader = { ...cardRow, capture: { mode: 'reader' } };

test.each([{ row: 'a Card reader', rows: [cashRow, reader] }, { row: 'Card switched off', rows: [cashRow, off(cardRow)] }])(
  'before the answer the pane has Cash alone; $row beside Cash never shows a Card tile, and Take sends one cash payment', async ({ rows }) => {
    const { send, answer, cardShown } = await checkoutBeforeAnswer(rows);
    expect(tiles()).toEqual([CASH_TILE]);
    await answer();
    await listRead();
    expect(tiles()).toEqual([CASH_TILE]);
    fireEvent.click(screen.getByTestId('checkout-commit'));
    expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300 })]);
    expect(cardShown()).toBe(false);
  }, 20_000);

test.each([{ row: 'both by hand', rows: [cashRow, cardRow] }, { row: 'a 404', rows: null }])(
  '$row during an open payment: Card appears beside Cash, which stays selected', async ({ rows }) => {
    const { answer } = await checkoutBeforeAnswer(rows);
    expect(tiles()).toEqual([CASH_TILE]);
    await answer();
    expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
    expect(screen.getByTestId(CASH_TILE).getAttribute('aria-selected')).toBe('true');
    emptyLedger();
  }, 20_000);

test('only Card by hand during an open payment: the sale goes to Card with nothing taken, and Take sends one external payment', async () => {
  const { send, stage, answer } = await checkoutBeforeAnswer([off(cashRow), cardRow]);
  expect(tiles()).toEqual([CASH_TILE]);
  await answer();
  expect(tiles()).toEqual([CARD_TILE]);
  expect(screen.getByTestId(CARD_TILE).getAttribute('aria-selected')).toBe('true');
  expect(stage()).toEqual({ kind: 'tender', method: 'external' });
  emptyLedger();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300 })]);
}, 20_000);

test('nothing usable during an open payment: the message and Try again take the place of Cash', async () => {
  const { answer } = await checkoutBeforeAnswer([off(cashRow), reader]);
  expect(tiles()).toEqual([CASH_TILE]);
  await answer();
  expect(text('tender-methods-problem')).toBe(NO_METHOD);
  expect(tiles()).toEqual([]);
  expect(screen.getByTestId('tender-methods-retry')).not.toBeNull();
}, 20_000);

test('an answer without Card during an open payment takes the Card tile away, and Take sends one cash payment', async () => {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const { send, stage, answer } = await checkoutBeforeAnswer([cashRow, off(cardRow)]);
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  fireEvent.click(screen.getByTestId(CARD_TILE));
  await answer();
  expect(tiles()).toEqual([CASH_TILE]);
  expect(stage()).toEqual({ kind: 'tender', method: 'cash' });
  emptyLedger();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300 })]);
}, 20_000);

/** The amount, and what the pane says of a method that went (undefined: nothing). */
const afterGone = () => [text('checkout-entry'), screen.queryByTestId('checkout-method-gone')?.textContent];
const goneText = (from: string, to: string) =>
  `${from} was removed from the payment methods, so this payment was changed to ${to}. Press a payment method before typing an amount.`;
/** A key of the keyboard, typed on the pane that has the focus; false when the pane used it or swallowed it. */
const typeOnPane = (key: string) => {
  expect(document.activeElement).toBe(screen.getByTestId('checkout-tender'));
  return fireEvent.keyDown(document.activeElement!, { key });
};
/** Card is picked, then the store's answer takes it away: the pane changed to Cash by itself. */
async function cardGone() {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const till = await checkoutBeforeAnswer([cashRow, off(cardRow)]);
  fireEvent.click(screen.getByTestId(CARD_TILE));
  await till.answer();
  expect(tiles()).toEqual([CASH_TILE]);
  return till;
}

test('#908 row 1 keys typed after Card went leave the amount, and the pane says why', async () => {
  await cardGone();
  expect([typeOnPane('5'), typeOnPane('Backspace')]).toEqual([false, false]);
  expect(afterGone()).toEqual(['$3.00', goneText('Card', 'Cash')]);
  expect(screen.getByTestId('checkout-method-gone').getAttribute('role')).toBe('alert');
}, 20_000);

test.each([
  { row: '2 the selected Cash tile', button: CASH_TILE, pressed: '$3.00', key: '5', amount: '$0.05' },
  { row: '3 the drawn 5', button: 'checkout-keypad-key-5', pressed: '$0.05', key: '0', amount: '$0.50' },
  { row: '4 Exact', button: 'checkout-quick-exact', pressed: '$3.00', key: '0', amount: '$30.00' },
])('#908 row $row lets the keyboard type again', async ({ button, pressed, key, amount }) => {
  await cardGone();
  typeOnPane('5');
  expect(afterGone()).toEqual(['$3.00', goneText('Card', 'Cash')]);
  fireEvent.click(screen.getByTestId(button));
  expect(afterGone()).toEqual([pressed, undefined]);
  typeOnPane(key);
  expect(afterGone()).toEqual([amount, undefined]);
}, 20_000);

test('#908 row 5 Take needs no other press first', async () => {
  const { send } = await cardGone();
  expect(afterGone()).toEqual(['$3.00', goneText('Card', 'Cash')]);
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(screen.queryByTestId('checkout-method-gone')).toBeNull();
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300 })]);
}, 20_000);

test('#908 rows 6 and 7 Cash went: digits do nothing, and the Terminal reference field still takes them', async () => {
  const { answer } = await checkoutBeforeAnswer([off(cashRow), cardRow]);
  await answer();
  typeOnPane('5');
  expect(afterGone()).toEqual(['$3.00', goneText('Cash', 'Card')]);
  const field = screen.getByLabelText('Terminal reference') as HTMLInputElement;
  expect(fireEvent.keyDown(field, { key: '7' })).toBe(true);
  fireEvent.change(field, { target: { value: '7' } });
  expect(field.value).toBe('7');
  expect(afterGone()).toEqual(['$3.00', goneText('Cash', 'Card')]);
}, 20_000);

test('#908 row 8 an answer that keeps the chosen method stops no key', async () => {
  const { answer } = await checkoutBeforeAnswer([cashRow, cardRow]);
  await answer();
  typeOnPane('5');
  expect(afterGone()).toEqual(['$0.05', undefined]);
}, 20_000);

test('#908 row 9 the notice ends with its checkout', async () => {
  await cardGone();
  expect(afterGone()).toEqual(['$3.00', goneText('Card', 'Cash')]);
  fireEvent.click(screen.getByTestId('checkout-close'));
  fireEvent.click(await screen.findByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  typeOnPane('5');
  expect(afterGone()).toEqual(['$0.05', undefined]);
}, 20_000);

test.each([
  { name: '1 Cash keeps $10 when Card goes', addCard: false },
  { name: '2 Cash keeps $10 when Card appears', addCard: true },
])('#773 $name', async ({ addCard }) => {
  const kept = addCard ? [APP_PAYMENT_METHODS[0]] : APP_PAYMENT_METHODS;
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: kept }));
  const { send, answer } = await checkoutBeforeAnswer(addCard ? [cashRow, cardRow] : [cashRow]);
  expect(tiles()).toEqual(addCard ? [CASH_TILE] : [CASH_TILE, CARD_TILE]);
  press(...'1000');
  await answer();
  expect(tiles()).toEqual(addCard ? [CASH_TILE, CARD_TILE] : [CASH_TILE]);
  expect(screen.getByTestId(CASH_TILE).getAttribute('aria-selected')).toBe('true');
  expect(text('checkout-entry')).toBe('$10.00');
  expect(text('checkout-entry-hint')).toBe('Change $7.00');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 })]);
}, 20_000);

test.each([
  { name: '3 Cash keeps the part payment', digits: '200', amount: '$2.00', hint: 'Part payment · $1.00 left after this' },
  { name: '4 untouched Cash stays exact', digits: '', amount: '$3.00', hint: '' },
  { name: '5 Cash stays refused until C', digits: '1000000000', amount: '$0.00', hint: 'That number is too large. Clear it to type an amount.' },
])('#773 $name', async ({ digits, amount, hint }) => {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const { answer } = await checkoutBeforeAnswer([cashRow]);
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  press(...digits);
  expect(text('checkout-entry-hint')).toBe(hint);
  await answer();
  expect(tiles()).toEqual([CASH_TILE]);
  expect(screen.getByTestId(CASH_TILE).getAttribute('aria-selected')).toBe('true');
  expect(text('checkout-entry-hint')).toBe(hint);
  expect(text('checkout-entry')).toBe(amount);
  if (digits) expect(disabled()).toBe('true');
  if (amount === '$0.00') {
    press('2');
    expect(text('checkout-entry')).toBe('$0.00');
    expect(text('checkout-entry-hint')).toBe(hint);
    press('clear', '2');
    expect(text('checkout-entry')).toBe('$0.02');
  }
}, 20_000);

test.each([
  { name: '6 Card keeps AB12', tile: CARD_TILE },
  { name: '8 Cash drops AB12', tile: CASH_TILE },
])('#773 $name', async ({ tile }) => {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const card = tile === CARD_TILE;
  const { send, stage, answer } = await checkoutBeforeAnswer([card ? cardRow : cashRow]);
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  fireEvent.click(screen.getByTestId(CARD_TILE));
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'AB12' } });
  await answer();
  expect(tiles()).toEqual([tile]);
  expect(screen.getByTestId(tile).getAttribute('aria-selected')).toBe('true');
  expect(stage()).toEqual({ kind: 'tender', method: card ? 'external' : 'cash' });
  expect(text('checkout-entry')).toBe('$3.00');
  expect(text('checkout-entry-hint')).toBe('');
  if (card) expect((screen.getByLabelText('Terminal reference') as HTMLInputElement).value).toBe('AB12');
  else expect(screen.queryByLabelText('Terminal reference')).toBeNull();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  const payments = await sentPayments(send);
  expect(payments).toEqual([expect.objectContaining({ method: card ? 'external' : 'cash', amountMinor: 300 })]);
  expect(payments[0].reference).toBe(card ? 'AB12' : undefined);
}, 20_000);

test.each([
  { name: '7 Card starts again at $3', again: false },
  { name: '9 Card stays selected when Cash returns', again: true },
])('#773 $name', async ({ again }) => {
  const baseUrl = `${home}/wp-json/wcpos/v2`;
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [baseUrl]: APP_PAYMENT_METHODS }));
  const { send, stage, answer, change } = await checkoutBeforeAnswer([cardRow]);
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  press(...'1000');
  await answer();
  expect(tiles()).toEqual([CARD_TILE]);
  expect(stage()).toEqual({ kind: 'tender', method: 'external' });
  if (again) {
    change([cashRow, cardRow]);
    const connector = createWooCommerceConnector();
    const context = () => ({ connectorId: 'woo', baseUrl, headers: {} });
    renderHook(() => useTillPaymentMethods(connector, context));
    await screen.findByTestId(CASH_TILE);
    expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  }
  expect(screen.getByTestId(CARD_TILE).getAttribute('aria-selected')).toBe('true');
  expect(text('checkout-entry')).toBe('$3.00');
  expect(text('checkout-entry-hint')).toBe('');
  expect((screen.getByLabelText('Terminal reference') as HTMLInputElement).value).toBe('');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'external', amountMinor: 300 })]);
}, 20_000);

test('#773 10 Cash starts again after no tiles', async () => {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const { answer, change } = await checkoutBeforeAnswer([off(cashRow), off(cardRow)]);
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  press(...'1000');
  await answer();
  expect(text('tender-methods-problem')).toBe(NO_METHOD);
  expect(tiles()).toEqual([]);
  change([cashRow]);
  fireEvent.click(screen.getByTestId('tender-methods-retry'));
  expect((await screen.findByTestId(CASH_TILE)).getAttribute('aria-selected')).toBe('true');
  expect(tiles()).toEqual([CASH_TILE]);
  expect(text('checkout-entry')).toBe('$3.00');
  expect(text('checkout-entry-hint')).toBe('');
}, 20_000);

test.each([
  { name: '11 Cash keeps the offline question', cash: true },
  { name: '12 Card dismisses the Cash question', cash: false },
])('#773 $name', async ({ cash }) => {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const { send, answer } = await checkoutBeforeAnswer([cash ? cashRow : cardRow], 'offline');
  expect(tiles()).toEqual([CASH_TILE, CARD_TILE]);
  press(...'1000');
  fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(text('checkout-offline-confirm')).toBe('Take $3.00 in Cash');
  await answer();
  const tile = cash ? CASH_TILE : CARD_TILE;
  expect(tiles()).toEqual([tile]);
  expect(screen.getByTestId(tile).getAttribute('aria-selected')).toBe('true');
  expect(!!screen.queryByTestId('checkout-offline-dialog')).toBe(cash);
  expect(text('checkout-entry')).toBe(cash ? '$10.00' : '$3.00');
  expect(text('checkout-entry-hint')).toBe(cash ? 'Change $7.00' : '');
  emptyLedger();
  expect(send).not.toHaveBeenCalled();
  if (!cash) fireEvent.click(screen.getByTestId('checkout-commit'));
  expect(text('checkout-offline-confirm')).toBe(cash ? 'Take $3.00 in Cash' : 'Take $3.00 in Card');
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  expect(await sentPayments(send)).toEqual([expect.objectContaining(cash
    ? { method: 'cash', amountMinor: 300, tenderedMinor: 1000, changeMinor: 700 }
    : { method: 'external', amountMinor: 300 })]);
}, 20_000);

test.each(['is saving', 'could not be saved'])('an answer without Cash while the cash taken %s leaves the tiles and the method', async state => {
  const { send, stage, answer } = await checkoutBeforeAnswer([off(cashRow), cardRow]);
  const failed = state === 'could not be saved';
  const release = failed ? undefined : holdSave();
  if (failed) vi.spyOn(orders!, 'insert').mockRejectedValue(new Error('disk full'));
  fireEvent.click(screen.getByTestId('checkout-commit'));
  if (failed) await screen.findByRole('alert');
  await answer();
  await listRead();
  expect(tiles()).toEqual([CASH_TILE]);
  expect(screen.getByTestId(CASH_TILE).getAttribute('aria-selected')).toBe('true');
  expect(stage()).toEqual({ kind: 'tender', method: 'cash' });
  if (failed) return expect(send).not.toHaveBeenCalled();
  release!();
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300 })]);
}, 20_000);

/** A tax ID twice: a list no sale can carry. */
const TWICE = [{ type: 'eu_vat', value: 'DE123' }, { type: 'eu_vat', value: 'DE123' }];

test('a Checkout the sale refuses says why on the cart', async () => {
  // A store that does not copy the customer's tax IDs: the sale would have to carry the list.
  await openCart(undefined, false, undefined, { id: '7', name: 'Ann Lee', taxIds: TWICE }, { orderCreate: 3 });
  fireEvent.click(screen.getByTestId('cart-checkout'));
  expect((await screen.findByText(TAX_IDS_INVALID)).getAttribute('role')).toBe('alert');
  expect(screen.queryByTestId('checkout-title-bar')).toBeNull();
}, 20_000);

test("a store that was not read copies the customer's own tax IDs, so a broken list does not stop the Checkout", async () => {
  await openCart(undefined, false, undefined, { id: '7', name: 'Ann Lee', taxIds: TWICE });
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('checkout-title-bar');
  expect(screen.queryByText(TAX_IDS_INVALID)).toBeNull();
}, 20_000);

/** A scan of the Espresso ($3.00). On a phone the products pane stays mounted beside the payment and rings it up. */
function scanEspresso() {
  vi.useFakeTimers();
  act(() => {
    for (const key of [...'2000000000015', 'Enter']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(5);
    }
  });
  vi.useRealTimers();
}
const CHANGED = 'The cart changed. Check the amount, then take the payment again.';
const pressTile = (tile: string) => () => { fireEvent.click(screen.getByTestId(tile)); };

test.each([
  { row: 'Card, a scan', tile: CARD_TILE, typed: '', change: scanEspresso, total: 600, method: 'external' },
  { row: 'Cash, a scan', tile: CASH_TILE, typed: '', change: scanEspresso, total: 600, method: 'cash' },
  { row: 'Cash with $10.00 typed, a scan', tile: CASH_TILE, typed: '1000', change: scanEspresso, total: 600, method: 'cash' },
  { row: 'Cash, then the Card tile', tile: CASH_TILE, typed: '', change: pressTile(CARD_TILE), total: 300, method: 'external' },
  { row: 'Cash, then a digit off the amount', tile: CASH_TILE, typed: '', change: () => press('backspace'), total: 300, method: 'cash' },
])('$row while the offline question is open: Confirm takes nothing and says so, and the next one takes the new total', async ({ tile, typed, change, total, method }) => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  const { send } = await checkoutWith([cashRow, cardRow], 'offline');
  fireEvent.click(screen.getByTestId(tile));
  if (typed) press('clear', ...typed);
  fireEvent.click(screen.getByTestId('checkout-commit'));
  change();
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  expect(text('checkout-cart-changed')).toBe(CHANGED);
  expect(screen.getByTestId('checkout-cart-changed').getAttribute('role')).toBe('alert');
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  // A phone draws no ledger beside this pane. What is due stands over the figure, or is the figure when both are the same.
  expect((screen.queryByTestId('checkout-balance') ?? screen.getByTestId('checkout-entry')).textContent).toBe(total === 600 ? '$6.00' : '$3.00');
  expect(await orders!.find().exec()).toEqual([]);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId(method === 'cash' ? 'checkout-quick-exact' : 'checkout-quick-balance'));
  const release = holdSave();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  expect(screen.queryByTestId('checkout-cart-changed')).toBeNull();
  release();
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method, amountMinor: total })]);
}, 20_000);

test('an unchanged cart is taken once from the offline question, with no word about a change', async () => {
  const { send } = await checkoutWith([cashRow, cardRow], 'offline');
  const release = holdSave();
  fireEvent.click(screen.getByTestId('checkout-commit'));
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  expect(screen.queryByTestId('checkout-cart-changed')).toBeNull();
  release();
  expect(await sentPayments(send)).toEqual([expect.objectContaining({ method: 'cash', amountMinor: 300 })]);
}, 20_000);

// #802: a scan whose digits reached the amount clears it and says so.
const SCAN = [...'47114711', 'Enter'];
/** The amount, the scan's line, whether the button is off, and the change, of the single or the split pane. */
const shown = (multi = false) => ({
  amount: text(multi ? 'tender-entry-amount' : 'checkout-entry'), line: scanLine(),
  off: screen.getByTestId(multi ? 'tender-take' : 'checkout-commit').getAttribute('aria-disabled') === 'true',
  // The ledger beside the pane draws the change of a payment that is being saved too.
  change: within(screen.getByTestId(multi ? 'split-tender' : 'checkout-tender')).queryByText(/^Change/)?.textContent,
  tendered: screen.queryByTestId(multi ? 'tender-tendered-line' : 'checkout-tendered-line') !== null,
  refused: screen.queryByText(/too large/) !== null,
});
const plain = { line: undefined, off: false, change: undefined, tendered: false, refused: false };
const cleared = { ...plain, amount: '$0.00', line: SCANNED, off: true };
const untouched = { ...plain, amount: '$12.00' };
const fifteen = { ...plain, amount: '$15.00', change: 'Change $3.00', tendered: true };
/** Cash for $12.00 on a clock the test moves; the digits of `typed` land 5 ms apart. */
async function dueTwelve(multi: boolean, typed: Iterable<string> = '', status?: OnlineStatus) {
  const send = await startTender('Cash', status, multi, '12.00');
  // The Card tile comes with the store's answer: no fetch is left to run on the faked clock.
  await screen.findByTestId(multi ? 'tender-method-pos_card' : CARD_TILE);
  expect(shown(multi)).toEqual(untouched);
  fakeClock();
  typeKeys(typed, 5);
  return send;
}
const pressTake = async (multi: boolean) => {
  fireEvent.click(screen.getByTestId(multi ? 'tender-take' : 'checkout-commit'));
  await act(async () => {});
};
const paidFifteen = [expect.objectContaining({ method: 'cash', amountMinor: 1200, tenderedMinor: 1500, changeMinor: 300 })];

describe.each([{ multi: false }, { multi: true }])('#802 split: $multi', ({ multi }) => {
  test.each([
    { row: '1 a scan', typed: '', code: '47114711' },
    { row: '3 a scan after $20.00 typed by hand', typed: '2000', code: '47114711' },
    { row: '4 a scan too long for an amount', typed: '', code: '4006381333931' },
  ])('row $row clears the amount', async ({ typed, code }) => {
    await dueTwelve(multi);
    typeKeys(typed, 300);
    typeKeys(code, 5);
    expect(scanLine()).toBeUndefined();
    expect(typeKeys(['Enter'], 5)).toBe(false);
    expect(shown(multi)).toEqual(cleared);
    expect(screen.getByTestId('checkout-scan-cleared').getAttribute('role')).toBe('alert');
  }, 20_000);

  test('row 2 a scan without Enter clears the amount once it has ended', async () => {
    await dueTwelve(multi, '00001500');
    expect(shown(multi)).toEqual(fifteen);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test.each([{ keys: '1500', gap: 5 }, { keys: '00001500', gap: 100 }])('row 7 $keys typed $gap ms apart stays', async ({ keys, gap }) => {
    await dueTwelve(multi);
    typeKeys(keys, gap);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(fifteen);
  }, 20_000);

  test('row 8 the first key after a scan takes the line away and $20.00 can be typed', async () => {
    await dueTwelve(multi, SCAN);
    expect(shown(multi)).toEqual(cleared);
    typeKeys('2', 300);
    expect(shown(multi)).toMatchObject({ amount: '$0.02', line: undefined });
    typeKeys('000', 300);
    expect(shown(multi)).toEqual({ ...fifteen, amount: '$20.00', change: 'Change $8.00' });
  }, 20_000);

  test('row 9 another method after a scan keeps $0.00 and takes the line away', async () => {
    await dueTwelve(multi, SCAN);
    expect(shown(multi)).toEqual(cleared);
    fireEvent.click(screen.getByTestId(multi ? 'tender-method-pos_card' : CARD_TILE));
    expect(shown(multi)).toEqual({ ...cleared, line: undefined });
  }, 20_000);

  test('row 11 the offline question opened before the scan was recognised stands, and its answer takes $15.00', async () => {
    const send = await dueTwelve(multi, '00001500', 'offline');
    await pressTake(multi);
    advance(WEDGE_END_OF_SCAN_MS);
    // The split pane's Take is off while its question is open.
    expect(shown(multi)).toEqual({ ...fifteen, off: multi });
    vi.useRealTimers();
    fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
    expect(await sentPayments(send)).toEqual(paidFifteen);
  }, 20_000);

  test('row 12 a scan while the offline question is open changes neither the amount nor the question', async () => {
    const send = await dueTwelve(multi, '', 'offline');
    await pressTake(multi);
    screen.getByTestId('checkout-offline-confirm').focus();
    expect(typeKeys(SCAN, 5)).toBe(false);
    expect(shown(multi)).toEqual({ ...untouched, off: multi });
    expect(text('checkout-offline-confirm')).toBe('Take $12.00 in Cash');
    expect(send).not.toHaveBeenCalled();
  }, 20_000);

  test('row 13 a scan recognised while the save runs leaves the payment as taken', async () => {
    const send = await dueTwelve(multi, '00001500');
    const release = holdSave();
    await pressTake(multi);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(scanLine()).toBeUndefined();
    if (!multi) expect(shown()).toEqual({ ...fifteen, off: true });
    vi.useRealTimers();
    release();
    expect(await sentPayments(send)).toEqual(paidFifteen);
  }, 20_000);

  test.each([
    { last: 'a digit', keys: [...'1500'] },
    // Backspace is no part of a burst, so no end of a burst follows it.
    { last: 'Backspace', keys: [...'15000', 'Backspace'] },
  ])('an amount typed by hand, $last last, stays after a scan outside the pane', async ({ keys }) => {
    await dueTwelve(multi);
    typeKeys(keys, 300);
    expect(shown(multi)).toEqual(fifteen);
    (document.activeElement as HTMLElement).blur();
    typeKeys(SCAN, 5);
    expect(shown(multi)).toEqual(fifteen);
  }, 20_000);

  test('an amount refused as too large stays refused after a scan, until C', async () => {
    const refused = { ...plain, amount: '$0.00', off: true, refused: true };
    await dueTwelve(multi);
    typeKeys('1000000000', 300);
    expect(shown(multi)).toEqual(refused);
    typeKeys(SCAN, 5);
    expect(shown(multi)).toEqual(refused);
    fireEvent.click(screen.getByTestId(`${multi ? 'tender' : 'checkout'}-keypad-key-clear`));
    expect(shown(multi)).toEqual({ ...cleared, line: undefined });
  }, 20_000);

  test("a four-digit scan clears the amount when the till's scan settings take four", async () => {
    localStorage.setItem(SCAN_SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SCAN_SETTINGS, minChars: 4 }));
    await dueTwelve(multi, [...'4711', 'Enter']);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);
});

test('#802 row 14 a scan that reached payment 1 leaves the amount of payment 2', async () => {
  const send = await dueTwelve(true, '00000500');
  await pressTake(true);
  expect(shown(true)).toEqual({ ...untouched, amount: '$7.00' });
  advance(WEDGE_END_OF_SCAN_MS);
  expect(shown(true)).toEqual({ ...untouched, amount: '$7.00' });
  vi.useRealTimers();
  await pressTake(true);
  expect((await sentPayments(send)).map(payment => payment.amountMinor)).toEqual([500, 700]);
}, 20_000);

test('#802 row 5 a scan without a digit leaves the amount', async () => {
  await dueTwelve(false, [...'SKU-ABCDE', 'Enter']);
  expect(shown()).toEqual(untouched);
}, 20_000);

test.each(['outside the pane', 'in Terminal reference'])('#802 row 6 a scan with the focus %s leaves the amount', async place => {
  await dueTwelve(false);
  if (place === 'outside the pane') (document.activeElement as HTMLElement).blur();
  else {
    fireEvent.click(screen.getByTestId(CARD_TILE));
    screen.getByLabelText('Terminal reference').focus();
  }
  typeKeys(SCAN, 5);
  expect(shown()).toEqual(untouched);
}, 20_000);

test("#802 a scan's Enter in Terminal reference is left to the field", async () => {
  await dueTwelve(false);
  fireEvent.click(screen.getByTestId(CARD_TILE));
  screen.getByLabelText('Terminal reference').focus();
  const heard: string[] = [];
  const listen = (event: KeyboardEvent) => { heard.push(event.key); };
  // In capture: the field itself lets no key bubble as far as the document.
  document.addEventListener('keydown', listen, true);
  const allowed = typeKeys(SCAN, 5);
  document.removeEventListener('keydown', listen, true);
  expect(allowed).toBe(true);
  expect(heard).toEqual(SCAN);
}, 20_000);

test('#802 row 9 C after a scan takes the line away', async () => {
  await dueTwelve(false, SCAN);
  expect(shown()).toEqual(cleared);
  press('clear');
  expect(shown()).toEqual({ ...cleared, line: undefined });
}, 20_000);

/** Checkout of a cart with one free Espresso, on a clock the test moves; the pane has the focus. */
async function dueNothing(multi: boolean) {
  storeSends([cashRow]);
  await openCart(undefined, multi, '0.00');
  await listRead();
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(multi ? 'split-tender' : 'checkout-tender')));
  fakeClock();
}
/** The barcode of the Cold Brew ($4.00). */
const COLD_BREW = [...'2000000000039', 'Enter'];

test('#802 row 10 a scan with nothing due shows no line', async () => {
  await dueNothing(false);
  typeKeys(SCAN, 5);
  expect(shown()).toEqual({ ...cleared, line: undefined, off: false });
}, 20_000);

test('#802 row 10 split: a scan while nothing is due leaves no amount behind', async () => {
  await dueNothing(true);
  typeKeys(COLD_BREW, 5);
  expect(text('checkout-ledger-remaining')).toBe('$4.00');
  expect(shown(true)).toEqual({ ...plain, amount: '$4.00' });
}, 20_000);

test('#802 split: a digit typed while nothing is due leaves no amount behind', async () => {
  await dueNothing(true);
  typeKeys('5', 100);
  advance(WEDGE_END_OF_SCAN_MS);
  // The scan's own keys miss the pane, so that only the typed digit could reach the amount.
  (document.activeElement as HTMLElement).blur();
  typeKeys(COLD_BREW, 5);
  expect(text('checkout-ledger-remaining')).toBe('$4.00');
  expect(shown(true)).toEqual({ ...plain, amount: '$4.00' });
}, 20_000);

const IN_CASH = { kind: 'tender', method: 'cash' } as const;
/** A pane alone, with a hand-made sale: nothing the till does at checkout takes a sale from due to nothing due and back. */
function PaneDue({ multi, due }: { multi: boolean; due: number }) {
  const real = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 5 } });
  const sale = { ...real, stage: IN_CASH, order: { ...real.order, totalMinor: due, balanceDueMinor: due } };
  const tender = useSplitTender({ sale, methods: APP_PAYMENT_METHODS, ready: true, cashRounding: false });
  const props = { sale, voiding: () => false };
  return multi ? <SplitTenderPane {...props} tender={tender} onRecordedOffline={() => {}} /> : <TenderPane {...props} methods={APP_PAYMENT_METHODS} />;
}

test.each([
  { multi: false, typed: '1500', dues: [0, 500], after: { ...cleared, line: undefined } },
  { multi: true, typed: '1500', dues: [0, 500], after: { ...cleared, line: undefined } },
  // The single pane does not follow the balance, so its untouched $12.00 goes too.
  { multi: false, typed: '', dues: [0, 500], after: { ...cleared, line: undefined } },
  { multi: true, typed: '', dues: [0, 500], after: { ...plain, amount: '$5.00' } },
  { multi: false, typed: '1500', dues: [500], after: { ...fifteen, change: 'Change $10.00' } },
  { multi: true, typed: '1500', dues: [500], after: { ...fifteen, change: 'Change $10.00' } },
])('#802 split $multi: 1200 due, "$typed" typed, then $dues due shows $after.amount', ({ multi, typed, dues, after }) => {
  fakeClock();
  const tree = (due: number) => <TaxProvider ratesPpm={{}} pricesIncludeTax={false}><PaneDue multi={multi} due={due} /></TaxProvider>;
  const { rerender } = render(tree(1200));
  typeKeys(typed, 300);
  expect(shown(multi)).toEqual(typed ? fifteen : untouched);
  for (const due of dues) rerender(tree(due));
  expect(shown(multi)).toEqual(after);
});

test.each([CARD_TILE, 'checkout-commit'])("#802 row 15 the scan's Enter does not press the focused %s", async focused => {
  const send = await dueTwelve(false);
  screen.getByTestId(focused).focus();
  expect(typeKeys(SCAN, 5)).toBe(false);
  expect(shown()).toEqual(cleared);
  expect(screen.getByTestId(CASH_TILE).getAttribute('aria-selected')).toBe('true');
  expect(send).not.toHaveBeenCalled();
}, 20_000);

test('#802 on a phone a scan of the Espresso adds it once and clears the amount', async () => {
  vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  await startTender('Cash');
  fakeClock();
  typeKeys([...'2000000000015', 'Enter'], 5);
  expect(text('checkout-balance')).toBe('$6.00');
  expect(shown()).toEqual(cleared);
}, 20_000);

// #876: a scan that starts before the pane listens, or ends behind a question or a save, leaves no amount either.
const NOTICE = '[data-testid="checkout-scan-cleared"]';
/** Tells whether the scan's notice was drawn at any moment since, if only for one frame. */
function watchNotice(): () => boolean {
  let seen = false;
  const drawn = (node: Node) => node instanceof Element && (node.matches(NOTICE) || node.querySelector(NOTICE) !== null);
  new MutationObserver(records => { seen ||= records.some(({ addedNodes }) => Array.from(addedNodes).some(drawn)); })
    .observe(document.body, { childList: true, subtree: true });
  return () => seen;
}
/** Offline, Take is pressed on the amount and its question is open. */
async function askAbout(multi: boolean, typed: string, gap: number) {
  const send = await dueTwelve(multi, '', 'offline');
  typeKeys(typed, gap);
  expect(shown(multi)).toEqual(fifteen);
  await pressTake(multi);
  expect(screen.queryByTestId('checkout-offline-dialog')).not.toBeNull();
  return send;
}
async function answerQuestion(answer: () => unknown) {
  answer();
  await act(async () => {});
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
}
const cancelQuestion = () => fireEvent.click(screen.getByTestId('checkout-offline-cancel'));

describe.each([{ multi: false }, { multi: true }])('split: $multi', ({ multi }) => {
  test.each([
    { row: '5 Cancel', answer: cancelQuestion },
    { row: '6 Escape', answer: () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) },
    // Only the split pane's question has a time limit.
    ...(multi ? [{ row: '7 the time limit', answer: () => advance(TAKE_CONFIRM_TIMEOUT_MS) }] : []),
  ])('#876 row $row gives back no amount of a scan that ended behind the question', async ({ answer }) => {
    await askAbout(multi, '00001500', 5);
    advance(WEDGE_END_OF_SCAN_MS);
    // The split pane's Take is off while its question is open.
    expect(shown(multi)).toEqual({ ...fifteen, off: multi });
    await answerQuestion(answer);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test('#876 row 9 a yes after the scan has ended takes $15.00, and the notice never shows', async () => {
    const noticed = watchNotice();
    const send = await askAbout(multi, '00001500', 5);
    advance(WEDGE_END_OF_SCAN_MS);
    const release = holdSave();
    vi.useRealTimers();
    await answerQuestion(() => fireEvent.click(screen.getByTestId('checkout-offline-confirm')));
    await waitFor(() => expect(orders!.insert).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('receipt-order')).toBeNull();
    expect([scanLine(), noticed()]).toEqual([undefined, false]);
    release();
    expect(await sentPayments(send)).toEqual(paidFifteen);
    expect(noticed()).toBe(false);
  }, 20_000);

  test('#876 row 10 a scan that ends after Cancel is cleared then', async () => {
    await askAbout(multi, '00001500', 5);
    await answerQuestion(cancelQuestion);
    expect(shown(multi)).toEqual(fifteen);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test('#876 row 13 an amount typed by hand stays after a scan on the question and Cancel', async () => {
    await askAbout(multi, '1500', 300);
    screen.getByTestId('checkout-offline-confirm').focus();
    expect(typeKeys(SCAN, 5)).toBe(false);
    await answerQuestion(cancelQuestion);
    expect(shown(multi)).toEqual(fifteen);
  }, 20_000);

  test('#876 row 14 a whole scan on the cart just before Checkout leaves the whole due', async () => {
    storeSends([cashRow, cardRow]);
    await openCart(undefined, multi, '12.00');
    await listRead();
    fakeClock();
    typeKeys('00001500', 5);
    fireEvent.click(screen.getByTestId('cart-checkout'));
    await act(async () => {});
    expect(shown(multi)).toEqual(untouched);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  test('#876 row 15 the tail of a scan in Terminal reference leaves the amount', async () => {
    await dueTwelve(multi);
    fireEvent.click(screen.getByTestId(multi ? 'tender-method-pos_card' : CARD_TILE));
    // The head misses the pane, so no digit of the scan reaches the amount.
    (document.activeElement as HTMLElement).blur();
    typeKeys('000', 5);
    screen.getByLabelText('Terminal reference').focus();
    typeKeys('01500', 5);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  // Only a phone has the search field during a payment, on its Products tab: wide, the payment takes that column.
  test('#876 row 15 a whole scan in the search field during the payment leaves the amount', async () => {
    vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
    await dueTwelve(multi);
    fireEvent.click(screen.getByTestId('pos-tab-products'));
    screen.getByTestId('catalogue-search').focus();
    typeKeys('00001500', 5);
    advance(WEDGE_END_OF_SCAN_MS);
    fireEvent.click(screen.getByTestId('pos-tab-cart'));
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  /** Moves the focus into Terminal reference, which only Card has. */
  const inReference = () => {
    const reference = screen.getByLabelText('Terminal reference');
    reference.focus();
    expect(document.activeElement).toBe(reference);
    return reference;
  };
  const pickCard = () => { fireEvent.click(screen.getByTestId(multi ? 'tender-method-pos_card' : CARD_TILE)); };
  const pickExact = () => { fireEvent.click(screen.getByTestId(multi ? 'tender-quick-exact' : 'checkout-quick-exact')); };

  test('#876 row 17 a letter typed in Terminal reference after a scan on the pane does not keep its amount', async () => {
    await dueTwelve(multi);
    pickCard();
    typeKeys('00001500', 5);
    // Card gives no change, so the button is off.
    expect(shown(multi)).toEqual({ ...plain, amount: '$15.00', off: true });
    advance(95);
    const reference = inReference();
    typeKeys('A', 5);
    fireEvent.change(reference, { target: { value: 'A' } });
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
    fireEvent.click(screen.getByTestId(multi ? 'tender-method-pos_cash' : CASH_TILE));
    expect(shown(multi)).toEqual({ ...cleared, line: undefined });
  }, 20_000);

  test('#876 row 18 a scan in Terminal reference leaves the $12.00 typed by hand before it', async () => {
    await dueTwelve(multi);
    pickCard();
    typeKeys('120', 100);
    expect(text(multi ? 'tender-entry-amount' : 'checkout-entry')).toBe('$1.20');
    typeKeys('0', 100);
    expect(shown(multi)).toEqual(untouched);
    inReference();
    typeKeys('00001500', 5);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  test('#876 row 19 Exact pressed before the scan has ended stays', async () => {
    await dueTwelve(multi, '00001500');
    expect(shown(multi)).toEqual(fifteen);
    pickExact();
    expect(shown(multi)).toEqual(untouched);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  test('#876 row 20 Exact pressed after a scan stays when the scan ends behind the question and Cancel follows', async () => {
    await dueTwelve(multi, '00001500', 'offline');
    expect(shown(multi)).toEqual(fifteen);
    pickExact();
    expect(shown(multi)).toEqual(untouched);
    await pressTake(multi);
    expect(screen.queryByTestId('checkout-offline-dialog')).not.toBeNull();
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual({ ...untouched, off: multi });
    await answerQuestion(cancelQuestion);
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  test('#876 row 21 Tab on a tile just after a scan in Terminal reference is not swallowed', async () => {
    await dueTwelve(multi);
    pickCard();
    inReference();
    typeKeys('00001500', 5);
    expect(shown(multi)).toEqual(untouched);
    const tile = screen.getByTestId(multi ? 'tender-method-pos_cash' : CASH_TILE);
    tile.focus();
    expect(document.activeElement).toBe(tile);
    expect(fireEvent.keyDown(tile, { key: 'Tab' })).toBe(true);
    expect(shown(multi)).toEqual(untouched);
  }, 20_000);

  test('#876 row 22 a scan that goes on in Terminal reference without a pause is cleared', async () => {
    await dueTwelve(multi);
    pickCard();
    typeKeys('0015', 5);
    // The single pane takes no part payment.
    const fifteenCents = { ...plain, amount: '$0.15', off: !multi };
    expect(shown(multi)).toEqual(fifteenCents);
    inReference();
    typeKeys('0000', 5);
    expect(shown(multi)).toEqual(fifteenCents);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  const inPane = () => { screen.getByTestId(multi ? 'split-tender' : 'checkout-tender').focus(); };
  const onCashTile = () => {
    const tile = screen.getByTestId(multi ? 'tender-method-pos_cash' : CASH_TILE);
    tile.focus();
    expect(document.activeElement).toBe(tile);
    return tile;
  };
  // Card gives no change, so the button is off; and the single pane takes no part payment.
  const fifteenByCard = { ...plain, amount: '$15.00', off: true };
  const fiveCents = { ...plain, amount: '$0.05', off: !multi };

  test('#876 row 24 the Enter of a scan that touched the pane presses no tile, also when its last digit was in Terminal reference', async () => {
    await dueTwelve(multi);
    pickCard();
    typeKeys('00001200', 5);
    inReference();
    typeKeys('7', 5);
    expect(shown(multi)).toEqual(untouched);
    expect(fireEvent.keyDown(onCashTile(), { key: 'Enter' })).toBe(false);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test('#876 row 25 a letter typed in Terminal reference after a scan that ended there does not keep its amount', async () => {
    await dueTwelve(multi);
    pickCard();
    typeKeys('00001500', 5);
    inReference();
    typeKeys('7', 5);
    advance(95);
    expect(shown(multi)).toEqual(fifteenByCard);
    typeKeys('A', 5);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test('#876 row 28 Tab after a scan in Terminal reference is not swallowed for the scan before it, which touched the pane', async () => {
    await dueTwelve(multi);
    pickCard();
    typeKeys('5', 5);
    inReference();
    typeKeys('0001500', 5);
    expect(shown(multi)).toEqual(fiveCents);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
    typeKeys('00001500', 5);
    expect(shown(multi)).toEqual(cleared);
    expect(fireEvent.keyDown(onCashTile(), { key: 'Tab' })).toBe(true);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test('#876 limit 1 a scan with a slow digit in Terminal reference in its middle leaves its amount', async () => {
    // A limit: the slow digit looks typed by hand, so the scan falls into two bursts, each too short for a scan.
    await dueTwelve(multi);
    pickCard();
    typeKeys('0000', 5);
    advance(19);
    inReference();
    typeKeys('7', 5);
    inPane();
    typeKeys('1500', 5);
    expect(shown(multi)).toEqual(fifteenByCard);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(fifteenByCard);
  }, 20_000);

  test('#876 limit 2 a digit typed on the pane just after a scan in Terminal reference is cleared with it', async () => {
    // A limit: a late key on the pane never ends a scan, so a digit typed by hand this soon counts as the scan's.
    await dueTwelve(multi);
    pickCard();
    inReference();
    typeKeys('00001500', 5);
    advance(30);
    expect(shown(multi)).toEqual(untouched);
    inPane();
    typeKeys('5', 5);
    expect(shown(multi)).toEqual(fiveCents);
    advance(WEDGE_END_OF_SCAN_MS);
    expect(shown(multi)).toEqual(cleared);
  }, 20_000);

  test.each([33, 32])('#884 limit 3 a scan that paused 24 ms in Terminal reference, its last key after %i ms', async last => {
    // #884, a known limit and not a wish: a pause in the field ends the scan's first part, and what is left is judged alone.
    await dueTwelve(multi);
    pickCard();
    inReference();
    typeKeys('0', 4);
    typeKeys('0', 24);
    typeKeys('0', 20);
    inPane();
    typeKeys('0', 10);
    typeKeys('00015', 15);
    typeKeys('0', last);
    typeKeys('0', 5);
    expect(shown(multi)).toEqual(fifteenByCard);
    advance(WEDGE_END_OF_SCAN_MS);
    // 33 brings its average to 24 ms, which counts as typed by hand; 32 brings it to 23.5 ms, still a scan.
    expect(shown(multi)).toEqual(last === 33 ? fifteenByCard : cleared);
  }, 20_000);
});

// $3.00 is due here. After the pane itself changed the method the rest of the scan does nothing (#908).
test.each([
  { how: "the store's answer takes the picked Card away", rows: [cashRow, off(cardRow)], tile: CARD_TILE, again: false,
    does: 'leaves the amount', typed: { ...plain, amount: '$3.00' }, ended: { ...plain, amount: '$3.00' }, notice: goneText('Card', 'Cash') },
  { how: 'Try again brings the pane back', rows: [off(cashRow), off(cardRow)], tile: CASH_TILE, again: true,
    does: 'is cleared', typed: { ...fifteen, change: 'Change $12.00' }, ended: cleared, notice: undefined },
])('#876 row 4 a scan $does when, half way, $how', async ({ rows, tile, again, typed, ended, notice }) => {
  localStorage.setItem('tallywoo.payment_methods.v1', JSON.stringify({ [`${home}/wp-json/wcpos/v2`]: APP_PAYMENT_METHODS }));
  const { answer, change } = await checkoutBeforeAnswer(rows);
  fireEvent.click(screen.getByTestId(tile));
  fakeClock();
  typeKeys('000', 5);
  await answer();
  if (again) {
    expect(text('tender-methods-problem')).toBe(NO_METHOD);
    change([cashRow]);
    fireEvent.click(screen.getByTestId('tender-methods-retry'));
    await act(answerTime);
  }
  expect(tiles()).toEqual([CASH_TILE]);
  typeKeys('01500', 5);
  expect(shown()).toEqual(typed);
  expect(afterGone()[1]).toBe(notice);
  advance(WEDGE_END_OF_SCAN_MS);
  expect(shown()).toEqual(ended);
  expect(afterGone()[1]).toBe(notice);
}, 20_000);

/** A scan's $15.00 stands for the $12.00 of the single pane; `sale` lets a test add to it as the till does. */
async function scannedFifteen(status?: OnlineStatus) {
  const till = await checkoutWith([cashRow, cardRow], status, false, undefined, '12.00');
  fakeClock();
  typeKeys('00001500', 5);
  expect(shown()).toEqual(fifteen);
  return till;
}

test('#876 row 8 a yes to a cart that changed behind the question gives back no amount of a scan', async () => {
  const { send, sale } = await scannedFifteen('offline');
  await pressTake(false);
  advance(WEDGE_END_OF_SCAN_MS);
  act(() => addTwelve(sale()));
  await answerQuestion(() => fireEvent.click(screen.getByTestId('checkout-offline-confirm')));
  expect(text('checkout-cart-changed')).toBe(CHANGED);
  expect(shown()).toEqual(cleared);
  emptyLedger('$24.00');
  expect(send).not.toHaveBeenCalled();
}, 20_000);

test('#876 row 11 a scan that ends while the save runs is cleared once the save is refused, and the error stays', async () => {
  const { send, sale } = await scannedFifteen();
  const commit = screen.getByTestId('checkout-commit');
  // One act: the press runs on the $12.00 frame, so $15.00 is too little for the $24.00 the library then finds.
  act(() => { addTwelve(sale()); fireEvent.click(commit); });
  // The library has refused by now, but its answer has not reached the pane: to the pane the save still runs.
  advance(WEDGE_END_OF_SCAN_MS);
  expect(scanLine()).toBeUndefined();
  await act(async () => {});
  expect(sale().saving).toBe(false);
  expect(screen.queryAllByText(/underpaid/)).not.toEqual([]);
  expect(shown()).toEqual(cleared);
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  expect(send).not.toHaveBeenCalled();
}, 20_000);

test('#876 row 12 a scan that ends while the save runs leaves $15.00 paid, and the notice never shows', async () => {
  const noticed = watchNotice();
  const send = await dueTwelve(false, '00001500');
  const release = holdSave();
  await pressTake(false);
  advance(WEDGE_END_OF_SCAN_MS);
  expect(shown()).toEqual({ ...fifteen, off: true });
  vi.useRealTimers();
  release();
  expect(await sentPayments(send)).toEqual(paidFifteen);
  expect(noticed()).toBe(false);
}, 20_000);

test("split: with a part payment held the pane still waits for the store's list, and shows once it is in", async () => {
  const { sale, answer } = await freeSplitBeforeAnswer();
  await screen.findByTestId('tender-complete');
  act(() => addTwelve(sale()));
  act(() => { sale().addTender({ method: 'cash', methodId: 'pos_cash', amountMinor: 400 }); });
  expect(sale().order).toMatchObject({ totalMinor: 1200, balanceDueMinor: 800 });
  expect(screen.queryByTestId('tender-methods-loading')).not.toBeNull();
  expect(screen.queryByTestId('split-tender')).toBeNull();
  await answer();
  expect(await screen.findByTestId('split-tender')).not.toBeNull();
  expect(screen.queryByTestId('tender-methods-loading')).toBeNull();
}, 20_000);
