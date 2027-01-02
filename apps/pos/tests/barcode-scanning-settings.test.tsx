import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import * as ReactNative from 'react-native';
import { PortalHost } from '@tallyui/primitives';
import { addScannerProfileCollection } from '@tallyui/pos';
import { BarcodeScanningSettings } from '../components/settings/barcode-scanning-settings';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { readScanSettings, SCAN_SETTINGS_KEY, writeScanSettings } from '../lib/scan/scan-settings';
import { readScanSoundSettings, SCAN_SOUND_KEY, writeScanSoundSettings } from '../lib/scan/scan-sound';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { installFakeAudio, tones } from './fake-audio-context';
import { memoryStorage } from './memory-storage';
import { classesOf } from './classes-of';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function burst(keys: string, gapMs: number) {
  act(() => {
    for (const key of [...keys, 'Enter']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(gapMs);
    }
  });
}

function value(testID: string): string {
  return (screen.getByTestId(testID) as HTMLInputElement).value;
}

test('stored settings fall back to the v2 defaults field by field', () => {
  expect(readScanSettings()).toEqual({ threshold: 24, minChars: 8, prefix: '', suffix: '' });
  localStorage.setItem(SCAN_SETTINGS_KEY, JSON.stringify({ threshold: -1, minChars: 4, prefix: 5, suffix: '#' }));
  expect(readScanSettings()).toEqual({ threshold: 24, minChars: 4, prefix: '', suffix: '#' });
  localStorage.setItem(SCAN_SETTINGS_KEY, 'not json');
  expect(readScanSettings()).toEqual({ threshold: 24, minChars: 8, prefix: '', suffix: '' });
});

test('the page shows the four Scanning rows with the v2 defaults', () => {
  render(<BarcodeScanningSettings />);
  expect(screen.getByTestId('screen-settings-barcode-scanning')).not.toBeNull();
  for (const text of [
    'Scanning', 'Barcode Average Time Input Threshold (ms)', 'Barcode Minimum Length',
    'Barcode Scanner Prefix', 'Barcode Scanner Suffix', 'Barcode Scanning Test',
  ]) expect(screen.getByText(text)).not.toBeNull();
  expect(value('settings-barcode-threshold')).toBe('24');
  expect(value('settings-barcode-min-chars')).toBe('8');
  expect(value('settings-barcode-prefix')).toBe('');
  expect(value('settings-barcode-suffix')).toBe('');
});

test('each change saves for this device at once, and a non-number is not saved', () => {
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '40' } });
  fireEvent.change(screen.getByTestId('settings-barcode-min-chars'), { target: { value: '4' } });
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: ']C1' } });
  fireEvent.change(screen.getByTestId('settings-barcode-suffix'), { target: { value: '#' } });
  expect(JSON.parse(localStorage.getItem(SCAN_SETTINGS_KEY)!)).toEqual({ threshold: 40, minChars: 4, prefix: ']C1', suffix: '#' });
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '4x' } });
  expect(readScanSettings().threshold).toBe(40);
  expect(value('settings-barcode-threshold')).toBe('4x');
});

test('the page reopens with the saved values', () => {
  writeScanSettings({ threshold: 50, prefix: 'X' });
  render(<BarcodeScanningSettings />);
  expect(value('settings-barcode-threshold')).toBe('50');
  expect(value('settings-barcode-prefix')).toBe('X');
  expect(value('settings-barcode-min-chars')).toBe('8');
});

test("the test values are v2's filled, read-only mono boxes, empty before a scan", () => {
  render(<BarcodeScanningSettings />);
  // v2 test-panel.tsx:143-169: Input className="bg-accent font-mono", read-only, no dash before a scan.
  for (const id of ['barcode-test-keys', 'barcode-test-detected']) {
    expect(value(id)).toBe('');
    expect((screen.getByTestId(id) as HTMLInputElement).readOnly).toBe(true);
    expect(classesOf(id)).toContain('font-mono');
    expect(classesOf(`${id}-box`)).toContain('bg-accent');
  }
});

test('the test panel shows a passing scan, then a too-short code', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  // The pre-attempt copy is the timing chart's (v2 settings.barcode_test_chart_empty), so no verdict yet.
  expect(screen.queryByTestId('barcode-test-verdict')).toBeNull();
  expect(screen.queryByTestId('barcode-test-result')).toBeNull();
  burst('2000000000015', 5);
  expect(value('barcode-test-keys')).toBe('2000000000015');
  expect(value('barcode-test-detected')).toBe('2000000000015');
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
  expect(screen.getByTestId('barcode-test-verdict').textContent).toBe('Detected as a scan → 2000000000015');
  burst('123', 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('too short');
  expect(value('barcode-test-detected')).toBe('');
  // v2 analyze-trace.ts:54: a too-short code is a detected scan, so it reads as one; the fix is the notice below.
  expect(screen.getByTestId('barcode-test-verdict').textContent).toBe('Detected as a scan → 123');
  expect(classesOf('barcode-test-verdict')).toEqual(expect.arrayContaining(['text-base', 'font-medium']));
  expect(screen.getByTestId('barcode-test-scan-check')).not.toBeNull();
  expect(screen.getByTestId('barcode-test-scan-detail').textContent).toBe('Average keystroke gap 5ms, under the 24ms threshold');
  expect(screen.getByTestId('barcode-test-suggestion-lower-min-chars-title').textContent)
    .toBe('Lower minimum length to 3 — this code is 3 characters');
});

