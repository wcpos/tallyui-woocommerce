import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { defaultPaymentMethods, type OrderCreateEnvelope, type StoreOrder } from '@tallyui/core';
import type { CommandTransport } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { ORDER_SHEET, OrderDetailSheet, statusDotClass } from '../components/order-detail';
import { OrdersScreen } from '../components/orders-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import type { OrderHistorySource } from '../lib/orders/order-history';
import { dismissToast, getToasts } from '../lib/toast/toast';
import stores from './fixtures/stores.json';
import { classesOf } from './classes-of';

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function make(overrides: Partial<StoreOrder> = {}): StoreOrder {
  return {
    id: '901', reference: '901', status: 'completed', placedAt: '2026-10-15T10:00:00Z', currency: 'USD',
    pricesIncludeTax: false, customer: null,
    lines: [{ id: '1', name: 'Espresso', quantity: 2, subtotalMinor: 600, subtotalTaxMinor: 0, totalMinor: 600, taxMinor: 0 }],
    fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
    payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 600 }],
    discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600, ...overrides,
  };
}

function sheet(order: StoreOrder, onReceipt = vi.fn(), onClose = vi.fn()) {
  render(<><OrderDetailSheet order={order} onReceipt={onReceipt} onClose={onClose} /><PortalHost /></>);
  return { onReceipt, onClose };
}
const part = (testID: string) => within(screen.getByTestId(testID));

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

async function screenWith(order: StoreOrder, get?: NonNullable<OrderHistorySource['get']>, ids: Pick<ComponentProps<typeof OrdersScreen>, 'storeId' | 'cashierId' | 'cashiers'> = {}) {
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>();
  const list = vi.fn<OrderHistorySource['list']>(async () => ({ orders: [order], hasMore: false }));
  render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <OrderStoreReady />
        <OrdersScreen onBack={() => {}} history={get ? { list, get } : { list }} storeName={stores[0].name} cashierName="Paul" {...ids} />
        <PortalHost />
      </OutboxProvider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(screen.getByText('Order store ready')).not.toBeNull());
  expect(await screen.findByTestId(`history-row-${order.id}`)).not.toBeNull();
  return send;
}

test('the sheet is v2\'s right side panel: 560 wide, full height, square, a left hairline on the card', () => {
  const classes = ORDER_SHEET.split(' ');
  for (const name of ['left-auto', 'right-0', 'top-0', 'h-full', 'max-w-[560px]', 'translate-x-0', 'translate-y-0', 'rounded-none', 'border-l', 'bg-card']) {
    expect(classes).toContain(name);
  }
  for (const name of ['left-0', 'max-w-lg', 'rounded-lg']) expect(classes).not.toContain(name);
});

test('the sheet carries the order title and v2\'s close, which closes it', () => {
  const { onReceipt, onClose } = sheet(make({ reference: '901' }));
  expect(screen.getByTestId('order-modal')).not.toBeNull();
  expect(part('order-modal').getByTestId('order-modal-title').textContent).toBe('Order #901');
  expect(screen.getByTestId('order-modal-close').getAttribute('aria-label')).toBe('Close');
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onReceipt).not.toHaveBeenCalled();
});

test('the footer is v2\'s read-only footer: Close then Receipt', () => {
  const { onReceipt, onClose } = sheet(make());
  expect(part('order-modal-footer').getAllByRole('button').map(button => button.textContent)).toEqual(['Close', 'Receipt']);
  fireEvent.click(screen.getByTestId('dialog-footer-close'));
  expect(onClose).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(onReceipt).toHaveBeenCalledTimes(1);
  for (const id of ['order-modal-reopen', 'order-modal-delete', 'order-modal-sync', 'order-modal-refund']) {
    expect(screen.queryByTestId(id)).toBeNull();
  }
  const text = screen.getByTestId('order-modal').textContent ?? '';
  expect(text).not.toContain('Edit');
  expect(screen.getByTestId('order-modal-tabs-tab-json').textContent).toBe('JSON');
});

test('the JSON tab shows the order', () => {
  sheet(make({ reference: 'WEB-493' }));
  expect(screen.getByTestId('order-modal-tabs-tab-view').getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByTestId('order-modal-tabs-tab-edit')).toBeNull();
  fireEvent.click(screen.getByTestId('order-modal-tabs-tab-json'));
  expect(screen.getByTestId('order-modal-tabs-tab-json').getAttribute('aria-selected')).toBe('true');
  expect(part('order-modal-tabs-panel-json').getByText('"WEB-493"')).not.toBeNull();
});

