import { createElement } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RegisterSessionRequiredError, useSale, type PosOrder } from '@tallyui/pos';
import { TenderPane } from '../components/tender-pane';
import { cartLogger } from '../lib/sale/cart-log';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import { useTenderStart } from '../lib/sale/use-tender-start';

afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());

test('the register hears whether the sale is at tender', () => {
  const register = { enabled: false, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn() };
  const sale = { stage: { kind: 'tender' }, startTender: vi.fn(), setTender: vi.fn() };
  const say = vi.fn();
  const { rerender } = renderHook(({ kind }) => useTenderStart(
    { ...sale, stage: { kind } } as never, { register: register as never, say },
  ), { initialProps: { kind: 'tender' } });

  expect(register.setTenderInProgress).toHaveBeenLastCalledWith(true);
  rerender({ kind: 'cart' });
  expect(register.setTenderInProgress).toHaveBeenLastCalledWith(false);
});

test.each(['cash', 'external'] as const)('a %s tender opens with no payment preset, on a single-payment till too', async method => {
  const register = { enabled: false, setTenderInProgress: vi.fn(), requireSaleSession: vi.fn() };
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { totalMinor: 0, lineItems: [] } };
  const { result } = renderHook(() => useTenderStart(sale as never, { register: register as never, say: vi.fn() }));

  await act(async () => { await result.current(method); });

  expect(sale.startTender.mock.calls[0][0]).toBe(method);
  expect(sale.setTender.mock.calls).toEqual([[null]]);
  expect(sale.setTender.mock.invocationCallOrder[0]).toBeGreaterThan(sale.startTender.mock.invocationCallOrder[0]);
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
    sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', session: { id: 'later', sessions }, onSaleCompleted });
    start = useTenderStart(sale, { register: register as never, say: vi.fn() });
    return sale.stage.kind === 'tender' ? createElement(TenderPane, { sale, methods }) : null;
  }
  render(createElement(Till));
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
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { totalMinor: 1234, lineItems: [{}, {}] } };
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
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { totalMinor: 1234, lineItems: [{}, {}] } };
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
  const sale = { stage: { kind: 'cart' }, startTender: vi.fn(), setTender: vi.fn(), order: { totalMinor: 1234, lineItems: [{}, {}] } };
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
