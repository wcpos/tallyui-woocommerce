import { createElement, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RegisterSessionRequiredError, TAX_IDS_INVALID, TaxProvider, useSale, type CustomerSummary, type PosOrder } from '@tallyui/pos';
import { TenderPane } from '../components/tender-pane';
import { cartLogger } from '../lib/sale/cart-log';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import { useTenderStart } from '../lib/sale/use-tender-start';

afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());

test('the register hears whether the sale is at tender', () => {
  const register = { enabled: false, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn() };
  const sale = { stage: { kind: 'tender' }, order: { payments: [] }, startTender: vi.fn(), setTender: vi.fn() };
  const say = vi.fn();
  const { rerender } = renderHook(({ kind }) => useTenderStart(
    { ...sale, stage: { kind } } as never, { register: register as never, say },
  ), { initialProps: { kind: 'tender' } });

  expect(register.setTenderInProgress).toHaveBeenLastCalledWith(true);
  rerender({ kind: 'cart' });
  expect(register.setTenderInProgress).toHaveBeenLastCalledWith(false);
});

const taxed = ({ children }: { children?: ReactNode }) => createElement(TaxProvider, { ratesPpm: {}, pricesIncludeTax: false, children });

const opening = 'The till is still starting. Try again in a moment.';
const failed = "This till can't save sales right now. Reload the page before you take payment. The items in this cart will have to be added again.";
test.each([
  { row: 1, orderStore: 'opening', sessions: 'on', message: opening },
  { row: 2, orderStore: 'opening', sessions: 'off', message: opening },
  { row: 3, orderStore: 'failed', sessions: 'on', message: failed },
  { row: 4, orderStore: 'failed', sessions: 'off', message: failed },
  { row: 6, orderStore: 'ready', sessions: 'open', message: undefined },
  { row: 7, orderStore: 'ready', sessions: 'closed', message: 'Open the register to take payment.' },
  { row: 8, orderStore: 'ready', sessions: 'unbound', message: 'This device has no register yet. Choose a register to sell.' },
  { row: 9, orderStore: 'ready', sessions: 'off', message: undefined },
] as const)('Checkout row $row: store $orderStore, sessions $sessions', async ({ orderStore, sessions, message }) => {
  const info = vi.spyOn(cartLogger, 'info');
  const say = vi.fn();
  const unsay = vi.fn();
  const session = { id: 'at-checkout', sessions: {} };
  const register = {
    setting: sessions !== 'off', enabled: sessions === 'open' || sessions === 'closed', unbound: sessions === 'unbound',
    setTenderInProgress: vi.fn(), requireSaleSession: vi.fn(async () => {
      if (sessions === 'closed') throw new RegisterSessionRequiredError();
      return session;
    }),
  };
  const startTender = vi.fn();
  const { result, rerender } = renderHook(({ store }: { store: typeof orderStore }) => {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2' });
    startTender.mockImplementation(sale.startTender);
    return { sale, start: useTenderStart({ ...sale, startTender }, { register: register as never, orderStore: store, say, unsay }) };
  }, { wrapper: taxed, initialProps: { store: orderStore } });
  act(() => { result.current.sale.addCustomLine({ name: 'Bag', priceMinor: 300 }); });
  const cart = structuredClone(result.current.sale.order);
  await act(async () => { await result.current.start('cash'); });
  if (message) {
    expect(say.mock.calls).toEqual([[message]]);
    expect(startTender).not.toHaveBeenCalled();
    expect(register.setTenderInProgress).not.toHaveBeenCalledWith(true);
    expect(info).not.toHaveBeenCalled();
    expect(result.current.sale.order).toEqual(cart);
    expect(result.current.sale.stage).toEqual({ kind: 'cart' });
    expect(unsay).not.toHaveBeenCalled();
    rerender({ store: 'ready' });
    const dismissed = orderStore === 'ready' ? [] : [[message]];
    expect(unsay.mock.calls).toEqual(dismissed);
    rerender({ store: 'ready' });
    expect(unsay.mock.calls).toEqual(dismissed);
  } else {
    expect(startTender.mock.calls).toEqual([['cash', sessions === 'open' ? { session } : undefined]]);
    expect(result.current.sale.stage).toEqual({ kind: 'tender', method: 'cash' });
  }
});

