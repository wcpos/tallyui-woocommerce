import { useEffect, useRef, useState } from 'react';
import type { useSale } from '@tallyui/pos';
import { clearBeforeLeave, setBeforeLeave, type BeforeLeave } from './before-leave';
import type { ParkAndResume } from './use-park-and-resume';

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
  leave.current = { hold: context.hold, tendering: sale.stage.kind === 'tender' || sale.saving };
  useEffect(() => {
    const handler: BeforeLeave = async () => {
      if (leave.current.tendering) return 'Finish or cancel the payment first.';
      const result = await leave.current.hold();
      return typeof result === 'string' ? result : null;
    };
    setBeforeLeave(handler);
    return () => clearBeforeLeave(handler);
  }, []);

  const asked = useRef(0);
  const [switching, setSwitching] = useState(false);
  // Only the ask made last may still speak or end the waiting line: the session provider drops the earlier ones.
  async function ask(go: () => void | Promise<string | null>, waits = false) {
    const mine = ++asked.current;
    context.say(undefined);
    setSwitching(waits);
    try {
      const answer = await go();
      if (mine === asked.current && typeof answer === 'string') context.say(answer);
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
