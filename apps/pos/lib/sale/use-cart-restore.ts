import { useEffect, useRef, useState } from 'react';
import type { ProductTraits } from '@tallyui/core';
import type { useSale } from '@tallyui/pos';
import { cartLogger } from './cart-log';
import { restoreCart, type ParkedCart } from './parked-carts';
/** How a restore ended: finished, with what could not come back, or broken. */
export type RestoreResult = { restored: true; problems: string[] } | { restored: false; message: string };
export interface CartRestore {
  /** The parked cart being restored, until its last line and coupon are back. */
  restoring: ParkedCart | undefined;
  /** Clears the sale and restores `cart` into it; resolves its problems once done, or a message when it broke and left an empty new sale,
   *  or when another sale was started or the open one could not be left, which stays. `onLinesBack` (must not reject) runs once, when every line and charge is back
   *  and the sale can be paid. Coupon checks start immediately, but resolution waits for both. */
  restore(cart: ParkedCart, onLinesBack: () => Promise<void>): Promise<RestoreResult>;
}
/** Restores a parked cart one step per render. `onFilling` is told while the open sale is a half-restored one, which must not be saved as the open sale. */
export function useCartRestore(sale: ReturnType<typeof useSale>, products: any[], traits: ProductTraits<any>, currency: string,
  onFilling?: (filling: boolean) => void): CartRestore {
  const [restoring, setRestoring] = useState<ParkedCart>();
  // Counts the steps: one the sale refuses leaves sale.order as it was, so waiting for a new order would never end.
  const [stepCount, setStepCount] = useState(0);
  const restoreSteps = useRef<ReturnType<typeof restoreCart> | null>(null);
  const restoreResolve = useRef<((result: RestoreResult) => void) | null>(null);
  const linesBack = useRef<() => Promise<void>>(async () => {});
  const openId = useRef(sale.order.id);
  openId.current = sale.order.id;
  // The order being filled, known from its first line on. Before that useSale itself gives the empty sale a new id when the
  // default customer or the tax rates arrive, and no cashier can void or finish a sale without lines.
  const filledId = useRef<string | undefined>(undefined);
  // The sale the last step left open: lines in any other one are of a sale the library put back meanwhile.
  const steppedId = useRef<string | undefined>(undefined);
  // Read while rendering: before the effects, useSale's own may give the empty sale a new id, which stops no step.
  const drawn = sale.registerView();
  const behind = (drawn.saving && !sale.saving) || (drawn.saleId !== undefined && drawn.saleId !== sale.order.id);
  function end() { setRestoring(undefined); onFilling?.(false); }
  useEffect(() => {
    // While the library puts a sale back no step can be taken; the end of that renders again.
    if (!restoring || sale.switching) return;
    if (behind || (sale.registerView().saving && !sale.saving)) {
      setStepCount(count => count + 1); // this render is older than the open sale
      return;
    }
    const replaced = filledId.current !== undefined ? filledId.current !== sale.order.id
      : !!restoreSteps.current && sale.order.lineItems.length > 0 && steppedId.current !== sale.order.id;
    if (!restoreSteps.current && sale.order.lineItems.length) {
      // newSale() was refused, with the sentence it returns and sale.error holds: the open sale still has its lines and must get no others.
      end();
      restoreResolve.current?.({ restored: false, message: `The sale could not be resumed: ${sale.error ?? 'the open sale could not be left.'}` });
      return;
    }
    if (sale.order.lineItems.length && !replaced) filledId.current = sale.order.id;
    // A first step with a customer adds no line, so the sale is still an empty one.
    if (!replaced && (restoreSteps.current || !restoring.customer)) onFilling?.(true);
    restoreSteps.current ??= restoreCart(sale, restoring, products, traits, currency);
    let step: IteratorResult<void, string[]>;
    try {
      if (replaced) throw new Error('another sale was started');
      step = restoreSteps.current.next(sale);
      steppedId.current = sale.registerView().saleId;
    } catch (error) {
      restoreSteps.current = null;
      end();
      // Resolved before newSale, whose throw would leave it hanging. A sale started meanwhile is the cashier's and stays.
      restoreResolve.current?.({ restored: false, message: `The sale could not be resumed: ${error instanceof Error ? error.message : String(error)}.` });
      if (!replaced) sale.newSale();
      return;
    }
    if (step.done) {
      restoreSteps.current = null;
      end();
      const problems = step.value;
      const resolve = restoreResolve.current;
      restoreResolve.current = null;
      const { id } = sale.order;
      const lineProblems = [...problems];
      void (async () => {
        const back = linesBack.current();
        for (const code of restoring.coupons ?? []) {
          // applyCoupon acts on whatever sale is open.
          if (openId.current !== id) break;
          const refusal = await sale.applyCoupon(code).catch((error: unknown) => {
            cartLogger.warn('Coupon could not be applied', { code, error });
            return 'it could not be checked';
          });
          if (refusal !== null) problems.push(`Coupon ${code} was removed: ${refusal}.`);
        }
        await back;
        // A coupon's sentence would be about a sale that is no longer open.
        resolve?.({ restored: true, problems: openId.current === id ? problems : lineProblems });
      })();
    } else setStepCount(count => count + 1);
  }, [restoring, stepCount, sale.switching]);
  return { restoring, restore: (cart, onLinesBack) => new Promise<RestoreResult>(resolve => {
    restoreResolve.current = resolve;
    linesBack.current = onLinesBack;
    filledId.current = undefined;
    // A sale the library is putting back, or has put back since this render, into the empty cart stays: the effect then says so.
    const { saving, saleId } = sale.registerView();
    if (sale.order.lineItems.length || !(saving || (saleId !== undefined && saleId !== sale.order.id))) sale.newSale();
    setRestoring(cart);
  }) };
}
