import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { Text } from '@tallyui/components';
import { formatMoney } from '@tallyui/core';
import type { Closure } from '@tallyui/pos';
import { ClosureList, ClosuresExportButton, resultText, resultTone, resultWord, signedMoney } from '../components/closure-list';
import { cashierNameFor } from '../lib/auth/cashier-name';
import { closuresCsv } from '../lib/reports/closures-csv';
import type { ListedClosure } from '../lib/reports/store-closures';
import { CARD_CLASSES } from './classes-of';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom's window is 0 wide to react-native-web; every test is in a window unless it mocks a phone.
beforeEach(() => {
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
  opened_at: new Date(2026, 10, 10, 9, 0).toISOString(), closed_at: new Date(2026, 10, 10, 12, 30).toISOString(),
  expected: { cash: 12000 }, counted: { cash: 11900 }, variance: { cash: -100 }, closed_by: 'u1',
});
const c3 = closure({
  id: 'c3', number: 3, business_day: '2026-11-10',
  opened_at: new Date(2026, 10, 10, 8, 0).toISOString(), closed_at: new Date(2026, 10, 10, 8, 45).toISOString(),
  expected: { cash: 10500 }, counted: { cash: 10550 }, variance: { cash: 50 }, closed_by: null,
});
const c2 = closure({
  id: 'c2', number: 2, business_day: '2026-11-09',
  opened_at: new Date(2026, 10, 9, 9, 0).toISOString(), closed_at: new Date(2026, 10, 9, 17, 30).toISOString(),
  expected: { cash: 10000 }, counted: { cash: 10000 }, variance: { cash: 0 }, closed_by: 'u1', corrections_count: 1,
});
const c1 = closure({
  id: 'c1', number: 1, business_day: '2026-11-08',
  opened_at: new Date(2026, 10, 8, 10, 0).toISOString(), closed_at: new Date(2026, 10, 8, 16, 0).toISOString(),
  expected: { cash: 10300 }, counted: { cash: 10000 }, variance: { cash: -300 }, closed_by: 'u1',
});
const rows = [c4, c3, c2, c1];
const props = {
  today: '2026-11-10', currency: 'USD', locale: 'en-US', blind: false, openSessions: 0,
  resolveCashierName: (id: string) => id === 'u1' ? 'Paul' : id,
};

test('result words and signed differences', () => {
  const money = (n: number) => formatMoney({ amount: n, currency: 'USD' }, 'en-US') ?? '';
  expect(resultWord(-1)).toBe('Short');
  expect(resultWord(1)).toBe('Over');
  expect(resultWord(0)).toBe('Exact');
  expect(signedMoney(-100, money)).toBe('−$1.00');
  expect(signedMoney(50, money)).toBe('+$0.50');
  expect(signedMoney(0, money)).toBe('$0.00');
  expect(resultText(-50, money)).toBe('$0.50 short');
  expect(resultText(300, money)).toBe('$3.00 over');
  expect(resultText(0, money)).toBe('Exact');
});

test('groups closures by business day, newest first', () => {
  render(<ClosureList {...props} rows={rows} />);
  expect(screen.getAllByTestId(/^closure-day-\d/).map(group => group.getAttribute('data-testid'))).toEqual([
    'closure-day-2026-11-10', 'closure-day-2026-11-09', 'closure-day-2026-11-08',
  ]);
  expect(screen.getByTestId('closure-day-label-2026-11-10').textContent).toBe('Today');
  expect(screen.getByTestId('closure-day-label-2026-11-09').textContent).toBe('Yesterday');
  expect(screen.getByTestId('closure-day-label-2026-11-08').textContent).toBe('Sun 8 Nov');
  expect(screen.getByTestId('closure-day-summary-2026-11-10').textContent).toBe('$224.50 counted · $0.50 short');
  expect(screen.getByTestId('closure-day-summary-2026-11-09').textContent).toBe('$100.00 counted · Exact');
  expect(screen.getByTestId('closure-day-summary-2026-11-08').textContent).toBe('$100.00 counted · $3.00 short');
  expect(screen.getAllByTestId(/^closure-row-/).map(row => row.getAttribute('data-testid'))).toEqual([
    'closure-row-c4', 'closure-row-c3', 'closure-row-c2', 'closure-row-c1',
  ]);
});