const footerIds = () => Array.from(screen.getByTestId('order-modal-footer').querySelectorAll('[data-testid]'))
  .map(node => node.getAttribute('data-testid'));

// v2 button/index.tsx:85 size default `h-ctl` (44 px) on every DialogFooter button (dialog/index.tsx:344-377).
test('the footer buttons are v2\'s h-ctl, 44 px (h-11)', () => {
  sheet(make());
  expect(classesOf('dialog-footer-close')).toContain('h-11');
  expect(classesOf('order-modal-receipt')).toContain('h-11');
});

// v2 dialog/index.tsx:381-411: wide, `{dismiss}{other}` in a wrapping row.
test('wide, the footer is a row: Close then Receipt', () => {
  sheet(make());
  expect(classesOf('order-modal-footer')).toContain('flex-row');
  expect(classesOf('order-modal-footer')).not.toContain('flex-col');
  expect(footerIds()).toEqual(['dialog-footer-close', 'order-modal-receipt']);
});

// v2 dialog/index.tsx:343,390-398: a phone stacks aside, primary, other, dismiss…, every button w-full;
// view.tsx:145 passes the receipt as `secondary`, which is the `other` slot, so Receipt sits above Close.
test('on a phone the footer stacks: Receipt above Close, both full width', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  sheet(make());
  expect(classesOf('order-modal-footer')).toContain('flex-col');
  expect(classesOf('order-modal-footer')).not.toContain('flex-row');
  expect(footerIds()).toEqual(['order-modal-receipt', 'dialog-footer-close']);
  expect(classesOf('order-modal-receipt')).toContain('w-full');
  expect(classesOf('dialog-footer-close')).toContain('w-full');
});

test('the status is v2\'s dot and word, in v2\'s tones', () => {
  const tones: [string, boolean, string][] = [
    ['completed', false, 'bg-success'], ['processing', false, 'bg-info'], ['pos-open', false, 'bg-info'],
    ['pos-partial', false, 'bg-warning'], ['completed', true, 'bg-warning'], ['failed', false, 'bg-destructive'],
    ['cancelled', false, 'bg-muted-foreground'], ['custom-x', false, 'bg-primary'],
  ];
  for (const [status, partial, tone] of tones) expect(statusDotClass(status, partial).split(' ')).toContain(tone);
  sheet(make({ status: 'processing' }));
  const status = screen.getByTestId('order-modal-status');
  expect(status.textContent).toBe('Processing');
  expect(status.querySelectorAll('[aria-hidden]')).toHaveLength(1);
});

test('an open order with nothing paid shows No payments yet, then Total, Paid and Remaining', () => {
  sheet(make({ status: 'pos-open', payments: [], totalMinor: 1683 }));
  expect(part('order-modal-payments').getByText('Payment')).not.toBeNull();
  expect(screen.getByTestId('order-modal-no-payments').textContent).toBe('No payments yet');
  const rows: [string, string[]][] = [['total', ['Total', '$16.83']], ['paid', ['Paid', '$0.00']], ['remaining', ['Remaining', '$16.83']]];
  for (const [row, texts] of rows) {
    for (const text of texts) expect(part(`order-modal-ledger-${row}`).getByText(text)).not.toBeNull();
  }
});

test('an order the store counts as paid, or a dead one, shows no Payment section when nothing was paid', () => {
  for (const status of ['completed', 'processing', 'on-hold', 'custom-paid', 'cancelled', 'failed', 'trash']) {
    sheet(make({ status, payments: [] }));
    expect(screen.queryByTestId('order-modal-payments'), status).toBeNull();
    cleanup();
  }
  for (const status of ['pending', 'pos-partial']) {
    sheet(make({ status, payments: [] }));
    expect(screen.queryByTestId('order-modal-payments'), status).not.toBeNull();
    expect(screen.queryByTestId('order-modal-ledger'), status).not.toBeNull();
    cleanup();
  }
});