test('the test panel shows typing, and a saved prefix applies to the next scan', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  burst('abc', 100);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('typing');
  expect(screen.getByTestId('barcode-test-verdict').textContent).toBe('Treated as typing (average gap 100ms) — correctly ignored');
  expect(value('barcode-test-detected')).toBe('');
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: ']C1' } });
  burst(']C12000000000015', 5);
  expect(value('barcode-test-keys')).toBe(']C12000000000015');
  expect(value('barcode-test-detected')).toBe('2000000000015');
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
});

test('a scan shows the check, then the average gap under the current threshold', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '40' } });
  burst('2000000000015', 7);
  expect(screen.getByTestId('barcode-test-verdict').textContent).toBe('Detected as a scan → 2000000000015');
  expect(classesOf('barcode-test-verdict')).toEqual(expect.arrayContaining(['text-base', 'font-medium']));
  expect(screen.getByTestId('barcode-test-scan-check')).not.toBeNull();
  expect(screen.getByTestId('barcode-test-scan-detail').textContent).toBe('Average keystroke gap 7ms, under the 40ms threshold');
  expect(classesOf('barcode-test-scan-detail')).toEqual(expect.arrayContaining(['text-muted-foreground', 'text-xs']));
  // Gaps of 7ms, then a last one of 8ms, fold to 7.5ms: shown rounded, as v2's Math.round.
  act(() => {
    for (const key of '2000000000015') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(7);
    }
    vi.advanceTimersByTime(1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '9', bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  expect(screen.getByTestId('barcode-test-scan-detail').textContent).toBe('Average keystroke gap 8ms, under the 40ms threshold');
});

test('typing shows no scan detail', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  expect(screen.queryByTestId('barcode-test-scan-detail')).toBeNull();
  burst('abc', 100);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('typing');
  expect(screen.queryByTestId('barcode-test-scan-detail')).toBeNull();
  expect(screen.queryByTestId('barcode-test-scan-check')).toBeNull();
});

// One burst whose key gaps fold to a fraction: `gapMs` between the keys, `lastGapMs` before the last one.
function unevenBurst(keys: string, gapMs: number, lastGapMs: number) {
  act(() => {
    [...keys].forEach((key, i) => {
      if (i > 0) vi.advanceTimersByTime(i === keys.length - 1 ? lastGapMs : gapMs);
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
}

// One burst with these gaps between its keys, in order.
function timedBurst(keys: string, gapsMs: number[]) {
  act(() => {
    [...keys].forEach((key, i) => {
      if (i > 0) vi.advanceTimersByTime(gapsMs[i - 1]);
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
}

function chartBars(): HTMLElement[] {
  return screen.queryAllByTestId(/^barcode-test-chart-bar-\d+$/);
}

function amberBars(): number[] {
  return chartBars().map((_, i) => i).filter(i => classesOf(`barcode-test-chart-bar-${i}`).includes('bg-warning'));
}

test("the timing chart shows v2's empty copy before any attempt", () => {
  render(<BarcodeScanningSettings />);
  // v2 core.json settings.barcode_test_chart_empty.
  expect(screen.getByTestId('barcode-test-chart').textContent).toBe('Scan into this page to see keystroke timing');
  expect(chartBars()).toEqual([]);
  expect(screen.queryByTestId('barcode-test-chart-legend')).toBeNull();
  expect(screen.queryByTestId('barcode-test-verdict')).toBeNull();
});

test('the timing chart draws a bar per gap in order and flags gaps over the threshold amber', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  timedBurst('1234', [10, 40, 10]);
  // v2 test-panel.tsx:35-81: a bar per gap, bg-warning when gap > threshold, bg-primary otherwise.
  expect(chartBars().map(bar => bar.getAttribute('data-testid'))).toEqual(
    ['barcode-test-chart-bar-0', 'barcode-test-chart-bar-1', 'barcode-test-chart-bar-2']);
  expect([0, 1, 2].map(i => screen.getByTestId(`barcode-test-chart-gap-${i}`).textContent)).toEqual(['10', '40', '10']);
  expect(amberBars()).toEqual([1]);
  expect(classesOf('barcode-test-chart-bar-0')).toContain('bg-primary');
  expect(classesOf('barcode-test-chart-bar-2')).toContain('bg-primary');
  expect(screen.getByTestId('barcode-test-chart').textContent).toContain('—');
  expect(screen.getByTestId('barcode-test-chart-threshold')).not.toBeNull();
});

test('the chart legend names the threshold, and a new threshold redraws the flags', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  timedBurst('1234', [10, 40, 10]);
  // v2 core.json settings.barcode_test_chart_threshold.
  expect(screen.getByTestId('barcode-test-chart-legend').textContent).toBe('Dashed line = your 24ms threshold — amber bars exceed it');
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '50' } });
  expect(amberBars()).toEqual([]);
  expect(screen.getByTestId('barcode-test-chart-legend').textContent).toBe('Dashed line = your 50ms threshold — amber bars exceed it');
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '5' } });
  expect(amberBars()).toEqual([0, 1, 2]);
});

