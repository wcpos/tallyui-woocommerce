import { useEffect } from 'react';
import { editable } from '../../components/tender-pane';

/**
 * While `active`, a held Enter presses nothing again: a browser clicks the focused button on every repeated Enter.
 * The payment panes stop that inside themselves (`useScanEnterGuard`). This is for the two places outside them: the
 * question before a payment while offline and the cancel view, which get the focus back when the shortcuts sheet closes.
 * On the window, because the offline question is drawn outside the pane; in capture, because Pressable stops Enter.
 */
export function useNoHeldEnter(active: boolean): void {
  useEffect(() => {
    // React Native has a `window` without events.
    if (!active || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && event.repeat && !editable(event.target)) event.preventDefault();
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, [active]);
}
