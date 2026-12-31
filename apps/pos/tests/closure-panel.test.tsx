import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { formatClosureDate, type Closure, type Correction } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { ClosurePanel } from '../components/closure-panel';
import { classesOf } from './classes-of';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
// The panel is a right sheet in a window and a page on a phone (useIsWide); the default test window is not wide.
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
});

function closure(over: Partial<Closure> & Pick<Closure, 'id' | 'number' | 'business_day' | 'opened_at' | 'closed_at' | 'expected' | 'counted' | 'variance'>): Closure {
  return {
    session_id: '', register_id: '', till_expected: {}, period_sales_total_minor: 0,
    period_refunds_total_minor: 0, perpetual_sales_total_minor: 0, perpetual_refunds_total_minor: 0,
    unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test',
    breakdowns: { register_name: 'This till' }, order_ids: [], movement_ids: [], print_count: 0, ...over,
  };
}

const c4 = closure({
  id: 'c4', number: 4, business_day: '2026-11-10',
  opened_at: new Date(2026, 10, 10, 9, 0).toISOString(), closed_at: new Date(2026, 10, 10, 12, 30).toISOString(), closed_by: 'u1',
  expected: { cash: 12500, card: 2500 }, counted: { cash: 12400, card: 2500 }, variance: { cash: -100, card: 0 },
  period_sales_total_minor: 6500,
  breakdowns: {
    register_name: 'Front till', opened_by: 'u1', opened_by_name: 'Paul',
    transaction_count: 3, cashiers: [{ id: 'u1', name: 'Paul' }],
    opening_float: { expected_minor: 10000, counted_minor: 10000, variance_minor: 0 },
    payment_methods: { cash: { sales_minor: 4000, refunds_minor: 500 }, card: { sales_minor: 2500, refunds_minor: 0 } },
    movements: [
      { id: 'm1', type: 'paid_in', amountMinor: 1000, reason: 'Change' },
      { id: 'm2', type: 'paid_out', amountMinor: 2000, reason: 'Milk' },
      { id: 'm3', type: 'paid_out', amountMinor: 300, reason: 'Stamps', voided_by: 'm4' },
      { id: 'm4', type: 'void', amountMinor: 300, reason: 'Mistake', voids: 'm3' },
      { id: 'm5', type: 'no_sale', amountMinor: 0, reason: 'Change' },
    ],
  },
});
const props = {
  closure: c4, storeName: 'Main Street', currency: 'USD', locale: 'en-US', blind: false,
  resolveCashierName: (id: string) => id === 'u1' ? 'Paul' : id, onReprint: vi.fn(), onClose: vi.fn(),
};
const recount: Correction = {
  id: 7, type: 'recount', created_at: '2026-11-10T13:00:00Z', actor: { id: 'u2', name: 'Sam' },
  approver: { id: 'u1', name: 'Paul' }, reason: 'Found a note under the tray', figures: { counted: { cash: 12500 } },
};
const lateMovement: Correction = {
  id: 8, type: 'late_movement', created_at: '2026-11-10T13:30:00Z', actor: { id: 'u2', name: 'Sam' },
  approver: null, reason: 'Float top-up', figures: { cash_delta: -100 },
};

test('shows the heading, the result and the drawer ladder', () => {
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  for (const [id, text] of Object.entries({
    'closure-panel-title': 'Closure 4',
    'closure-panel-description': 'Main Street · Front till · Tue 10 Nov 09:00–12:30 · Paul',
    'closure-result-word': 'Variance · Short', 'closure-figure-result': '−$1.00',
    'closure-figure-counted': '$124.00', 'closure-figure-expected': '$125.00',
    'closure-term-float': 'Float opened 09:00 by Paul', 'closure-term-float-amount': '$100.00',
    'closure-term-cash-sales-amount': '$40.00', 'closure-term-cash-refunds-amount': '−$5.00',
    'closure-term-paid-in': 'Paid in 1 · Change', 'closure-term-paid-in-amount': '$10.00',
    'closure-term-paid-out': 'Paid out 1 · Milk', 'closure-term-paid-out-amount': '−$20.00',
    'closure-term-no-sales-amount': '1', 'closure-term-expected-amount': '$125.00',
    'closure-term-counted': 'Counted', 'closure-term-counted-amount': '$124.00',
    'closure-tender-expected-card': 'Card', 'closure-tender-expected-card-amount': '$25.00',
    'closure-tender-counted-card': 'Card · Counted Exact', 'closure-tender-counted-card-amount': '$25.00',
    'closure-term-cashiers-amount': 'Paul', 'closure-term-sales-amount': '3 · $65.00',
  })) expect(screen.getByTestId(id).textContent).toBe(text);
  for (const id of ['closure-settled', 'closure-term-late-corrections', 'closure-recount']) expect(screen.queryByTestId(id)).toBeNull();
  expect(screen.queryAllByTestId(/^closure-correction-/)).toHaveLength(0);
});