function historyRow(index: number): string | null {
  return screen.queryByTestId(`barcode-test-history-row-${index}`)?.textContent ?? null;
}

test('no Recent attempts before the first attempt', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  expect(screen.queryByTestId('barcode-test-history')).toBeNull();
  expect(screen.queryByText('Recent attempts')).toBeNull();
  burst('2000000000015', 5);
  expect(screen.getByTestId('barcode-test-history').textContent).toContain('Recent attempts');
  expect(historyRow(0)).toBe('2000000000015scan5ms');
});

test('Recent attempts lists each attempt newest first with its badge and gap', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  // Gaps of 7ms, then 8ms, fold to 7.5ms: shown rounded, as v2's Math.round.
  unevenBurst('2000000000015', 7, 8);
  burst('123', 5);
  burst('abc', 100);
  expect(historyRow(0)).toBe('abctyping100ms');
  expect(historyRow(1)).toBe('123too short5ms');
  expect(historyRow(2)).toBe('2000000000015scan8ms');
  expect(historyRow(3)).toBeNull();
  expect(classesOf('barcode-test-history-row-0')).toEqual(expect.arrayContaining(['flex-row', 'p-3']));
});

test('a burst of only the saved prefix lists its raw keys as too short', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: ']C1' } });
  // The prefix comes off and leaves no code, so the row falls back to the raw keys, not a dash.
  burst(']C1', 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('too short');
  expect(historyRow(0)).toBe(']C1too short5ms');
});

test('an attempt with no gap shows a dash for its gap', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  burst('a', 5);
  expect(historyRow(0)).toBe('atyping—');
});

test('a sixth attempt drops the oldest', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  for (const key of ['a', 'b', 'c', 'd', 'e']) burst(key, 5);
  expect(historyRow(4)).toBe('atyping—');
  burst('f', 5);
  expect([0, 1, 2, 3, 4].map(historyRow)).toEqual(['ftyping—', 'etyping—', 'dtyping—', 'ctyping—', 'btyping—']);
  expect(historyRow(5)).toBeNull();
});

