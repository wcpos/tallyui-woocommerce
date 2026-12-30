// Issue #973: a stored WooCommerce line keeps its net without tax in both price modes. Every sale here is built and
// stored by the library itself, and each line's amount is held against the total the till charged for it.
import { expect, test } from 'vitest';
import { createOrderBuilder, finalizeOrder, type PosOrder, type TaxContext } from '@tallyui/pos';
import { categoryFigures } from '../lib/reports/category-figures';
import { lineGrossMinor, productFigures } from '../lib/reports/product-figures';

type Rate = ReturnType<NonNullable<TaxContext['getTaxRates']>>[number];
type Line = { amount: number; quantity?: number; percentOff?: number; taxInclusive?: boolean; taxClass?: string };
type Sale = { inclusive: boolean; rates: Rate[]; atSubtotal?: boolean; currency?: string; lines: Line[] };

const rate = (id: number, percent: string, compound = false): Rate =>
  ({ id, code: `TAX-${id}`, label: `Tax ${id}`, rate: percent, priority: id, compound, shipping: false });
const vat20 = [rate(1, '20')], vat10 = [rate(1, '10')];
const twoRates = [rate(1, '5'), rate(2, '9.975')];

function sell({ inclusive, rates, atSubtotal = false, currency = 'USD', lines }: Sale) {
  const builder = createOrderBuilder({ currency, taxContext: {
    getTaxRates: taxClass => taxClass === 'untaxed' ? [] : rates, getTaxRatePpm: () => 0, pricesIncludeTax: inclusive,
    rounding: { granularity: 'woocommerce', roundAtSubtotal: atSubtotal },
  } });
  lines.forEach(({ amount, quantity = 1, percentOff, taxInclusive, taxClass }, i) => {
    const id = builder.addLine({ productId: String(i + 1), name: `Product ${i + 1}`, quantity, taxClass,
      unitPrice: { amount, currency, ...(taxInclusive !== undefined ? { taxInclusive } : {}) } });
    if (percentOff) builder.applyLineDiscount(id, { type: 'percentage', value: percentOff });
  });
  builder.addPayment({ method: 'cash', amountMinor: builder.getSnapshot().totalMinor });
  const cart = builder.getSnapshot();
  return { cart, stored: finalizeOrder(cart, { capabilities: { orderCreate: 16 } }) };
}

const cases: [string, Sale, number[]][] = [
  ['1: inclusive 20%, $12.00', { inclusive: true, rates: vat20, lines: [{ amount: 1200 }] }, [1200]],
  ['2: inclusive 20%, $1.05', { inclusive: true, rates: vat20, lines: [{ amount: 105 }] }, [105]],
  ['3: inclusive 20%, $1.05, rounded at subtotal',
    { inclusive: true, rates: vat20, atSubtotal: true, lines: [{ amount: 105 }] }, [105]],
  ['4: exclusive 5% + 9.975%, $1.04', { inclusive: false, rates: twoRates, lines: [{ amount: 104 }] }, [119]],
  ['5: exclusive 5% + 9.975%, $1.04, rounded at subtotal',
    { inclusive: false, rates: twoRates, atSubtotal: true, lines: [{ amount: 104 }] }, [120]],
  ['6: exclusive 5% + 9.975%, $1.10', { inclusive: false, rates: twoRates, lines: [{ amount: 110 }] }, [127]],
  ['7: exclusive 5% + 9.975%, $1.10, rounded at subtotal',
    { inclusive: false, rates: twoRates, atSubtotal: true, lines: [{ amount: 110 }] }, [126]],
  ['8: exclusive 5% + 9.975% compound, $10.00',
    { inclusive: false, rates: [rate(1, '5'), rate(2, '9.975', true)], lines: [{ amount: 1000 }] }, [1155]],
  ['9: inclusive 20%, 3 x $1.05 less 10%',
    { inclusive: true, rates: vat20, lines: [{ amount: 105, quantity: 3, percentOff: 10 }] }, [283]],
  ['10: inclusive 10%, $1.05 typed without tax beside $12.00',
    { inclusive: true, rates: vat10, lines: [{ amount: 105, taxInclusive: false }, { amount: 1200 }] }, [115, 1200]],
  ['11: inclusive 10%, JPY 1100', { inclusive: true, rates: vat10, currency: 'JPY', lines: [{ amount: 1100 }] }, [1100]],
  ['12: inclusive, untaxed class, $5.00',
    { inclusive: true, rates: vat20, lines: [{ amount: 500, taxClass: 'untaxed' }] }, [500]],
];