test('a recount settles the counted cash and lists the correction', () => {
  render(<><ClosurePanel {...props} corrections={[recount]} /><PortalHost /></>);
  expect(screen.getByTestId('closure-result-word').textContent).toBe('Variance · Exact');
  expect(screen.getByTestId('closure-figure-result').textContent).toBe('$0.00');
  expect(screen.getByTestId('closure-figure-counted').textContent).toBe('$125.00');
  expect(screen.getByTestId('closure-term-counted').textContent).toBe('Counted settled');
  expect(screen.getByTestId('closure-term-counted-amount').textContent).toBe('$125.00');
  expect(screen.getByTestId('closure-settled').textContent).toBe('Recorded $124.00 · $1.00 short. Settled at $125.00 after 1 recount.');
  // v2 tone.ts:23: a warning word takes text-warning-text, the darker ink on light themes.
  expect(classesOf('closure-settled')).toContain('text-warning-text');
  const correction = screen.getByTestId('closure-correction-7').textContent;
  expect(correction).toContain('Recount');
  expect(correction).toContain('Sam · Approved by Paul');
  expect(correction).toContain('Found a note under the tray');
  expect(correction).toContain(formatClosureDate('2026-11-10T13:00:00Z', { timezone: 'device', locale: 'en-US' }).datetime);
  expect(screen.queryByTestId('closure-term-late-corrections')).toBeNull();
});

test('a late movement adds a late corrections term and the late notice', () => {
  render(<><ClosurePanel {...props} corrections={[lateMovement]} /><PortalHost /></>);
  expect(screen.getByTestId('closure-term-late-corrections').textContent).toBe('Late corrections 1');
  expect(screen.getByTestId('closure-term-late-corrections-amount').textContent).toBe('−$1.00');
  expect(screen.getByTestId('closure-term-expected-amount').textContent).toBe('$124.00');
  expect(screen.getByTestId('closure-figure-expected').textContent).toBe('$124.00');
  expect(screen.getByTestId('closure-term-counted').textContent).toBe('Counted');
  expect(screen.getByTestId('closure-result-word').textContent).toBe('Variance · Exact');
  expect(screen.getByTestId('closure-settled').textContent).toBe('Recorded $124.00 · $1.00 short. Settled at $124.00 after a late sale, refund or movement.');
  const correction = screen.getByTestId('closure-correction-8').textContent;
  expect(correction).toContain('Late movement');
  expect(correction).toContain('Sam');
  expect(correction).toContain('Float top-up');
  expect(correction).not.toContain('Approved by');
});

test('a blind cashier sees the count but no expected figures or money terms', () => {
  render(<><ClosurePanel {...props} blind corrections={[recount]} /><PortalHost /></>);
  for (const id of ['closure-result-word', 'closure-figure-result', 'closure-figure-expected', 'closure-settled', 'closure-term-float-amount', 'closure-term-expected-amount']) {
    expect(screen.queryByTestId(id)).toBeNull();
  }
  expect(screen.getByTestId('closure-figure-counted').textContent).toBe('$125.00');
  expect(screen.getByTestId('closure-term-sales-amount').textContent).toBe('3');
  expect(screen.getByTestId('closure-term-no-sales-amount').textContent).toBe('1');
  expect(screen.getByTestId('closure-tender-counted-card').textContent).toBe('Card · Counted');
  // The print carries the expected figures.
  expect(screen.queryByTestId('closure-reprint')).toBeNull();
  expect(screen.getByTestId('closure-panel-close')).not.toBeNull();
});

