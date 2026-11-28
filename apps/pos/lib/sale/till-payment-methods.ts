import { useEffect, useState } from 'react';
import { defaultPaymentMethods, paymentMethodOf, type PaymentMethodDescriptor, type SyncContext, type TallyConnector } from '@tallyui/core';
import { deepEqual } from 'rxdb/plugins/utils';

// The desk ruling of 22 Nov: on a 404 the till offers its own pos_cash/pos_card, never the library's cash/external (P4).
export const APP_PAYMENT_METHODS: readonly PaymentMethodDescriptor[] = [
  { ...paymentMethodOf('cash'), id: 'pos_cash', title: 'Cash' },
  { ...paymentMethodOf('external'), id: 'pos_card', title: 'Card' },
];

export function tillPaymentMethods(methods: readonly PaymentMethodDescriptor[] | undefined): readonly PaymentMethodDescriptor[] {
  if (!methods?.some(method => method.capture.mode === 'manual') || deepEqual(methods, defaultPaymentMethods())) {
    return APP_PAYMENT_METHODS;
  }
  return methods;
}

export function useTillPaymentMethods(
  connector: Pick<TallyConnector, 'paymentMethods'> | undefined,
  context: () => SyncContext,
): { methods: readonly PaymentMethodDescriptor[]; ready: boolean } {
  const [result, setResult] = useState<readonly PaymentMethodDescriptor[]>();
  useEffect(() => {
    let cancelled = false;
    setResult(undefined);
    void (async () => {
      if (!connector?.paymentMethods) return;
      try {
        const methods = await connector.paymentMethods(context());
        if (!cancelled) setResult(methods);
      } catch (error) {
        if (cancelled) return;
        console.warn('till payment methods:', error);
        setResult([]);
      }
    })();
    return () => { cancelled = true; };
  }, [connector, context]);
  return {
    methods: tillPaymentMethods(connector?.paymentMethods ? result : undefined),
    ready: !connector?.paymentMethods || result !== undefined,
  };
}