test('a paid order lists its payment and no Remaining', () => {
  sheet(make({ status: 'pending', payments: [{ method: 'bacs', title: 'Bank transfer', amountMinor: 600 }] }));
  expect(part('order-modal-payment').getByText('Bank transfer')).not.toBeNull();
  expect(part('order-modal-payment').getByText('$6.00')).not.toBeNull();
  expect(screen.queryByTestId('order-modal-ledger')).toBeNull();
  expect(screen.queryByTestId('order-modal-no-payments')).toBeNull();
});

const taken = (...amounts: number[]): StoreOrder['payments'] => amounts.map(amountMinor => ({ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor }));
const partPaid = ['$16.83', '$6.00', '$10.83'];
const nothingPaid = ['$16.83', '$0.00', '$16.83'];
const paidAt = '2026-10-15T10:05:00Z';
test.each<[string, string, number[], Partial<StoreOrder>, string[] | null, boolean]>([
  ['a', 'pos-partial', [600], {}, partPaid, false],
  ['b', 'pos-open', [600, 400], {}, ['$16.83', '$10.00', '$6.83'], false],
  ['c', 'pending', [600], {}, partPaid, false],
  ['d', 'pos-partial', [1683], {}, null, false],
  ['e', 'pos-partial', [2000], {}, null, false],
  ['f', 'pos-partial', [], {}, nothingPaid, true],
  ['g', 'completed', [600], {}, null, false],
  ['h', 'processing', [600], {}, null, false],
  ['i', 'on-hold', [600], {}, null, false],
  ['j1', 'cancelled', [600], {}, null, false],
  ['j2', 'failed', [600], {}, null, false],
  ['j3', 'refunded', [600], {}, null, false],
  ['j4', 'trash', [600], {}, null, false],
  ['k', 'pending', [600], { paidAt }, null, false],
  ['l', 'pending', [], { paidAt }, null, false],
  ['m', 'pos-partial', [600], { refunds: [{ id: 'r1', amountMinor: 200 }] }, partPaid, false],
  ['n', 'pos-partial', [600], { paymentRecordUnreadable: true }, null, false],
  ['o', 'pos-partial', [], { paymentRecordUnreadable: true }, nothingPaid, true],
  ['p', '', [600], {}, partPaid, false],
])('R-1%s: a %s order with %j paid shows what is left only while it still owes', (row, status, amounts, other, ledger, noPayments) => {
  sheet(make({ status, totalMinor: 1683, payments: taken(...amounts), ...other }));
  const rows = Array.from(screen.queryByTestId('order-modal-ledger')?.children ?? [], node => node.textContent);
  expect(rows).toEqual(ledger ? [`Total${ledger[0]}`, `Paid${ledger[1]}`, `Remaining${ledger[2]}`] : []);
  expect(screen.queryByTestId('order-modal-ledger') !== null).toBe(ledger !== null);
  expect(screen.queryByTestId('order-modal-no-payments') !== null).toBe(noPayments);
  expect(screen.queryByTestId('order-modal-payments') !== null).toBe(row !== 'l');
});

