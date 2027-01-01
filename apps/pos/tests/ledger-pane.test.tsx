import { setLineQuantity } from './cart-line-helpers';
import { classesOf, textPropsOf } from './classes-of';
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import type { CommandTransport, Payment, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { LedgerPane } from '../components/ledger-pane';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { timeLabel } from '../lib/orders/order-days';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeLeg } from './tender-helpers';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { openCartTab } from './phone-tabs-helpers';

let orders: (ReturnType<typeof useOutbox> & { enabled: true })['orders'];

/**
 * No refusal inside useSale().complete() is reachable from this harness: finalize's checks read only the cart, which
 * add() already vets, and the cashier ref is the harness's own. So useSale is wrapped, nothing else changed:
 * `skipComplete` makes the next complete() return without saving; `cashierRef` swaps in a ref useSale refuses as a
 * config error (`error` set, `saving` false, every complete() a no-op); `refuseTender` makes the next addTender()
 * return null (its own refusals, a bad amount, nothing due or a locked sale, all disable the button first);
 * `throwTender` makes the next addTender() throw, as a failing tender store would.
 */
const stub = vi.hoisted(() => ({ skipComplete: false, refuseTender: false, throwTender: false,
  cashierRef: undefined as string | undefined }));
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  const useSale: typeof pos.useSale = (settings, opts) => {
    const sale = pos.useSale(settings, stub.cashierRef === undefined ? opts : { ...opts, cashierRef: stub.cashierRef });
    return { ...sale, addTender: tender => {
      if (stub.throwTender) { stub.throwTender = false; throw new Error('tender store failed'); }
      if (!stub.refuseTender) return sale.addTender(tender);
      stub.refuseTender = false;
      return null;
    }, complete: () => {
      if (!stub.skipComplete) return sale.complete();
      stub.skipComplete = false;
      return Promise.resolve();
    } };
  };
  return { ...pos, useSale };
});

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

afterEach(() => {
  cleanup();
  stub.skipComplete = false;
  stub.refuseTender = false;
  stub.throwTender = false;
  stub.cashierRef = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function OrderStoreReady() {
  const outbox = useOutbox();
  if (!outbox.enabled || !outbox.orders) return null;
  orders = outbox.orders;
  return <span>Order store ready</span>;
}

/** Espresso ×2 ($6.00) in the cart of a store that takes several payments per order, then the cart's `button`. */
async function renderSale(button: 'Cash' | 'Card terminal' = 'Cash', width = 900, connector = createWooCommerceConnector()) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results',
    results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 600 } })),
  }));
  const fakeTransport = { send };
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => fakeTransport} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          multiplePayments />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  if (width < 900) openCartTab();
  setLineQuantity('Espresso', 2);
  // v2's foot: Checkout opens the tender on Cash; Card is picked on the tender pane's tiles.
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  if (button === 'Card terminal') fireEvent.click(await screen.findByTestId('tender-method-pos_card'));
  return send;
}

const press = (...keys: string[]) => { for (const key of keys) fireEvent.click(screen.getByTestId(`tender-keypad-key-${key}`)); };
const text = (testId: string) => screen.getByTestId(testId).textContent;
// The split path is the library TenderPane (ADR-094 B-2b): Take records a leg, Complete sale finishes.
const disabled = () => screen.getByTestId('tender-take').getAttribute('aria-disabled');
const legs = () => screen.queryAllByTestId(/^checkout-leg-/);

test.each([900, 600])("N-8: the ledger and cancellation show the store's card title after a split payment on a %i px screen", async width => {
  const [cash, card] = APP_PAYMENT_METHODS;
  await renderSale('Card terminal', width, { ...createWooCommerceConnector(),
    paymentMethods: async () => [cash, { ...card, title: 'Store terminal' }] });
  fireEvent.change(screen.getByLabelText('Terminal reference'), { target: { value: 'T-1' } });
  await takeLeg(200, 'pos_card');
  expect.soft(screen.getByTestId(/^checkout-leg-/).textContent).toContain('Store terminal');
  fireEvent.click(screen.getByTestId('checkout-close'));
  expect(screen.getByTestId(/^checkout-cancel-leg-/).textContent).toBe('Void $2.00 on Store terminal');
}, 20_000);

