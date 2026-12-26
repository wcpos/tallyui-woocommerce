import { useEffect, useRef, useState } from 'react';
import { defaultPaymentMethods, paymentMethodOf, type PaymentMethodDescriptor, type SyncContext, type TallyConnector } from '@tallyui/core';
import { deepEqual } from 'rxdb/plugins/utils';
import { fetchWithDeadline } from '../online/fetch-with-deadline';

// Off until the single-tender path rounds too (desk ruling of 28 Nov, (e)): one path rounding alone is never shipped.
export const TILL_CASH_ROUNDING = false;

// The desk ruling of 22 Nov: on a 404 the till offers its own pos_cash/pos_card, never the library's cash/external (P4).
export const APP_PAYMENT_METHODS: readonly PaymentMethodDescriptor[] = [
  { ...paymentMethodOf('cash'), id: 'pos_cash', title: 'Cash' },
  { ...paymentMethodOf('external'), id: 'pos_card', title: 'Card' },
];

export function tillPaymentMethods(methods: readonly PaymentMethodDescriptor[] | undefined): readonly PaymentMethodDescriptor[] {
  if (!methods || deepEqual(methods, defaultPaymentMethods())) {
    return APP_PAYMENT_METHODS;
  }
  return methods.some(method => method.capture.mode === 'manual') ? methods : [];
}

// The rows have TallyUI's shape. An upgrade that changes it needs a new key.
const KEY = 'tallywoo.payment_methods.v1';
const isObject = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);

function storedLists(): Record<string, readonly PaymentMethodDescriptor[]> {
  try {
    const lists = JSON.parse(globalThis.localStorage.getItem(KEY) ?? '{}');
    return isObject(lists) ? lists : {};
  } catch { return {}; }
}

function storedMethods(baseUrl: string) {
  const list = storedLists()[baseUrl];
  return Array.isArray(list) && list.every(row => typeof row?.id === 'string' && typeof row.title === 'string'
    && typeof row.capture?.mode === 'string' && isObject(row.capabilities) && isObject(row.defaults))
    ? tillPaymentMethods(list) : null;
}

export function useTillPaymentMethods(
  connector: Pick<TallyConnector, 'paymentMethods'> | undefined,
  context: () => SyncContext,
  hold = false,
) {
  // undefined while loading, null after a failure without a stored list.
  const [answer, setAnswer] = useState<{ connector: typeof connector; methods: readonly PaymentMethodDescriptor[] | null }>();
  const result = answer?.connector === connector ? answer?.methods : undefined;
  const [held, setHeld] = useState<readonly PaymentMethodDescriptor[]>();
  const [reading, setReading] = useState(false);
  const retry = useRef<() => void>(() => {});
  const warned = useRef(false);
  useEffect(() => {
    let cancelled = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setAnswer(undefined);
    setHeld(undefined);
    setReading(false);
    async function read() {
      if (cancelled || running || !connector?.paymentMethods) return;
      clearTimeout(timer);
      running = true;
      setReading(true);
      let request: SyncContext | undefined;
      try {
        request = context();
        const methods = await connector.paymentMethods({ ...request, fetch: fetchWithDeadline });
        if (cancelled) return;
        const tiles = tillPaymentMethods(methods);
        setAnswer({ connector, methods: tiles });
        const lists = storedLists();
        if (tiles === APP_PAYMENT_METHODS && methods !== tiles) {
          if (!(request.baseUrl in lists)) return;
          delete lists[request.baseUrl];
        } else lists[request.baseUrl] = methods;
        try { globalThis.localStorage.setItem(KEY, JSON.stringify(lists)); } catch {}
      } catch (error) {
        if (cancelled) return;
        if (!warned.current) console.warn('till payment methods:', error);
        warned.current = true;
        setAnswer({ connector, methods: request ? storedMethods(request.baseUrl) : null });
        timer = setTimeout(read, 60_000);
      } finally {
        running = false;
        if (!cancelled) setReading(false);
      }
    }
    retry.current = read;
    void read();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [connector, context]);

  // Keep the first usable tiles in an open payment, never its loading or problem message.
  useEffect(() => {
    if (!hold) setHeld(undefined);
    else if (result?.length) setHeld(previous => previous ?? result);
  }, [hold, result]);
  const shown = !connector?.paymentMethods ? APP_PAYMENT_METHODS : hold && held && result !== undefined ? held : result;
  const problem = shown === null ? 'unread' as const : shown?.length === 0 ? 'none' as const : undefined;
  return {
    methods: shown ?? [], ready: !!shown?.length, problem, reading,
    retry: () => { retry.current(); },
  };
}
