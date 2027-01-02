import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { createOrderBuilder } from '@tallyui/pos';
import { CheckoutOrderLines } from '../components/checkout-order-lines';

afterEach(cleanup);

const espresso = { productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' } };
const wrap = { name: 'Gift wrap', amountMinor: 100, taxStatus: 'taxable' } as const;
const courier = { name: 'Courier', amountMinor: 200, taxStatus: 'taxable' } as const;
const vat = { id: 1, code: 'VAT-1', label: 'VAT 10%', rate: '10.0000', priority: 1, compound: false, shipping: true };
const noTax = { getTaxRatePpm: () => 0, getTaxRates: () => [], pricesIncludeTax: false,
  rounding: { granularity: 'woocommerce', roundAtSubtotal: false } as const };
const taxed = { ...noTax, getTaxRatePpm: () => 100000, getTaxRates: () => [vat] };
const taxLabel = () => 'VAT 10%';

test.each([
  { name: 'T-1 products only', taxContext: noTax, fee: false, shipping: false, tax: [], total: 600 },
  { name: 'T-2 fee and shipping', taxContext: noTax, fee: true, shipping: true, tax: [], total: 600 + 100 + 200 },
  { name: 'T-3 tax on top', taxContext: taxed, fee: true, shipping: true,
    tax: ['VAT 10%Excluding tax$0.90'], total: 600 + 100 + 200 + 90 },
  { name: 'T-4 tax included', taxContext: { ...taxed, pricesIncludeTax: true }, fee: true, shipping: true,
    tax: ['VAT 10%Including tax$0.82'], total: 600 + 100 + 200 },
  { name: 'T-5 order discount', taxContext: noTax, fee: false, shipping: false, discount: true, tax: [], total: 600 - 60 },
  { name: 'T-6 tax exempt', taxContext: taxed, fee: true, shipping: true, exempt: true,
    tax: ['Tax exempt$0.00'], total: 600 + 100 + 200 },
  { name: 'T-7 fee only', taxContext: noTax, fee: true, shipping: false, tax: [], total: 600 + 100 },
])('$name', ({ taxContext, fee, shipping, discount, exempt, tax, total }) => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext });
  builder.addLine(espresso);
  if (fee) builder.addFee(wrap);
  if (shipping) builder.addShipping(courier);
  if (discount) builder.applyOrderDiscount({ type: 'percentage', value: 10 });
  if (exempt) builder.setTaxExempt(true);
  const order = builder.getSnapshot();
  expect(order.totalMinor).toBe(total);
  render(<CheckoutOrderLines order={order} methods={[]} taxLabel={taxLabel} />);
  const block = within(screen.getByTestId('checkout-order-totals'));
  expect(block.getByText('Subtotal').parentElement!.textContent).toBe('Subtotal$6.00');
  expect(block.queryByTestId(/^coupon-chip-/)).toBeNull();
  expect(block.queryByText('Discount')?.parentElement!.textContent).toBe(discount ? 'Discount−$0.60' : undefined);
  expect(block.queryByTestId('cart-total-fees')?.textContent).toBe(fee ? 'Fees$1.00' : undefined);
  expect(block.queryByTestId('cart-total-shipping')?.textContent).toBe(shipping ? 'Shipping$2.00' : undefined);
  expect(block.queryAllByTestId(/^cart-total-tax-/).map(row => row.textContent)).toEqual(tax);
  expect(block.queryByText('Total')).toBeNull();
  expect(screen.queryAllByTestId(/^checkout-order-charge-fee-/).map(row => row.textContent)).toEqual(fee ? ['Gift wrap$1.00'] : []);
  expect(screen.queryAllByTestId(/^checkout-order-charge-shipping-/).map(row => row.textContent)).toEqual(shipping ? ['Courier$2.00'] : []);
});

