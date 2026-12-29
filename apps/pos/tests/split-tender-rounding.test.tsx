import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector, toWooOrderPayload } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope, PaymentMethodDescriptor } from '@tallyui/core';
import { buildReceiptDataFromPosOrder, cashVoidRefusal, catalogueEntries, TaxProvider, toOrderCreateEnvelope, useSale, writeOffLeg } from '@tallyui/pos';
import type { CommandTransport, PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { boundWriteOff, SplitTenderPane, TAKE_CONFIRM_TIMEOUT_MS, useAutoComplete, useVoidsInMotion } from '../components/split-tender-pane';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { APP_PAYMENT_METHODS, forgetPaymentMethods } from '../lib/sale/till-payment-methods';
import type { TenderVoidCollection } from '../lib/sale/tender-voids';
import { useSplitTender, type SplitTender } from '../lib/sale/use-split-tender';
import { useTenderCancel } from '../lib/sale/use-tender-cancel';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeLeg } from './tender-helpers';

// ADR-094 B-2b: the split path's rounding (R1-R18) and the D4 parity items the other files do not cover (P11-P13, K1-K3).
// The R rows drive SplitTenderPane with cashRounding true (D7); R18 drives the shipped column with TILL_CASH_ROUNDING.
type Rounding = NonNullable<PaymentMethodDescriptor['defaults']['rounding']>;
const [appCash, appCard] = APP_PAYMENT_METHODS;
const cash = (rounding: Rounding | null): PaymentMethodDescriptor => ({ ...appCash, defaults: { ...appCash.defaults, rounding } });
const nearest = cash({ incrementMinor: 5, mode: 'nearest' });
const down = cash({ incrementMinor: 5, mode: 'down' });
const trait = createWooCommerceConnector().traits.product;
const voids = { bulkInsert: async (rows: unknown[]) => ({ success: rows, error: [] }) } as unknown as TenderVoidCollection;

type Run = { sale: ReturnType<typeof useSale>; tender: SplitTender; cancel: ReturnType<typeof useTenderCancel>; inputs: Record<string, unknown>[];
  completed: PosOrder[]; offline: string[]; completes: number; failSaves: number };
let run: Run;

function Harness({ methods, rounds, voiding }: { methods: readonly PaymentMethodDescriptor[]; rounds: boolean; voiding: () => boolean }) {
  const real = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2',
    capabilities: { orderCreate: 5, ...(rounds ? { cashRounding: true } : {}) },
    onSaleCompleted: order => { run.completed.push(order); if (run.failSaves-- > 0) throw new Error('store down'); } });
  const sale = { ...real,
    addTender: (input: Parameters<typeof real.addTender>[0]) => { run.inputs.push(input); return real.addTender(input); },
    complete: () => { run.completes++; return real.complete(); } };
  run.sale = real;
  run.cancel = useTenderCancel(sale, { collection: () => voids, sessionId: undefined, cashierRef: '2' });
  const tender = useSplitTender({ sale, methods, ready: true, cashRounding: true });
  run.tender = tender;
  return <SplitTenderPane sale={sale} tender={tender} onRecordedOffline={id => run.offline.push(id)} voiding={voiding} />;
}

/** One line of `units` at `priceMinor` in tender on the split pane: rounding store unless `rounds` is false, cash 5 nearest by default. */
async function start({ priceMinor, methods = [nearest, appCard], rounds = true, status = 'online-website-available', voiding = () => false, failSaves = 0, units = 1 }: {
  priceMinor: number; methods?: readonly PaymentMethodDescriptor[]; rounds?: boolean; status?: OnlineStatus; voiding?: () => boolean; failSaves?: number; units?: number;
}) {
  run = { inputs: [], completed: [], offline: [], completes: 0, failSaves } as unknown as Run;
  render(<OnlineStatusContext.Provider value={{ status }}>
    <TaxProvider ratesPpm={{}} pricesIncludeTax={false}><Harness methods={methods} rounds={rounds} voiding={voiding} /></TaxProvider>
    <PortalHost />
  </OnlineStatusContext.Provider>);
  const price = (priceMinor / 100).toFixed(2);
  for (let n = 0; n < units; n++) act(() => { run.sale.add(catalogueEntries([{ ...products[0], price, regular_price: price }], trait, { currency: 'USD' })[0], trait); });
  act(() => run.sale.startTender('cash'));
  await screen.findByTestId('tender-keypad');
}