test('a test scan never reaches the till underneath', () => {
  vi.useFakeTimers();
  const till = vi.fn();
  renderHook(() => useWedgeScanner(till, true));
  render(<BarcodeScanningSettings />);
  burst('2000000000015', 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
  expect(till).not.toHaveBeenCalled();
});

test('Sound sits between Scanning and the Test, off by default with no options', () => {
  render(<BarcodeScanningSettings />);
  const titles = ['Scanning', 'Sound', 'Barcode Scanning Test'].map(title => screen.getByText(title));
  expect(titles[0].compareDocumentPosition(titles[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(titles[1].compareDocumentPosition(titles[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByTestId('settings-barcode-sound-group')).not.toBeNull();
  expect(screen.getByText('Play a sound on scan')).not.toBeNull();
  expect(screen.getByTestId('settings-barcode-sound').getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByTestId('scan-sound-options')).toBeNull();
});

test('turning Sound on shows the themes, volume and switches, and a theme saves for this device', () => {
  render(<BarcodeScanningSettings />);
  fireEvent.click(screen.getByTestId('settings-barcode-sound'));
  expect(screen.getByTestId('scan-sound-options')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(SCAN_SOUND_KEY)!).enabled).toBe(true);
  for (const text of [
    'Sound theme', 'Classic', 'Bright rising blip / low buzz', 'Checkout', 'Supermarket-style flat beep / double low tone',
    'Soft', 'Gentle chime / muted knock — for quiet shops', 'Volume', 'Success sound', 'Failure sound',
  ]) expect(screen.getByText(text)).not.toBeNull();
  for (const theme of ['classic', 'checkout', 'soft']) {
    expect(screen.getByTestId(`sound-preview-success-${theme}`).getAttribute('aria-label')).toBe('Preview success sound');
    expect(screen.getByTestId(`sound-preview-failure-${theme}`).getAttribute('aria-label')).toBe('Preview failure sound');
  }
  expect(screen.getByTestId('settings-barcode-sound-volume')).not.toBeNull();
  expect(screen.getByTestId('sound-preview-volume')).not.toBeNull();
  expect(screen.getByTestId('sound-theme-classic').getAttribute('aria-checked')).toBe('true');
  expect(screen.getByTestId('settings-barcode-sound-success').getAttribute('aria-checked')).toBe('true');
  expect(screen.getByTestId('settings-barcode-sound-failure').getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByTestId('sound-theme-soft'));
  expect(screen.getByTestId('sound-theme-soft').getAttribute('aria-checked')).toBe('true');
  expect(readScanSoundSettings()).toEqual({ enabled: true, theme: 'soft', volume: 0.15, success: true, failure: true });
});

test('a preview plays its row theme even with that kind switched off', () => {
  installFakeAudio();
  writeScanSoundSettings({ enabled: true, success: false, failure: false });
  render(<BarcodeScanningSettings />);
  fireEvent.click(screen.getByTestId('sound-preview-success-soft'));
  expect(tones()).toEqual(['sine 660', 'sine 990']);
  installFakeAudio();
  fireEvent.click(screen.getByTestId('sound-preview-failure-checkout'));
  expect(tones()).toEqual(['square 240', 'square 240']);
});

test('the sections sit flat on the page: Scanning first, every later section under a rule', () => {
  render(<BarcodeScanningSettings />);
  expect(classesOf('settings-barcode-scanning-group')).not.toContain('border-t');
  for (const id of ['settings-barcode-sound-group', 'barcode-input-sources', 'settings-barcode-test']) {
    expect(classesOf(id)).toEqual(expect.arrayContaining(['border-t', 'pt-4']));
  }
  expect(classesOf('settings-barcode-scanning-group')).not.toContain('rounded-lg');
  expect(classesOf('settings-barcode-sound-group')).not.toContain('rounded-lg');
});

test("each Scanning row is v2's muted key in the 256 / 288 column, with its field in the value column", () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<BarcodeScanningSettings />);
  for (const [row, label] of [
    ['settings-barcode-threshold-row', 'Barcode Average Time Input Threshold (ms)'],
    ['settings-barcode-min-chars-row', 'Barcode Minimum Length'],
    ['settings-barcode-prefix-row', 'Barcode Scanner Prefix'],
    ['settings-barcode-suffix-row', 'Barcode Scanner Suffix'],
  ]) {
    expect(screen.getByTestId(`${row}-label`).textContent).toBe(label);
    expect(classesOf(`${row}-label`)).toEqual(expect.arrayContaining(['text-muted-foreground', 'text-sm']));
  }
  expect(classesOf('settings-barcode-threshold-row-key')).toEqual(expect.arrayContaining(['w-64', 'lg:w-72']));
  expect(screen.getByTestId('settings-barcode-threshold-row').contains(screen.getByTestId('settings-barcode-threshold'))).toBe(true);
});

test('the Sound options are indented rows under Play a sound on scan', () => {
  writeScanSoundSettings({ enabled: true });
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  render(<BarcodeScanningSettings />);
  expect(classesOf('settings-barcode-sound-row-key')).not.toContain('pl-4');
  for (const id of ['settings-barcode-sound-volume-row', 'settings-barcode-sound-success-row', 'settings-barcode-sound-failure-row']) {
    expect(classesOf(`${id}-key`)).toContain('pl-4');
  }
  expect(classesOf('settings-barcode-sound-theme-row-label')).toContain('pl-4');
  expect(classesOf('settings-barcode-sound-theme-row')).not.toContain('pl-4');
  const volume = screen.getByTestId('settings-barcode-sound-volume-row');
  expect(volume.contains(screen.getByTestId('settings-barcode-sound-volume'))).toBe(true);
  expect(volume.contains(screen.getByTestId('sound-preview-volume'))).toBe(true);
});

test('Scanner sits between Sound and the Test, with the keyboard copy', () => {
  render(<BarcodeScanningSettings />);
  const titles = ['Sound', 'Scanner', 'Barcode Scanning Test'].map(title => screen.getByText(title));
  expect(titles[0].compareDocumentPosition(titles[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(titles[1].compareDocumentPosition(titles[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByTestId('barcode-input-sources-description').textContent).toBe('Almost all barcode scanners pair as a Bluetooth or USB keyboard. Pair it in your device’s settings, then scan into the POS — the app recognises the scan automatically.');
  expect(screen.getByTestId('scanner-no-setup-needed').textContent).toBe('No setup needed for most scanners.');
  expect(screen.getByTestId('barcode-input-sources').textContent).not.toContain('WCPOS');
});

// One burst of these keys `gapMs` apart, ended by `end` (Enter, Tab) or, with none, by the 150ms end-of-scan timer.
function keyBurst(keys: string[], gapMs: number, end?: string) {
  act(() => {
    keys.forEach((key, i) => {
      if (i > 0 && key !== 'Shift') vi.advanceTimersByTime(gapMs);
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    if (end) document.dispatchEvent(new KeyboardEvent('keydown', { key: end, bubbles: true, cancelable: true }));
    else vi.advanceTimersByTime(150);
  });
}

test('a near-miss typing attempt reads as a warning notice, and a slower one stays correctly ignored', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '20' } });
  burst('2000000000015', 30);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('typing');
  expect(screen.getByTestId('barcode-test-near-miss-title').textContent)
    .toBe('Treated as typing — average gap 30ms is above your 20ms threshold');
  expect(classesOf('barcode-test-near-miss')).toEqual(expect.arrayContaining(['border-warning/45', 'bg-warning/15']));
  expect(screen.queryByTestId('barcode-test-verdict')).toBeNull();
  // v2 test-panel.tsx:247: the Raise threshold suggestion still follows the warning.
  expect(screen.getByTestId('barcode-test-suggestion-raise-threshold')).not.toBeNull();
  burst('2000000000015', 70);
  expect(screen.getByTestId('barcode-test-verdict').textContent).toBe('Treated as typing (average gap 70ms) — correctly ignored');
  expect(screen.queryByTestId('barcode-test-near-miss')).toBeNull();
});

test('an attempt ended by Enter notes the trailing Enter; the timer or Tab adds nothing', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  keyBurst([...'2000000000015'], 5, 'Enter');
  expect(screen.getByTestId('barcode-test-trailing-enter').textContent).toBe('Trailing Enter detected and ignored — no suffix needed');
  expect(classesOf('barcode-test-trailing-enter')).toEqual(expect.arrayContaining(['text-muted-foreground', 'text-xs']));
  keyBurst([...'2000000000015'], 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
  expect(screen.queryByTestId('barcode-test-trailing-enter')).toBeNull();
  keyBurst([...'2000000000015'], 5, 'Tab');
  expect(screen.getAllByTestId(/^barcode-test-history-row-\d+$/)).toHaveLength(3);
  expect(screen.queryByTestId('barcode-test-trailing-enter')).toBeNull();
});

test('two separate Shift keydowns show the Shift-mangled notice; one shows nothing', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  keyBurst(['Shift', 'A', 'Shift', 'B', ...'000000015'], 5, 'Enter');
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
  expect(value('barcode-test-detected')).toBe('AB000000015');
  expect(screen.getByTestId('barcode-test-shift-mangled-title').textContent).toBe('Scanner is sending Shift as separate keys');
  expect(screen.getByTestId('barcode-test-shift-mangled-description').textContent).toBe('Reconfigure it to a US-keyboard / no-modifier mode.');
  expect(classesOf('barcode-test-shift-mangled')).toEqual(expect.arrayContaining(['border-warning/45', 'bg-warning/15']));
  keyBurst(['Shift', 'A', 'B', ...'000000015'], 5, 'Enter');
  expect(screen.getAllByTestId(/^barcode-test-history-row-\d+$/)).toHaveLength(2);
  expect(screen.queryByTestId('barcode-test-shift-mangled')).toBeNull();
});

test('Troubleshooting guide sits after Recent attempts and opens the test-panel docs', () => {
  vi.useFakeTimers();
  const open = vi.spyOn(ReactNative.Linking, 'openURL').mockResolvedValue(true);
  render(<BarcodeScanningSettings />);
  expect(screen.getByTestId('barcode-test-docs-link').textContent).toBe('Troubleshooting guide');
  burst('2000000000015', 5);
  const link = screen.getByTestId('barcode-test-docs-link');
  expect(screen.getByTestId('settings-barcode-test').contains(link)).toBe(true);
  expect(screen.getByTestId('barcode-test-history').compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith('https://docs.wcpos.com/hardware/scanners/setup-wizard#test-panel');
});

test('Scanner setup guide opens the scanner docs', () => {
  const open = vi.spyOn(ReactNative.Linking, 'openURL').mockResolvedValue(true);
  render(<BarcodeScanningSettings />);
  const link = screen.getByTestId('scanner-setup-guide-link');
  expect(link.textContent).toBe('Scanner setup guide');
  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith('https://docs.wcpos.com/hardware/scanners/setup-wizard');
});

function suggestion(kind: string): string | null {
  return screen.queryByTestId(`barcode-test-suggestion-${kind}-title`)?.textContent ?? null;
}

test('a fast burst under the minimum length offers lower-min-chars, and Apply sets Min length', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  burst('12', 5);
  expect(suggestion('lower-min-chars')).toBe('Lower minimum length to 2 — this code is 2 characters');
  expect(classesOf('barcode-test-suggestion-lower-min-chars')).toEqual(expect.arrayContaining(['border-info', 'bg-info/10']));
  expect(screen.getByTestId('barcode-test-suggestion-lower-min-chars-apply').textContent).toBe('Apply');
  fireEvent.click(screen.getByTestId('barcode-test-suggestion-lower-min-chars-apply'));
  expect(value('settings-barcode-min-chars')).toBe('2');
  expect(readScanSettings().minChars).toBe(2);
  expect(screen.queryByTestId('barcode-test-suggestion-lower-min-chars')).toBeNull();
  // The applied minimum now accepts the same code.
  burst('12', 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
});

test('a burst between the threshold and 60ms offers raise-threshold, and Apply sets the threshold', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '20' } });
  burst('2000000000015', 30);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('typing');
  expect(suggestion('raise-threshold')).toBe('Raise threshold to 38ms — your scanner averages 30ms');
  fireEvent.click(screen.getByTestId('barcode-test-suggestion-raise-threshold-apply'));
  expect(value('settings-barcode-threshold')).toBe('38');
  expect(readScanSettings().threshold).toBe(38);
  expect(screen.queryByTestId('barcode-test-suggestion-raise-threshold')).toBeNull();
});

test('a burst at 70ms offers no suggestion', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  burst('2000000000015', 70);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('typing');
  expect(screen.queryByTestId(/^barcode-test-suggestion-/)).toBeNull();
});

test('a scan starting with ] offers set-prefix, and Apply sets the prefix; a saved prefix offers nothing', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  burst(']2000000000015', 5);
  expect(suggestion('set-prefix')).toBe('Strip leading "]" — set it as your prefix');
  fireEvent.click(screen.getByTestId('barcode-test-suggestion-set-prefix-apply'));
  expect(value('settings-barcode-prefix')).toBe(']');
  expect(readScanSettings().prefix).toBe(']');
  expect(screen.queryByTestId('barcode-test-suggestion-set-prefix')).toBeNull();
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: '~' } });
  burst(']2000000000015', 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
  expect(screen.queryByTestId(/^barcode-test-suggestion-/)).toBeNull();
});

