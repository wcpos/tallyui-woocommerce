import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { CancelPaymentView } from '../components/cancel-payment-view';
import { CouponRows } from '../components/coupon-entry';

// #659 siblings: a currency code Intl rejects ('X1') gives no formatted string, so money reads in major units.
afterEach(cleanup);

type CouponSale = Parameters<typeof CouponRows>[0]['sale'];

function couponSale(currency: string, coupons: Array<{ code: string; amountMinor: number }>): CouponSale {
  const sale = { order: { currency, display: { coupons } }, removeCoupon: () => null };
  return sale as unknown as CouponSale;
}

test('S1 the cancel-payment legs read major units, never undefined', () => {
  render(<CancelPaymentView currency="X1" onKeep={() => {}} onConfirm={() => {}} payments={[
    { id: 'a', method: 'cash', amountMinor: 375 },
    { id: 'b', method: 'card', amountMinor: 1250 },
  ]} />);
  const cash = screen.getByTestId('checkout-cancel-leg-a').textContent;
  const card = screen.getByTestId('checkout-cancel-leg-b').textContent;
  expect(cash).toBe('Return 3.75 cash to the customer');
  expect(card).toContain('12.50');
  expect(`${cash}${card}`).not.toContain('undefined');
});

test('S2 a coupon row reads its discount in major units', () => {
  render(<CouponRows sale={couponSale('X1', [{ code: 'fiveoff', amountMinor: 375 }])} />);
  const row = screen.getByTestId('coupon-chip-fiveoff');
  expect(row.textContent).toContain('−3.75');
  expect(screen.getByText('−3.75')).toBeTruthy();
});
