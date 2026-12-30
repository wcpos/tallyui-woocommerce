import { useEffect, type RefObject } from 'react';
import { Platform, type View } from 'react-native';
import { inField } from '../scan/use-scan-clears-amount';

const MODAL = '[aria-modal="true"]';
/** The till stays mounted under the other screens: only these parts of the page are the checkout. */
const CHECKOUT = ['checkout-scroll', 'checkout-ledger', 'checkout-order-lines'].map(id => `[data-testid="${id}"]`).join();
const within = (target: EventTarget | null, selector: string) => target instanceof Element && target.closest(selector) !== null;

/**
 * Web: the pane hears the keyboard only while the focus is inside it. It takes the focus when the tender opens, and again
 * when the checkout button that had it is gone or disabled, which leaves the focus on nothing. Under an open modal it
 * waits, and takes the focus once the modal has gone if nothing has it then.
 */
export function usePaneFocus(pane: RefObject<View | null>, tender: boolean): void {
  // WCPOS v2: tender-pane.tsx:207-213.
  useEffect(() => {
    if (Platform.OS !== 'web' || !tender || document.querySelector(MODAL)) return;
    const node = pane.current as unknown as HTMLElement | null;
    const active = document.activeElement;
    if (node && !(node.contains(active) && inField(active))) node.focus({ preventScroll: true });
  }, [tender]);
  useEffect(() => {
    if (Platform.OS !== 'web' || !tender) return;
    /** The checkout element that has the focus. Never a field: the rest of a typed reference must not become an amount. */
    let last: Element | null = null;
    /** `last` was gone or disabled, also if it is enabled again by now: the focus does not come back with it. Also a start under a modal. */
    let stranded = document.querySelector(MODAL) !== null;
    const onFocusIn = ({ target }: FocusEvent) => {
      // Not only inside the question: its backdrop takes the focus from a press, and stands outside the marked modal.
      if (document.querySelector(MODAL)) return;
      stranded = false;
      last = within(target, CHECKOUT) && !inField(target) ? target as Element : null;
    };
    // A press on nothing takes the focus away because the cashier wants it so. A press on the button that has the focus
    // already does not: no `focusin` follows it, so `last` must stay. Under a question a press beside it means nothing.
    const onPointerDown = ({ target }: PointerEvent) => {
      if (document.querySelector(MODAL)) return;
      if (last === document.activeElement && last?.contains(target as Node)) return;
      stranded = false;
      last = null;
    };
    const observer = new MutationObserver(() => {
      if (last && (!last.isConnected || last.matches(':disabled'))) stranded = true;
      if (!stranded || document.querySelector(MODAL)) return;
      const active = document.activeElement;
      if (active && active !== document.body && !active.matches(':disabled')) {
        // Something else has the focus: the pane's chance is over, also when that element goes later.
        stranded = false;
        return;
      }
      stranded = false;
      last = null;
      (pane.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
    });
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('pointerdown', onPointerDown, true);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('pointerdown', onPointerDown, true);
      observer.disconnect();
    };
  }, [tender]);
}