test('the ledger beside the tender shows the total and no payments yet', async () => {
  await renderSale();
  expect(within(screen.getByTestId('pos-cart-panel')).getByTestId('checkout-ledger')).not.toBeNull();
  expect(text('checkout-ledger-eyebrow')).toBe('Total');
  expect(text('checkout-ledger-balance')).toBe('$6.00');
  expect(text('checkout-ledger-empty')).toBe('No payments yet');
  expect(text('checkout-ledger-totals')).toBe('Total$6.00Paid$0.00Remaining$6.00');
  expect(text('tender-take')).toBe('Take $6.00 in Cash');
}, 20_000);

test('a part payment adds a leg and moves the ledger and the tender to the remaining balance', async () => {
  const send = await renderSale();
  await takeLeg(200);
  expect(legs()).toHaveLength(1);
  expect(legs()[0].textContent).toContain('Cash');
  expect(legs()[0].textContent).toContain('$2.00');
  expect(text('checkout-ledger-eyebrow')).toBe('Remaining');
  expect(text('checkout-ledger-balance')).toBe('$4.00');
  expect(text('checkout-ledger-paid-of')).toBe('$2.00 of $6.00 paid');
  expect(text('checkout-ledger-totals')).toBe('Total$6.00Paid$2.00Remaining$4.00');
  expect(text('tender-entry-amount')).toBe('$4.00');
  expect(text('tender-take')).toBe('Take $4.00 in Cash');
  press('clear', '1', '0', '0');
  expect(text('tender-take')).toBe('Take $1.00 in Cash');
  expect(text('tender-entry-hint')).toBe('Part payment · $3.00 left after this');
  expect(disabled()).not.toBe('true');
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  expect(send).not.toHaveBeenCalled();
}, 20_000);

test('a card leg is capped at the balance and refuses an over-tender', async () => {
  await renderSale();
  await takeLeg(200);
  fireEvent.click(screen.getByTestId('tender-method-pos_card'));
  press('clear', '5', '0', '0');
  expect(text('tender-entry-hint')).toBe("Only $4.00 is due — Card can't give change");
  expect(disabled()).toBe('true');
  expect(legs()).toHaveLength(1);
}, 20_000);

test('the leg that covers the balance completes the sale with every leg and the change on the last', async () => {
  const send = await renderSale();
  await takeLeg(200);
  press('clear', '5', '0', '0');
  expect(text('tender-entry-hint')).toBe('Change $1.00');
  expect(text('tender-take')).toBe('Take $4.00 in Cash');
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  await screen.findByTestId('receipt-order');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const envelopes = send.mock.calls.flatMap(([batch]) => batch);
  expect(envelopes).toHaveLength(1);
  expect(envelopes[0].payload.payments).toEqual([
    expect.objectContaining({ method: 'cash', amountMinor: 200 }),
    expect.objectContaining({ method: 'cash', amountMinor: 400, tenderedMinor: 500, changeMinor: 100 }),
  ]);
}, 20_000);

test('Remove takes the leg off the ledger and the untouched entry follows the balance back', async () => {
  await renderSale();
  await takeLeg(200);
  fireEvent.click(screen.getByTestId(/^checkout-remove-leg-/));
  await waitFor(() => expect(screen.getByTestId(/^checkout-status-leg-/).textContent).toBe('Voided'));
  expect(screen.queryByTestId(/^checkout-remove-leg-/)).toBeNull();
  expect(text('checkout-ledger-balance')).toBe('$6.00');
  expect(text('checkout-ledger-eyebrow')).toBe('Total');
  // The entry follows the balance in an effect, which can land after the leg leaves.
  await waitFor(() => expect(text('tender-entry-amount')).toBe('$6.00'));
}, 20_000);