test('T-8 two rates appear separately or as Total Tax', () => {
  const district = { ...vat, id: 2, code: 'DISTRICT-2', label: 'District', rate: '5.0000', priority: 2 };
  const builder = createOrderBuilder({ currency: 'USD', taxContext: {
    ...taxed, getTaxRatePpm: () => 150000, getTaxRates: () => [vat, district],
  } });
  builder.addLine(espresso);
  builder.addFee(wrap);
  builder.addShipping(courier);
  const order = builder.getSnapshot();
  const label = (ppm: number) => ppm === 100000 ? 'VAT 10%' : 'District';
  const view = render(<CheckoutOrderLines order={order} methods={[]} taxLabel={label} />);
  expect(screen.getAllByTestId(/^cart-total-tax-/).map(row => row.textContent)).toEqual([
    'VAT 10%Excluding tax$0.90', 'DistrictExcluding tax$0.45',
  ]);
  view.rerender(<CheckoutOrderLines order={order} methods={[]} taxLabel={label} taxDisplay="single" />);
  expect(screen.getAllByTestId(/^cart-total-tax-/).map(row => row.textContent)).toEqual(['Total TaxExcluding tax$1.35']);
});

test('T-8 a sale without tax has no Total Tax row either', () => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: noTax });
  builder.addLine(espresso);
  render(<CheckoutOrderLines order={builder.getSnapshot()} methods={[]} taxLabel={taxLabel} taxDisplay="single" />);
  expect(screen.getByText('Subtotal')).not.toBeNull();
  expect(screen.queryAllByTestId(/^cart-total-tax-/).map(row => row.textContent)).toEqual([]);
});

test('T-9 products, each fee, shipping and totals stand in order', () => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: noTax });
  const id = builder.addLine(espresso);
  builder.addFee(wrap);
  builder.addFee({ name: 'Handling', amountMinor: 50 });
  builder.addShipping(courier);
  render(<CheckoutOrderLines order={builder.getSnapshot()} methods={[]} taxLabel={taxLabel} />);
  const lines = within(screen.getByTestId('checkout-order-lines'));
  const rows = lines.getAllByTestId(/^checkout-order-(line-|charge-|totals)/);
  expect(rows.map(row => row.dataset.testid)).toEqual([
    `checkout-order-line-${id}`, 'checkout-order-charge-fee-0', 'checkout-order-charge-fee-1',
    'checkout-order-charge-shipping-0', 'checkout-order-totals',
  ]);
  expect(rows.slice(1, 4).map(row => row.textContent)).toEqual(['Gift wrap$1.00', 'Handling$0.50', 'Courier$2.00']);
  expect(lines.getByTestId('cart-total-fees').textContent).toBe('Fees$1.50');
});

test('T-10 only separately displayed coupon amounts leave the Discount row', () => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: noTax });
  builder.addLine(espresso);
  builder.applyOrderDiscount({ type: 'percentage', value: 10 });
  const order = builder.getSnapshot();
  const view = render(<CheckoutOrderLines order={order} methods={[]} taxLabel={taxLabel} />);
  expect(screen.getByText('Discount').parentElement!.textContent).toBe('Discount−$0.60');
  view.rerender(<CheckoutOrderLines order={order} methods={[]} taxLabel={taxLabel} couponDiscountMinor={60} />);
  expect(screen.queryByText('Discount')).toBeNull();
});

test('T-11 picking units leaves fees and shipping read-only', () => {
  const builder = createOrderBuilder({ currency: 'USD', taxContext: noTax });
  const id = builder.addLine(espresso);
  builder.addFee(wrap);
  builder.addShipping(courier);
  const picker = { picked: {}, paid: {}, unitMinor: () => 300, onPick: () => {} };
  render(<CheckoutOrderLines order={builder.getSnapshot()} methods={[]} taxLabel={taxLabel} picker={picker} />);
  const product = within(screen.getByTestId(`checkout-order-line-${id}`));
  expect(product.getByTestId(`cart-line-${id}-pick-units`).textContent).toBe('0 of 2');
  for (const kind of ['fee', 'shipping']) {
    const row = within(screen.getByTestId(`checkout-order-charge-${kind}-0`));
    expect(row.queryAllByRole('button')).toEqual([]);
    expect(row.queryAllByTestId(/^cart-line-.+-pick-/)).toEqual([]);
  }
});
