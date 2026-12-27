import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { tenderReducer, type TenderAction, type TenderKey, type TenderState } from '@tallyui/pos';
import { readScanSettings } from '../scan/scan-settings';
import { createWedgeDetector } from '../scan/wedge';

/** A hand does not type two digits closer together than this, and a scanner does not wait this long between two keys. */
const HAND_GAP_MS = 50;
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** The actions that give any later state the amount of `before`: the reducer has none that takes digits back. */
export function entryBackTo(before: TenderState): TenderAction[] {
  const { view, methodId, readerId, transport, entryMode: mode, entryMinor: minor, entryDirty, entryShare: share } = before;
  // Digits change nothing then.
  if (view !== 'amount' || !methodId || before.entryRefused) return [];
  const blank: TenderAction = { type: 'set-entry-mode', mode };
  if (!entryDirty) return mode === 'percent' ? [blank] : [blank, { type: 'pick-method', methodId, readerId, transport, prefillMinor: minor }];
  if (mode === 'money' || share) return [blank, { type: 'set-entry', minor, share }];
  // `set-entry` would make a typed percent a chip's, which the next digit replaces.
  const keys = minor === 0 ? ['clear' as const] : [...String(minor)] as TenderKey[];
  return [blank, ...keys.map((key): TenderAction => ({ type: 'key', key }))];
}

/**
 * A recognised scan leaves the amount as it was before its first digit (#802). A payment pane calls the returned function
 * just before it dispatches a key. It has its own detector: no scanner is mounted beside a single payment on a wide screen.
 */
export function useScanKeepsEntry(dispatch: (action: TenderAction) => void): (state: TenderState, key: TenderKey) => void {
  const latest = useRef(dispatch);
  latest.current = dispatch;
  /** The running burst's keys, with the digit the pane took from each, and the pane's state at the first digit taken. */
  const burst = useRef<{ presses: { at: number; digit?: TenderKey }[]; state?: TenderState }>({ presses: [] });
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    let putBack = false;
    const detector = createWedgeDetector(() => {}, { getSettings: readScanSettings, onAttempt: ({ result }) => {
      const { presses, state } = burst.current;
      burst.current = { presses: [] };
      if (result !== 'scan' || !state) return;
      const { threshold, minChars } = readScanSettings();
      const handGap = Math.max(HAND_GAP_MS, threshold);
      // Digits typed by hand just before the scan are in the same burst: the scan starts after the last pause with a whole code behind it.
      const start = presses.findLastIndex(({ at }, i) => i > 0 && i + minChars <= presses.length && at - presses[i - 1].at >= handGap);
      const before = presses.slice(0, Math.max(0, start))
        .reduce((now, { digit }) => digit ? tenderReducer(now, { type: 'key', key: digit }) : now, state);
      const actions = entryBackTo(before);
      for (const action of actions) latest.current(action);
      putBack = actions.length > 0;
    } });
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest(EDITABLE)) return;
      // The time stamp, not the clock: a slow redraw after the first digit delays this handler, not the stamp.
      if (event.key.length === 1) burst.current.presses.push({ at: event.timeStamp });
      putBack = false;
      detector.key(event.key);
      if (!putBack) return;
      // The scan's own Enter or Tab: it must press nothing.
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      detector.reset();
      burst.current = { presses: [] };
    };
  }, []);
  return useCallback((state, key) => {
    const last = burst.current.presses.at(-1);
    if (!last || key === 'clear' || key === 'backspace') return;
    last.digit = key;
    burst.current.state ??= state;
  }, []);
}
