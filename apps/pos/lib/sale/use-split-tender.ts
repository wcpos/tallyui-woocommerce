import { useCallback, useMemo, useState } from 'react';
import { pickFigure, useTender, type TenderPicker } from '@tallyui/components';
import { wireMethodOf, type PaymentMethodDescriptor } from '@tallyui/core';
import { inMotionMinor, type Payment, type TenderAction, type TenderState, type useSale } from '@tallyui/pos';
import { useDueAgainClearsAmount, useScanClearsAmount, type ScanEnds } from '../scan/use-scan-clears-amount';

export const noRounding = (method: PaymentMethodDescriptor): PaymentMethodDescriptor =>
  method.defaults.rounding ? { ...method, defaults: { ...method.defaults, rounding: null } } : method;

/** The store's title of the method a payment was taken with, else what the till calls it. */
export const paymentTitle = (methods: readonly PaymentMethodDescriptor[], leg: Pick<Payment, 'method' | 'methodId'>): string =>
  methods.find(m => m.id === (leg.methodId ?? leg.method))?.title ?? (leg.method === 'cash' ? 'Cash' : 'Card');

/**
 * The amount on the line of cash nobody typed, of a method the pane offers; it can differ from the one held. Else undefined. As in
 * @tallyui/components 6.62.0 src/sale/tender-pane.tsx:477-504, for its `sendKey` (:741-747). The till's cash rounding is off.
 */
export function untouchedCashMinor(order: ReturnType<typeof useSale>['order'], state: TenderState, methods: readonly PaymentMethodDescriptor[]): number | undefined {
  const method = methods.find(m => m.id === state.methodId && m.capture.mode === 'manual' && !m.unavailable);
  if (state.entryMode === 'percent' || (state.entryDirty && !state.entryShare) || !method || wireMethodOf(method) !== 'cash') return undefined;
  const balance = order.balanceDueMinor;
  const free = balance - inMotionMinor(order.payments);
  const pick = state.plan || order.lineItems.some(line => line.unitPriceMinor < 0) ? null : pickFigure(order, state.pickedUnits);
  const target = pick ? Math.min(pick.minor, free) : balance;
  return target < balance ? target : Math.min(state.entryMinor, Math.max(0, free));
}

/** The split payment as the till holds it: the methods it offers, and the picked method, typed amount and split plan. */
export type SplitTender = {
  methods: readonly PaymentMethodDescriptor[]; state: TenderState; dispatch: (action: TenderAction) => void;
  /** A scan cleared the amount, and nothing was done since. */
  scanned: boolean;
  /** A digit from the keyboard reaches the amount. */
  typed: () => void;
  /**
   * The pane says whether its offline question is open: a scan then leaves the amount that is asked about. As it closes,
   * `taken` says how: only an amount that was not taken is cleared afterwards.
   */
  onAsking: (open: boolean, taken?: boolean) => void;
  /** Picks the items this payment is for: with Split open, while money is due and the sale is not being saved. */
  picker?: TenderPicker;
};

/** The stage `useTender` reads until the methods have arrived. */
const NOT_STARTED: ReturnType<typeof useSale>['stage'] = { kind: 'cart' };

/** The split payment's state. The till holds it, so it outlives the pane, which goes for the cancel question and on a rotation. */
export function useSplitTender({ sale, methods, ready, cashRounding, scanEnds }: {
  sale: ReturnType<typeof useSale>; methods: readonly PaymentMethodDescriptor[];
  /** The split path is on and its methods have arrived. */
  ready: boolean;
  /** D7: false strips every descriptor's rounding (the shipped `TILL_CASH_ROUNDING`). */
  cashRounding: boolean;
  /** The till's scan detector; without one the hook listens by itself. */
  scanEnds?: ScanEnds;
}): SplitTender {
  const base = useMemo(() => cashRounding ? methods : methods.map(noRounding), [methods, cashRounding]);
  const tenderMethods = useMemo(() => [...base], [base]);
  // `useTender` picks its method once, as the stage becomes `tender`, so the tender starts when the methods arrive.
  const { state, dispatch: send, picker } = useTender(ready ? sale : { ...sale, stage: NOT_STARTED }, tenderMethods);
  const [asking, setAsking] = useState(false);
  // A scan can end after the pane its digits were typed on has gone, so the detector lives as long as the amount does.
  const { scanned, typed, dispatch, forget } = useScanClearsAmount({ active: ready && sale.stage.kind === 'tender', busy: sale.saving || asking,
    payment: `${sale.order.id}:${sale.order.payments.length}`, dispatch: send, scanEnds });
  const onAsking = useCallback((open: boolean, taken = false) => {
    if (taken) forget();
    setAsking(open);
  }, [forget]);
  // It compares the balance with the one before, so it lives as long as the amount does.
  useDueAgainClearsAmount(sale.order.balanceDueMinor, state.entryDirty && state.entryMinor !== 0, dispatch);
  return { methods: base, state, dispatch, scanned, typed, onAsking,
    picker: sale.saving || sale.order.balanceDueMinor <= 0 ? undefined : picker };
}