test('a clean scan of digits offers no suggestion', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  burst('2000000000015', 5);
  expect(screen.getByTestId('barcode-test-result').textContent).toBe('scan');
  expect(screen.queryByTestId(/^barcode-test-suggestion-/)).toBeNull();
});

// v2 form/saved-mark.tsx: a changed setting shows a check and "Saved" beside its key for 1200 ms.
function marks(): string[] {
  return screen.queryAllByTestId(/^(saved|failed)-\w+$/).map(node => node.getAttribute('data-testid')!);
}

test('changing the Prefix shows Saved beside its key, in the success ink, and no other mark', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  expect(marks()).toEqual([]);
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: ']C1' } });
  expect(marks()).toEqual(['saved-prefix']);
  expect(screen.getByTestId('settings-barcode-prefix-row-key').contains(screen.getByTestId('saved-prefix'))).toBe(true);
  expect(screen.getByTestId('saved-prefix').textContent).toBe('Saved');
  expect(classesOf('saved-prefix-label')).toEqual(expect.arrayContaining(['text-success', 'text-xs']));
  expect(classesOf('saved-prefix-label')).not.toContain('text-muted-foreground');
  expect(classesOf('saved-prefix-icon')).toContain('text-success');
});

test('the Saved mark clears after 1200 ms', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: ']C1' } });
  act(() => { vi.advanceTimersByTime(1199); });
  expect(marks()).toEqual(['saved-prefix']);
  act(() => { vi.advanceTimersByTime(1); });
  expect(marks()).toEqual([]);
});