const legs = () => run.sale.order.payments.filter(leg => leg.status !== 'voided');
const entries = () => run.sale.order.cashRoundings ?? [];
const takeText = () => screen.getByTestId('tender-take').textContent;
async function take() { fireEvent.click(screen.getByTestId('tender-take')); await act(async () => {}); }
async function pick(method: 'pos_cash' | 'pos_card') { fireEvent.click(screen.getByTestId(`tender-method-${method}`)); await act(async () => {}); }
async function completeSale() { fireEvent.click(screen.getByTestId('tender-complete')); await waitFor(() => expect(run.completed.length).toBeGreaterThan(0)); }
function wooPayload(envelope: OrderCreateEnvelope): Record<string, unknown> {
  const woo = toWooOrderPayload(envelope, undefined, { paymentsList: true });
  if ('error' in woo) throw new Error(woo.error.message);
  return woo.payload;
}
const payloadOf = (order: PosOrder, attempt = 1) => wooPayload(toOrderCreateEnvelope(order, 'device-1', attempt));
const roundingFees = (payload: Record<string, unknown>) => ((payload.fee_lines ?? []) as { name: string; total: string }[]).filter(fee => fee.name === 'Rounding');

beforeEach(() => { vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 }); });
afterEach(() => { cleanup(); forgetPaymentMethods(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('R1: cash on 10.03 rounds to 10.05 with one +2 entry on the cash leg', async () => {
  await start({ priceMinor: 1003, voiding: () => true });
  expect(takeText()).toBe('Take $10.05 in Cash');
  await take();
  expect(legs()).toHaveLength(1);
  expect(entries()).toEqual([{ paymentId: legs()[0].id, minor: 2 }]);
});

test('R2: card 5.00 then cash on 10.03 puts one +2 entry on the cash leg and leaves the card leg alone', async () => {
  await start({ priceMinor: 1003, voiding: () => true });
  await takeLeg(500, 'pos_card');
  await pick('pos_cash');
  expect(takeText()).toBe('Take $5.05 in Cash');
  await take();
  const [card, cashLeg] = legs();
  expect([card.method, card.amountMinor]).toEqual(['external', 500]);
  expect(entries()).toEqual([{ paymentId: cashLeg.id, minor: 2 }]);
});

test('R3: card 10.00 on 10.02, then cash writes off -2 on writeOffLeg: one Rounding fee, receipt row Rounding, card unchanged', async () => {
  await start({ priceMinor: 1002 });
  await takeLeg(1000, 'pos_card');
  await pick('pos_cash');
  await take();
  expect(legs()).toHaveLength(1);
  expect(legs()[0].amountMinor).toBe(1000);
  expect(entries()).toEqual([{ paymentId: writeOffLeg(run.sale.order)!.id, minor: -2 }]);
  expect(run.completes).toBe(0);
  await completeSale();
  const [order] = run.completed;
  expect(order.cashRoundings).toEqual([{ paymentId: order.payments[0].id, minor: -2 }]);
  expect(roundingFees(payloadOf(order))).toEqual([expect.objectContaining({ total: '-0.02', tax_status: 'none' })]);
  const receipt = buildReceiptDataFromPosOrder(order, { storeName: 'Shop', cashier: 'Paul', register: 'web' });
  expect(receipt).toEqual(expect.objectContaining({ rounding: { name: 'Rounding', amountMinor: -2 } }));
});

test('R3b: down, card 10.00 on 10.04, then cash takes a plain 0.04 leg with no write-off and no fee', async () => {
  await start({ priceMinor: 1004, methods: [down, appCard], voiding: () => true });
  await takeLeg(1000, 'pos_card');
  await pick('pos_cash');
  expect(takeText()).toBe('Take $0.04 in Cash');
  expect(run.sale.order.balanceDueMinor).toBe(4);
  await take();
  expect(legs().map(leg => [leg.method, leg.amountMinor])).toEqual([['external', 1000], ['cash', 4]]);
  expect(entries()).toEqual([]);
});

test('R3c: down, card 10.00 on 10.02, then cash writes off -2 with exactly one Rounding fee', async () => {
  await start({ priceMinor: 1002, methods: [down, appCard] });
  await takeLeg(1000, 'pos_card');
  await pick('pos_cash');
  await take();
  expect(entries()).toEqual([{ paymentId: legs()[0].id, minor: -2 }]);
  await completeSale();
  expect(roundingFees(payloadOf(run.completed[0]))).toHaveLength(1);
});

test('R4: card-only 10.00 on 10.02 records no entry and 0.02 stays due', async () => {
  await start({ priceMinor: 1002 });
  await takeLeg(1000, 'pos_card');
  expect(entries()).toEqual([]);
  expect(run.sale.order.balanceDueMinor).toBe(2);
});

test.each([
  { row: 'R5: a store without cashRounding', rounds: false, methods: [nearest, appCard] },
  { row: 'R6: the APP fallback descriptors', rounds: true, methods: APP_PAYMENT_METHODS },
])('$row: cash on 10.03 is due 10.03 with no entry', async ({ rounds, methods }) => {
  await start({ priceMinor: 1003, rounds, methods, voiding: () => true });
  expect(takeText()).toBe('Take $10.03 in Cash');
  await take();
  expect(entries()).toEqual([]);
});

test('R7: the card take input carries no rounding', async () => {
  await start({ priceMinor: 1003, voiding: () => true });
  await takeLeg(500, 'pos_card');
  expect(run.inputs).toHaveLength(1);
  expect(run.inputs[0]).toEqual(expect.objectContaining({ method: 'external', methodId: 'pos_card', amountMinor: 500 }));
  expect(run.inputs[0]).not.toHaveProperty('rounding');
});

test('R8: voiding a rounded cash leg takes its entry with it; an earlier part payment with no entry may still be voided', async () => {
  await start({ priceMinor: 1003, voiding: () => true });
  await take();
  const [rounded] = legs();
  await act(async () => { await run.cancel.removeLeg(rounded.id); });
  expect(legs()).toHaveLength(0);
  expect(entries()).toEqual([]);
  await takeLeg(500, 'pos_cash');
  await take();
  const [first, last] = legs();
  expect(entries()).toEqual([{ paymentId: last.id, minor: 2 }]);
  expect(cashVoidRefusal(run.sale.order, first.id)).toBeUndefined();
});

test('R8: voiding the card re-runs the later cash leg\'s rounding; that cash leg then voids through removeLeg (ADR-094 item 8)', async () => {
  await start({ priceMinor: 1003, voiding: () => true });
  await takeLeg(501, 'pos_card');
  await pick('pos_cash');
  await take();
  const [card, rounded] = legs();
  expect(entries()).toEqual([{ paymentId: rounded.id, minor: -2 }]);
  await act(async () => { await run.cancel.removeLeg(card.id); });
  // Voiding the card re-runs the cash leg's rounding, whose -2 write-off depended on it (pos 0ec7a55, ADR-094 item 8).
  expect(run.sale.order.balanceDueMinor).toBe(503);
  expect(entries()).toEqual([]);
  await pick('pos_cash');
  await take();
  expect(run.sale.order.balanceDueMinor).toBe(0);
  const [, last] = legs();
  expect(entries()).toEqual([{ paymentId: last.id, minor: 2 }]);
  expect(cashVoidRefusal(run.sale.order, rounded.id, run.sale.cashRoundingParts())).toBeUndefined();
  await act(async () => { await run.cancel.removeLeg(rounded.id); });
  expect(legs().map(leg => leg.id)).not.toContain(rounded.id);
  expect(run.sale.error).toBeNull();
});

test('R9: a retried save sends one order with one Rounding fee, and a replayed order.create carries the same single fee', async () => {
  await start({ priceMinor: 1003, failSaves: 1 });
  await take();
  await waitFor(() => expect(run.completed).toHaveLength(1));
  await waitFor(() => expect(screen.getByTestId('tender-complete').getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(screen.getByTestId('tender-complete'));
  await waitFor(() => expect(run.completed).toHaveLength(2));
  const [first, retry] = run.completed;
  expect(retry.id).toBe(first.id);
  const fees = [payloadOf(first), payloadOf(retry), payloadOf(retry, 2)].map(roundingFees);
  for (const fee of fees) expect(fee).toEqual([expect.objectContaining({ total: '0.02' })]);
  expect(Math.abs(retry.cashRoundings![0].minor)).toBeLessThanOrEqual(5 / 2);
});

test('R11: each leg keeps its pos_cash / pos_card payment_method, with methodId present', async () => {
  await start({ priceMinor: 1003 });
  await takeLeg(500, 'pos_card');
  await pick('pos_cash');
  await take();
  await waitFor(() => expect(run.completed).toHaveLength(1));
  const [order] = run.completed;
  expect(order.payments.map(leg => leg.methodId)).toEqual(['pos_card', 'pos_cash']);
  const meta = (payloadOf(order).meta_data as { key: string; value: string }[]).find(entry => entry.key === '_woocommerce_pos_payments')!;
  expect((JSON.parse(meta.value) as { method: string }[]).map(leg => leg.method)).toEqual(['pos_card', 'pos_cash']);
});

test('R12: an offline take that times out resolves false, closes the dialog, takes nothing and frees the tiles', async () => {
  await start({ priceMinor: 300, status: 'offline' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await take();
  expect(screen.getByTestId('checkout-offline-dialog')).not.toBeNull();
  expect(screen.getByTestId('tender-method-pos_card').getAttribute('aria-disabled')).toBe('true');
  await act(async () => { vi.advanceTimersByTime(TAKE_CONFIRM_TIMEOUT_MS); });
  expect(screen.queryByTestId('checkout-offline-dialog')).toBeNull();
  expect(legs()).toHaveLength(0);
  expect(screen.getByTestId('tender-method-pos_card').getAttribute('aria-disabled')).not.toBe('true');
  await take();
  expect(legs()).toHaveLength(0);
  expect(screen.getByTestId('checkout-offline-dialog')).not.toBeNull();
});

// The spec's Escape is the column's Back (sale-screen); here the sale changes under a pending beforeTake directly.
test('R13: a take approved after the sale changed under a pending beforeTake shows tender-sale-changed and takes nothing', async () => {
  await start({ priceMinor: 300, status: 'offline', voiding: () => true });
  await take();
  act(() => { run.sale.addTender({ method: 'external', methodId: 'pos_card', amountMinor: 100 }); });
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  await act(async () => {});
  expect(screen.getByTestId('tender-sale-changed')).not.toBeNull();
  expect(legs().map(leg => leg.method)).toEqual(['external']);
});

test('R14: offline, Cancel takes nothing; Take records the leg and marks it offline', async () => {
  await start({ priceMinor: 300, status: 'offline', voiding: () => true });
  await take();
  expect(within(screen.getByTestId('checkout-offline-dialog')).getByRole('heading').textContent).toBe('Take $3.00 in Cash while offline?');
  fireEvent.click(screen.getByTestId('checkout-offline-cancel'));
  await act(async () => {});
  expect(legs()).toHaveLength(0);
  await take();
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  await act(async () => {});
  expect(legs()).toHaveLength(1);
  expect(run.offline).toEqual([legs()[0].id]);
});

const paidSale = (saving = false) => {
  const complete = vi.fn(async () => {});
  const sale = { saving, complete, order: { id: 'o-1', balanceDueMinor: 0, payments: [{ id: 'p-1' }] } } as unknown as ReturnType<typeof useSale>;
  return { sale, complete };
};

test('R15: two onTaken calls in one tick at balance 0 complete the sale once', () => {
  const { sale, complete } = paidSale();
  const { result } = renderHook(() => useAutoComplete(sale, () => false));
  act(() => { result.current('p-1'); result.current('p-1'); });
  expect(complete).toHaveBeenCalledTimes(1);
});

test('R16: onTaken while saving, or while a void is in motion, never completes; tender-complete stays the way to finish', async () => {
  const saving = paidSale(true);
  renderHook(() => useAutoComplete(saving.sale, () => false)).result.current('p-1');
  const voiding = paidSale();
  renderHook(() => useAutoComplete(voiding.sale, () => true)).result.current('p-1');
  expect([saving.complete, voiding.complete].map(spy => spy.mock.calls.length)).toEqual([0, 0]);
  await start({ priceMinor: 300, voiding: () => true });
  await take();
  expect(run.completes).toBe(0);
  expect(screen.getByTestId('tender-complete')).not.toBeNull();
});

test.each([
  { method: down, balance: 4, rounds: false, why: 'down above half the increment stays plain cash' },
  { method: down, balance: 2, rounds: true, why: 'down at half the increment may write off' },
  { method: nearest, balance: 2, rounds: true, why: 'nearest to zero may write off' },
  { method: nearest, balance: 3, rounds: true, why: 'nearest up to the increment is no write-off' },
  { method: down, balance: 7, rounds: true, why: 'a balance at or above the increment is untouched' },
  { method: down, balance: 0, rounds: true, why: 'a paid sale is untouched' },
  { method: appCard, balance: 4, rounds: false, why: 'a method without rounding is untouched' },
])('D8: boundWriteOff, $why', ({ method, balance, rounds }) => {
  const [bounded] = boundWriteOff([method], balance);
  expect(bounded.defaults.rounding !== null && bounded.defaults.rounding !== undefined).toBe(rounds);
  if (rounds) expect(bounded).toBe(method);
});

test('R15/R16: onTaken before its leg renders completes once on that render, and not when a void started in between', () => {
  const before = (complete: () => Promise<void>) => ({ saving: false, complete, order: { id: 'o-1', balanceDueMinor: 0, payments: [] } }) as unknown as ReturnType<typeof useSale>;
  const after = (sale: ReturnType<typeof useSale>) => ({ ...sale, order: { ...sale.order, payments: [{ id: 'p-1' }] } }) as ReturnType<typeof useSale>;
  for (const voidStarts of [false, true]) {
    let voiding = false;
    const complete = vi.fn(async () => {});
    const { result, rerender } = renderHook(({ sale }) => useAutoComplete(sale, () => voiding), { initialProps: { sale: before(complete) } });
    act(() => { result.current('p-1'); result.current('p-1'); });
    expect(complete).not.toHaveBeenCalled();
    voiding = voidStarts;
    const paid = after(before(complete));
    rerender({ sale: paid });
    rerender({ sale: { ...paid } });
    expect(complete).toHaveBeenCalledTimes(voidStarts ? 0 : 1);
  }
});

test('P11: Change split clears the plan and reopens the ways in one press', async () => {
  await start({ priceMinor: 600, voiding: () => true });
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-split-even-2'));
  expect(screen.getByTestId('tender-plan').textContent).toBe('1 of 2');
  fireEvent.click(screen.getByTestId('tender-plan-change'));
  expect(screen.queryByTestId('tender-plan')).toBeNull();
  expect(screen.getByTestId('tender-split-even-3')).not.toBeNull();
  expect(screen.queryByTestId('tender-plan-strip')).toBeNull();
  fireEvent.click(screen.getByTestId('tender-split-even-3'));
  expect(screen.getByTestId('tender-plan').textContent).toBe('1 of 3');
});

test('P12: nothing in the kept split pieces is pressable while the offline question is open', async () => {
  await start({ priceMinor: 600, status: 'offline' });
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-percent'));
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  await take();
  expect(screen.getByTestId('checkout-offline-dialog')).not.toBeNull();
  for (const id of ['tender-percent-10', 'tender-percent-50', 'tender-percent-type']) expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
});

test('P13: a voided leg leaves the plan strip and the untouched entry follows the balance', async () => {
  await start({ priceMinor: 600, voiding: () => true });
  await takeLeg(100);
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-split-even-2'));
  expect(screen.getByTestId('tender-plan-done').textContent).toBe('Cash $1.00');
  await act(async () => { await run.cancel.removeLeg(legs()[0].id); });
  expect(screen.queryByTestId('tender-plan-done')).toBeNull();
  expect(screen.getByTestId('tender-entry-amount').textContent).toBe('$3.00');
});

const plain = { methods: [cash(null), appCard], rounds: false };
const hint = () => screen.getByTestId('tender-entry-hint').textContent;
function openPercent() {
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  fireEvent.click(screen.getByTestId('tender-percent'));
}

test('X1: after 25 % in cash, 50 % of the rest on card rounds half-up to the cent', async () => {
  await start({ ...plain, priceMinor: 1001, voiding: () => true });
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-25'));
  expect(hint()).toBe('25 % of $10.01 · type another share');
  expect(takeText()).toBe('Take $2.50 in Cash');
  await take();
  expect(legs().map(leg => leg.amountMinor)).toEqual([250]);
  expect(screen.queryByTestId('tender-percent-type')).toBeNull();
  expect(screen.getByTestId('tender-entry-amount').textContent).toBe('$7.51');
  await pick('pos_card');
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  expect(hint()).toBe('50 % of $7.51 · type another share');
  await take();
  expect(legs().map(leg => leg.amountMinor)).toEqual([250, 376]);
  expect(legs().map(leg => leg.method)).toEqual(['cash', 'external']);
  expect(run.sale.order.balanceDueMinor).toBe(375);
});

test('X2: typing 100 % settles the sale and completes it once', async () => {
  await start({ ...plain, priceMinor: 600 });
  openPercent();
  for (const digit of [1, 0, 0]) fireEvent.click(screen.getByTestId(`tender-keypad-key-${digit}`));
  expect(hint()).toBe('100 % of $6.00');
  await take();
  expect(legs().map(leg => leg.amountMinor)).toEqual([600]);
  expect(run.completes).toBe(1);
});

test('X3: Type clears the share to 0 % and takes nothing', async () => {
  await start({ ...plain, priceMinor: 600 });
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  fireEvent.click(screen.getByTestId('tender-percent-type'));
  expect(hint()).toBe('0 % of $6.00 takes nothing · type a larger share');
  expect(screen.getByTestId('tender-take').getAttribute('aria-disabled')).toBe('true');
  await take();
  expect(legs()).toHaveLength(0);
});

test('X4: offline, cancelling keeps the share selected and confirming records it offline', async () => {
  await start({ ...plain, priceMinor: 600, status: 'offline', voiding: () => true });
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  await take();
  expect(within(screen.getByTestId('checkout-offline-dialog')).getByRole('heading').textContent).toBe('Take $3.00 in Cash while offline?');
  fireEvent.click(screen.getByTestId('checkout-offline-cancel'));
  await act(async () => {});
  expect(legs()).toHaveLength(0);
  expect(screen.getByTestId('tender-percent-50').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('tender-percent-50').getAttribute('aria-disabled')).not.toBe('true');
  await take();
  fireEvent.click(screen.getByTestId('checkout-offline-confirm'));
  await act(async () => {});
  expect(legs().map(leg => leg.amountMinor)).toEqual([300]);
  expect(run.offline).toEqual([legs()[0].id]);
});

test('X5: voiding a percent leg restores the balance for the next share', async () => {
  await start({ ...plain, priceMinor: 600, voiding: () => true });
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  await take();
  expect(legs().map(leg => leg.amountMinor)).toEqual([300]);
  await act(async () => { await run.cancel.removeLeg(legs()[0].id); });
  expect(screen.getByTestId('tender-entry-amount').textContent).toBe('$6.00');
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  expect(hint()).toBe('50 % of $6.00 · type another share');
  await take();
  expect(legs().map(leg => leg.amountMinor)).toEqual([300]);
});

test('X6: a share unpayable in cash offers payable amounts and picking the lower one leaves percent entry', async () => {
  await start({ priceMinor: 1001, voiding: () => true });
  openPercent();
  fireEvent.click(screen.getByTestId('tender-percent-50'));
  expect(screen.getByTestId('tender-take').getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByTestId('tender-payable-below')).not.toBeNull();
  expect(screen.getByTestId('tender-payable-above')).not.toBeNull();
  fireEvent.click(screen.getByTestId('tender-payable-below'));
  expect(screen.queryByTestId('tender-percent-50')).toBeNull();
  expect(takeText()).toBe('Take $5.00 in Cash');
  await take();
  expect(legs().map(leg => leg.amountMinor)).toEqual([500]);
  expect(entries()).toEqual([]);
});

test('X7: physical digits and Backspace edit the whole percent', async () => {
  await start({ ...plain, priceMinor: 600 });
  openPercent();
  const pane = screen.getByTestId('split-tender');
  fireEvent.keyDown(pane, { key: '2' });
  fireEvent.keyDown(pane, { key: '5' });
  expect(hint()).toBe('25 % of $6.00 · type another share');
  expect(screen.getByTestId('tender-entry-amount').textContent).toBe('$1.50');
  fireEvent.keyDown(pane, { key: 'Backspace' });
  expect(hint()).toBe('2 % of $6.00 · type another share');
  expect(screen.getByTestId('tender-entry-amount').textContent).toBe('$0.12');
});

test('K1-K3: physical digits, Backspace and Clear drive the entry; a modifier key is ignored', async () => {
  await start({ priceMinor: 600 });
  const pane = screen.getByTestId('split-tender');
  const key = (k: string, extra = {}) => fireEvent.keyDown(pane, { key: k, ...extra });
  const amount = () => screen.getByTestId('tender-entry-amount').textContent;
  key('Escape');
  for (const k of ['c', '1', '2', '5']) key(k);
  expect(amount()).toBe('$1.25');
  key('Backspace');
  expect(amount()).toBe('$0.12');
  key('3', { metaKey: true });
  expect(amount()).toBe('$0.12');
  key('Clear');
  expect(amount()).toBe('$0.00');
});

function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

test('R18: the shipped column (TILL_CASH_ROUNDING false) takes cash on 10.03 unrounded, with no entry and no fee', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } });
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({ site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 't', refreshToken: 't', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } } });
  const priced = [{ ...products[0], price: '10.03', regular_price: '10.03' }];
  const connector = { ...createWooCommerceConnector(), paymentMethods: async () => [nearest, appCard] };
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '1', totalMinor: 1003 } })) }));
  render(<SessionProvider><OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
    <OrderStoreReady />
    <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={priced} storeName={stores[0].name}
      cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} multiplePayments capabilities={{ orderCreate: 5, cashRounding: true }} />
    <PortalHost />
  </OutboxProvider></SessionProvider>);
  await screen.findByText('Order store ready');
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await screen.findByTestId('tender-keypad');
  expect(takeText()).toBe('Take $10.03 in Cash');
  await take();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const [envelope] = send.mock.calls[0][0];
  expect(envelope.payload.cashRoundings).toBeUndefined();
  expect(roundingFees(wooPayload(envelope))).toEqual([]);
}, 20_000);