test.each(cases)('row %s: the amount is what the till charged for the line', (_name, sale, expected) => {
  const { cart, stored } = sell(sale);
  const amounts = stored.lines.map(line => lineGrossMinor(stored, line));
  expect(amounts).toEqual(expected);
  expect(amounts).toEqual(cart.lineItems.map(line => line.totalMinor));
});

test('row 12: the untaxed line is stored with no tax lines', () => {
  expect(sell(cases[11]![1]).stored.lines[0]!.taxLines).toEqual([]);
});

test.each<[string, Line]>([
  ['16: inclusive 20%, $1.23', { amount: 123 }],
  ['17: inclusive 20%, 3 x $0.41', { amount: 41, quantity: 3 }],
])('row %s: the amount is the sale total, a cent more than the builder says for the line', (_name, line) => {
  const { cart, stored } = sell({ inclusive: true, rates: vat20, lines: [line] });
  expect(stored.totalMinor).toBe(123);
  // The library adds net and tax as decimals and loses a cent here. The day this fails, it is cured:
  // move both rows into `cases`.
  expect(cart.lineItems[0]!.totalMinor).toBe(122);
  expect(stored.lines.map(row => lineGrossMinor(stored, row))).toEqual([123]);
});

test('row 10: the typed line is stored in its own price mode', () => {
  const { stored } = sell(cases[9]![1]);
  expect(stored.pricesIncludeTax).toBe(true);
  expect(stored.lines.map(line => line.taxInclusive)).toEqual([false, undefined]);
});

const twelveDollars: Sale = { inclusive: true, rates: vat20, lines: [{ amount: 1200 }] };

test('row 13: a line stored without its 6-decimal net keeps the amount it had', () => {
  const { stored } = sell(twelveDollars);
  const { netMicros, ...line } = stored.lines[0]!;
  expect(netMicros).toBe('1000000000');
  expect(lineGrossMinor(stored, line)).toBe(1000);
});

const range = { from: '2026-10-06', to: '2026-10-06' };
// Two stored sales, each line's amount held against the line its own builder charged.
const twoSales = (): PosOrder[] => [9, 14].map(hour => {
  const { cart, stored } = sell(twelveDollars);
  expect(stored.lines.map(line => lineGrossMinor(stored, line))).toEqual(cart.lineItems.map(line => line.totalMinor));
  return { ...stored, createdAt: new Date(2026, 9, 6, hour).toISOString() };
});

test('row 14: Top products adds two inclusive sales up to what the customers paid', () => {
  const orders = twoSales();
  expect(productFigures(orders, { currency: 'USD', range }))
    .toEqual([{ key: '1', productId: '1', name: 'Product 1', quantity: 2, amountMinor: 2400 }]);
  expect(orders.reduce((sum, order) => sum + order.totalMinor, 0)).toBe(2400);
});

test('row 15: Categories adds the same two sales up to the same amount', () => {
  expect(categoryFigures(twoSales(), [{ id: 1, categories: [{ id: 10, name: 'Coffee' }] }], { currency: 'USD', range }))
    .toEqual({ parts: [{ key: '10', label: 'Coffee', amountMinor: 2400, quantity: 2 }], unknownLines: 0, totalLines: 2 });
});