test('a newer write moves the mark and restarts the hold', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.change(screen.getByTestId('settings-barcode-prefix'), { target: { value: ']C1' } });
  act(() => { vi.advanceTimersByTime(600); });
  fireEvent.change(screen.getByTestId('settings-barcode-suffix'), { target: { value: '#' } });
  expect(marks()).toEqual(['saved-suffix']);
  expect(screen.getByTestId('settings-barcode-suffix-row').contains(screen.getByTestId('saved-suffix'))).toBe(true);
  act(() => { vi.advanceTimersByTime(1199); });
  expect(marks()).toEqual(['saved-suffix']);
  act(() => { vi.advanceTimersByTime(1); });
  expect(marks()).toEqual([]);
});

test('turning Sound on marks Play a sound on scan', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  fireEvent.click(screen.getByTestId('settings-barcode-sound'));
  expect(marks()).toEqual(['saved-enabled']);
  expect(screen.getByTestId('settings-barcode-sound-row').contains(screen.getByTestId('saved-enabled'))).toBe(true);
});

test('retyping the stored count marks nothing', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  // "024" writes the stored default 24 again: v2's savedKeys compares values as strings and acknowledges nothing.
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '024' } });
  expect(readScanSettings().threshold).toBe(24);
  expect(marks()).toEqual([]);
  fireEvent.change(screen.getByTestId('settings-barcode-threshold'), { target: { value: '25' } });
  expect(marks()).toEqual(['saved-threshold']);
});

test('with sound on, picking another Sound theme marks Sound theme and nothing else', () => {
  vi.useFakeTimers();
  writeScanSoundSettings({ ...readScanSoundSettings(), enabled: true, theme: 'classic' });
  render(<BarcodeScanningSettings />);
  expect(marks()).toEqual([]);
  fireEvent.click(screen.getByTestId('sound-theme-soft'));
  expect(readScanSoundSettings().theme).toBe('soft');
  expect(marks()).toEqual(['saved-theme']);
  expect(screen.getByTestId('settings-barcode-sound-theme-row').contains(screen.getByTestId('saved-theme'))).toBe(true);
});

// v2 saved-mark.tsx: a write the device refused shows an alert and "Not saved", with no timer.
const refuseWrites = () => vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Storage is full'); });
const type = (field: string, text: string) => fireEvent.change(screen.getByTestId(`settings-barcode-${field}`), { target: { value: text } });
const volumeThumb = () => within(screen.getByTestId('settings-barcode-sound-volume')).getByRole('slider');
// The words beside a theme's radio write that theme even when it is the one chosen.
const pressTheme = (label: string) => fireEvent.click(within(screen.getByTestId('settings-barcode-sound-theme-row')).getByText(label));