test('R16: the real void counter is true while removeLeg or confirmCancel runs, and false once it settles or throws', async () => {
  let resolveRemove!: () => void;
  let rejectCancel!: (error: Error) => void;
  const fake = {
    cancelling: false, voidError: undefined, requestCancel: vi.fn(), keepPayments: vi.fn(),
    removeLeg: vi.fn(() => new Promise<void>(resolve => { resolveRemove = resolve; })),
    confirmCancel: vi.fn(() => new Promise<void>((_, reject) => { rejectCancel = reject; })),
  } as ReturnType<typeof useTenderCancel>;
  const { result } = renderHook(() => useVoidsInMotion(fake));
  expect(result.current.voiding()).toBe(false);
  void result.current.removeLeg('p-1');
  expect(result.current.voiding()).toBe(true);
  resolveRemove();
  await act(async () => {});
  expect(result.current.voiding()).toBe(false);
  const cancelling = result.current.confirmCancel();
  expect(result.current.voiding()).toBe(true);
  rejectCancel(new Error('cancel failed'));
  await cancelling.catch(() => {});
  expect(result.current.voiding()).toBe(false);
  expect(fake.removeLeg).toHaveBeenCalledWith('p-1');
});

test("R16: a save that starts between onTaken and the leg's render does not complete the sale", () => {
  const before = (complete: () => Promise<void>) => ({ saving: false, complete, order: { id: 'o-1', balanceDueMinor: 0, payments: [] } }) as unknown as ReturnType<typeof useSale>;
  const after = (sale: ReturnType<typeof useSale>) => ({ ...sale, order: { ...sale.order, payments: [{ id: 'p-1' }] } }) as ReturnType<typeof useSale>;
  const complete = vi.fn(async () => {});
  const initial = before(complete);
  const { result, rerender } = renderHook(({ sale }) => useAutoComplete(sale, () => false), { initialProps: { sale: initial } });
  act(() => { result.current('p-1'); });
  expect(complete).not.toHaveBeenCalled();
  const paid = { ...after(initial), saving: true };
  rerender({ sale: paid });
  rerender({ sale: { ...paid } });
  expect(complete).not.toHaveBeenCalled();
});

