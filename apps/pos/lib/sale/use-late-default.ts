import { useRef, useState } from 'react';
import type { CustomerSummary, useSale } from '@tallyui/pos';
import { holdsSomething, typedOnSale } from './typed-address';

/** What is remembered of the open sale. Plain values, never the order: an order object in state loops the render. */
interface Followed { id: string; blank: boolean; typed: boolean; customer: string | null; mine: boolean }

/**
 * The default customer can arrive, or change, after the cashier has started. The library then restarts a blank sale with
 * it, which would replace the customer the cashier picked and drop what was typed or added. So a new default waits while the open
 * sale is blank and the cashier's (`mine`: a picked customer, a typed address or tax id), and for as long as a blank sale holds
 * a note, a discount, a coupon, a custom field or the tax exempt mark (#913). Any other sale is given it at once: a blank one
 * takes it, one with a product, a fee or shipping keeps its customer and the default counts from the next sale (#873).
 */
export function useLateDefault(incoming: CustomerSummary | null | undefined) {
  const [given, setGiven] = useState(incoming);
  const last = useRef<Followed | undefined>(undefined);
  return {
    /** The default customer for `useSale`. */
    given,
    /** The cashier picked a customer for the open sale: any, Guest and the default itself included. */
    chose() { if (last.current) last.current.mine = true; },
    /** Called during render, so no frame shows the wrong customer. `resumed`: the open sale came out of the parked ones. */
    follow({ stage, order }: Pick<ReturnType<typeof useSale>, 'stage' | 'order'>, resumed: boolean) {
      const was = last.current;
      // The library's own test for restarting an idle sale.
      const blank = stage.kind === 'cart' && !order.lineItems.length && !order.fees?.length && !order.shipping?.length;
      const typed = typedOnSale(order);
      const customer = order.customer?.id ?? null;
      // New tax rates restart a blank sale under a new id with its customer, address and tax ids kept: still the same sale. A
      // restart for a new default changes the customer, so what is said below of the old id is not carried over.
      const same = !!was && (was.id === order.id || (was.blank && blank && was.customer === customer && was.typed === typed));
      const mine = (same && was.mine) || typed || resumed || customer !== (given?.id ?? null);
      last.current = { id: order.id, blank, typed, customer, mine };
      if (given !== incoming && !(blank && (mine || holdsSomething(order)))) setGiven(incoming);
    },
  };
}
