import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import type { TenderAction } from '@tallyui/pos';
import { readScanSettings } from './scan-settings';
import { createWedgeDetector, type WedgeResult } from './wedge';

export const SCAN_CLEARED = 'A barcode was scanned. Enter the amount again.';

/**
 * A tender pane takes a scanner's digits as typed ones: nothing tells them apart until the scan has ended. A scan
 * whose digits reached the amount then clears it, as the C key does, and `scanned` holds until the next action.
 */
export function useScanClearsAmount({ active, busy, payment, dispatch, scanEnds }: {
  active: boolean;
  /** A save runs or a question is open: the amount is already on its way. */
  busy: boolean;
  /** Changes with the order, and in the split pane with the number of its payments: digits clear only the payment they were typed for. */
  payment: string;
  dispatch: (action: TenderAction) => void;
  /** The till's (`useScanEnds`), which outlives this pane; without one the hook listens by itself. */
  scanEnds?: ScanEnds;
}) {
  const own = useScanEnds(!scanEnds);
  const ends = scanEnds ?? own;
  const [scanned, setScanned] = useState(false);
  const latest = useRef({ busy, payment, dispatch });
  latest.current = { busy, payment, dispatch };
  /** The payment whose amount a digit of the running burst reached. */
  const reached = useRef<string | null>(null);
  /** The payment whose amount a scan is to clear, once that amount is not on its way. */
  const owed = useRef<string | null>(null);
  const settle = () => {
    const now = latest.current;
    if (now.busy) return;
    const clears = owed.current === now.payment;
    owed.current = null;
    if (!clears) return;
    now.dispatch({ type: 'key', key: 'clear' });
    setScanned(true);
  };
  useEffect(() => {
    if (!active) return;
    const heard = (result: WedgeResult) => {
      if (result === 'scan') owed.current = reached.current ?? owed.current;
      reached.current = null;
      settle();
    };
    ends.current = heard;
    return () => {
      // Another pane can listen by now.
      if (ends.current === heard) ends.current = null;
      reached.current = null;
      owed.current = null;
      // The notice ends with its tender: the till's hook lives on into the next one.
      setScanned(false);
    };
  }, [active, ends]);
  // An amount that comes back untaken is cleared before it is drawn. After a sale that went through, the tender is over.
  useLayoutEffect(() => { if (active) settle(); }, [busy]);
  return {
    scanned,
    typed: useCallback(() => { reached.current = latest.current.payment; }, []),
    dispatch: useCallback((action: TenderAction) => {
      // The library's split pane sends these two by itself for every burst of keys, also with `physicalKeys={false}`: no press by the cashier.
      if (action.type === 'run-start' || action.type === 'run-end') { latest.current.dispatch(action); return; }
      owed.current = null;
      // Another amount took the place of the scan's digits. A method picked keeps them, so it changes nothing here.
      if (action.type === 'set-entry' || action.type === 'set-entry-mode') reached.current = null;
      setScanned(false);
      latest.current.dispatch(action);
    }, []),
    /** The amount was taken: a scan that ended meanwhile clears nothing. */
    forget: useCallback(() => { owed.current = null; }, []),
  };
}

export const inField = (target: EventTarget | null) =>
  target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null;

/** Holds the one pane that listens: it hears how each burst of keys ended. */
export type ScanEnds = { current: ((result: WedgeResult) => void) | null };

/**
 * The till's one scan detector. It lives above the panes and counts every key at every stage, also one typed in a field,
 * so a scan that starts before its pane is still known as one. A key typed by hand in a field is no part of the scan
 * before it. Without `listens` it does nothing.
 */
export function useScanEnds(listens = true): ScanEnds {
  const pane: ScanEnds = useRef<ScanEnds['current']>(null);
  useEffect(() => {
    if (!listens || Platform.OS !== 'web' || typeof document === 'undefined') return;
    /** When the last printable key was typed. */
    let last = 0;
    /** Whether a printable key of the running burst was typed outside a field. */
    let outside = false;
    const detector = createWedgeDetector(() => {}, { getSettings: readScanSettings, onAttempt: ({ result }) => {
      outside = false;
      pane.current?.(result);
    } });
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // A browser's autofill sends a keydown without a key.
      if (typeof event.key !== 'string') return;
      const field = inField(event.target);
      if (event.key.length === 1) {
        const at = Date.now();
        // Too late for the scanner's next key: the burst is over (Tab ends one, and does nothing without one). Outside a
        // field a late key ends nothing: drawing the pane can delay a scanner's.
        if (field && at - last >= readScanSettings().threshold) detector.key('Tab');
        last = at;
        if (!field) outside = true;
      }
      // Read first: the key that ends the burst takes its mark away.
      const touched = outside;
      if (!detector.key(event.key) || !pane.current) return;
      // A scan typed wholly in a field leaves its Enter or Tab alone, also when the focus has moved on since.
      if (field || !touched) return;
      // The scan's Enter presses no tile, no button and no answer. The scanner's own listener on the window still gets it.
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      detector.reset();
    };
  }, [listens]);
  return pane;
}

/** An amount from before nothing was due is not for what is due now: once money is due again it is cleared, as the C key does, before it is drawn. */
export function useDueAgainClearsAmount(balance: number, stands: boolean, dispatch: (action: TenderAction) => void) {
  const before = useRef(balance);
  useLayoutEffect(() => {
    const dueAgain = before.current <= 0 && balance > 0;
    before.current = balance;
    if (dueAgain && stands) dispatch({ type: 'key', key: 'clear' });
  }, [balance]);
}
