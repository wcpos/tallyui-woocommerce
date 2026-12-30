import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import type { CustomerSummary, Order } from '@tallyui/pos';
import { useLateDefault } from '../lib/sale/use-late-default';

afterEach(cleanup);

const gee: CustomerSummary = { id: '4', name: 'Gee Four' };
const DISCOUNT = { discounts: [{ id: 'd' }] };
const NOTE = { note: 'Leave at the door' };

/** An open sale for Guest without products, with only the fields the hook reads. */
const sale = (holds: object = {}, id = 'first') =>
  ({ id, customer: null, lineItems: [], fees: [], shipping: [], discounts: [], coupons: [], note: '', meta: [], ...holds }) as unknown as Order;

/** The till with that sale open and Guest as the default customer. `show` renders a sale once Gee Four is the default. */
function till(holds?: object) {
  const { result, rerender } = renderHook(({ incoming, order }: { incoming: CustomerSummary | null; order: Order }) => {
    const lateDefault = useLateDefault(incoming);
    lateDefault.follow({ stage: { kind: 'cart' }, order }, false);
    return lateDefault;
  }, { initialProps: { incoming: null, order: sale(holds) } as { incoming: CustomerSummary | null; order: Order } });
  expect(result.current.given).toBeNull();
  return { chose: () => result.current.chose(), show: (order: Order) => { rerender({ incoming: gee, order }); return result.current.given; } };
}

test.each<[string, object, CustomerSummary | null]>([
  ['1: nothing', {}, gee],
  ['2: a note', NOTE, null],
  ['3: a note of blanks only', { note: '  ' }, gee],
  ['4: one discount', DISCOUNT, null],
  ['5: one coupon', { coupons: [{ code: 'ten' }] }, null],
  ['6: one custom field', { meta: [{ key: 'a', value: 'b' }] }, null],
  ['7: the tax exempt mark', { taxExempt: true }, null],
  ['8: a typed address', { addressSource: 'entered', addresses: { billing: { country: 'DE' } } }, null],
  ['9: a note and a product', { ...NOTE, lineItems: [{ id: 'line' }] }, gee],
])('#913 row %s on the open sale when the default customer arrives', (_, holds, given) => {
  expect(till(holds).show(sale(holds))).toEqual(given);
});

test('#913 row 10: the waiting default is given once the note is gone', () => {
  const { show } = till(NOTE);
  expect(show(sale(NOTE))).toBeNull();
  expect(show(sale())).toEqual(gee);
});

test('#913 row 11: the waiting default is given to the sale + starts after it cleared a discount', () => {
  const { show } = till(DISCOUNT);
  expect(show(sale(DISCOUNT))).toBeNull();
  expect(show(sale({}, 'second'))).toEqual(gee);
});

test('#913 row 12: a picked Guest still stands when new tax rates restart the sale without its note', () => {
  const { chose, show } = till(NOTE);
  chose();
  expect(show(sale(NOTE))).toBeNull();
  expect(show(sale({}, 'second'))).toBeNull();
});
