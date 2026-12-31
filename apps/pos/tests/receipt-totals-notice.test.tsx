import { useLayoutEffect } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { addPosOrderCollection, type PosOrder } from '@tallyui/pos';
import { ReceiptTotalsNotice } from '../components/receipt-totals-notice';
import { RefusedOrdersNotice } from '../components/refused-orders-notice';
import { StoreMoneyContext } from '../lib/money/store-money';
import { totalChangedText } from '../lib/orders/use-total-mismatch-orders';

let db: RxDatabase;
let orders: RxCollection<PosOrder>;
beforeEach(async () => {
  db = await createRxDatabase({ name: `receipt_totals_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  orders = await addPosOrderCollection(db);
});
afterEach(async () => { cleanup(); await db.close(); });

const NOTICE = 'receipt-totals-notice';
const text = (id: string) => screen.getByTestId(id).textContent;

const sale = (extra: Partial<PosOrder>): PosOrder => ({ id: 's1', createdAt: '2026-12-30T09:00:00.000Z', updatedAt: '2026-12-30T09:00:00.000Z',
  currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
  subtotalMinor: 1200, discountMinor: 0, taxMinor: 0, totalMinor: 1200,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, commandId: 'c1', syncStatus: 'pending', ...extra } as PosOrder);
const CHANGED: Partial<PosOrder> = { syncStatus: 'applied', serverRefs: { orderId: '305', displayId: '305', totalMinor: 1210 },
  warnings: [{ code: 'total_mismatch', expectedMinor: 1200, serverMinor: 1210 }] };
const REFUSED: Partial<PosOrder> = { syncStatus: 'rejected', error: { code: 'invalid_payload', message: 'No.',
  data: { storeCode: 'total_mismatch', orderId: '305', displayId: '305', tillMinor: 1200, serverMinor: 1210 } } };
const REOPENED = { reopenedAt: '2026-12-30T09:30:00.000Z' };

test.each([
  ['a changed sale', {}],
  ['a changed sale marked Handled on the Orders screen', { attentionHandledFor: 'c1' }],
])('%s says both totals and whose count', (_name, extra) => {
  render(<ReceiptTotalsNotice order={sale({ ...CHANGED, ...extra })} orders={orders} canSave />);
  expect(screen.getByTestId(NOTICE).contains(screen.getByRole('alert'))).toBe(true);
  expect(text(`${NOTICE}-title`)).toBe("Your store changed this order's totals");
  expect(text(`${NOTICE}-text`)).toBe('The store recorded $12.10 for this sale, but the till charged $12.00.');
  expect(text(`${NOTICE}-advice`)).toBe("The store's amounts are the ones that count. Check the total before handing over goods.");
  expect(screen.queryByRole('button')).toBeNull();
});

test.each([
  ['with Save to store under the receipt', true, 'press Save to store.'],
  ['without the button', false, 'send this sale again in Health, under Database.'],
])('a sale refused over the total says how to correct it, without the advice: %s', (_name, canSave, ending) => {
  render(<ReceiptTotalsNotice order={sale(REFUSED)} orders={orders} canSave={canSave} />);
  expect(screen.getByTestId(NOTICE).contains(screen.getByRole('alert'))).toBe(true);
  expect(text(`${NOTICE}-title`)).toBe("Your store and this till disagree on this order's total");
  expect(text(`${NOTICE}-text`)).toBe(`Order #305 comes to $12.10 in WooCommerce, but this till charged $12.00, so the store refused this sale. Correct the order in WooCommerce until it comes to $12.00, but do not mark it paid or change its status, then ${ending}`);
  expect(screen.queryByTestId(`${NOTICE}-advice`)).toBeNull();
});

test.each<[string, PosOrder | undefined]>([
  ['no sale', undefined],
  ['applied without warnings', sale({ ...CHANGED, warnings: undefined })],
  ['applied with a broken warning', sale({ ...CHANGED, warnings: [{ code: 'total_mismatch', expectedMinor: 1200, serverMinor: '1210' } as never] })],
  ['refused for another reason', sale({ syncStatus: 'rejected', error: { code: 'store_configuration', message: 'No.' } })],
  ['refused for another reason with the same figures', sale({ ...REFUSED, error: { ...REFUSED.error!, data: { ...REFUSED.error!.data, storeCode: 'stock_changed' } } })],
  ['pending with an older warning', sale({ ...CHANGED, syncStatus: 'pending' })],
  ['pending with an older refusal', sale({ ...REFUSED, syncStatus: 'pending' })],
  ['changed, then reopened', sale({ ...CHANGED, ...REOPENED })],
  ['refused, then reopened', sale({ ...REFUSED, ...REOPENED })],
])('draws nothing: %s', (_name, order) => {
  const { container } = render(<ReceiptTotalsNotice order={order} orders={orders} canSave={false} />);
  expect(container.innerHTML).toBe('');
});

// The Orders band beside it is the control: once it shows its count, the collection has been read.
async function renderBeside(order: PosOrder, attention: string) {
  render(<><ReceiptTotalsNotice order={order} orders={orders} canSave={false} /><RefusedOrdersNotice orders={orders} onOpen={vi.fn()} /></>);
  await waitFor(() => expect(text('orders-attention-title')).toBe(attention));
}

test('when only two sales are left apart, the store is no longer named and the notice stays', async () => {
  await orders.bulkInsert([sale(CHANGED), sale({ ...CHANGED, id: 's2' }), sale({ ...REFUSED, id: 's3' })]);
  render(<ReceiptTotalsNotice order={sale(CHANGED)} orders={orders} canSave={false} />);
  await screen.findByTestId(`${NOTICE}-store`);
  await act(async () => { await (await orders.findOne('s3').exec())!.remove(); });
  await waitFor(() => expect(screen.queryByTestId(`${NOTICE}-store`)).toBeNull());
  expect(screen.getByTestId(NOTICE)).not.toBeNull();
});

test('the count of sales is in the box but not in the alert, so its arrival does not read the warning again', async () => {
  await orders.bulkInsert([sale(CHANGED), sale({ ...CHANGED, id: 's2' }), sale({ ...REFUSED, id: 's3' })]);
  render(<ReceiptTotalsNotice order={sale(CHANGED)} orders={orders} canSave={false} />);
  const store = await screen.findByTestId(`${NOTICE}-store`), alert = screen.getByRole('alert');
  for (const part of ['title', 'text', 'advice']) expect(alert.contains(screen.getByTestId(`${NOTICE}-${part}`))).toBe(true);
  expect(alert.contains(store)).toBe(false);
  expect(screen.getByTestId(NOTICE).contains(store)).toBe(true);
  expect(alert.compareDocumentPosition(store) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

// The receipt can hold a copy older than the stored sale: `outbox.recent` keeps only the newest sales.
test('an old refused copy: the notice goes once the stored sale is sent again', async () => {
  await orders.insert(sale(REFUSED));
  await renderBeside(sale(REFUSED), '1 sale needs attention');
  expect(screen.getByTestId(NOTICE)).not.toBeNull();
  await act(async () => { await (await orders.findOne('s1').exec())!.incrementalPatch({ syncStatus: 'pending' }); });
  await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull());
});

test('an old pending copy: the notice comes once the store took the stored sale at another total', async () => {
  await orders.insert(sale({}));
  render(<ReceiptTotalsNotice order={sale({})} orders={orders} canSave={false} />);
  expect(screen.queryByTestId(NOTICE)).toBeNull();
  await act(async () => { await (await orders.findOne('s1').exec())!.incrementalPatch(CHANGED); });
  expect((await screen.findByTestId(`${NOTICE}-text`)).textContent)
    .toBe('The store recorded $12.10 for this sale, but the till charged $12.00.');
});

test('an old pending copy finds its own stored sale, not the one stored before it', async () => {
  await orders.bulkInsert([sale({ id: 's0', createdAt: '2026-12-29T09:00:00.000Z', syncStatus: 'applied' }), sale(CHANGED)]);
  await renderBeside(sale({}), '1 sale needs attention');
  await waitFor(() => expect(text(`${NOTICE}-text`)).toBe('The store recorded $12.10 for this sale, but the till charged $12.00.'));
});

test('another sale never shows the earlier one\'s row, not in its first render either', async () => {
  const other = sale({ id: 's2', syncStatus: 'applied' }), drawn: boolean[] = [];
  await orders.bulkInsert([sale(CHANGED), other]);
  // A layout effect sees each commit before the notice's own effects can clear anything.
  function Beside({ order }: { order: PosOrder }) {
    useLayoutEffect(() => { drawn.push(screen.queryByTestId(NOTICE) !== null); });
    return <><ReceiptTotalsNotice order={order} orders={orders} canSave={false} /><RefusedOrdersNotice orders={orders} onOpen={vi.fn()} /></>;
  }
  const view = render(<Beside order={sale(CHANGED)} />);
  await waitFor(() => expect(text('orders-attention-title')).toBe('1 sale needs attention'));
  view.rerender(<Beside order={other} />);
  expect(drawn).toEqual([true, false]);
  expect(screen.queryByTestId(NOTICE)).toBeNull();
});

test('a sale that is not stored here, or no order store, is drawn from the copy', async () => {
  await orders.insert(sale({ ...CHANGED, id: 's2' }));
  await renderBeside(sale(CHANGED), '1 sale needs attention');
  expect(screen.getByTestId(NOTICE)).not.toBeNull();
  cleanup();
  render(<ReceiptTotalsNotice order={sale(CHANGED)} orders={null} canSave={false} />);
  expect(screen.getByTestId(NOTICE)).not.toBeNull();
});

test('three sales apart point at the store; a handled one and another refusal are not counted', async () => {
  await orders.bulkInsert([sale(CHANGED), sale({ ...CHANGED, id: 's2' }), sale({ ...REFUSED, id: 's3' }),
    sale({ ...CHANGED, id: 's4', attentionHandledFor: 'c1' }),
    sale({ id: 's5', syncStatus: 'rejected', error: { code: 'store_configuration', message: 'No.' } })]);
  await renderBeside(sale(CHANGED), '4 sales need attention');
  expect(text(`${NOTICE}-store`)).toBe('This has happened on 3 sales'
    + 'Your store and the POS are calculating totals differently. Show this to whoever manages your store.');
});

test('a sale in another currency than the store\'s reads in its own', () => {
  const store = { currency: 'USD', format: { symbol: '$', decimals: 2 } } as never;
  const view = render(<StoreMoneyContext.Provider value={store}><ReceiptTotalsNotice order={sale({ ...CHANGED, currency: 'EUR' })} orders={orders} canSave={false} /></StoreMoneyContext.Provider>);
  expect(text(`${NOTICE}-text`)).toBe('The store recorded €12.10 for this sale, but the till charged €12.00.');
  view.rerender(<StoreMoneyContext.Provider value={store}><ReceiptTotalsNotice order={sale({ ...REFUSED, currency: 'EUR' })} orders={orders} canSave={false} /></StoreMoneyContext.Provider>);
  expect(text(`${NOTICE}-text`)).toContain('comes to €12.10 in WooCommerce, but this till charged €12.00,');
  // A currency Intl cannot format still reads as plain amounts.
  expect(totalChangedText({ expectedMinor: 1200, serverMinor: 1210 }, 'EUR', () => undefined))
    .toBe('The store recorded 12.10 for this sale, but the till charged 12.00.');
});
