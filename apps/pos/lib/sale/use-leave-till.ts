import { useEffect, useRef, useState } from 'react';
import type { useSale } from '@tallyui/pos';
import { LONG_MESSAGE_DURATION } from '../toast/till-message';
import { dismissToast, toast } from '../toast/toast';
import { clearBeforeLeave, setBeforeLeave, type BeforeLeave } from './before-leave';
import { setPaymentInFlight } from './payment-in-flight';
import type { ParkAndResume } from './use-park-and-resume';

// How long the open sale may take to save before the cashier is told. Nothing ends the save: the sale would be lost or stand twice.
const SLOW_SAVE_MS = 10_000;
const SLOW_SAVE_TOAST_ID = 'leave-still-saving';

export interface LeaveTillContext {
  hold: ParkAndResume['hold'];
  onSwitchCashier?(uuid: string): Promise<string | null>;
  onAddCashier?(): void | Promise<string | null>;
  onSignOut?(): void | Promise<string | null>;
  say(message: string | undefined): void;
}

/** The till is left by a sign-in redirect, a cashier change or signing out: the before-leave handler holds the open cart, and
 *  refuses during a payment. The asks below hold nothing themselves: the session provider runs the handler before anyone leaves.
 *  changeCashier without a uuid adds a cashier. `switching` is true while the switch asked for last waits. */
export function useLeaveTill(sale: ReturnType<typeof useSale>, context: LeaveTillContext) {
  const leave = useRef({ hold: context.hold, tendering: false });
  const tendering = sale.stage.kind === 'tender' || sale.saving;
  leave.current = { hold: context.hold, tendering };
  const owner = useRef({}).current;
  useEffect(() => {
    setPaymentInFlight(owner, tendering);
    return () => setPaymentInFlight(owner, false);
  }, [owner, tendering]);
  useEffect(() => {
    let slow: ReturnType<typeof setTimeout> | undefined;
    const handler: BeforeLeave = async () => {
      if (leave.current.tendering) return 'Finish or cancel the payment first.';
      slow = setTimeout(() => toast({ id: SLOW_SAVE_TOAST_ID, type: 'info', title: 'The open sale is still being saved.',
        description: 'Leaving the till waits for it. You can go on with the sale.', duration: LONG_MESSAGE_DURATION }), SLOW_SAVE_MS);
      try {
        const result = await leave.current.hold();
        return typeof result === 'string' ? result : null;
      } finally { clearTimeout(slow); dismissToast(SLOW_SAVE_TOAST_ID); }
    };
    setBeforeLeave(handler);
    return () => { clearTimeout(slow); clearBeforeLeave(handler); };
  }, []);

  const asked = useRef(0);
  const [switching, setSwitching] = useState(false);
  // Only the ask made last ends the waiting line, but every answer is said: the session provider answers null for an
  // overtaken ask unless the parking was refused, so nothing else can come through from an earlier one.
  async function ask(go: () => void | Promise<string | null>, waits = false) {
    const mine = ++asked.current;
    context.say(undefined);
    setSwitching(waits);
    try {
      const answer = await go();
      if (typeof answer === 'string') context.say(answer);
    } finally {
      if (mine === asked.current) setSwitching(false);
    }
  }

  return {
    changeCashier: (uuid?: string) => uuid === undefined ? ask(() => context.onAddCashier?.()) : ask(() => context.onSwitchCashier!(uuid), true),
    signOut: () => ask(() => context.onSignOut?.()),
    switching,
  };
}
