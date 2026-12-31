import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { merge, Subject } from 'rxjs';
import { dedupeScans, SCAN_DEDUP_WINDOW_MS, scanTimeOf, useScanHub, useWedgeRule, type ScanEvent } from '@tallyui/pos';
import { readScanSettings } from './scan-settings';
import { createWedgeDetector, type WedgeAttempt } from './wedge';

// v2 hooks/barcodes/scan-owner.ts: the scanner claimed last owns the wedge, so a screen pushed over the
// till (Settings, Orders) takes the scan instead of the till underneath ringing it up as well.
const owners: symbol[] = [];

// A scan's keys also reach an open library keypad (cart line, product cell). Escape is the key that closes it
// without writing. With no keypad open the same Escape would close this app's own menus and dialogs, so none is sent.
// A closed keypad fades out for a moment, takes no pointer and no longer listens, so it does not count as open.
function dropKeypadEntry() {
  const keypads = document.querySelectorAll('[data-testid$="-popover-keypad"], [data-testid^="product-edit-"][data-testid$="-keypad"]');
  if (!Array.from(keypads).some(keypad => getComputedStyle(keypad).pointerEvents !== 'none')) return;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

/** Returns whether this scanner may take a scan now: it holds no claim (inactive, or not web) or it claimed last.
 *  Scans from a directly connected scanner (AppScanHub) go to the same owner; v2 use-barcode-detection.ts drops a
 *  wedge copy of one physical scan that a direct source already sent. */
export function useWedgeScanner(onScan: (code: string) => void, active: boolean, onAttempt?: (attempt: WedgeAttempt) => void): () => boolean {
  const claim = useRef<symbol | null>(null);
  const latestOnScan = useRef(onScan);
  latestOnScan.current = onScan;
  const latestOnAttempt = useRef(onAttempt);
  latestOnAttempt.current = onAttempt;
  const hub = useScanHub();
  // The cart keypads judge a scan by this rule, not by the defaults. Getters: the settings can change without a render here.
  useWedgeRule({
    enabled: active,
    get threshold() { return readScanSettings().threshold; },
    get minChars() { return readScanSettings().minChars; },
  });
  useEffect(() => {
    if (!active) return;
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const token = Symbol('wedge');
    owners.push(token);
    claim.current = token;
    const wedge$ = new Subject<ScanEvent>();
    const scans = merge(wedge$, hub.events$).pipe(dedupeScans(SCAN_DEDUP_WINDOW_MS, scanTimeOf)).subscribe(event => {
      if (owners[owners.length - 1] !== token) return;
      // The detector already dropped it for a keyboard scan; a second Escape would close what lies below the keypad.
      if (event.source.kind !== 'wedge') dropKeypadEntry();
      latestOnScan.current(event.code);
    });
    const detector = createWedgeDetector(code => {
      // Another scanner can claim the scans before the timer ends a scan without Enter.
      if (owners[owners.length - 1] === token) dropKeypadEntry();
      wedge$.next({ code, source: { kind: 'wedge' }, timestamp: detector.startedAtMs });
    }, {
      getSettings: readScanSettings,
      onAttempt: attempt => latestOnAttempt.current?.(attempt),
    });
    function onKeyDown(event: KeyboardEvent) {
      if (owners[owners.length - 1] !== token) { detector.reset(); return; }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable
      )) return;
      if (!detector.key(event.key)) return;
      event.preventDefault();
      // A focused table row presses on this Enter's keyup unless React never sees its keydown.
      event.stopPropagation();
    }
    // The cart keypad stops a scanner's keys at the window, in the capture phase: listen there too.
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      owners.splice(owners.indexOf(token), 1);
      claim.current = null;
      detector.reset();
      scans.unsubscribe();
    };
  }, [active, hub]);
  return useCallback(() => claim.current === null || owners[owners.length - 1] === claim.current, []);
}