test('R-2: what is left comes after the last payment, and a refund after that', () => {
  const order = make({ status: 'pos-open', totalMinor: 1683, payments: taken(600, 400) });
  const follows = (first: HTMLElement, next: HTMLElement) => Boolean(first.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
  sheet(order);
  expect(part('order-modal-payments').getByText('Payments')).not.toBeNull();
  expect(screen.getAllByTestId('order-modal-payment')).toHaveLength(2);
  expect(follows(screen.getAllByTestId('order-modal-payment')[1], screen.getByTestId('order-modal-ledger'))).toBe(true);
  cleanup();
  sheet({ ...order, refunds: [{ id: 'r1', amountMinor: 200 }] });
  expect(follows(screen.getByTestId('order-modal-ledger'), screen.getByTestId('order-modal-payment-refund'))).toBe(true);
});

// The wide Price cell: the struck original, when there is one, then the unit.
test.each([
  ['returned', -2, -600, -600, null, '$3.00'],
  ['returned and discounted', -2, -1000, -800, '$5.00', '$4.00'],
  ['returned and free', -2, 0, 0, null, '$0.00'],
  ['zero-quantity', 0, 0, 0, null, '$0.00'],
])('R-3: a %s line reads its real unit price', (_, quantity, subtotalMinor, totalMinor, was, unit) => {
  sheet(make({ lines: [{ id: '1', name: 'Espresso', quantity, subtotalMinor, subtotalTaxMinor: 0, totalMinor, taxMinor: 0 }] }));
  expect(screen.queryByTestId('order-modal-line-0-was')?.textContent ?? null).toBe(was);
  expect(screen.getByTestId('order-modal-line-0-price').textContent).toBe(`${was ?? ''}${unit}`);
});

test('a refund shows in Payment as well as in Totals', () => {
  sheet(make({ refunds: [{ id: 'r1', amountMinor: 200 }] }));
  expect(part('order-modal-payment-refund').getByText('Refund')).not.toBeNull();
  expect(part('order-modal-payment-refund').getByText('-$2.00')).not.toBeNull();
  expect(screen.getByTestId('order-modal-total-refund')).not.toBeNull();
  cleanup();
  sheet(make({ status: 'refunded', payments: [], refunds: [{ id: 'r1', amountMinor: 600 }] }));
  expect(screen.getByTestId('order-modal-payments')).not.toBeNull();
  expect(part('order-modal-payment-refund').getByText('-$6.00')).not.toBeNull();
  expect(screen.queryByTestId('order-modal-ledger')).toBeNull();
});

test('the demo order reads as v2 draws it: SKU chip, tax by rate and the total', () => {
  sheet(make({
    lines: [{ id: '1', name: 'Affirm Water Bottle', sku: '2000000000329', quantity: 1, subtotalMinor: 1500, subtotalTaxMinor: 0, totalMinor: 1500, taxMinor: 0 }],
    taxLines: [{ label: 'US', ratePpm: 100000, amountMinor: 150 }, { label: 'US AL', ratePpm: 20000, amountMinor: 33 }],
    taxMinor: 183, totalMinor: 1683, payments: [{ method: 'pos_cash', title: 'Cash', kind: 'cash', amountMinor: 1683 }],
  }));
  expect(part('order-modal-line-0').getByText('2000000000329')).not.toBeNull();
  expect(part('order-modal-total-tax').getByText('$1.83')).not.toBeNull();
  const rows: [string, string[]][] = [['tax-0', ['US 10%', '$1.50']], ['tax-1', ['US AL 2%', '$0.33']], ['total', ['Total', '$16.83']]];
  for (const [row, texts] of rows) {
    for (const text of texts) expect(part(`order-modal-total-${row}`).getByText(text)).not.toBeNull();
  }
});

test('opening a store order draws the sheet over the list, which stays behind', async () => {
  const send = await screenWith(make());
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(screen.getByTestId('order-modal-title').textContent).toBe('Order #901');
  expect(screen.getByTestId('history-row-901')).not.toBeNull();
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect(screen.queryByTestId('order-modal')).toBeNull();
  expect(screen.getByTestId('history-row-901')).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
});

// v2's OrderIdentity (orders/edit/view.tsx): when · store · cashier · created via.
const cashiers = [{ id: '2', name: 'Paul' }, { id: '5', name: 'Ann' }];
test('an order rung here by the signed-in cashier names the store, the cashier and POS', async () => {
  await screenWith(make({ storeId: '3', cashierId: '2', createdVia: 'woocommerce-pos' }), undefined, { storeId: '3', cashierId: '2', cashiers });
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(screen.getByTestId('order-modal-identity').textContent?.endsWith(` · ${stores[0].name} · Paul · POS`)).toBe(true);
});

test('an order rung by another cashier signed in on this device shows that cashier\'s name', async () => {
  await screenWith(make({ storeId: '3', cashierId: '5', createdVia: 'woocommerce-pos' }), undefined, { storeId: '3', cashierId: '2', cashiers });
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(screen.getByTestId('order-modal-identity').textContent?.endsWith(` · ${stores[0].name} · Ann · POS`)).toBe(true);
});

test('Receipt hands the sheet over to the receipt', async () => {
  const send = await screenWith(make());
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-receipt'));
  expect(screen.queryByTestId('order-modal')).toBeNull();
  expect(screen.queryByTestId('receipt-reprint')).toBeNull();
  expect(screen.getByTestId('receipt-order').textContent).toBe('Order 901');
  expect(send).not.toHaveBeenCalled();
});

// v2 orders/edit/view.tsx:156-162 (Sync, the footer's `record` slot) and order-actions.tsx:57-79 (its toast).
const REFRESH_FAILED = "Couldn't refresh this order. The copy on this device is unchanged — check your connection and try again.";
const sheetText = () => ({ status: screen.getByTestId('order-modal-status').textContent,
  total: part('order-modal-total-total').getByText(/\$/).textContent });

test("Sync re-reads the order once and the sheet shows the store's new status and total", async () => {
  const get = vi.fn<NonNullable<OrderHistorySource['get']>>(async () => make({ status: 'processing', totalMinor: 900 }));
  const send = await screenWith(make(), get);
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(sheetText()).toEqual({ status: 'Completed', total: '$6.00' });
  fireEvent.click(screen.getByTestId('order-modal-sync'));
  await vi.waitFor(() => expect(sheetText()).toEqual({ status: 'Processing', total: '$9.00' }));
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith('901');
  expect(getToasts()).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
});

test('Sync is disabled while the read is in flight', async () => {
  let finish!: (order: StoreOrder) => void;
  const get = vi.fn<NonNullable<OrderHistorySource['get']>>(() => new Promise(resolve => { finish = resolve; }));
  await screenWith(make(), get);
  fireEvent.click(screen.getByTestId('history-open-901'));
  const disabled = () => screen.getByTestId('order-modal-sync').getAttribute('aria-disabled');
  expect(disabled()).not.toBe('true');
  fireEvent.click(screen.getByTestId('order-modal-sync'));
  expect(disabled()).toBe('true');
  fireEvent.click(screen.getByTestId('order-modal-sync'));
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => { finish(make({ status: 'processing' })); });
  expect(disabled()).not.toBe('true');
});

