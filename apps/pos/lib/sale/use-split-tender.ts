import { useCallback, useMemo, useState } from 'react';
import { useTender } from '@tallyui/components';
import type { PaymentMethodDescriptor } from '@tallyui/core';
import type { TenderAction, TenderState, useSale } from '@tallyui/pos';
import { useDueAgainClearsAmount, useScanClearsAmount, type ScanEnds } from '../scan/use-scan-clears-amount';

export const noRounding = (method: PaymentMethodDescriptor): PaymentMethodDescriptor =>
  method.defaults.rounding ? { ...method, defaults: { ...method.defaults, rounding: null } } : method;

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
  const { state, dispatch: send } = useTender(ready ? sale : { ...sale, stage: NOT_STARTED }, tenderMethods);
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
  return { methods: base, state, dispatch, scanned, typed, onAsking };
}