test('a row shows expected, counted, difference and result', () => {
  render(<ClosureList {...props} rows={rows} />);
  expect(within(screen.getByTestId('closures-head')).getAllByText(/./).map(text => text.textContent)).toEqual([
    'Closure', 'Expected', 'Counted', 'Difference', 'Result',
  ]);
  expect(screen.getByTestId('closure-title-c4').textContent).toBe('Closure 4 · This till');
  expect(screen.getByTestId('closure-subline-c4').textContent).toBe('09:00 → 12:30 · Paul');
  expect(screen.getByTestId('closure-expected-c4').textContent).toBe('$120.00');
  expect(screen.getByTestId('closure-counted-c4').textContent).toBe('$119.00');
  expect(screen.getByTestId('closure-difference-c4').textContent).toBe('−$1.00');
  expect(screen.getByTestId('closure-result-c4').textContent).toBe('Short');
  expect(screen.getByTestId('closure-subline-c3').textContent).toBe('08:00 → 08:45 · Cashier');
  expect(screen.getByTestId('closure-difference-c3').textContent).toBe('+$0.50');
  expect(screen.getByTestId('closure-result-c3').textContent).toBe('Over');
  expect(screen.getByTestId('closure-difference-c2').textContent).toBe('$0.00');
  expect(screen.getByTestId('closure-result-c2').textContent).toBe('Exact');
});

// v2 closure-list.tsx:265 reads the closer name stamped at close, as the panel, print and Closures CSV do.
const closedBy = (id: string, by: string | null, stamp: string) => closure({ ...c4, id, closed_by: by, breakdowns: { register_name: 'This till', closed_by_name: stamp } });
const subline = (id: string) => screen.getByTestId(`closure-subline-${id}`).textContent;

test('a stamped closer name heads the subline even when the roster now names that cashier differently', () => {
  render(<ClosureList {...props} rows={[closedBy('pat', 'u1', 'Pat')]} />);
  expect(subline('pat')).toBe('09:00 → 12:30 · Pat');
});

test('with no stamped closer name the subline resolves the closer id, else reads Cashier', () => {
  render(<ClosureList {...props} resolveCashierName={id => id === 'u1' ? 'Paul' : `Cashier #${id}`}
    rows={[closedBy('paul', 'u1', ''), closedBy('ghost', 'u9', ''), closedBy('none', null, '')]} />);
  expect(subline('paul')).toBe('09:00 → 12:30 · Paul');
  expect(subline('ghost')).toBe('09:00 → 12:30 · Cashier #u9');
  expect(subline('none')).toBe('09:00 → 12:30 · Cashier');
});

test('the list subline and the Closures CSV name the same closer', () => {
  const cashiers = [{ id: '5', name: 'Ann' }];
  const closures = [closure({ ...closedBy('stamped', '5', 'Pat'), number: 1 }), closure({ ...closedBy('unstamped', '5', ''), number: 2 })];
  const [header, ...data] = closuresCsv(closures, 'USD', cashiers, 'Test store').split('\r\n').map(line => line.split(',').map(cell => cell.slice(1, -1)));
  const closerOf = (number: number) => data.find(row => row[header.indexOf('Closure')] === String(number))![header.indexOf('Closer')];
  render(<ClosureList {...props} rows={closures} resolveCashierName={id => cashierNameFor(cashiers, id)} />);
  expect([closerOf(1), closerOf(2)]).toEqual(['Pat', 'Ann']);
  expect(subline('stamped')!.split(' · ').at(-1)).toBe(closerOf(1));
  expect(subline('unstamped')!.split(' · ').at(-1)).toBe(closerOf(2));
});

test('a corrected closure carries the Corrected badge', () => {
  render(<ClosureList {...props} rows={rows} />);
  expect(screen.getByTestId('closure-badge-c2').textContent).toBe('Corrected');
  expect(screen.queryByTestId('closure-badge-c4')).toBeNull();
});

