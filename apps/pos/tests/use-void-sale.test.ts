import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useVoidSale } from '../lib/sale/use-void-sale';
import { dismissToast, getToasts } from '../lib/toast/toast';

afterEach(cleanup);
afterEach(() => dismissToast());

test('Void closes the till message and offers Undo', () => {
  const say = vi.fn();
  const sale = {
    stage: { kind: 'cart' }, newSale: vi.fn(),
    order: { lineItems: [{ quantity: 1, discounts: [] }], payments: [], discounts: [] },
  };
  const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say }));
  act(() => result.current.voidSale());
  expect(say).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(getToasts()).toMatchObject([{ title: 'Order removed', action: { label: 'Undo' } }]);
});

test('Void is offered only for a cart with lines and no live payment', () => {
  for (const { lineItems, payments, offered } of [
    { lineItems: [{} as never], payments: [], offered: true },
    { lineItems: [{} as never], payments: [{} as never], offered: false },
    { lineItems: [{} as never], payments: [{ status: 'voided' } as never], offered: true },
    { lineItems: [{} as never], payments: [{ status: 'voided' } as never, {} as never], offered: false },
    { lineItems: [], payments: [], offered: false },
  ]) {
    const sale = {
      stage: { kind: 'cart' }, order: { lineItems, payments }, newSale: vi.fn(),
    };
    const { result } = renderHook(() => useVoidSale(sale as never, { resumeCart: vi.fn(), say: vi.fn() }));
    expect(result.current.offered).toBe(offered);
  }
});