test.each([
  ['rejects', () => Promise.reject(new Error('offline'))],
  ['finds no such order', () => Promise.resolve(undefined)],
] as const)("when the read %s Sync toasts v2's warning and the sheet keeps the old order", async (_, read) => {
  const get = vi.fn<NonNullable<OrderHistorySource['get']>>(read);
  await screenWith(make(), get);
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-sync'));
  await vi.waitFor(() => expect(getToasts().map(({ type, title }) => ({ type, title }))).toEqual([{ type: 'warning', title: REFRESH_FAILED }]));
  expect(screen.getByTestId('order-modal-sync').getAttribute('aria-disabled')).not.toBe('true');
  expect(sheetText()).toEqual({ status: 'Completed', total: '$6.00' });
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect(screen.getByTestId('history-901-total').textContent).toBe('$6.00');
});

test('after Sync the table row shows the refreshed order too', async () => {
  const get = vi.fn<NonNullable<OrderHistorySource['get']>>(async () => make({ status: 'processing', totalMinor: 900 }));
  await screenWith(make(), get);
  expect(screen.getByTestId('history-901-total').textContent).toBe('$6.00');
  fireEvent.click(screen.getByTestId('history-open-901'));
  fireEvent.click(screen.getByTestId('order-modal-sync'));
  await vi.waitFor(() => expect(screen.getByTestId('order-modal-status').textContent).toBe('Processing'));
  fireEvent.click(screen.getByTestId('order-modal-close'));
  expect(screen.queryByTestId('order-modal')).toBeNull();
  expect(screen.getByTestId('history-901-total').textContent).toBe('$9.00');
  expect(screen.getByTestId('history-901-status').textContent).toBe('Processing');
});

// v2 dialog/index.tsx:376-417: wide, `{own}` leads a left group and the footer is justify-between; a phone puts it under the dismiss.
test('wide, Sync leads the footer apart from Close and Receipt; on a phone it sits under Close', () => {
  render(<><OrderDetailSheet order={make()} onReceipt={vi.fn()} onClose={vi.fn()} onSync={vi.fn()} /><PortalHost /></>);
  expect(footerIds()).toEqual(['order-modal-sync', 'dialog-footer-close', 'order-modal-receipt']);
  expect(classesOf('order-modal-footer')).toContain('justify-between');
  expect(screen.getByTestId('order-modal-sync').textContent).toBe('Sync');
  expect(classesOf('order-modal-sync')).toContain('h-11');
  cleanup();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<><OrderDetailSheet order={make()} onReceipt={vi.fn()} onClose={vi.fn()} onSync={vi.fn()} /><PortalHost /></>);
  expect(footerIds()).toEqual(['order-modal-receipt', 'dialog-footer-close', 'order-modal-sync']);
  expect(classesOf('order-modal-sync')).toContain('w-full');
});

