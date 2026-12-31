import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useVoidSale } from '../lib/sale/use-void-sale';
import { sayAtTill } from '../lib/toast/till-message';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { createOrderBuilder } from '@tallyui/pos';

afterEach(cleanup);
afterEach(() => dismissToast());

/** As the real sale: registerView() answers the open sale's id until newSale() opens the next one. */
function openSale(id: string, finishedElsewhere: string | null = null) {
  let saleId = id;
  return {
    stage: { kind: 'cart' }, newSale: vi.fn(() => { saleId = 'next'; }), registerView: () => ({ saleId }), finishedElsewhere,
    order: { id, lineItems: [{ quantity: 1, discounts: [] }], payments: [], discounts: [] },
  };
}

test('Void closes the till message and offers Undo', () => {
  const say = vi.fn();
  const sale = openSale('open');
  const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say }));
  act(() => result.current.voidSale());
  expect(say).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(getToasts()).toMatchObject([{ title: 'Order removed', action: { label: 'Undo' } }]);
});

test('#817b row 7: Void of a sale finished as another order says it was cleared and offers no Undo', () => {
  const sale = openSale('finished', 'Order 115 finished this sale.');
  const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say: sayAtTill }));
  act(() => result.current.voidSale());
  expect(sale.newSale).toHaveBeenCalledOnce();
  expect(getToasts().map(({ title, action }) => [title, action])).toEqual([['This sale was already finished as another order, so it was cleared.', undefined]]);
});

test('#817d row 1: a Void handler kept from before the sale was finished as another order clears it and offers no Undo', () => {
  const sale = openSale('finished');
  const { result, rerender } = renderHook(drawn => useVoidSale(drawn as never, { resumeCart: vi.fn(), say: sayAtTill }), { initialProps: sale });
  const { voidSale } = result.current;
  rerender({ ...sale, finishedElsewhere: 'Order 115 finished this sale.' });
  act(() => voidSale());
  expect(sale.newSale).toHaveBeenCalledOnce();
  expect(getToasts().map(({ title, action }) => [title, action])).toEqual([['This sale was already finished as another order, so it was cleared.', undefined]]);
});

test('#817e row 1: a Void handler kept from a sale finished as another order does nothing once another sale is open', () => {
  const b = openSale('b');
  // Every render's sale reads the one live register, so A's old handler sees B's id and would clear B.
  const a = { ...b, finishedElsewhere: 'Order 115 finished this sale.', order: { ...b.order, id: 'a' } };
  const say = vi.fn();
  const { result, rerender } = renderHook(drawn => useVoidSale(drawn as never, { resumeCart: vi.fn(), say }), { initialProps: a as typeof b });
  const { voidSale } = result.current;
  rerender(b);
  act(() => voidSale());
  expect(b.newSale).not.toHaveBeenCalled();
  expect(say).not.toHaveBeenCalled();
  expect(getToasts()).toEqual([]);
  expect(b.registerView().saleId).toBe('b');
});

test('row 30: refused Void offers no Undo', () => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  builder.addLine({ productId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' } });
  builder.addLine({ productId: '84', name: 'Cold Brew', quantity: 1, unitPrice: { amount: 400, currency: 'USD' } });
  const order = builder.getSnapshot();
  const sale = { stage: { kind: 'cart' }, order, newSale: vi.fn(), registerView: () => ({ saleId: builder.getSnapshot().id }) };
  const say = vi.fn();
  const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say }));
  result.current.voidSale();
  expect(sale.newSale).toHaveBeenCalledOnce();
  expect(say).not.toHaveBeenCalled();
  expect(getToasts()).toEqual([]);
  expect(builder.getSnapshot()).toEqual(order);
});

test('Void is offered only for a cart with lines and no live payment', () => {
  for (const { lineItems, payments, enteredPayment, offered } of [
    { lineItems: [{} as never], payments: [], offered: true },
    { lineItems: [{} as never], payments: [{} as never], offered: false },
    { lineItems: [{} as never], payments: [{ status: 'voided' } as never], offered: true },
    { lineItems: [{} as never], payments: [{ status: 'voided' } as never, {} as never], offered: false },
    { lineItems: [], payments: [], offered: false },
    { lineItems: [{} as never], payments: [], enteredPayment: { amountMinor: 400 }, offered: false },
  ]) {
    const sale = {
      stage: { kind: 'cart' }, order: { lineItems, payments }, enteredPayment, newSale: vi.fn(),
    };
    const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say: vi.fn() }));
    expect(result.current.offered).toBe(offered);
  }
});

test.each([true, false])('G-12: Void with the local database stopped (%s) voids nothing; otherwise it voids as before', stopped => {
  const sale = openSale('open');
  const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say: vi.fn(), storageRefuses: () => stopped }));
  act(() => result.current.voidSale());
  expect(sale.newSale).toHaveBeenCalledTimes(stopped ? 0 : 1);
  expect(getToasts().map(item => item.title)).toEqual(stopped ? [] : ['Order removed']);
});