test.each([
  { store: 'failed', message: failed },
  { store: 'opening', message: opening },
  { store: 'ready', message: undefined },
] as const)('Checkout finds the store $store after waiting for the register session', async ({ store, message }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const session = { id: 'at-checkout', sessions: {} };
  const register = {
    enabled: true, setTenderInProgress: vi.fn(),
    requireSaleSession: vi.fn(async () => { await held; return session; }),
  };
  const say = vi.fn();
  const startTender = vi.fn();
  const { result, rerender } = renderHook(({ orderStore }: { orderStore: typeof store }) => {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2' });
    startTender.mockImplementation(sale.startTender);
    return { sale, start: useTenderStart({ ...sale, startTender }, { register: register as never, orderStore, say }) };
  }, { wrapper: taxed, initialProps: { orderStore: 'ready' } });
  act(() => { result.current.sale.addCustomLine({ name: 'Bag', priceMinor: 300 }); });
  const cart = structuredClone(result.current.sale.order);
  const pending = result.current.start('cash');
  expect(register.requireSaleSession).toHaveBeenCalledTimes(1);
  rerender({ orderStore: store });
  await act(async () => { release(); await pending; });
  if (message) {
    expect(say.mock.calls).toEqual([[message]]);
    expect(startTender).not.toHaveBeenCalled();
    expect(register.setTenderInProgress).not.toHaveBeenCalledWith(true);
    expect(result.current.sale.order).toEqual(cart);
    expect(result.current.sale.stage).toEqual({ kind: 'cart' });
  } else {
    expect(say).not.toHaveBeenCalled();
    expect(startTender.mock.calls).toEqual([['cash', { session }]]);
    expect(result.current.sale.stage).toEqual({ kind: 'tender', method: 'cash' });
  }
});

test('a failed store with an empty cart says to reload without warning about items', async () => {
  const say = vi.fn();
  const startTender = vi.fn();
  const { result } = renderHook(() => {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2' });
    return useTenderStart({ ...sale, startTender }, { register: undefined, orderStore: 'failed', say });
  }, { wrapper: taxed });
  await act(async () => { await result.current('cash'); });
  expect(say.mock.calls).toEqual([["This till can't save sales right now. Reload the page before you take payment."]]);
  expect(startTender).not.toHaveBeenCalled();
});

/** The real sale with a $3.00 bag on it, and the app's Checkout. */
function realSale(defaultCustomer?: CustomerSummary) {
  const { result } = renderHook(() => {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', defaultCustomer });
    return { sale, start: useTenderStart(sale, { register: undefined, say: vi.fn() }) };
  }, { wrapper: taxed });
  act(() => { result.current.sale.addCustomLine({ name: 'Bag', priceMinor: 300 }); });
  return result;
}

test.each(['cash', 'external'] as const)('a %s tender opens with no payment on the real sale', async method => {
  const till = realSale();
  await act(async () => { await till.current.start(method); });
  expect(till.current.sale.stage).toEqual({ kind: 'tender', method });
  expect(till.current.sale.order.payments).toEqual([]);
  expect(till.current.sale.error).toBeNull();
});

test.each(['cash', 'external'] as const)('a refused %s start stays on the cart and keeps its reason', async method => {
  const taxId = { type: 'eu_vat', value: 'DE123' };
  const till = realSale({ id: '7', name: 'Ann Lee', taxIds: [taxId, taxId] });
  await act(async () => { await till.current.start(method); });
  expect(till.current.sale.stage).toEqual({ kind: 'cart' });
  expect(till.current.sale.error).toBe(TAX_IDS_INVALID);
});

test.each([
  { row: 'a press on the Card tile', methods: APP_PAYMENT_METHODS },
  { row: 'the restart on a pane with only Card', methods: [APP_PAYMENT_METHODS[1]] },
])('$row keeps the register session of Checkout on the payment', async ({ methods }) => {
  // A register whose session changes between Checkout and Take.
  const sessions = { storageInstance: { findDocumentsById: async ([id]: string[]) => [{ id, status: 'open' }] } } as never;
  const register = { enabled: true, setTenderInProgress: vi.fn(), requireSaleSession: async () => ({ id: 'at-checkout', sessions }) };
  const onSaleCompleted = vi.fn<(order: PosOrder) => void>();
  let sale!: ReturnType<typeof useSale>;
  let start!: ReturnType<typeof useTenderStart>;
  function Till() {
    sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', session: { id: 'later', sessions }, capabilities: { orderCreate: 5 }, onSaleCompleted });
    start = useTenderStart(sale, { register: register as never, say: vi.fn() });
    return sale.stage.kind === 'tender' ? createElement(TenderPane, { sale, methods }) : null;
  }
  render(createElement(Till), { wrapper: taxed });
  act(() => { sale.addCustomLine({ name: 'Bag', priceMinor: 300 }); });
  await act(async () => { await start('cash'); });
  fireEvent.click(screen.getByTestId('checkout-method-pos_card'));
  expect(sale.stage).toEqual({ kind: 'tender', method: 'external' });
  expect(sale.order.payments).toEqual([]);
  fireEvent.click(screen.getByTestId('checkout-commit'));
  await waitFor(() => expect(onSaleCompleted).toHaveBeenCalledTimes(1));
  expect(onSaleCompleted.mock.calls[0][0]).toMatchObject({ sessionId: 'at-checkout',
    payments: [{ method: 'external', amountMinor: 300, sessionId: 'at-checkout' }] });
});

