import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { catalogueEntries, TaxProvider, useSale, type TenderAction } from '@tallyui/pos';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import { useSplitTender } from '../lib/sale/use-split-tender';
import { useScanClearsAmount, useScanEnds, type ScanEnds } from '../lib/scan/use-scan-clears-amount';
import { WEDGE_END_OF_SCAN_MS } from '../lib/scan/wedge';
import products from './fixtures/products.json';

// #876: the rules of a scan that clears the amount, on the hooks alone. The panes' own tests are in tender-pane.test.tsx.
const CLEAR: TenderAction = { type: 'key', key: 'clear' };

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** Presses each key, 5 ms apart as a scanner does. */
function keys(text: string, target: Element = document.body) {
  for (const key of text) { fireEvent.keyDown(target, { key }); advance(5); }
}
/** False when the Enter was swallowed. */
const enter = (target: Element = document.body) => fireEvent.keyDown(target, { key: 'Enter' });

/** The till's detector, which outlives every pane. */
const till = () => renderHook(() => useScanEnds()).result.current;
/** A pane that listens to the till's detector. */
function openPane(scanEnds: ScanEnds, { busy = false } = {}) {
  const dispatch = vi.fn<(action: TenderAction) => void>();
  const { result, rerender } = renderHook((props: { active: boolean; busy: boolean }) =>
    useScanClearsAmount({ ...props, payment: 'sale:1', dispatch, scanEnds }), { initialProps: { active: true, busy } });
  /** A whole scan without its end, whose digits reach this pane's amount. */
  const scan = () => { keys('0'); result.current.typed(); keys('0001500'); };
  return { dispatch, result, rerender, scan };
}

test('A1. a save that ends together with its tender clears nothing', () => {
  const { dispatch, rerender, scan } = openPane(till(), { busy: true });
  scan();
  expect(enter()).toBe(false);
  rerender({ active: false, busy: false });
  expect(dispatch).not.toHaveBeenCalled();
});

test('A2. a scan that waits for the save goes with its tender, also when the next one is for the same payment', () => {
  const { dispatch, result, rerender, scan } = openPane(till(), { busy: true });
  scan();
  expect(enter()).toBe(false);
  expect(result.current.scanned).toBe(false);
  rerender({ active: false, busy: true });
  rerender({ active: true, busy: true });
  rerender({ active: true, busy: false });
  expect(dispatch).not.toHaveBeenCalled();
  expect(result.current.scanned).toBe(false);
});

test('A3. digits typed before the tender ended do not count for a scan that ends in the next one', () => {
  const { dispatch, result, rerender } = openPane(till());
  keys('0');
  result.current.typed();
  keys('000');
  rerender({ active: false, busy: false });
  rerender({ active: true, busy: false });
  keys('1500');
  // Swallowed: the eight keys are one scan.
  expect(enter()).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
});

test('A4. an amount set while the save runs is not cleared for the scan before it', () => {
  const { dispatch, result, rerender, scan } = openPane(till(), { busy: true });
  scan();
  expect(enter()).toBe(false);
  act(() => result.current.dispatch({ type: 'set-entry', minor: 500 }));
  rerender({ active: true, busy: false });
  expect(dispatch.mock.calls).toEqual([[{ type: 'set-entry', minor: 500 }]]);
});

test('A5. a pane that stops listening leaves the next one listening', () => {
  const scanEnds = till();
  const first = openPane(scanEnds);
  const second = openPane(scanEnds);
  first.rerender({ active: false, busy: false });
  second.scan();
  expect(second.dispatch).not.toHaveBeenCalled();
  advance(WEDGE_END_OF_SCAN_MS);
  expect(second.dispatch.mock.calls).toEqual([[CLEAR]]);
  expect(second.result.current.scanned).toBe(true);
  expect(first.dispatch).not.toHaveBeenCalled();
});

test('A6. once the only pane has stopped listening, a scan clears nothing and its Enter is left alone', () => {
  const { dispatch, rerender, scan } = openPane(till());
  rerender({ active: false, busy: false });
  scan();
  expect(enter()).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
});

