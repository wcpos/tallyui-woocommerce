import { useEffect, useRef } from 'react';
import type { useSale } from '@tallyui/pos';
import { clearBeforeLeave, setBeforeLeave, type BeforeLeave } from './before-leave';
import type { ParkAndResume } from './use-park-and-resume';

export interface LeaveTillContext {
  hold: ParkAndResume['hold'];
  onSwitchCashier?(uuid: string): Promise<string | null>;
  onAddCashier?(): void;
  say(message: string | undefined): void;
}

/** The till is left by a sign-in redirect or a cashier change: the before-leave handler holds the open cart, and refuses during a payment.
 *  Returns changeCashier. No uuid: add a cashier, holding the cart first. A switch holds nothing here: switchCashier runs the handler once the sign-in is renewed. */
export function useLeaveTill(sale: ReturnType<typeof useSale>, context: LeaveTillContext): (uuid?: string) => Promise<void> {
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
  async function changeCashier(uuid?: string) {
    if (uuid === undefined) {
      const result = await context.hold();
      if (typeof result === 'string') context.say(result);
      else context.onAddCashier?.();
      return;
    }
    const mine = ++asked.current;
    context.say('Switching cashier…');
    const error = await context.onSwitchCashier!(uuid);
    // The line belongs to the switch asked for last.
    if (mine === asked.current) context.say(error ?? undefined);
  }

  return changeCashier;
}
