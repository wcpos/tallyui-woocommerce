import type { ComponentProps } from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import { CouponPicker } from '../components/coupon-entry';
import { cartLogger } from '../lib/sale/cart-log';
// The list is an RxDB query, so the 1 s default async timeout flakes on CI.
configure({ asyncUtilTimeout: 5_000 });

const connector = createWooCommerceConnector();
const RAW = 'could not requestRemote: {}';
const FAILED = 'save10 could not be applied. Try again.';
const save10 = { uuid: 'c-1', id: 1, code: 'save10', status: 'publish', discount_type: 'percent', amount: '10',
  description: 'Ten percent off', usage_count: 0, used_by: [] };

let db: Awaited<ReturnType<typeof createTallyDatabase>>;
const applyCoupon = vi.fn<(code: string) => Promise<string | null>>();
const onClose = vi.fn();
const unhandled = vi.fn();

beforeEach(async () => {
  db = await createTallyDatabase({ connector, name: `coupon_picker_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  applyCoupon.mockReset();
  onClose.mockReset();
  unhandled.mockReset();
  process.on('unhandledRejection', unhandled);
});

afterEach(async () => {
  process.off('unhandledRejection', unhandled);
  cleanup();
  vi.restoreAllMocks();
  await db.close();
});

async function renderPicker(doc: Record<string, unknown> = save10) {
  await db.coupons.insert(doc);
  const sale = { applyCoupon } as unknown as ComponentProps<typeof CouponPicker>['sale'];
  const view = render(<CouponPicker sale={sale} coupons={db.coupons} currency="USD" onClose={onClose} />);
  const row = await screen.findByRole('button', { name: doc.code as string });
  return { ...view, row };
}

const applyButton = () => screen.getByRole('button', { name: 'Apply' });
const applyDisabled = () => applyButton().hasAttribute('disabled');
/** Presses Apply and waits for what an answer that is ready does. */
const pressApply = () => act(async () => { fireEvent.click(applyButton()); });

/** The next applyCoupon stays open until it is answered here. */
function openAnswer() {
  let resolve!: (refusal: string | null) => void;
  let reject!: (error: Error) => void;
  applyCoupon.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
  return { resolve: (refusal: string | null) => resolve(refusal), reject: (error: Error) => reject(error) };
}

test('P-1: a look-up that fails says so, frees Apply, and the next try applies the coupon', async () => {
  applyCoupon.mockRejectedValueOnce(new Error(RAW)).mockResolvedValueOnce(null);
  const { row, container } = await renderPicker();
  fireEvent.click(row);
  await pressApply();
  expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
  expect(container.textContent).not.toContain('requestRemote');
  expect(onClose).not.toHaveBeenCalled();
  expect(applyDisabled()).toBe(false);
  await pressApply();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(applyCoupon.mock.calls).toEqual([['save10'], ['save10']]);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('P-2: a new attempt clears the earlier refusal and holds Apply until its answer', async () => {
  applyCoupon.mockResolvedValueOnce('This coupon has expired');
  const { row } = await renderPicker();
  fireEvent.click(row);
  await pressApply();
  expect((await screen.findByRole('alert')).textContent).toBe('This coupon has expired');
  const answer = openAnswer();
  await pressApply();
  expect(applyCoupon).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(applyDisabled()).toBe(true);
  await act(async () => answer.resolve('This coupon has expired'));
  expect(applyDisabled()).toBe(false);
});

test.each([
  ['applied', null], ['a refusal', 'This coupon has expired'], ['a failure', new Error(RAW)],
])('P-3, P-7: an answer after the picker is gone closes nothing and is logged: %s', async (_, outcome) => {
  const info = vi.spyOn(cartLogger, 'info');
  const warn = vi.spyOn(cartLogger, 'warn');
  const answer = openAnswer();
  const { row, unmount } = await renderPicker();
  fireEvent.click(row);
  await pressApply();
  expect(applyCoupon).toHaveBeenCalledTimes(1);
  unmount();
  if (outcome instanceof Error) answer.reject(outcome);
  else answer.resolve(outcome);
  // Node reports an unhandled rejection after the microtasks, so wait for a task.
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 20); }));
  expect(onClose).not.toHaveBeenCalled();
  expect(unhandled).not.toHaveBeenCalled();
  expect(info.mock.calls).toEqual(outcome === null ? [['Coupon applied', { code: 'save10' }]] : []);
  expect(warn.mock.calls).toEqual(outcome instanceof Error ? [['Coupon could not be applied', { code: 'save10', error: outcome }]] : []);
});

test('P-4: a refusal shows its text and frees Apply', async () => {
  applyCoupon.mockResolvedValueOnce('This coupon has expired');
  const { row } = await renderPicker();
  fireEvent.click(row);
  await pressApply();
  expect((await screen.findByRole('alert')).textContent).toBe('This coupon has expired');
  expect(applyDisabled()).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
});

test.each([
  ['percent', '10', '10%'], ['percent', '10.00', '10%'], ['percent', '', null], ['percent', undefined, null],
  ['percent', '0', null], ['percent', '0.00', null], ['percent', 'abc', null],
  ['fixed_cart', '5', '$5.00'], ['fixed_cart', '', null], ['fixed_cart', '0.00', null], ['fixed_product', '0', null],
])('P-5: the row of a %s coupon of %j shows %j', async (discount_type, amount, shown) => {
  const { amount: _, ...rest } = save10;
  const { row } = await renderPicker({ ...rest, discount_type, description: 'Staff only', ...(amount === undefined ? {} : { amount }) });
  // The row holds the code with its description, then the amount: no element at all when there is none.
  expect(Array.from(row.children, child => child.textContent)).toEqual(['save10Staff only', ...(shown === null ? [] : [shown])]);
});

test('P-6: a coupon type of another plugin is refused and never applied', async () => {
  const { row } = await renderPicker({ ...save10, discount_type: 'store_credit' });
  fireEvent.click(row);
  await pressApply();
  expect(screen.getByRole('alert').textContent).toBe("save10 can't be applied in the POS: its coupon type (store_credit) comes from another plugin. Only percentage and fixed discount coupons are supported.");
  expect(applyCoupon).not.toHaveBeenCalled();
  expect(applyDisabled()).toBe(false);
});

test('P-7: a look-up that fails is logged once, as a warning with the code', async () => {
  const info = vi.spyOn(cartLogger, 'info');
  const warn = vi.spyOn(cartLogger, 'warn');
  const cause = new Error(RAW);
  applyCoupon.mockRejectedValueOnce(cause);
  const { row } = await renderPicker();
  fireEvent.click(row);
  await pressApply();
  expect(warn.mock.calls).toEqual([['Coupon could not be applied', { code: 'save10', error: cause }]]);
  expect(info).not.toHaveBeenCalled();
});
