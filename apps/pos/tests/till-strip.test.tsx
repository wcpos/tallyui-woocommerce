import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import type { Closure } from '@tallyui/pos';
import { TillStrip } from '../components/till-strip';
import { useRegister } from '../lib/register/register-context';
import { CARD_CLASSES, classesOf } from './classes-of';

vi.mock('../lib/register/register-context', () => ({ useRegister: vi.fn() }));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.mocked(useRegister).mockReset(); vi.mocked(ReactNative.useWindowDimensions).mockRestore?.(); });

let closure: Closure;

beforeEach(() => {
  // Midday of the real day: a closure made now still reads Today when the run crosses midnight.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
  closure = {
    id: 'closure-1', number: 1, closed_at: new Date().toISOString(), closed_by: '2',
    expected: { cash: 10300 }, counted: { cash: 10200 }, variance: { cash: -100 }, breakdowns: {},
  } as unknown as Closure;
});

function register(state: { enabled?: boolean; status?: 'open' | 'closed'; lastClosure?: Closure | null; blind?: boolean; registerName?: string | null }) {
  const { enabled = true, status, lastClosure = null, blind = false, registerName = null } = state;
  vi.mocked(useRegister).mockReturnValue({
    enabled, blind, lastClosure, movements: [], expected: { cash: 10000 }, registerName,
    session: status ? { id: 'session-1', status, opened_at_gmt: new Date().toISOString(), opened_by: '2', counted_float_minor: 10000 } : null,
  } as unknown as ReturnType<typeof useRegister>);
}

function strip() {
  const handlers = { onPrintXReport: vi.fn(), onReprint: vi.fn(), onOpenClosure: vi.fn() };
  render(<TillStrip orders={null} currency="USD" locale="en-US" resolveCashierName={id => id === '2' ? 'Paul' : id} {...handlers} />);
  return handlers;
}

test('an open session offers Print X-report, which asks for the X print', () => {
  register({ status: 'open', lastClosure: closure });
  const handlers = strip();
  expect(screen.queryByTestId('till-reprint')).toBeNull();
  const button = screen.getByTestId('till-xreport');
  expect(button.textContent).toBe('Print X-report');
  fireEvent.click(button);
  expect(handlers.onPrintXReport).toHaveBeenCalledTimes(1);
  expect(handlers.onReprint).not.toHaveBeenCalled();
});

