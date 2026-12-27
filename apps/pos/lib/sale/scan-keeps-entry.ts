import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import type { TenderKey } from '@tallyui/pos';
import { readScanSettings } from '../scan/scan-settings';
import { createWedgeDetector } from '../scan/wedge';

/** A hand does not type two digits closer together than this, and a scanner does not wait this long between two keys. */
const HAND_GAP_MS = 50;
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/**
 * A recognised scan's digits never reach the amount (#802). A payment pane hands every physical key to the returned function,
 * which calls `enter` with it once it is known to be a hand's. It has its own detector: no scanner is mounted beside a
 * single payment on a wide screen.
 */
export function useHeldDigits(enter: (key: TenderKey) => void): (key: TenderKey, repeat: boolean) => void {
  const latest = useRef(enter);
  latest.current = enter;
  const take = useRef<(key: TenderKey, repeat: boolean) => void>(() => {});
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    let held: TenderKey[] = [];
    /** Two keys of the running burst came sooner than `hold`: its digits wait for its end. */
    let quick = false;
    let last = -Infinity;
    let hold = HAND_GAP_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function letIn() {
      clearTimeout(timer);
      const keys = held;
      held = [];
      for (const key of keys) latest.current(key);
    }
    const detector = createWedgeDetector(() => {}, { getSettings: readScanSettings, onAttempt: ({ result }) => {
      if (result === 'scan') held = [];
      letIn();
      quick = false;
      last = -Infinity;
    } });
    take.current = (key, repeat) => {
      held.push(key);
      // A scanner sends neither, and releases every key.
      if (repeat || key === 'clear' || key === 'backspace') letIn();
      else if (!quick) timer = setTimeout(letIn, hold);
    };
    // In capture, so it runs before the pane hands over the same key.
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest(EDITABLE)) return;
      if (event.key.length === 1) {
        hold = Math.max(HAND_GAP_MS, readScanSettings().threshold);
        // The time stamp, not the clock: a slow redraw delays this handler, not the stamp.
        if (event.timeStamp - last < hold) { quick = true; clearTimeout(timer); } else if (!quick) letIn();
        last = event.timeStamp;
      }
      if (!detector.key(event.key)) return;
      // The scan's own Enter or Tab: it must press nothing.
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      clearTimeout(timer);
      held = [];
      detector.reset();
    };
  }, []);
  return useCallback((key, repeat) => take.current(key, repeat), []);
}
