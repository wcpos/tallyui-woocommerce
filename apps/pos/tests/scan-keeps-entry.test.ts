import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { initTenderState, tenderReducer, type TenderAction, type TenderKey, type TenderState } from '@tallyui/pos';
import { entryBackTo, useScanKeepsEntry } from '../lib/sale/scan-keeps-entry';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const run = (state: TenderState, actions: TenderAction[]) => actions.reduce(tenderReducer, state);
const keys = (digits: string) => [...digits].map((key): TenderAction => ({ type: 'key', key: key as TenderKey }));
const untouched = initTenderState({ methodId: 'pos_cash', balanceMinor: 1200 });
const percent: TenderAction = { type: 'set-entry-mode', mode: 'percent' };

const ENTRIES: [string, TenderAction[]][] = [
  ['untouched money', []],
  ['untouched money on a reader', [{ type: 'pick-method', methodId: 'card', prefillMinor: 1200, readerId: 'r1', transport: 'usb' }]],
  ['typed money', keys('1000')],
  ['typed 0', [{ type: 'key', key: 'clear' }]],
  ['a cash chip', [{ type: 'set-entry', minor: 2000 }]],
  ['row 14: the chip of a method without change', [{ type: 'set-entry', minor: 1200, share: true }]],
  ['row 13: percent, nothing typed', [percent]],
  ['row 13: percent, 50 typed', [percent, ...keys('50')]],
  ['row 13: percent, 100 typed', [percent, ...keys('100')]],
  ['row 13: percent, 0 typed', [percent, ...keys('0')]],
  ['row 13: percent, the 50 % chip', [percent, { type: 'set-entry', minor: 50 }]],
];
test.each(ENTRIES.flatMap(([name, actions]) => ['4711471147114', '00001234'].map(code => ({ name, actions, code }))))(
  'entryBackTo: $name, after the digits of $code', ({ actions, code }) => {
    const before = run(untouched, actions);
    const after = run(run(before, keys(code)), entryBackTo(before));
    expect(after).toEqual(before);
    expect(run(after, keys('7'))).toEqual(run(before, keys('7')));
  });

test('entryBackTo does nothing where digits change nothing', () => {
  expect(entryBackTo(run(untouched, keys('1000000000')))).toEqual([]);
  expect(entryBackTo(initTenderState({ methodId: null, balanceMinor: 1200 }))).toEqual([]);
  expect(entryBackTo(run(untouched, [{ type: 'request-cancel' }]))).toEqual([]);
});

/** The hook under a pane that takes every digit. `press` gives the key's own time stamp, and the clock when its handler runs. */
function mountHook() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 0 });
  const dispatch = vi.fn<(action: TenderAction) => void>();
  const hook = renderHook(() => useScanKeepsEntry(action => dispatch(action)));
  const press = (key: string, stamp: number, clock = stamp) => {
    vi.advanceTimersByTime(clock - Date.now());
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: stamp });
    document.body.dispatchEvent(event);
    if (/^[0-9]$/.test(key)) hook.result.current(untouched, key as TenderKey);
    return event;
  };
  return { ...hook, dispatch, press };
}

test('a slow redraw after the first digit does not make that digit a hand\'s', () => {
  const { dispatch, press } = mountHook();
  // Nine digits: the eight after the first are a whole code by themselves.
  [...'000012345'].forEach((key, i) => press(key, i * 5, i === 0 ? 0 : 80 + i * 5));
  expect(press('Enter', 45, 125).defaultPrevented).toBe(true);
  expect(dispatch.mock.calls.map(([action]) => action)).toEqual(entryBackTo(untouched));
});

test('one listener per mount, the same function every render, and an unmount during a scan leaves no timer', () => {
  const add = vi.spyOn(window, 'addEventListener');
  const { result, rerender, unmount, dispatch, press } = mountHook();
  const first = result.current;
  rerender();
  expect(result.current).toBe(first);
  expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
  add.mockRestore();
  [...'00001234'].forEach((key, i) => press(key, i * 5));
  expect(vi.getTimerCount()).toBe(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(dispatch).not.toHaveBeenCalled();
});