test('the result is a tinted badge in v2 tones', () => {
  render(<ClosureList {...props} rows={rows} />);
  const short = screen.getByTestId('closure-result-c4');
  const over = screen.getByTestId('closure-result-c3');
  const exact = screen.getByTestId('closure-result-c2');
  expect(classesOf(short)).toEqual(expect.arrayContaining(['bg-destructive/15', 'rounded-full', 'h-6', 'px-2']));
  expect(classesOf(over)).toContain('bg-success/15');
  expect(classesOf(exact)).toContain('bg-muted');
  expect(classesOf(exact)).not.toContain('bg-secondary');
  expect(classesOf(within(short).getByText('Short'))).toEqual(expect.arrayContaining(['text-sm', 'font-bold', 'text-foreground']));
  expect(classesOf(within(over).getByText('Over'))).toEqual(expect.arrayContaining(['text-sm', 'font-bold']));
  expect(classesOf(within(exact).getByText('Exact'))).toEqual(expect.arrayContaining(['text-sm', 'font-bold', 'text-muted-foreground']));
});

test('the Corrected badge is a tinted warning badge', () => {
  render(<ClosureList {...props} rows={rows} />);
  const badge = screen.getByTestId('closure-badge-c2');
  expect(classesOf(badge)).toEqual(expect.arrayContaining(['bg-warning/15', 'h-6']));
  expect(badge.textContent).toBe('Corrected');
});

test('each row ends in a chevron and has no Reprint button', () => {
  render(<ClosureList {...props} rows={rows} />);
  for (const id of ['c4', 'c1']) {
    const row = screen.getByTestId(`closure-open-${id}`);
    expect(within(row).getByTestId(`closure-chevron-${id}`)).toBe(row.lastElementChild);
  }
  expect(screen.queryByText('Reprint')).toBeNull();
  expect(screen.queryByTestId('closure-reprint-c4')).toBeNull();
});

test('the heads use v2 widths and leave room for the chevron', () => {
  render(<ClosureList {...props} rows={rows} />);
  const heads = within(screen.getByTestId('closures-head'));
  for (const label of ['Expected', 'Counted', 'Difference']) {
    expect(classesOf(heads.getByText(label))).toContain('w-28');
  }
  expect(classesOf(heads.getByText('Result'))).toContain('w-20');
  expect(classesOf(heads.getByTestId('closures-head-chevron'))).toContain('w-4.5');
});

test('on a phone a figures line and the badges sit under the subline', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<ClosureList {...props} rows={rows} />);
  expect(screen.queryByTestId('closures-head')).toBeNull();
  expect(screen.queryByTestId('closure-expected-c4')).toBeNull();
  expect(screen.queryByTestId('closure-counted-c4')).toBeNull();
  expect(screen.queryByTestId('closure-difference-c4')).toBeNull();
  expect(screen.getByTestId('closure-figures-c4').textContent).toBe('Expected $120.00 · Counted $119.00 · Difference −$1.00');
  expect(screen.getByTestId('closure-figures-c3').textContent).toBe('Expected $105.00 · Counted $105.50 · Difference +$0.50');
  expect(within(screen.getByTestId('closure-open-c4')).getByTestId('closure-result-c4').textContent).toBe('Short');
  expect(screen.getByTestId('closure-badge-c2').textContent).toBe('Corrected');
  expect(screen.getByTestId('closure-chevron-c4')).not.toBeNull();
});

test('on a phone a blind till shows only Counted', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<ClosureList {...props} rows={rows} blind />);
  expect(screen.getByTestId('closure-figures-c4').textContent).toBe('Counted $119.00');
  expect(screen.queryByTestId('closure-result-c4')).toBeNull();
  expect(screen.getByTestId('closure-badge-c2').textContent).toBe('Corrected');
});

test('the result tone follows the variance', () => {
  expect(resultTone(-1)).toBe('bad');
  expect(resultTone(1)).toBe('ok');
  expect(resultTone(0)).toBe('muted');
});

test('the count includes the open session', () => {
  const { rerender } = render(<ClosureList {...props} rows={rows} openSessions={1} />);
  expect(screen.getByTestId('closures-count').textContent).toBe('5 sessions');
  rerender(<ClosureList {...props} rows={[c2]} openSessions={0} />);
  expect(screen.getByTestId('closures-count').textContent).toBe('1 session');
});

