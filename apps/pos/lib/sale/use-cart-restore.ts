import { useEffect, useRef, useState } from 'react';
import type { ProductTraits } from '@tallyui/core';
import type { useSale } from '@tallyui/pos';
import { restoreCart, type ParkedCart } from './parked-carts';
export interface CartRestore {
  /** The parked cart being restored, until its last line and coupon are back. */
  restoring: ParkedCart | undefined;
  /** Clears the sale and restores `cart` into it; resolves null once done, or a message when it broke and left an empty new sale. */
  restore(cart: ParkedCart): Promise<string | null>;
}
/** Restores a parked cart one step per render. */
export function useCartRestore(sale: ReturnType<typeof useSale>, products: any[], traits: ProductTraits<any>, currency: string, onDone: (message: string | undefined) => void): CartRestore {
  const [restoring, setRestoring] = useState<ParkedCart>();
  // Counts the steps: one the sale refuses leaves sale.order as it was, so waiting for a new order would never end.
  const [stepCount, setStepCount] = useState(0);
  const restoreSteps = useRef<ReturnType<typeof restoreCart> | null>(null);
  const restoreResolve = useRef<((result: string | null) => void) | null>(null);
  useEffect(() => {
    if (!restoring) return;
    restoreSteps.current ??= restoreCart(sale, restoring, products, traits, currency);
    let step: IteratorResult<void, string[]>;
    try {
      step = restoreSteps.current.next(sale);
    } catch (error) {
      restoreSteps.current = null;
      setRestoring(undefined);
      sale.newSale();
      restoreResolve.current?.(`The sale could not be resumed: ${error instanceof Error ? error.message : String(error)}.`);
      return;
    }
    if (step.done) {
      restoreSteps.current = null;
      setRestoring(undefined);
      const problems = step.value;
      const resolve = restoreResolve.current;
      restoreResolve.current = null;
      void (async () => {
        for (const code of restoring.coupons ?? []) {
          const refusal = await sale.applyCoupon(code).catch((error: unknown) => error instanceof Error ? error.message : String(error));
          if (refusal !== null) problems.push(`Coupon ${code} was removed: ${refusal}.`);
        }
        onDone(problems.join(' ') || undefined);
        resolve?.(null);
      })();
    } else setStepCount(count => count + 1);
  }, [restoring, stepCount]);
  return { restoring, restore: cart => new Promise<string | null>(resolve => {
    restoreResolve.current = resolve;
    sale.newSale();
    setRestoring(cart);
  }) };
}