test('starting a tender logs the checkout with the total and line count', async () => {
  const info = vi.spyOn(cartLogger, 'info');
  const register = { enabled: false, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn() };
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { payments: [], totalMinor: 1234, lineItems: [{}, {}] } };
  const { result } = renderHook(() => useTenderStart(
    sale as never, { register: register as never, say: vi.fn() },
  ));

  await act(async () => { await result.current('cash'); });

  expect(info.mock.calls).toEqual([['Checkout started', { total: 1234, lineItemCount: 2 }]]);
});

test('a tender refused for want of an open register logs nothing', async () => {
  const info = vi.spyOn(cartLogger, 'info');
  const register = { enabled: true, setTenderInProgress: vi.fn(),
    requireSaleSession: vi.fn().mockRejectedValue(new RegisterSessionRequiredError()) };
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { payments: [], totalMinor: 1234, lineItems: [{}, {}] } };
  const say = vi.fn();
  const { result } = renderHook(() => useTenderStart(
    sale as never, { register: register as never, say },
  ));

  await act(async () => { await result.current('cash'); });

  expect(say).toHaveBeenCalledWith('Open the register to take payment.');
  expect(info).not.toHaveBeenCalled();
});

test('N4: a till with no register starts no tender, says to choose one and logs nothing', async () => {
  const info = vi.spyOn(cartLogger, 'info');
  const register = { enabled: false, unbound: true, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn() };
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { payments: [], totalMinor: 1234, lineItems: [{}, {}] } };
  const say = vi.fn();
  const { result } = renderHook(() => useTenderStart(
    sale as never, { register: register as never, say },
  ));

  await act(async () => { await result.current('cash'); });

  expect(say.mock.calls).toEqual([['This device has no register yet. Choose a register to sell.']]);
  expect(sale.startTender).not.toHaveBeenCalled();
  expect(register.setTenderInProgress).not.toHaveBeenCalledWith(true);
  expect(info).not.toHaveBeenCalled();
});

test.each([
  { row: 'G-4: a database stopped at the press', method: 'cash', stopsUnderWait: false },
  { row: 'G-4: a database stopped at the press', method: 'external', stopsUnderWait: false },
  { row: 'G-5: a database that stops during the wait for the register session', method: 'cash', stopsUnderWait: true },
] as const)('$row starts no $method tender', async ({ method, stopsUnderWait }) => {
  let stopped = !stopsUnderWait;
  const register = { enabled: true, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn(async () => { stopped = true; return { id: 'at-checkout' }; }) };
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { payments: [], totalMinor: 1234, lineItems: [{}, {}] } };
  const say = vi.fn();
  const { result } = renderHook(() => useTenderStart(sale as never, { register: register as never, say, storageRefuses: () => stopped }));
  await act(async () => { await result.current(method); });
  expect(register.requireSaleSession).toHaveBeenCalledTimes(stopsUnderWait ? 1 : 0);
  expect(sale.startTender).not.toHaveBeenCalled();
  expect(register.setTenderInProgress).not.toHaveBeenCalledWith(true);
  expect(say).not.toHaveBeenCalled();
});

test.each([
  { when: 'at the press', stopsUnderWait: false },
  { when: 'during the wait for the register session', stopsUnderWait: true },
])('N-4: a sale that already holds a payment starts no tender when the database stops $when', async ({ stopsUnderWait }) => {
  let stopped = !stopsUnderWait;
  const register = { enabled: true, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn(async () => { stopped = true; return { id: 'at-checkout' }; }) };
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(),
    order: { payments: [{ id: 'held', method: 'cash', amountMinor: 400 }], totalMinor: 1234, lineItems: [{}, {}] } };
  const say = vi.fn();
  const storageRefuses = vi.fn(() => stopped);
  const { result } = renderHook(() => useTenderStart(sale as never, { register: register as never, say, storageRefuses }));
  await act(async () => { await result.current('cash'); });
  expect(storageRefuses).toHaveBeenCalledTimes(stopsUnderWait ? 2 : 1);
  expect(register.requireSaleSession).toHaveBeenCalledTimes(stopsUnderWait ? 1 : 0);
  expect(sale.startTender).not.toHaveBeenCalled();
  expect(say).not.toHaveBeenCalled();
  // The payment it holds is still in progress for the register.
  expect(register.setTenderInProgress.mock.calls).toEqual([[true]]);
});