test('a blind view hides expected figures', () => {
  render(<ClosureList {...props} rows={rows} blind />);
  expect(within(screen.getByTestId('closures-head')).getAllByText(/./).map(text => text.textContent)).toEqual(['Closure', 'Counted']);
  expect(screen.queryByTestId('closure-expected-c4')).toBeNull();
  expect(screen.queryByTestId('closure-difference-c4')).toBeNull();
  expect(screen.queryByTestId('closure-result-c4')).toBeNull();
  expect(screen.getByTestId('closure-counted-c4').textContent).toBe('$119.00');
  expect(screen.getByTestId('closure-day-summary-2026-11-10').textContent).toBe('$224.50 counted');
});

test('All, Open and Closed filter the list', () => {
  render(<ClosureList {...props} rows={rows} openSessions={1} sessionRows={<Text testID="fake-session">Open session</Text>} />);
  expect(within(screen.getByTestId('closures-filter')).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['All', 'Open', 'Closed']);
  expect(screen.getByTestId('fake-session')).not.toBeNull();
  expect(screen.getByTestId('closure-row-c1')).not.toBeNull();
  expect(screen.getByTestId('fake-session').compareDocumentPosition(screen.getByTestId('closure-row-c4')) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  fireEvent.click(screen.getByTestId('closures-filter-open'));
  expect(screen.getByTestId('fake-session')).not.toBeNull();
  expect(screen.queryAllByTestId(/^closure-row-/)).toHaveLength(0);
  expect(screen.queryByTestId('closure-day-2026-11-09')).toBeNull();
  fireEvent.click(screen.getByTestId('closures-filter-closed'));
  expect(screen.queryByTestId('fake-session')).toBeNull();
  expect(screen.getByTestId('closure-row-c4')).not.toBeNull();
  fireEvent.click(screen.getByTestId('closures-filter-all'));
  expect(screen.getByTestId('fake-session')).not.toBeNull();
  expect(screen.getByTestId('closure-row-c4')).not.toBeNull();
});

// react-native-web drops className from the DOM, so read it off the nearest component above the node (as
// reports-hero.test). After an update the node's fiber can be the stale alternate: take the one holding its props.
type Fiber = { memoizedProps?: { className?: unknown }; return?: Fiber; alternate?: Fiber; type?: unknown };
function classesOf(element: Element): string[] {
  const node = element as unknown as Record<string, unknown>;
  const key = (prefix: string) => Object.keys(node).find(name => name.startsWith(prefix))!;
  const created = node[key('__reactFiber$')] as Fiber;
  let fiber: Fiber | undefined = created.memoizedProps === node[key('__reactProps$')] ? created : created.alternate;
  for (; fiber; fiber = fiber.return) {
    const { className } = fiber.memoizedProps ?? {};
    if (typeof fiber.type !== 'string' && typeof className === 'string') return className.split(/\s+/);
  }
  return [];
}

test('the selected tab is underlined and the underline moves when pressed', () => {
  render(<ClosureList {...props} rows={rows} />);
  const tab = (value: string) => screen.getByTestId(`closures-filter-${value}`);
  expect(tab('all').getAttribute('aria-selected')).toBe('true');
  expect(classesOf(tab('all'))).toEqual(expect.arrayContaining(['border-b-2', 'border-primary']));
  expect(tab('closed').getAttribute('aria-selected')).toBe('false');
  expect(classesOf(tab('closed'))).not.toContain('border-primary');
  fireEvent.click(tab('closed'));
  expect(tab('closed').getAttribute('aria-selected')).toBe('true');
  expect(classesOf(tab('closed'))).toEqual(expect.arrayContaining(['border-b-2', 'border-primary']));
  expect(tab('all').getAttribute('aria-selected')).toBe('false');
  expect(classesOf(tab('all'))).not.toContain('border-primary');
});

test('the column heads are small uppercase captions', () => {
  render(<ClosureList {...props} rows={rows} />);
  const heads = within(screen.getByTestId('closures-head')).getAllByText(/./);
  expect(heads).toHaveLength(5);
  for (const head of heads) {
    expect(classesOf(head)).toEqual(expect.arrayContaining(['text-xs', 'uppercase', 'tracking-wide', 'text-muted-foreground']));
  }
});

test('each day label sits on a tinted band', () => {
  render(<ClosureList {...props} rows={rows} />);
  for (const day of ['2026-11-10', '2026-11-09', '2026-11-08']) {
    const band = screen.getByTestId(`closure-day-label-${day}`).parentElement!;
    expect(classesOf(band)).toEqual(expect.arrayContaining(['bg-muted/50', 'px-4', 'py-2']));
  }
});

test('the tabs, heads, day bands and rows sit on v2 bordered card, each row ruled above and inset', () => {
  render(<ClosureList {...props} rows={rows} openSessions={1} sessionRows={<Text testID="fake-session">Open session</Text>} />);
  const card = screen.getByTestId('closure-list');
  expect(classesOf(card)).toEqual(expect.arrayContaining([...CARD_CLASSES, 'border-border', 'overflow-hidden']));
  for (const id of ['closures-filter', 'closures-count', 'closures-head', 'closure-day-2026-11-10', 'fake-session', 'closure-row-c4', 'closure-row-c1']) {
    expect(card.contains(screen.getByTestId(id))).toBe(true);
  }
  expect(classesOf(screen.getByTestId('closure-open-c4').parentElement!)).toEqual(expect.arrayContaining(['border-t', 'px-4']));
});

test('Export CSV is v2 outline button with its document icon, tinted under the pointer, and disabled on Open', () => {
  const onPress = vi.fn();
  const { rerender } = render(<ClosuresExportButton onPress={onPress} />);
  const button = screen.getByTestId('closures-csv');
  expect(button.textContent).toBe('Export CSV');
  expect(button.firstElementChild).toBe(screen.getByTestId('closures-csv-icon'));
  expect(classesOf(button)).toEqual(expect.arrayContaining(['bg-card', 'web:hover:bg-accent']));
  fireEvent.click(button);
  expect(onPress).toHaveBeenCalledOnce();
  rerender(<ClosuresExportButton disabled onPress={onPress} />);
  fireEvent.click(screen.getByTestId('closures-csv'));
  expect(onPress).toHaveBeenCalledOnce();
});

test('an open session with no closure today says so', () => {
  const sessionRows = <Text testID="fake-session">Open session</Text>;
  const { rerender } = render(<ClosureList {...props} rows={[c2, c1]} openSessions={1} sessionRows={sessionRows} />);
  expect(screen.getByTestId('closure-day-label-2026-11-10').textContent).toBe('Today');
  expect(screen.getByTestId('closures-none-today').textContent).toBe('No closures yet today');
  expect(screen.queryByTestId('closure-day-summary-2026-11-10')).toBeNull();
  rerender(<ClosureList {...props} rows={rows} openSessions={1} sessionRows={sessionRows} />);
  expect(screen.queryByTestId('closures-none-today')).toBeNull();
});

test('no closures and no session shows the empty line', () => {
  render(<ClosureList {...props} rows={[]} />);
  expect(screen.getByTestId('closures-empty').textContent).toBe('No closures in this period');
  expect(screen.getByTestId('closures-count').textContent).toBe('0 sessions');
  expect(screen.queryAllByTestId(/^closure-day-/)).toHaveLength(0);
});

test('tapping a closure row opens it', () => {
  const onOpen = vi.fn();
  render(<ClosureList {...props} rows={rows} onOpen={onOpen} />);
  expect(screen.getByRole('button', { name: 'Open closure 4' })).toBe(screen.getByTestId('closure-open-c4'));
  fireEvent.click(screen.getByTestId('closure-open-c4'));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(c4);
});

/** A store row whose amounts are not known; `counted`: what the store gave of it. */
const withheld = (id: string, counted?: Record<string, number>, currencyMismatch?: 'other'): ListedClosure => ({
  ...closure({ ...c4, id, expected: {}, counted: {}, variance: {} }), withheld: true,
  store: { id, number: 4, registerId: 'r9', sessionId: '', reason: '', openedAt: c4.opened_at, closedAt: c4.closed_at, unsyncedCount: 0, printCount: 0, counted, currencyMismatch },
});

test('CL-1 a row without amounts reads a dash, has no result and shows the count the store gave', () => {
  const held = [withheld('none'), withheld('given', { cash: 11900 }), withheld('foreign', { cash: 11900 }, 'other')];
  const { unmount } = render(<ClosureList {...props} rows={held} />);
  const figures = (id: string) => ['expected', 'counted', 'difference'].map(name => screen.getByTestId(`closure-${name}-${id}`).textContent);
  expect(figures('none')).toEqual(['—', '—', '—']);
  expect(figures('given')).toEqual(['—', '$119.00', '—']);
  expect(figures('foreign')).toEqual(['—', '—', '—']);
  expect(classesOf(screen.getByTestId('closure-difference-none')).filter(name => /^text-(destructive|success|muted)/.test(name))).toEqual([]);
  expect(screen.queryAllByTestId(/^closure-result-/)).toHaveLength(0);
  expect(screen.getByTestId('closures-count').textContent).toBe('3 sessions');
  expect(document.body.textContent).not.toContain('$0.00');
  unmount();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<ClosureList {...props} rows={held} />);
  expect(screen.getByTestId('closure-figures-none').textContent).toBe('Expected — · Counted — · Difference —');
  expect(screen.getByTestId('closure-figures-given').textContent).toBe('Expected — · Counted $119.00 · Difference —');
  expect(screen.queryAllByTestId(/^closure-result-/)).toHaveLength(0);
  expect(document.body.textContent).not.toContain('$0.00');
});

