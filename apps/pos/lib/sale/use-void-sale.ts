import { useRef } from 'react';
import { legStatus, type useSale } from '@tallyui/pos';
import { parkCart, type ParkedCart } from './parked-carts';
import { FINISHED_CLEARED } from './use-park-and-resume';
import { toast } from '../toast/toast';

export interface VoidSale {
  /** Void is offered while the cart has lines, no live (unvoided) payment and no entered one. */
  offered: boolean;
  /** Clears the cart at once and offers Undo, as v2's use-void-order.ts. */
  voidSale(): void;
}

/** v2 voids at once and offers Undo (pos/hooks/use-void-order.ts): Undo brings the voided cart back as resumeCart does. */
export function useVoidSale(sale: ReturnType<typeof useSale>, context: { resumeCart(cart: ParkedCart): Promise<string | null>; say(message: string | undefined): void; openedAt?: string;
  /** True, with a toast, while the local database is stopped (`useStorageStop`). */
  storageRefuses?: () => boolean }): VoidSale {
  const stageNow = useRef(sale.stage);
  stageNow.current = sale.stage;
  const finishedNow = useRef(sale.finishedElsewhere);
  finishedNow.current = sale.finishedElsewhere;

  function voidSale() {
    if (sale.registerView().saleId !== sale.order.id) return; // An old handler: another sale is open now.
    if (context.storageRefuses?.()) return;
    const voided = parkCart(sale.order, undefined, context.openedAt);
    sale.newSale();
    if (sale.registerView().saleId === sale.order.id) return;
    if (finishedNow.current) return context.say(FINISHED_CLEARED);
    context.say(undefined);
    toast({ type: 'success', title: 'Order removed', action: { label: 'Undo', onPress: () => { void undoVoid(voided); } } });
  }

  async function undoVoid(cart: ParkedCart) {
    if (stageNow.current.kind !== 'cart') {
      context.say('Finish the current sale first, then undo the void.');
      return;
    }
    const result = await context.resumeCart(cart);
    if (typeof result === 'string') context.say(result);
  }

  return { offered: sale.order.lineItems.length > 0 && !sale.enteredPayment && !sale.order.payments.some(payment => legStatus(payment) !== 'voided'), voidSale };
}
