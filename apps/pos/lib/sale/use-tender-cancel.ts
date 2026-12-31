import { useEffect, useRef, useState } from 'react';
import { AFTER_CLOSE_PAYMENTS_CHANGED, cashVoidRefusal, EARLIER_CASH_OTHER_REGISTER, legStatus, SALE_FINISHED } from '@tallyui/pos';
import type { Payment, TenderVoid, useSale } from '@tallyui/pos';
import { recordTenderVoids, type TenderVoidCollection } from './tender-voids';
import { REGISTER_ID } from '../register/register-id';

/** A journalled void that the sale subsequently refused. */
export const VOID_RECORDED_KEPT = 'The void was recorded, but the sale kept the payment. Remove it again. If it stays, finish the sale with it or ask a manager.';

/** The refusal voidTender or removeTender would give this leg now, read from the sale's state; undefined when neither would refuse for these reasons. */
function legRefusal(sale: ReturnType<typeof useSale>, payment: Payment): string | undefined {
  if (sale.stage.kind === 'receipt') return SALE_FINISHED;
  if (sale.order.afterClose?.payments.some(leg => leg.id === payment.id)) return AFTER_CLOSE_PAYMENTS_CHANGED;
  if (payment.locked) return 'The store already holds this payment.';
  // voidTender refuses this only after the journal is written; its other answers have their own path.
  if (sale.voidRefusal(payment.id) === 'other_register') return EARLIER_CASH_OTHER_REGISTER;
  return undefined;
}

/**
 * On a sale another order finished: 'held' payments are in that order too and are not given back. The library matches a manual
 * payment without a time by amount only, a guess, so the cashier has to 'check' it. No entry: to give back.
 */
export function finishedOrderMarks(sale: Pick<ReturnType<typeof useSale>, 'finishedElsewhere' | 'heldElsewhere' | 'order'>): ReadonlyMap<string, 'held' | 'check'> {
  const marks = new Map<string, 'held' | 'check'>();
  if (!sale.finishedElsewhere) return marks;
  for (const payment of sale.order.payments) {
    if (legStatus(payment) === 'voided') continue;
    if (payment.captureMode !== 'server' && payment.takenAt === undefined) marks.set(payment.id, 'check');
    else if (sale.heldElsewhere.includes(payment.id)) marks.set(payment.id, 'held');
  }
  return marks;
}