test('CL-1 on a phone a corrected row without amounts says Corrected and no result', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<ClosureList {...props} rows={[{ ...withheld('held'), corrections_count: 1 }]} />);
  expect(screen.getByTestId('closure-badge-held').textContent).toBe('Corrected');
  expect(screen.queryAllByTestId(/^closure-result-/).map(badge => badge.textContent)).toEqual([]);
});

test('CL-2 the day summary adds only the rows with amounts, and a day without any has none', () => {
  render(<ClosureList {...props} rows={[withheld('today', { cash: 500 }), c4, { ...withheld('earlier'), business_day: '2026-11-09' }]} />);
  expect(screen.getByTestId('closure-day-summary-2026-11-10').textContent).toBe('$119.00 counted · $1.00 short');
  expect(screen.getByTestId('closure-day-2026-11-09')).not.toBeNull();
  expect(screen.queryByTestId('closure-day-summary-2026-11-09')).toBeNull();
});

test('CL-3 the foot says how the read stands, and the Open tab has none of it', () => {
  const onMore = vi.fn();
  const list = (filter: 'all' | 'open', read: { status: 'ready' | 'error' | 'loading'; hasMore: boolean }, session = false) => <ClosureList {...props} rows={[]} filter={filter}
    openSessions={session ? 1 : 0} sessionRows={session && <Text>Open session</Text>} read={{ ...read, onMore }} />;
  const { rerender } = render(list('all', { status: 'error', hasMore: false }));
  expect(screen.getByTestId('closures-error').textContent).toBe("Could not load the store's closures");
  expect(screen.queryByTestId('closures-empty')).toBeNull();
  fireEvent.click(screen.getByTestId('closures-retry'));
  rerender(list('all', { status: 'ready', hasMore: true }));
  expect(screen.queryByTestId('closures-empty')).toBeNull();
  fireEvent.click(screen.getByTestId('closures-load-more'));
  expect(onMore).toHaveBeenCalledTimes(2);
  rerender(list('all', { status: 'loading', hasMore: false }, true));
  expect(screen.queryByTestId('closures-none-today')).toBeNull();
  for (const read of [{ status: 'error', hasMore: false }, { status: 'ready', hasMore: true }] as const) {
    rerender(list('open', read));
    expect(screen.queryByTestId(/^closures-(error|retry|load-more)$/)).toBeNull();
    expect(screen.getByTestId('closures-empty').textContent).toBe('No closures in this period');
  }
  rerender(list('all', { status: 'ready', hasMore: false }, true));
  expect(screen.getByTestId('closures-none-today').textContent).toBe('No closures yet today');
});