test('H-1: a Prefix the device refused shows Not saved beside its key, in the error ink, and it stays', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  refuseWrites();
  type('prefix', ']C1');
  expect(marks()).toEqual(['failed-prefix']);
  expect(screen.getByTestId('failed-prefix').textContent).toBe('Not saved');
  const icon = screen.getByTestId('failed-prefix-icon');
  // AlertCircleIcon draws the circle, stem and dot in a single path.
  expect(Array.from(icon.querySelectorAll('path'), path => path.getAttribute('d'))).toEqual(['M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0m9-4v4m0 4h.01']);
  expect(screen.getByTestId('settings-barcode-prefix-row-key').contains(screen.getByTestId('failed-prefix'))).toBe(true);
  for (const part of ['icon', 'label']) {
    expect(classesOf(`failed-prefix-${part}`)).toContain('text-destructive');
    expect(classesOf(`failed-prefix-${part}`)).not.toContain('text-success');
  }
  act(() => { vi.advanceTimersByTime(5000); });
  expect(marks()).toEqual(['failed-prefix']);
});

test('H-2: the next write that succeeds stores the refused one too, and its Saved clears', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  const refused = refuseWrites();
  type('prefix', ']C1');
  refused.mockRestore();
  type('threshold', '40');
  expect(marks()).toEqual(['saved-threshold']);
  expect(readScanSettings()).toEqual({ threshold: 40, minChars: 8, prefix: ']C1', suffix: '' });
  act(() => { vi.advanceTimersByTime(1200); });
  expect(marks()).toEqual([]);
  // Nothing is unsaved now, so a patch merges into the storage again and keeps what was written there since.
  writeScanSettings({ prefix: 'Z', suffix: '#' });
  type('min-chars', '4');
  expect(readScanSettings()).toEqual({ threshold: 40, minChars: 4, prefix: 'Z', suffix: '#' });
});

test('H-3: two refused scan fields both keep what was typed', () => {
  render(<BarcodeScanningSettings />);
  refuseWrites();
  type('prefix', ']C1');
  type('suffix', '#');
  expect(value('settings-barcode-prefix')).toBe(']C1');
  expect(value('settings-barcode-suffix')).toBe('#');
  expect(marks()).toEqual(['failed-suffix']);
});

test('H-4: two refused sound settings both keep what was chosen', () => {
  writeScanSoundSettings({ enabled: true });
  render(<BarcodeScanningSettings />);
  refuseWrites();
  fireEvent.click(screen.getByTestId('settings-barcode-sound-success'));
  fireEvent.keyDown(volumeThumb(), { key: 'End' });
  expect(screen.getByTestId('settings-barcode-sound-success').getAttribute('aria-checked')).toBe('false');
  expect(volumeThumb().getAttribute('aria-valuenow')).toBe('0.4');
  expect(marks()).toEqual(['failed-volume']);
});

test('H-5: the timer of an earlier Saved does not clear a Not saved', () => {
  vi.useFakeTimers();
  render(<BarcodeScanningSettings />);
  type('prefix', ']C1');
  expect(marks()).toEqual(['saved-prefix']);
  act(() => { vi.advanceTimersByTime(600); });
  refuseWrites();
  type('suffix', '#');
  act(() => { vi.advanceTimersByTime(1200); });
  expect(marks()).toEqual(['failed-suffix']);
});

test('H-15: a write that stores the whole sound group settles a Not saved on another of its settings', () => {
  writeScanSoundSettings({ enabled: true });
  render(<BarcodeScanningSettings />);
  const refused = refuseWrites();
  fireEvent.click(screen.getByTestId('sound-theme-soft'));
  fireEvent.keyDown(volumeThumb(), { key: 'End' });
  expect(marks()).toEqual(['failed-volume']);
  pressTheme('Soft');
  expect(marks()).toEqual(['failed-volume']);
  refused.mockRestore();
  pressTheme('Soft');
  expect(readScanSoundSettings()).toEqual({ enabled: true, theme: 'soft', volume: 0.4, success: true, failure: true });
  expect(marks()).toEqual(['saved-volume']);
  // As H-2: with nothing unsaved a patch merges into the storage again.
  writeScanSoundSettings({ volume: 0.1, failure: false });
  fireEvent.click(screen.getByTestId('settings-barcode-sound-success'));
  expect(readScanSoundSettings()).toEqual({ enabled: true, theme: 'soft', volume: 0.1, success: false, failure: false });
});

test('H-16: an unchanged sound setting leaves a Not saved on a scan field', () => {
  writeScanSoundSettings({ enabled: true });
  render(<BarcodeScanningSettings />);
  const refused = refuseWrites();
  type('prefix', ']C1');
  refused.mockRestore();
  const written = vi.spyOn(localStorage, 'setItem');
  pressTheme('Classic');
  expect(written).toHaveBeenCalledExactlyOnceWith(SCAN_SOUND_KEY, expect.any(String));
  expect(marks()).toEqual(['failed-prefix']);
});

const refuseReads = () => vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });

test('J-1: a change refused with the read goes over the stored settings later, never over the defaults', () => {
  writeScanSettings({ threshold: 50, prefix: 'X', suffix: '#' });
  render(<BarcodeScanningSettings />);
  const refused = [refuseReads(), refuseWrites()];
  type('prefix', 'Y');
  refused.forEach(spy => spy.mockRestore());
  type('suffix', '!');
  expect(readScanSettings()).toEqual({ threshold: 50, minChars: 8, prefix: 'Y', suffix: '!' });
  expect(marks()).toEqual(['saved-suffix']);
});