test("A7. without a pane a scan's Enter is left alone", () => {
  till();
  keys('00001500');
  expect(enter()).toBe(true);
});

test('A8. a scan on the pane whose Enter lands in a field clears the amount and leaves the field its Enter', () => {
  render(<input />);
  const { dispatch, result, scan } = openPane(till());
  scan();
  expect(result.current.scanned).toBe(false);
  expect(enter(screen.getByRole('textbox'))).toBe(true);
  expect(dispatch.mock.calls).toEqual([[CLEAR]]);
  expect(result.current.scanned).toBe(true);
});

test.each([
  { held: 'ctrlKey', calls: [] }, { held: 'metaKey', calls: [] }, { held: 'altKey', calls: [] },
  { held: 'nothing', calls: [[CLEAR]] },
])('A9. seven keys, then an eighth with $held held: $calls.length clear', ({ held, calls }) => {
  const { dispatch, result } = openPane(till());
  keys('0');
  result.current.typed();
  keys('000150');
  fireEvent.keyDown(document.body, { key: '0', [held]: true });
  advance(WEDGE_END_OF_SCAN_MS);
  expect(dispatch.mock.calls).toEqual(calls);
});

test('A10. the split payment listens from the start of its tender, not while the cart is open', () => {
  const trait = createWooCommerceConnector().traits.product;
  const scanEnds: ScanEnds = { current: null };
  const wrapper = ({ children }: { children: ReactNode }) => <TaxProvider ratesPpm={{}} pricesIncludeTax={false}>{children}</TaxProvider>;
  const { result } = renderHook(() => {
    const sale = useSale({ currency: 'USD' }, { registerId: 'web', cashierRef: '2', capabilities: { orderCreate: 5 } });
    useSplitTender({ sale, methods: APP_PAYMENT_METHODS, ready: true, cashRounding: false, scanEnds });
    return sale;
  }, { wrapper });
  act(() => { result.current.add(catalogueEntries([{ ...products[0], price: '10.00', regular_price: '10.00' }], trait, { currency: 'USD' })[0], trait); });
  expect(result.current.order.lineItems).toHaveLength(1);
  expect(scanEnds.current).toBeNull();
  act(() => { result.current.startTender('cash'); });
  expect(result.current.stage.kind).toBe('tender');
  expect(scanEnds.current).toBeTypeOf('function');
});

// The library's split pane (6.62.0) sends these by itself for a burst of keys; the cashier pressed nothing.
const RUN_START: TenderAction = { type: 'run-start', at: 1000, midScan: false };
const RUN_END: TenderAction = { type: 'run-end', at: 1000, open: false };

test("A11. the notice stands through the library's run-start and run-end, which reach the tender, and goes with a key", () => {
  const { dispatch, result, scan } = openPane(till());
  scan();
  expect(enter()).toBe(false);
  expect(result.current.scanned).toBe(true);
  for (const action of [RUN_START, RUN_END]) {
    act(() => result.current.dispatch(action));
    expect(result.current.scanned).toBe(true);
    expect(dispatch.mock.lastCall?.[0]).toBe(action);
  }
  act(() => result.current.dispatch({ type: 'key', key: '5' }));
  expect(result.current.scanned).toBe(false);
  expect(dispatch.mock.calls).toEqual([[CLEAR], [RUN_START], [RUN_END], [{ type: 'key', key: '5' }]]);
});

test('A12. a scan that waits for the save still clears the amount after a run-end', () => {
  const { dispatch, result, rerender, scan } = openPane(till(), { busy: true });
  scan();
  expect(enter()).toBe(false);
  act(() => result.current.dispatch(RUN_END));
  expect(dispatch.mock.calls).toEqual([[RUN_END]]);
  rerender({ active: true, busy: false });
  expect(dispatch.mock.calls).toEqual([[RUN_END], [CLEAR]]);
  expect(result.current.scanned).toBe(true);
});
