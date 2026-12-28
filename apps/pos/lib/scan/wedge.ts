// WCPOS v2 keyboard-wedge defaults (settings/barcode-scanning/settings.tsx:39-50, wedge-detector.ts:137 at monorepo next).
export const WEDGE_AVG_GAP_MS = 24;
export const WEDGE_END_OF_SCAN_MS = 150;
export const WEDGE_MIN_CHARS = 8;

// v2's barcode_scanning_avg_time_input_threshold, _min_chars, _prefix and _suffix
// (packages/database/src/collections/schemas/stores.ts), saved per device here.
export interface ScanSettings { threshold: number; minChars: number; prefix: string; suffix: string }
export const DEFAULT_SCAN_SETTINGS: ScanSettings = { threshold: WEDGE_AVG_GAP_MS, minChars: WEDGE_MIN_CHARS, prefix: '', suffix: '' };

// v2's test panel words: settings.barcode_test_result_scan, _too_short and _typing.
export type WedgeResult = 'scan' | 'too_short' | 'typing';
export interface WedgeAttempt {
  /** The burst's keys as typed. */
  raw: string;
  /** The keys with the prefix and suffix taken off. */
  code: string;
  /** The folded average key gap in ms; undefined for a single key. */
  avgGapMs: number | undefined;
  /** Each gap in ms between consecutive keys, in order (v2 analyze-trace.ts:44-45, without its leading 0). */
  gapsMs: number[];
  result: WedgeResult;
  /** Enter ended the attempt (v2 analyze-trace.ts:57-58 trailingEnter); not Tab or the end-of-scan timer. */
  trailingEnter: boolean;
  /** Shift keydowns in the attempt (v2 analyze-trace.ts:60 shiftMangled counts them); never in the buffer or gaps. */
  shiftKeys: number;
}

export interface WedgeDetectorOptions {
  /** Read for each space after the first key and when a non-empty burst ends. */
  getSettings?: () => ScanSettings;
  /** Every finished, non-empty burst, accepted or not (the settings test panel). */
  onAttempt?: (attempt: WedgeAttempt) => void;
}

// The prefix and suffix come off only at the edges, never from the middle (v2 wedge-detector.ts stripBoundary).
export function stripBoundary(raw: string, settings: Pick<ScanSettings, 'prefix' | 'suffix'>): string {
  let code = raw;
  if (settings.prefix && code.startsWith(settings.prefix)) code = code.slice(settings.prefix.length);
  if (settings.suffix && code.endsWith(settings.suffix)) code = code.slice(0, code.length - settings.suffix.length);
  return code;
}

export interface WedgeDetector {
  /** Returns true for Enter/Tab ending an accepted scan or a space within a burst whose average gap is below the threshold. */
  key(key: string): boolean;
  reset(): void;
  /** Date.now() at the first key of the burst onScan reports: the physical scan (TallyUI scanTimeOf times a wedge copy from it). */
  readonly startedAtMs: number;
}

export function createWedgeDetector(onScan: (code: string) => void, options: WedgeDetectorOptions = {}): WedgeDetector {
  const getSettings = options.getSettings ?? (() => DEFAULT_SCAN_SETTINGS);
  let buffer = '';
  let last = 0;
  let first = 0;
  let avg: number | undefined;
  let gaps: number[] = [];
  let shifts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    buffer = '';
    last = 0;
    avg = undefined;
    gaps = [];
    shifts = 0;
  }

  function finish(trailingEnter = false): boolean {
    const raw = buffer;
    const gap = avg;
    const gapsMs = gaps;
    const shiftKeys = shifts;
    reset();
    if (!raw) return false;
    const settings = getSettings();
    const code = stripBoundary(raw, settings);
    // v2 checks the minimum length after the prefix and suffix come off; an empty code is never a scan.
    const result: WedgeResult = gap === undefined || gap >= settings.threshold ? 'typing'
      : code.length < Math.max(1, settings.minChars) ? 'too_short' : 'scan';
    options.onAttempt?.({ raw, code, avgGapMs: gap, gapsMs, result, trailingEnter, shiftKeys });
    if (result === 'scan') onScan(code);
    return result === 'scan';
  }

  return {
    key(key) {
      if (key === 'Enter' || key === 'Tab') return finish(key === 'Enter');
      if (key === 'Shift') shifts++;
      if (key.length !== 1) return false;
      const t = Date.now();
      if (buffer) {
        const gap = t - last;
        gaps.push(gap);
        avg = avg === undefined ? gap : (avg + gap) / 2;
      } else first = t;
      buffer += key;
      last = t;
      clearTimeout(timer);
      timer = setTimeout(() => finish(), WEDGE_END_OF_SCAN_MS);
      return key === ' ' && avg !== undefined && avg < getSettings().threshold;
    },
    reset,
    get startedAtMs() { return first; },
  };
}
