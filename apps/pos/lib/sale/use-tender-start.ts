import { useEffect, useLayoutEffect } from 'react';
import { RegisterSessionRequiredError, type useSale } from '@tallyui/pos';
import type { useRegister } from '../register/register-context';
import { cartLogger } from './cart-log';
import { LOCKED_COPY } from './till-lock';
import { hasPaymentInProgress } from './use-park-and-resume';

export interface TenderStartContext {
  register: ReturnType<typeof useRegister> | undefined;
  say(message: string | undefined): void;
}

/** Opens the tender: behind the register's sale session when sessions are on, and tells the register a payment is in progress. */
export function useTenderStart(sale: ReturnType<typeof useSale>, context: TenderStartContext): (method: 'cash' | 'external') => Promise<void> {
  const { register } = context;
  const inProgress = sale.stage.kind === 'tender' || hasPaymentInProgress(sale);
  useEffect(() => {
    register?.setTenderInProgress(inProgress);
  }, [register?.setTenderInProgress, inProgress]);

  // A tender opens with no payment on it, whatever the method, as v2's checkout does: startTender presets a full-total
  // payment for Card, which the ledger would show as taken. Only an accepted start sets a new stage, so a refusal keeps its error.
  useLayoutEffect(() => {
    if (sale.stage.kind === 'tender') sale.setTender(null);
  }, [sale.stage]);

  function beginTender(method: 'cash' | 'external', options?: Parameters<typeof sale.startTender>[1]) {
    sale.startTender(method, options);
    // v2 pay.tsx:177 logs the checkout start with the order total and line count.
    cartLogger.info('Checkout started', { total: sale.order.totalMinor, lineItemCount: sale.order.lineItems.length });
  }

  async function gatedStartTender(method: 'cash' | 'external') {
    // With no register the sale would belong to no session, and its cash would miss every closure.
    if (register?.unbound) { context.say(LOCKED_COPY.unbound); return; }
    if (!register?.enabled) { register?.setTenderInProgress(true); return beginTender(method); }
    try {
      const session = await register.requireSaleSession();
      register?.setTenderInProgress(true);
      beginTender(method, { session: session ?? undefined });
    } catch (error) {
      if (!(error instanceof RegisterSessionRequiredError)) throw error;
      context.say('Open the register to take payment.');
    }
  }

  return gatedStartTender;
}