test('Print closure and Close call back, and there is no Recount', () => {
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('closure-reprint'));
  expect(props.onReprint).toHaveBeenCalledTimes(1);
  expect(props.onReprint).toHaveBeenCalledWith(c4);
  expect(screen.queryByTestId('closure-recount')).toBeNull();
  fireEvent.click(screen.getByTestId('closure-panel-close'));
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

test('on a tablet the panel is a right sheet with the × and Close beside Print closure', () => {
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  const classes = classesOf('closure-panel');
  expect(classes).toEqual(expect.arrayContaining(['right-0', 'h-full', 'max-w-lg', 'border-l', 'rounded-none', 'bg-card']));
  expect(classes).not.toContain('rounded-lg');
  expect(classes).not.toContain('max-h-[80%]');
  expect(screen.queryByTestId('closure-back')).toBeNull();
  fireEvent.click(screen.getByTestId('closure-panel-x'));
  expect(props.onClose).toHaveBeenCalledTimes(1);
  const footer = screen.getByTestId('closure-panel-footer');
  const close = screen.getByTestId('closure-panel-close');
  const print = screen.getByTestId('closure-reprint');
  expect(footer.contains(close)).toBe(true);
  expect(footer.contains(print)).toBe(true);
  expect(close.compareDocumentPosition(print) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('on a phone the panel is a full page with a back chevron and no Close', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  const classes = classesOf('closure-panel');
  expect(classes).toEqual(expect.arrayContaining(['w-full', 'max-w-full', 'h-full', 'border-0']));
  expect(classes).not.toContain('max-w-lg');
  expect(classes).not.toContain('border-l');
  expect(screen.queryByTestId('closure-panel-x')).toBeNull();
  expect(screen.queryByTestId('closure-panel-close')).toBeNull();
  expect(screen.getByTestId('closure-back').getAttribute('aria-label')).toBe('Back');
  fireEvent.click(screen.getByTestId('closure-back'));
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(classesOf('closure-reprint')).toContain('w-full');
});

test('the heading leads with a tone disc: bad when short, ok when a recount settles it, muted when blind', () => {
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  expect(screen.getByTestId('closure-tone-bad')).toBeTruthy();
  expect(classesOf('closure-tone-bad')).toContain('bg-destructive/15');
  cleanup();
  render(<><ClosurePanel {...props} corrections={[recount]} /><PortalHost /></>);
  expect(screen.getByTestId('closure-tone-ok')).toBeTruthy();
  expect(classesOf('closure-tone-ok')).toContain('bg-success/15');
  expect(screen.queryByTestId('closure-tone-bad')).toBeNull();
  cleanup();
  render(<><ClosurePanel {...props} blind /><PortalHost /></>);
  expect(screen.getByTestId('closure-tone-muted')).toBeTruthy();
  expect(classesOf('closure-tone-muted')).toContain('bg-muted');
});

test('the description ends in the closer in bold', () => {
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  const closer = screen.getByTestId('closure-panel-closer');
  expect(closer.textContent).toBe('Paul');
  expect(classesOf('closure-panel-closer')).toEqual(expect.arrayContaining(['font-semibold', 'text-foreground']));
  expect(screen.getByTestId('closure-panel-description').contains(closer)).toBe(true);
});

const [cashAt, cardAt] = ['2026-11-10T08:30:00.000Z', '2026-11-10T08:45:00.000Z'];
const outside = { ...c4, breakdowns: { ...c4.breakdowns, taken_outside_session: [
  { payment_id: 'p1', sale_id: 'sale-1', method: 'cash', taken_at: cashAt, amount_minor: 1200, counted: true, discarded: false },
  { payment_id: 'p2', sale_id: 'sale-2', method: 'external', taken_at: cardAt, amount_minor: 550, counted: false, discarded: true },
] } };
function expectOutsideLines() {
  const at = (iso: string) => formatClosureDate(iso, { timezone: 'device', locale: 'en-US' }).datetime;
  expect(screen.getByTestId('closure-outside-session-p1').textContent)
    .toBe(`Cash taken outside a session sale-1 Cash · ${at(cashAt)} · Counted in this session`);
  expect(screen.getByTestId('closure-outside-session-p2').textContent)
    .toBe(`Payment taken outside a session sale-2 External · ${at(cardAt)} · Not counted in this session; The sale was discarded`);
}
/** Every figure the panel has a test id for, by that id. */
const figures = () => Object.fromEntries(screen.getAllByTestId(/^closure-(figure|result|term|tender)-/).map(node => [node.dataset.testid, node.textContent]));

test('payments taken outside a session have their own lines and change no other figure', () => {
  render(<><ClosurePanel {...props} /><PortalHost /></>);
  expect(screen.queryAllByTestId(/^closure-outside-session-/)).toHaveLength(0);
  const before = figures();
  cleanup();
  render(<><ClosurePanel {...props} closure={outside} /><PortalHost /></>);
  expectOutsideLines();
  expect(screen.getByTestId('closure-outside-session-p1-amount').textContent).toBe('$12.00');
  expect(screen.getByTestId('closure-outside-session-p2-amount').textContent).toBe('$5.50');
  expect(screen.getByTestId('closure-figure-result').textContent).toBe('−$1.00');
  expect(screen.getByTestId('closure-tender-expected-card-amount').textContent).toBe('$25.00');
  expect(figures()).toEqual(before);
});

test('a blind cashier sees the payments taken outside a session without their amounts', () => {
  render(<><ClosurePanel {...props} closure={outside} blind /><PortalHost /></>);
  expectOutsideLines();
  expect(screen.queryAllByTestId(/^closure-outside-session-.*-amount$/)).toHaveLength(0);
  expect(screen.getByTestId('closure-panel').textContent).not.toMatch(/12\.00|5\.50/);
});