test('Card terminal from the cart starts with nothing paid and the card tile chosen', async () => {
  await renderSale('Card terminal');
  expect(screen.getByTestId('tender-method-pos_card').getAttribute('aria-selected')).toBe('true');
  expect(text('checkout-ledger-empty')).toBe('No payments yet');
  expect(text('checkout-ledger-totals')).toBe('Total$6.00Paid$0.00Remaining$6.00');
  expect(text('tender-entry-amount')).toBe('$6.00');
  expect(text('tender-take')).toBe('Take $6.00 in Card');
}, 20_000);

test('on a narrow screen the legs sit under the tender in one column without the totals', async () => {
  await renderSale('Cash', 600);
  expect(screen.queryByTestId('pos-products-panel')).toBeNull();
  expect(screen.getByTestId('tender-pane')).not.toBeNull();
  expect(screen.getByTestId('checkout-ledger')).not.toBeNull();
  expect(screen.queryByTestId('checkout-ledger-totals')).toBeNull();
  await takeLeg(200);
  expect(legs()).toHaveLength(1);
  expect(screen.getByTestId(/^checkout-remove-leg-/)).not.toBeNull();
}, 20_000);

test('a failed save keeps Complete sale, and Complete sale finishes the sale', async () => {
  const send = await renderSale();
  const insert = vi.spyOn(orders!, 'insert').mockRejectedValueOnce(new Error('disk full'));
  await takeLeg(600);
  await waitFor(() => expect(within(screen.getByTestId('tender-pane')).getByRole('alert').textContent).toContain('disk full'));
  expect(screen.getByTestId('tender-complete').getAttribute('aria-disabled')).not.toBe('true');
  expect(text('checkout-ledger-paid-in-full')).toMatch(/^Paid in full · \d\d:\d\d$/);
  fireEvent.click(screen.getByTestId('tender-complete'));
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  // One order, one idempotency key: the Retry re-sends the rejected insert's order, not a second one.
  await waitFor(() => expect(send).toHaveBeenCalled());
  const envelopes = send.mock.calls.flatMap(([batch]) => batch);
  expect(envelopes).toHaveLength(1);
  expect(envelopes[0].id).toBe((insert.mock.calls[0][0] as PosOrder).commandId);
}, 20_000);