export interface TenderCancel {
  /** The "Cancel payments" view is open. */
  cancelling: boolean;
  /** The last void refusal or journal write failure, shown above the tender. */
  voidError: string | undefined;
  /** Cancel pressed: opens the void view when legs are taken, else cancels at once. */
  requestCancel(): void;
  /** Keep payments: closes the void view. */
  keepPayments(): void;
  /** Cancel payments: voids live legs latest first. A tap while one runs does nothing. */
  confirmCancel(): Promise<void>;
  /** Voids one taken leg or removes an untaken one. */
  removeLeg(id: string): Promise<void>;
}
export interface TenderCancelContext {
  /** Resolved inside the write's try, as before: a missing collection is a reported write failure. */
  collection(): TenderVoidCollection;
  sessionId: string | undefined;
  cashierRef: string;
}
/** Earlier cash is recorded as paid out before the void. Other legs are journalled first. */
export function useTenderCancel(sale: ReturnType<typeof useSale>, context: TenderCancelContext): TenderCancel {
  const [cancelling, setCancelling] = useState(false);
  const [voidError, setVoidError] = useState<string>();
  const removing = useRef(new Set<string>());
  const stayRef = useRef({ saleId: sale.order.id, ids: new Set<string>() });
  if (stayRef.current.saleId !== sale.order.id) {
    stayRef.current = { saleId: sale.order.id, ids: new Set<string>() };
  }
  const stay = stayRef.current;
  const cancelRunning = useRef(false);
  useEffect(() => {
    if (sale.stage.kind !== 'tender') { setCancelling(false); setVoidError(undefined); }
  }, [sale.stage.kind]);

  async function voidTenders(payments: readonly Payment[], reason: TenderVoid['reason'], paidOut = false): Promise<boolean> {
    try {
      const collection = context.collection();
      await recordTenderVoids(collection, payments, {
        saleId: sale.order.id, currency: sale.order.currency, reason,
        registerId: REGISTER_ID, sessionId: context.sessionId,
        cashierRef: context.cashierRef, deviceTime: new Date().toISOString(),
        deviceTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (stayRef.current !== stay) return false;
      setVoidError(undefined);
      return true;
    } catch (error) {
      if (stayRef.current !== stay) return false;
      const message = error instanceof Error ? error.message : String(error);
      setVoidError(paidOut
        ? `The cash was recorded as paid out and the payment cancelled, but the void was not noted: ${message}`
        : `The void was not recorded, so the payment was kept: ${message}`);
      return false;
    }
  }

  function takeOff(leg: Payment): boolean {
    if (stay.ids.has(leg.id)) return true;
    let off: boolean;
    if (leg.takenAt !== undefined) off = sale.voidTender(leg.id);
    else {
      sale.removeTender(leg.id);
      off = sale.tenderAmount(leg.id) === null || ((leg.captureMode ?? 'manual') === 'manual' && sale.voidTender(leg.id));
    }
    if (off) stay.ids.add(leg.id);
    return off;
  }
  async function removePayment(payment: Payment, reason: TenderVoid['reason']): Promise<boolean> {
    const { id } = payment;
    if (sale.isEarlierCash(id)) {
      if (stay.ids.has(id)) return true;
      if (!(await sale.voidEarlierCash(id))) {
        if (stayRef.current === stay) setVoidError(undefined);
        return false;
      }
      if (stayRef.current === stay) stay.ids.add(id);
      await voidTenders([payment], reason, true);
      return stayRef.current === stay;
    }
    // Asked again: the answer may have changed while an earlier payment was paid out.
    const refusal = legRefusal(sale, payment);
    if (refusal) { setVoidError(`The payment was kept: ${refusal}`); return false; }
    if (!(await voidTenders([payment], reason)) || stayRef.current !== stay) return false;
    if (!takeOff(payment)) { setVoidError(VOID_RECORDED_KEPT); return false; }
    return true;
  }

  async function removeLeg(id: string) {
    if (sale.saving) return;
    const payment = sale.order.payments.find(payment => payment.id === id);
    if (!payment || legStatus(payment) === 'voided' || removing.current.has(id)) return;
    if (finishedOrderMarks(sale).has(id)) { setCancelling(true); return; }
    if (cashVoidRefusal(sale.order, id, sale.cashRoundingParts())) { sale.voidTender(id); return; }
    const reason = legRefusal(sale, payment);
    if (reason) { setVoidError(`The payment was kept: ${reason}`); return; }
    removing.current.add(id);
    try {
      await removePayment(payment, 'removed');
    } finally { removing.current.delete(id); }
  }

  function requestCancel() {
    if (sale.saving) return;
    if (sale.order.payments.some(p => legStatus(p) !== 'voided')) setCancelling(true);
    else sale.cancelTender();
  }

  return { cancelling, voidError, requestCancel, removeLeg,
    keepPayments: () => setCancelling(false),
    confirmCancel: async () => {
      if (sale.saving) { setCancelling(false); return; }
      if (cancelRunning.current) return;
      cancelRunning.current = true;
      try {
      const marks = finishedOrderMarks(sale);
      const live = sale.order.payments.filter(p => legStatus(p) !== 'voided' && marks.get(p.id) !== 'held');
      const close = async () => {
        setCancelling(false);
        // On such a copy complete() makes no order: it clears the copy, or says why it cannot.
        if ([...marks.values()].includes('held')) await sale.complete();
        else sale.cancelTender();
      };
      for (const leg of live) {
        const reason = legRefusal(sale, leg);
        if (reason) { setVoidError(`The payment was kept: ${reason}`); return; }
      }
      if (live.some(leg => sale.isEarlierCash(leg.id))) {
        for (const leg of [...live].reverse()) {
          if (!(await removePayment(leg, 'cancelled')) || stayRef.current !== stay) return;
        }
        await close();
        return;
      }
      if (live.length > 0 && !(await voidTenders(live, 'cancelled'))) return;
      if (stayRef.current !== stay) return;
      for (const leg of [...live].reverse()) {
        if (!takeOff(leg)) { setVoidError(VOID_RECORDED_KEPT); setCancelling(false); return; }
      }
      await close();
      } finally { cancelRunning.current = false; }
    },
  };
}
