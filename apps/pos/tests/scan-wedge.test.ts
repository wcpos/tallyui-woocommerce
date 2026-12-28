import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWedgeDetector, DEFAULT_SCAN_SETTINGS } from '../lib/scan/wedge';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';

const code = '2000000000015';
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('fast digits end with Enter and emit once', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan);
  for (const key of code) { detector.key(key); vi.advanceTimersByTime(5); }
  expect(detector.key('Enter')).toBe(true);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
  vi.advanceTimersByTime(150);
  expect(onScan).toHaveBeenCalledOnce();
});

test('a fast scan consumes its internal space and keeps it in the code', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan);
  for (const key of 'ABC 12345') {
    expect(detector.key(key)).toBe(key === ' ');
    vi.advanceTimersByTime(5);
  }
  expect(detector.key('Enter')).toBe(true);
  expect(onScan).toHaveBeenCalledExactlyOnceWith('ABC 12345');
});

test('a slowly typed code leaves its space alone', () => {
  const detector = createWedgeDetector(vi.fn());
  for (const key of 'ABC 12345') {
    expect(detector.key(key)).toBe(false);
    vi.advanceTimersByTime(100);
  }
});

test('a space passes through as the first key or after a burst times out', () => {
  const detector = createWedgeDetector(vi.fn());
  expect(detector.key(' ')).toBe(false);
  vi.advanceTimersByTime(5);
  detector.key('A');
  vi.advanceTimersByTime(151);
  expect(detector.key(' ')).toBe(false);
});

test('a space after 40 ms passes through by default but is consumed with a 60 ms threshold', () => {
  const fallback = createWedgeDetector(vi.fn());
  const configured = createWedgeDetector(vi.fn(), { getSettings: () => ({ ...DEFAULT_SCAN_SETTINGS, threshold: 60 }) });
  fallback.key('A');
  configured.key('A');
  vi.advanceTimersByTime(40);
  expect(fallback.key(' ')).toBe(false);
  expect(configured.key(' ')).toBe(true);
});

test('fast digits without a terminator emit after 150 ms', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan);
  for (const key of code) { vi.advanceTimersByTime(5); detector.key(key); }
  vi.advanceTimersByTime(149);
  expect(onScan).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
});

test('slow digits are not a scan', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan);
  for (const key of code) { detector.key(key); vi.advanceTimersByTime(100); }
  expect(detector.key('Enter')).toBe(false);
  expect(onScan).not.toHaveBeenCalled();
});

test('seven fast digits are too short', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan);
  for (const key of code.slice(0, 7)) { detector.key(key); vi.advanceTimersByTime(5); }
  expect(detector.key('Enter')).toBe(false);
  expect(onScan).not.toHaveBeenCalled();
});

test('Shift and ArrowDown between digits leave the code unchanged', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan);
  for (const key of code) {
    detector.key(key);
    expect(detector.key('Shift')).toBe(false);
    expect(detector.key('ArrowDown')).toBe(false);
    vi.advanceTimersByTime(5);
  }
  expect(detector.key('Enter')).toBe(true);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
});

test('the hook accepts a document burst and prevents the terminating Enter', () => {
  const onScan = vi.fn();
  renderHook(() => useWedgeScanner(onScan, true));
  for (const key of code) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  document.dispatchEvent(enter);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
  expect(enter.defaultPrevented).toBe(true);
});

test('the hook prevents a scanned space on a focused button but lets a slow space through', () => {
  const onScan = vi.fn();
  renderHook(() => useWedgeScanner(onScan, true));
  const button = document.createElement('button');
  document.body.appendChild(button);
  button.focus();
  const seen: string[] = [];
  const listener = (event: KeyboardEvent) => seen.push(event.key);
  document.addEventListener('keydown', listener);
  try {
    for (const key of [...'ABC 12345', 'Enter']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      if (key === ' ') expect(event.defaultPrevented).toBe(true);
      vi.advanceTimersByTime(5);
    }
    expect(seen).toEqual([...'ABC12345']);
    expect(onScan).toHaveBeenCalledExactlyOnceWith('ABC 12345');

    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(100);
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    button.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false);
    expect(seen).toEqual([...'ABC12345A ']);
  } finally {
    document.removeEventListener('keydown', listener);
    button.remove();
  }
});

test('the hook ignores bursts in an input', () => {
  const onScan = vi.fn();
  renderHook(() => useWedgeScanner(onScan, true));
  const input = document.createElement('input');
  document.body.appendChild(input);
  for (const key of [...code, 'Enter']) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  input.remove();
  vi.advanceTimersByTime(150);
  expect(onScan).not.toHaveBeenCalled();
});

test('the hook ignores bursts while inactive and after unmount', () => {
  const onScan = vi.fn();
  const inactive = renderHook(() => useWedgeScanner(onScan, false));
  for (const key of [...code, 'Enter']) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  expect(onScan).not.toHaveBeenCalled();
  inactive.unmount();
  const active = renderHook(() => useWedgeScanner(onScan, true));
  for (const key of code) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  active.unmount();
  vi.advanceTimersByTime(150);
  for (const key of [...code, 'Enter']) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  expect(onScan).not.toHaveBeenCalled();
});

test('the hook ignores bursts with Ctrl held', () => {
  const onScan = vi.fn();
  renderHook(() => useWedgeScanner(onScan, true));
  for (const key of [...code, 'Enter']) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: true }));
    vi.advanceTimersByTime(5);
  }
  vi.advanceTimersByTime(150);
  expect(onScan).not.toHaveBeenCalled();
});