test('J-2: settings that cannot be read are not written over, and the page keeps what it shows', () => {
  writeScanSettings({ threshold: 50, prefix: 'X', suffix: '#' });
  const before = localStorage.getItem(SCAN_SETTINGS_KEY);
  render(<BarcodeScanningSettings />);
  const refused = refuseReads();
  type('prefix', 'Y');
  refused.mockRestore();
  expect(localStorage.getItem(SCAN_SETTINGS_KEY)).toBe(before);
  expect(marks()).toEqual(['failed-prefix']);
  expect(value('settings-barcode-prefix')).toBe('Y');
  expect(value('settings-barcode-threshold')).toBe('50');
});

test('J-3: a sound change refused with the read goes over the stored sound settings later', () => {
  writeScanSoundSettings({ enabled: true, theme: 'classic', failure: false });
  render(<BarcodeScanningSettings />);
  const refused = [refuseReads(), refuseWrites()];
  fireEvent.click(screen.getByTestId('settings-barcode-sound-success'));
  refused.forEach(spy => spy.mockRestore());
  expect(screen.getByTestId('settings-barcode-sound').getAttribute('aria-checked')).toBe('true');
  fireEvent.keyDown(volumeThumb(), { key: 'End' });
  expect(readScanSoundSettings()).toEqual({ enabled: true, theme: 'classic', volume: 0.4, success: false, failure: false });
});

test('J-4: a change over stored text that is not JSON is stored over the defaults', () => {
  localStorage.setItem(SCAN_SETTINGS_KEY, 'not json');
  render(<BarcodeScanningSettings />);
  type('prefix', 'Y');
  expect(JSON.parse(localStorage.getItem(SCAN_SETTINGS_KEY)!)).toEqual({ threshold: 24, minChars: 8, prefix: 'Y', suffix: '' });
  expect(marks()).toEqual(['saved-prefix']);
});

test('J-5: unreadable sound settings stay intact and the switch keeps the unsaved choice', () => {
  writeScanSoundSettings({ enabled: true, failure: false });
  const before = localStorage.getItem(SCAN_SOUND_KEY);
  render(<BarcodeScanningSettings />);
  const refused = refuseReads();
  fireEvent.click(screen.getByTestId('settings-barcode-sound-success'));
  refused.mockRestore();
  expect(localStorage.getItem(SCAN_SOUND_KEY)).toBe(before);
  expect(marks()).toEqual(['failed-success']);
  expect(screen.getByTestId('failed-success').textContent).toBe('Not saved');
  expect(screen.getByTestId('settings-barcode-sound-success').getAttribute('aria-checked')).toBe('false');
});

/** The page with one saved scanner, its collection, and a press on Remove in the row's menu. */
async function savedScanner(run: (scanner: { collection: Awaited<ReturnType<typeof addScannerProfileCollection>>; pressRemove(): Promise<void> }) => Promise<void>) {
  const db = await createRxDatabase({ name: `scanner_remove_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  try {
    const collection = await addScannerProfileCollection(db);
    await collection.insert({ deviceKey: 'hid-pos:1:2', name: 'Counter', deviceName: '', connectionType: 'hid-pos', vendorId: 1, productId: 2 });
    render(<CatalogueContext.Provider value={{ catalogue: { scannerProfiles: collection } as never, products: [], status: 'ready' }}>
      <BarcodeScanningSettings /><PortalHost />
    </CatalogueContext.Provider>);
    await screen.findByTestId('scanner-profile-row');
    await run({ collection, pressRemove: async () => {
      fireEvent.click(screen.getByTestId('scanner-profile-menu'));
      fireEvent.click(await screen.findByTestId('scanner-profile-delete'));
    } });
  } finally {
    act(() => dismissToast());
    cleanup();
    await db.remove();
  }
}

test('B-1: a scanner the device cannot remove says so and stays, and the next Remove works', () => savedScanner(async ({ collection, pressRemove }) => {
  // Not doc.remove: RxDB makes it a non-configurable getter, so a spy on it cannot be taken off again.
  const remove = vi.spyOn(collection, 'bulkRemove').mockRejectedValue(new Error('disk full'));
  await pressRemove();
  await waitFor(() => expect(getToasts()).toEqual([expect.objectContaining({ type: 'error', title: 'Scanner setting could not be saved' })]));
  expect(screen.getByTestId('scanner-profile-row').textContent).toContain('Counter');
  remove.mockRestore();
  act(() => dismissToast());
  await pressRemove();
  await waitFor(() => expect(screen.queryByTestId('scanner-profile-row')).toBeNull());
  expect(getToasts()).toEqual([]);
}));

test('B-2: a removal that works shows no toast', () => savedScanner(async ({ pressRemove }) => {
  await pressRemove();
  await waitFor(() => expect(screen.queryByTestId('scanner-profile-row')).toBeNull());
  expect(getToasts()).toEqual([]);
}));