test("Print X-report and Print closure lead with v2's printer icon (till-strip.tsx `<Icon name=\"print\" />`)", () => {
  register({ status: 'open', lastClosure: closure });
  strip();
  const xreport = screen.getByTestId('till-xreport');
  expect(xreport.firstElementChild).toBe(screen.getByTestId('till-xreport-icon'));
  expect(screen.getByTestId('till-xreport-icon').compareDocumentPosition(within(xreport).getByText('Print X-report')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  cleanup();
  register({ status: 'closed', lastClosure: closure });
  strip();
  expect(screen.getByTestId('till-reprint').firstElementChild).toBe(screen.getByTestId('till-reprint-icon'));
});

test('a closed till with a last closure offers Print closure for that closure', () => {
  register({ status: 'closed', lastClosure: closure });
  const handlers = strip();
  expect(screen.queryByTestId('till-xreport')).toBeNull();
  const button = screen.getByTestId('till-reprint');
  expect(button.textContent).toBe('Print closure');
  fireEvent.click(button);
  expect(handlers.onReprint).toHaveBeenCalledWith(closure);
  expect(handlers.onPrintXReport).not.toHaveBeenCalled();
});

test('a till with no session and no closure, or no register binding, shows no actions', () => {
  register({});
  strip();
  expect(screen.queryByTestId('till-actions')).toBeNull();
  cleanup();
  register({ enabled: false, status: 'open', lastClosure: closure });
  strip();
  expect(screen.getByTestId('till-title').textContent).toContain('No register on this device');
  expect(screen.queryByTestId('till-actions')).toBeNull();
});

test('the title names the bound register, as v2 till-strip.tsx does', () => {
  register({ status: 'open', registerName: 'Front Counter' });
  strip();
  expect(screen.getByTestId('till-name').textContent).toBe('Front Counter');
});

test('with no register name the title reads the last closure\'s register, then This till', () => {
  register({ status: 'closed', lastClosure: { ...closure, breakdowns: { register_name: 'Back till' } } as unknown as Closure });
  strip();
  expect(screen.getByTestId('till-name').textContent).toBe('Back till');
  cleanup();
  register({ status: 'open' });
  strip();
  expect(screen.getByTestId('till-name').textContent).toBe('This till');
});

test('a blind cashier gets no X-report, as on the session card', () => {
  register({ status: 'open', blind: true });
  strip();
  expect(screen.queryByTestId('till-xreport')).toBeNull();
});

test('a blind cashier gets no Print closure either, and still opens the closures', () => {
  register({ status: 'closed', lastClosure: closure, blind: true });
  render(<TillStrip orders={null} currency="USD" locale="en-US" resolveCashierName={id => id} onReprint={vi.fn()} onOpenClosures={vi.fn()} />);
  expect(screen.queryByTestId('till-reprint')).toBeNull();
  expect(screen.getByTestId('till-closures')).not.toBeNull();
});

test('the last closure line is a button that opens that closure, with its text unchanged', () => {
  register({ status: 'closed', lastClosure: closure });
  const handlers = strip();
  const line = screen.getByTestId('till-last-closure');
  expect(line.getAttribute('role')).toBe('button');
  expect(line.textContent).toMatch(/^Last closure #1 · Today \d{2}:\d{2} · \$1\.00 short$/);
  fireEvent.click(line);
  expect(handlers.onOpenClosure).toHaveBeenCalledWith(closure);
});

test('without onOpenClosure the last closure line is plain text', () => {
  register({ status: 'closed', lastClosure: closure });
  render(<TillStrip orders={null} currency="USD" locale="en-US" resolveCashierName={id => id} />);
  expect(screen.getByTestId('till-last-closure').getAttribute('role')).toBeNull();
});

// v2 reports/till-strip.tsx: wide, one `flex-row items-center gap-5` row; under 1024 (`useRoomy`) the equation drops below.
const at = (width: number) => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
const inRow = (testID: string) => within(screen.getByTestId('till-row')).queryByTestId(testID) !== null;

test('at 1280 the title, equation and actions share one row that never wraps', () => {
  at(1280);
  register({ status: 'open' });
  strip();
  expect(classesOf('till-row')).toEqual(expect.arrayContaining(['flex-row', 'items-center', 'gap-5']));
  expect(classesOf('till-row')).not.toContain('flex-wrap');
  expect(classesOf('till-title')).toEqual(expect.arrayContaining(['min-w-0', 'flex-1']));
  expect(classesOf('till-equation')).toEqual(expect.arrayContaining(['flex-1', 'flex-row', 'flex-wrap', 'justify-center']));
  expect(classesOf('till-actions')).not.toContain('flex-wrap');
  expect(['till-title', 'till-equation', 'till-actions'].map(inRow)).toEqual([true, true, true]);
  // The chip reads its label over its amount, as v2's does.
  expect(classesOf('till-term-float')).not.toContain('flex-row');
});

test('under 1024 the equation drops below the row; a phone stacks a ledger over the actions', () => {
  at(900);
  register({ status: 'open' });
  strip();
  expect(['till-title', 'till-equation', 'till-actions'].map(inRow)).toEqual([true, false, true]);
  cleanup();
  at(500);
  strip();
  expect(screen.queryByTestId('till-row')).toBeNull();
  expect(classesOf('till-term-float')).toEqual(expect.arrayContaining(['flex-1', 'flex-row']));
  expect(screen.getByTestId('till-ledger')).toBeTruthy();
  expect(classesOf('till-actions')).toContain('justify-between');
});

test('the strip is v2\'s Card: the card fill on the page, its border and radius (till-strip.tsx:380)', () => {
  at(1280);
  register({ status: 'open' });
  strip();
  expect(classesOf('reports-till')).toEqual(expect.arrayContaining([...CARD_CLASSES, 'border-border', 'p-4']));
});