test('a configured threshold accepts a burst the default refuses', () => {
  const onScan = vi.fn();
  const fallback = createWedgeDetector(onScan);
  for (const key of code) { fallback.key(key); vi.advanceTimersByTime(30); }
  expect(fallback.key('Enter')).toBe(false);
  const configured = createWedgeDetector(onScan, { getSettings: () => ({ ...DEFAULT_SCAN_SETTINGS, threshold: 40 }) });
  for (const key of code) { configured.key(key); vi.advanceTimersByTime(30); }
  expect(configured.key('Enter')).toBe(true);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
});

test('a configured minimum length accepts a four-digit code', () => {
  const onScan = vi.fn();
  const detector = createWedgeDetector(onScan, { getSettings: () => ({ ...DEFAULT_SCAN_SETTINGS, minChars: 4 }) });
  for (const key of '1234') { detector.key(key); vi.advanceTimersByTime(5); }
  expect(detector.key('Enter')).toBe(true);
  expect(onScan).toHaveBeenCalledExactlyOnceWith('1234');
});

test('the prefix and suffix come off before the length check', () => {
  const onScan = vi.fn();
  const settings = { ...DEFAULT_SCAN_SETTINGS, prefix: ']C1', suffix: '#', minChars: 13 };
  const detector = createWedgeDetector(onScan, { getSettings: () => settings });
  for (const key of `]C1${code}#`) { detector.key(key); vi.advanceTimersByTime(5); }
  expect(detector.key('Enter')).toBe(true);
  expect(onScan).toHaveBeenCalledExactlyOnceWith(code);
  settings.minChars = 14;
  for (const key of `]C1${code}#`) { detector.key(key); vi.advanceTimersByTime(5); }
  expect(detector.key('Enter')).toBe(false);
  expect(onScan).toHaveBeenCalledOnce();
});

test('onAttempt reports scan, too short and typing', () => {
  const onAttempt = vi.fn();
  const detector = createWedgeDetector(vi.fn(), { onAttempt });
  for (const key of code) { detector.key(key); vi.advanceTimersByTime(5); }
  detector.key('Enter');
  for (const key of '123') { detector.key(key); vi.advanceTimersByTime(5); }
  detector.key('Enter');
  for (const key of '123') { detector.key(key); vi.advanceTimersByTime(100); }
  detector.key('Enter');
  detector.key('7');
  vi.advanceTimersByTime(150);
  expect(onAttempt.mock.calls.map(([attempt]) => attempt)).toEqual([
    { raw: code, code, avgGapMs: 5, gapsMs: Array(code.length - 1).fill(5), result: 'scan', trailingEnter: true, shiftKeys: 0 },
    { raw: '123', code: '123', avgGapMs: 5, gapsMs: [5, 5], result: 'too_short', trailingEnter: true, shiftKeys: 0 },
    { raw: '123', code: '123', avgGapMs: 100, gapsMs: [100, 100], result: 'typing', trailingEnter: true, shiftKeys: 0 },
    { raw: '7', code: '7', avgGapMs: undefined, gapsMs: [], result: 'typing', trailingEnter: false, shiftKeys: 0 },
  ]);
});

test('an attempt records how it ended and counts Shift keydowns without changing its timing', () => {
  const onAttempt = vi.fn();
  const detector = createWedgeDetector(vi.fn(), { onAttempt });
  const send = (keys: string[], end?: string) => {
    for (const key of keys) { if (key !== 'Shift') vi.advanceTimersByTime(5); expect(detector.key(key)).toBe(false); }
    if (end) detector.key(end); else vi.advanceTimersByTime(150);
  };
  send([...code], 'Enter');
  send([...code], 'Tab');
  send([...code]);
  // v2 analyze-trace.ts:60: a scanner that sends Shift on its own before each capital.
  send(['Shift', 'A', 'B', 'Shift', 'C', ...code, 'Shift'], 'Enter');
  send(['A', 'B', 'C', ...code], 'Enter');
  const attempts = onAttempt.mock.calls.map(([attempt]) => attempt);
  expect(attempts.map(a => [a.trailingEnter, a.shiftKeys])).toEqual([[true, 0], [false, 0], [false, 0], [true, 3], [true, 0]]);
  // Shift never enters the buffer, the gaps or the average: the two bursts differ only in the count.
  expect({ ...attempts[3], shiftKeys: 0 }).toEqual(attempts[4]);
  expect(attempts[3]).toMatchObject({ raw: `ABC${code}`, result: 'scan', avgGapMs: 5 });
});

test('an attempt records each gap between its keys in order', () => {
  const onAttempt = vi.fn();
  const detector = createWedgeDetector(vi.fn(), { onAttempt });
  [5, 30, 12, 0].forEach((gap, i) => { detector.key(String(i + 1)); vi.advanceTimersByTime(gap); });
  detector.key('Enter');
  expect(onAttempt.mock.calls[0][0]).toMatchObject({ raw: '1234', gapsMs: [5, 30, 12] });
});

test('the scanner claimed last owns the wedge until it is released', () => {
  const till = vi.fn();
  const over = vi.fn();
  renderHook(() => useWedgeScanner(till, true));
  const top = renderHook(() => useWedgeScanner(over, true));
  for (const key of [...code, 'Enter']) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  expect(over).toHaveBeenCalledExactlyOnceWith(code);
  expect(till).not.toHaveBeenCalled();
  top.unmount();
  for (const key of [...code, 'Enter']) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(5);
  }
  expect(till).toHaveBeenCalledExactlyOnceWith(code);
  expect(over).toHaveBeenCalledOnce();
});