test('without a single-order read the sheet has no Sync', async () => {
  await screenWith(make());
  fireEvent.click(screen.getByTestId('history-open-901'));
  expect(screen.queryByTestId('order-modal-sync')).toBeNull();
  expect(footerIds()).toEqual(['dialog-footer-close', 'order-modal-receipt']);
});

/** The screen at a till with an open session, whose store can change the payment method of the sale it just took. */
async function screenWithSale(canChangePayment: boolean | undefined, get: NonNullable<OrderHistorySource['get']>) {
  const correctTender = vi.fn(async () => ({ kind: 'done' as const, paymentId: 'store-2', methodId: 'external' }));
  const order = make({ clientOrderId: 'sale-1', payments: [{ id: 'pay-1', method: 'pos_cash', title: 'Cash at the till', kind: 'cash', amountMinor: 600 }] });
  const catalogue = { capabilities: { orderCreate: 14, tenderCorrection: true }, connector: {} } as unknown as Catalogue;
  const list: OrderHistorySource['list'] = async () => ({ orders: [order], hasMore: false });
  let register!: NonNullable<ReturnType<typeof useRegister>>;
  let outbox!: Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
  function Probe() {
    register = useRegister()!;
    const current = useOutbox();
    if (current.enabled) outbox = current;
    return null;
  }
  render(
    <SessionProvider>
      <CatalogueContext.Provider value={{ catalogue, products: [], productsLoaded: true, status: 'ready' }}>
        <OutboxProvider transportFor={() => ({ send: vi.fn(), correctTender })} storage={getRxStorageMemory()}>
          <RegisterProvider>
            <Probe />
            <OrdersScreen onBack={() => {}} history={{ list, get }} storeName={stores[0].name} cashierName="Paul" cashierId="2"
              paymentMethods={defaultPaymentMethods()} canChangePayment={canChangePayment} />
            <PortalHost />
          </RegisterProvider>
        </OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(register.boundRegisterId).not.toBeNull());
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await vi.waitFor(() => expect(register.session?.status).toBe('open'));
  const sessionId = register.session!.id, now = new Date().toISOString();
  await act(async () => {
    await outbox.orders!.insert({
      id: 'sale-1', commandId: 'command-1', createdAt: now, updatedAt: now, syncStatus: 'applied', serverRefs: { orderId: '901', totalMinor: 600 },
      registerId: 'web', sessionId, currency: 'USD', pricesIncludeTax: false, lines: [], customer: null,
      payments: [{ id: 'pay-1', method: 'cash', amountMinor: 600, sessionId }],
      subtotalMinor: 600, discountMinor: 0, taxMinor: 0, totalMinor: 600, taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
    });
  });
  fireEvent.click(await screen.findByTestId('history-open-901'));
  return correctTender;
}

test('D-1: without the right to change a payment the sheet shows the payment rows it always did', async () => {
  await screenWithSale(undefined, vi.fn());
  // Long enough for the refunds to open, after which D-2's rows come.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 300); }));
  expect(part('order-modal-payments').getAllByTestId('order-modal-payment').map(row => row.textContent)).toEqual(['Cash at the till$6.00']);
  expect(screen.queryByTestId('sale-payments')).toBeNull();
});

test('D-2: a change of payment method reads the order once more, and the sheet shows what the store says now', async () => {
  const get = vi.fn<NonNullable<OrderHistorySource['get']>>(async () => make({ clientOrderId: 'sale-1', status: 'processing',
    payments: [{ id: 'store-2', method: 'pos_card', title: 'Card at the store', amountMinor: 600 }] }));
  const correctTender = await screenWithSale(true, get);
  fireEvent.click(await screen.findByTestId('sale-payment-change-pay-1'));
  fireEvent.click(screen.getByRole('radio', { name: 'Card terminal' }));
  expect(get).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByTestId('tender-change-confirm')); });
  await vi.waitFor(() => expect(sheetText().status).toBe('Processing'));
  expect(correctTender).toHaveBeenCalledTimes(1);
  expect(get.mock.calls).toEqual([['901']]);
  expect(part('order-modal-payments').getByTestId('sale-payment-pay-1').textContent).toMatch(/^Card terminal\$6\.00/);
  expect(screen.getByTestId('sale-payment-changed-pay-1').textContent).toBe('Changed from Cash');
});