test('paid in full with nothing saving offers Complete sale', async () => {
  await renderSale();
  await takeLeg(200);
  stub.skipComplete = true;
  await takeLeg(400);
  expect(legs()).toHaveLength(2);
  expect(text('tender-complete')).toBe('Complete sale');
  expect(screen.getByTestId('tender-complete').getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(screen.getByTestId('tender-complete'));
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}, 20_000);

test("a refusal at completion shows the store's reason with Complete sale and leaves the payments", async () => {
  stub.cashierRef = '2\0';
  await renderSale();
  await takeLeg(200);
  await takeLeg(400);
  await waitFor(() => expect(within(screen.getByTestId('tender-pane')).getByRole('alert').textContent).toContain('cashierRef contains a NUL character'));
  expect(screen.getByTestId('tender-complete').getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(screen.getByTestId('tender-complete'));
  expect(legs().map(leg => leg.textContent)).toEqual([expect.stringContaining('$2.00'), expect.stringContaining('$4.00')]);
  expect(text('checkout-ledger-paid-in-full')).toMatch(/^Paid in full · \d\d:\d\d$/);
  expect(screen.queryByTestId('receipt-order')).toBeNull();
}, 20_000);

test('two taps in one task take one payment', async () => {
  await renderSale();
  press('clear', '2', '0', '0');
  const button = screen.getByTestId('tender-take');
  act(() => { button.click(); button.click(); });
  await act(async () => {});
  expect(legs()).toHaveLength(1);
  expect(text('checkout-ledger-balance')).toBe('$4.00');
  expect(text('checkout-ledger-totals')).toBe('Total$6.00Paid$2.00Remaining$4.00');
}, 20_000);

async function noRemoveWhileSaving(width: number) {
  await renderSale('Cash', width);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const insert = orders!.insert.bind(orders!);
  vi.spyOn(orders!, 'insert').mockImplementationOnce(async doc => { await gate; return insert(doc); });
  await takeLeg(200);
  expect(screen.queryAllByTestId(/^checkout-remove-leg-/)).toHaveLength(1);
  await takeLeg(400);
  await waitFor(() => expect(screen.queryAllByTestId(/^checkout-remove-leg-/)).toHaveLength(0));
  expect(screen.queryByTestId('receipt-order')).toBeNull();
  release();
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}
test('no Remove while the order is saving', () => noRemoveWhileSaving(900), 20_000);
test('on a narrow screen no Remove while the order is saving', () => noRemoveWhileSaving(600), 20_000);

test('a refused payment leaves the next tap free', async () => {
  await renderSale();
  press('clear', '2', '0', '0');
  stub.refuseTender = true;
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  expect(legs()).toHaveLength(0);
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  expect(legs()).toHaveLength(1);
  expect(text('checkout-ledger-balance')).toBe('$4.00');
}, 20_000);

// The library pane records a take inside a try and reads a throw as a refusal (components dist, TenderPane).
test('a payment that throws leaves the next tap free', async () => {
  await renderSale();
  press('clear', '2', '0', '0');
  stub.throwTender = true;
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  expect(legs()).toHaveLength(0);
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
  expect(legs()).toHaveLength(1);
}, 20_000);

describe('ledger legs', () => {
  type Order = ComponentProps<typeof LedgerPane>['order'];
  const order = (payments: Payment[], totals: { total: number; paid: number; balance: number; change?: number }) => ({
    currency: 'USD', payments, totalMinor: totals.total, paidMinor: totals.paid, balanceDueMinor: totals.balance,
    changeDueMinor: totals.change ?? 0,
  }) as unknown as Order;
  const cash20: Payment = { id: 'c1', method: 'cash', amountMinor: 1650, tenderedMinor: 2000, changeMinor: 350 };
  const card: Payment = { id: 'k1', method: 'card', amountMinor: 350 };
  const at905 = new Date(2027, 0, 1, 9, 5).toISOString();
  const at1030 = new Date(2027, 0, 1, 10, 30).toISOString();
  const at1145 = new Date(2027, 0, 1, 11, 45).toISOString();

  test('N-1: the store title is used for a known method and Card or Cash otherwise', () => {
    const terminal = { ...APP_PAYMENT_METHODS[1], id: 'pos_terminal', title: 'Store terminal' };
    render(<LedgerPane methods={[terminal]} order={order([
      { ...card, methodId: 'pos_terminal' }, { ...card, id: 'k2', methodId: 'unknown' }, cash20,
    ], { total: 2350, paid: 2350, balance: 0 })} />);
    expect(within(legs()[0]).getByText('Store terminal')).toBeTruthy();
    expect(within(legs()[1]).getByText('Card')).toBeTruthy();
    expect(within(legs()[2]).getByText('Cash')).toBeTruthy();
  });

  test('N-2: only the voided name and amount are struck through', () => {
    render(<LedgerPane order={order([{ ...card, status: 'voided' }, { ...cash20, status: 'captured' }],
      { total: 2000, paid: 1650, balance: 350 })} />);
    expect(textPropsOf(screen.getByText('Card')).classes).toContain('line-through');
    expect(textPropsOf(within(legs()[0]).getByText('$3.50')).classes).toContain('line-through');
    expect(classesOf('checkout-status-leg-k1')).not.toContain('line-through');
    expect(textPropsOf(screen.getByText('Voided')).classes).not.toContain('line-through');
    expect(textPropsOf(screen.getByText('Cash')).classes).not.toContain('line-through');
    expect(textPropsOf(screen.getByText('$16.50')).classes).not.toContain('line-through');
    expect(classesOf('checkout-status-leg-c1')).not.toContain('line-through');
  });

  test('N-3: readable times follow the name row before the reference, even on voided legs', () => {
    render(<LedgerPane order={order([
      { ...card, takenAt: at905, reference: 'T-1' }, cash20, { ...card, id: 'bad', takenAt: 'not a date' },
      { ...card, id: 'void', status: 'voided', takenAt: at1145 },
    ], { total: 2350, paid: 2350, balance: 0 })} />);
    const row = within(legs()[0]).getByText('Card').parentElement!;
    const time = screen.getByTestId('checkout-time-leg-k1');
    expect(time.textContent).toBe('09:05');
    expect(row.nextElementSibling).toBe(time);
    expect(time.nextElementSibling).toBe(screen.getByText('T-1'));
    expect(screen.queryByTestId('checkout-time-leg-c1')).toBeNull();
    expect(screen.queryByTestId('checkout-time-leg-bad')).toBeNull();
    expect(text('checkout-time-leg-void')).toBe('11:45');
  });

  test.each([true, false])('N-4: Paid in full shows the last settled time with closing=%s', closing => {
    render(<LedgerPane closing={closing} order={order([
      { ...card, status: 'captured', takenAt: at905 }, { ...card, id: 'k2', status: 'captured', takenAt: at1030 },
      { ...card, id: 'k3', status: 'voided', takenAt: at1145 },
    ], { total: 700, paid: 700, balance: 0 })} />);
    expect(text('checkout-ledger-paid-in-full')).toBe('Paid in full · 10:30');
  });

  test('N-5: Paid in full never borrows a time from an earlier payment', () => {
    render(<LedgerPane order={order([
      { ...card, status: 'captured', takenAt: at905 }, { ...card, id: 'k2', status: 'captured' },
    ], { total: 700, paid: 700, balance: 0 })} />);
    expect(text('checkout-ledger-paid-in-full')).toBe('Paid in full');
  });

  test('N-6: timeLabel reads the store zone and omits unreadable dates', () => {
    expect(timeLabel('2027-01-01T12:00:00Z', 'Asia/Tokyo')).toBe('21:00');
    expect(timeLabel('2027-01-01T12:00:00Z', 'America/New_York')).toBe('07:00');
    expect(timeLabel('not a date')).toBe('');
  });

  test('a cash leg shows what was tendered and the change; a card leg does not', () => {
    // A card leg never shows a tendered line, even if a figure were set on it (v2 guards on kind === 'cash').
    render(<LedgerPane order={order([cash20, { ...card, tenderedMinor: 350 }], { total: 2000, paid: 2000, balance: 0 })} />);
    expect(text('checkout-tendered-leg-c1')).toBe('Tendered $20.00 · change $3.50');
    expect(screen.queryByTestId('checkout-tendered-leg-k1')).toBeNull();
  });

  test("907: the amount and the status share the name's row; the tendered text and Remove stand under it", () => {
    render(<LedgerPane onRemove={() => {}} order={order([cash20], { total: 2000, paid: 1650, balance: 350 })} />);
    const leg = screen.getByTestId('checkout-leg-c1');
    const nameRow = within(leg).getByText('Cash').parentElement!;
    const beside = [within(leg).getByText('$16.50'), screen.getByTestId('checkout-status-leg-c1')];
    const under = [screen.getByTestId('checkout-tendered-leg-c1'), screen.getByTestId('checkout-remove-leg-c1')];
    expect(beside.map(node => nameRow.contains(node))).toEqual([true, true]);
    expect(under.map(node => nameRow.contains(node))).toEqual([false, false]);
    expect([...beside, ...under].every(node => leg.contains(node))).toBe(true);
  });

  test('907: Remove calls onRemove once with the id of its payment', () => {
    const onRemove = vi.fn();
    render(<LedgerPane onRemove={onRemove} order={order([cash20], { total: 2000, paid: 1650, balance: 350 })} />);
    fireEvent.click(screen.getByTestId('checkout-remove-leg-c1'));
    expect(onRemove.mock.calls).toEqual([['c1']]);
  });

  test('an open cash leg shows the applied amount, its tendered line and Paid at the total', () => {
    // Before finalize the cash leg still holds the $20 tendered; useSale's paid is $30 and its change $18.
    render(<LedgerPane closing order={order([{ id: 'k2', method: 'card', amountMinor: 1000 }, { id: 'c2', method: 'cash', amountMinor: 2000 }],
      { total: 1200, paid: 3000, balance: 0, change: 1800 })} />);
    expect(within(screen.getByTestId('checkout-leg-c2')).getByText('$2.00')).toBeTruthy();
    expect(within(screen.getByTestId('checkout-leg-k2')).getByText('$10.00')).toBeTruthy();
    expect(text('checkout-tendered-leg-c2')).toBe('Tendered $20.00 · change $18.00');
    expect(text('checkout-ledger-paid')).toBe('$12.00');
  });

  test("leg badges read v2's status labels", () => {
    render(<LedgerPane order={order([
      { id: 'a', method: 'cash', amountMinor: 100, status: 'captured' },
      { id: 'b', method: 'card', amountMinor: 100 },
      { id: 'c', method: 'card', amountMinor: 100, status: 'pending' },
      { id: 'd', method: 'card', amountMinor: 100, status: 'failed' },
    ], { total: 600, paid: 200, balance: 400 })} />);
    expect(text('checkout-status-leg-a')).toBe('Paid');
    expect(text('checkout-status-leg-b')).toBe('Captured');
    expect(text('checkout-status-leg-c')).toBe('Pending');
    expect(text('checkout-status-leg-d')).toBe('Failed');
    expect(classesOf('checkout-status-leg-a')).toContain('bg-success/15');
    expect(classesOf('checkout-status-leg-d')).not.toContain('bg-success/15');
    expect(classesOf('checkout-status-leg-d')).toContain('bg-destructive/15');
  });

  test('closing and paid in full ends the totals with a green Paid in full and no amount', () => {
    render(<LedgerPane closing order={order([cash20, card], { total: 2000, paid: 2000, balance: 0 })} />);
    const totals = screen.getByTestId('checkout-ledger-totals');
    expect(totals.textContent).toBe('Total$20.00Paid$20.00Paid in full');
    expect(screen.getAllByTestId('checkout-ledger-paid-in-full')).toHaveLength(1);
    expect(totals.lastElementChild).toBe(screen.getByTestId('checkout-ledger-paid-in-full'));
    expect(classesOf('checkout-ledger-paid-in-full')).toContain('text-success');
    expect(screen.queryByTestId('checkout-ledger-remaining')).toBeNull();
  });

  test('closing and part paid ends the totals with Remaining', () => {
    render(<LedgerPane closing order={order([card], { total: 2000, paid: 350, balance: 1650 })} />);
    expect(text('checkout-ledger-totals')).toBe('Total$20.00Paid$3.50Remaining$16.50');
    expect(text('checkout-ledger-remaining')).toBe('$16.50');
    expect(screen.queryByTestId('checkout-ledger-paid-in-full')).toBeNull();
  });

  test('not closing and paid in full shows the green line after the legs', () => {
    render(<LedgerPane order={order([cash20, card], { total: 2000, paid: 2000, balance: 0 })} />);
    const line = screen.getByTestId('checkout-ledger-paid-in-full');
    expect(line.textContent).toBe('Paid in full');
    expect(classesOf('checkout-ledger-paid-in-full')).toContain('text-success');
    expect(screen.getByTestId('checkout-ledger').lastElementChild).toBe(line);
    expect(screen.queryByTestId('checkout-ledger-totals')).toBeNull();
  });

  test('a zero balance with only a failed leg is not paid in full', () => {
    render(<LedgerPane closing order={order([{ id: 'f', method: 'card', amountMinor: 0, status: 'failed' }],
      { total: 0, paid: 0, balance: 0 })} />);
    expect(screen.queryByTestId('checkout-ledger-paid-in-full')).toBeNull();
    render(<LedgerPane order={order([{ id: 'g', method: 'card', amountMinor: 0, status: 'failed' }],
      { total: 0, paid: 0, balance: 0 })} />);
    expect(screen.queryByTestId('checkout-ledger-paid-in-full')).toBeNull();
  });
});