test.each(['keyboard', 'keypad'])('by %s: Backspace edits the whole amount held when the opening cash method is not one the pane offers', async way => {
  const byDevice: PaymentMethodDescriptor = { ...appCash, id: 'cash', capture: { mode: 'device', provider: null, hardware: null } };
  await start({ priceMinor: 500, units: 2, rounds: false, methods: [byDevice, appCard] });
  const amount = () => screen.getByTestId('tender-entry-amount').textContent;
  expect(run.sale.order.lineItems.map(line => line.quantity)).toEqual([2]);
  expect(run.sale.order.balanceDueMinor).toBe(1000);
  expect(run.tender.state.methodId).toBe('cash');
  expect(amount()).toBe('$10.00');
  fireEvent.click(screen.getByTestId('tender-split-chip'));
  const [{ id }] = run.sale.order.lineItems;
  act(() => run.tender.picker!.onPick(id, 1));
  expect(run.tender.state.pickedUnits).toEqual({ [id]: 1 });
  expect(amount()).toBe('$5.00');
  if (way === 'keyboard') fireEvent.keyDown(screen.getByTestId('split-tender'), { key: 'Backspace' });
  else fireEvent.click(screen.getByTestId('tender-keypad-key-backspace'));
  expect(amount()).toBe('$1.00');
  expect(screen.queryByTestId('tender-take')).toBeNull();
  expect(run.sale.order.payments).toEqual([]);
});
