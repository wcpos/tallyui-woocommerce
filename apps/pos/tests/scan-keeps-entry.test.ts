import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { TenderKey } from '@tallyui/pos';
import { useHeldDigits } from '../lib/sale/scan-keeps-entry';
import { WEDGE_END_OF_SCAN_MS } from '../lib/scan/wedge';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/**
 * The hook under a pane that hands over every digit and Backspace. `press` gives the key's own time stamp, and the clock
 * when its handler runs. `entered` is what reached the amount so far.
 */
function mountHook() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 0 });
  const entered: string[] = [];
  const hook = renderHook(({ name }) => useHeldDigits(key => entered.push(name + key)), { initialProps: { name: '' } });
  const until = (clock: number) => { vi.advanceTimersByTime(clock - Date.now()); };
  const press = (key: string, stamp: number, { clock = stamp, repeat = false } = {}) => {
    until(clock);
    const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: stamp });
    document.body.dispatchEvent(event);
    if (/^([0-9]|Backspace)$/.test(key)) hook.result.current(key.toLowerCase() as TenderKey, repeat);
    return event;
  };
  return { ...hook, entered, until, press };
}

test('a digit with 50 ms after it is a hand\'s; with 49 ms before the next, both wait for the end of the burst', () => {
  const { entered, until, press } = mountHook();
  press('5', 0);
  until(49);
  expect(entered).toEqual([]);
  until(50);
  expect(entered).toEqual(['5']);
  press('1', 1000);
  press('2', 1049);
  until(1049 + WEDGE_END_OF_SCAN_MS - 1);
  expect(entered).toEqual(['5']);
  until(1049 + WEDGE_END_OF_SCAN_MS);
  expect(entered).toEqual(['5', '1', '2']);
});

test('the gap is the one between the time stamps, not between the handlers', () => {
  const { entered, press } = mountHook();
  press('5', 0, { clock: 30 });
  press('6', 60);
  expect(entered).toEqual(['5']);
});

test.each([
  { name: 'eight digits', code: '00001234', prevented: true, after: [] },
  { name: 'eight letters, no digit held', code: 'ABCDEFGH', prevented: true, after: [] },
  { name: 'seven digits', code: '0001234', prevented: false, after: [...'0001234'] },
])('Enter after $name 5 ms apart', ({ code, prevented, after }) => {
  const { entered, until, press } = mountHook();
  [...code].forEach((key, i) => press(key, i * 5));
  expect(entered).toEqual([]);
  expect(press('Enter', 40).defaultPrevented).toBe(prevented);
  expect(entered).toEqual(after);
  until(1000);
  expect(entered).toEqual(after);
});

test('a Backspace and a repeated key let the held digits in first, in order and at once', () => {
  const { entered, press } = mountHook();
  press('1', 0);
  press('2', 10);
  press('Backspace', 20);
  expect(entered).toEqual(['1', '2', 'backspace']);
  press('3', 30);
  expect(entered).toHaveLength(3);
  press('3', 40, { repeat: true });
  expect(entered).toEqual(['1', '2', 'backspace', '3', '3']);
});

test('a scanner set slower than a hand: the threshold is how long a digit waits', () => {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ threshold: 120 }) });
  const { entered, until, press } = mountHook();
  [...'00001234'].forEach((key, i) => press(key, i * 100));
  until(1000);
  expect(entered).toEqual([]);
  press('5', 2000);
  until(2119);
  expect(entered).toEqual([]);
  until(2120);
  expect(entered).toEqual(['5']);
});

test('one listener per mount, the same function every render, and the latest `enter`', () => {
  const add = vi.spyOn(window, 'addEventListener');
  const { result, rerender, entered, until, press } = mountHook();
  const first = result.current;
  press('5', 0);
  rerender({ name: 'new ' });
  expect(result.current).toBe(first);
  expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
  add.mockRestore();
  until(50);
  expect(entered).toEqual(['new 5']);
});

test.each(['5', '0001234'])('an unmount after %s leaves no timer and lets nothing in', digits => {
  const { entered, unmount, press } = mountHook();
  [...digits].forEach((key, i) => press(key, i * 5));
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(entered).toEqual([]);
});
