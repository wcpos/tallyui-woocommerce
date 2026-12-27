import { useEffect, useMemo, useRef, useState } from 'react';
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
  /** The sale that has something in it. A new one reads the list again (#739). */
  saleId?: string,
) {
  // undefined while loading, null after a failure with no list to fall back on.
  const [answer, setAnswer] = useState<{ connector: typeof connector; methods: readonly PaymentMethodDescriptor[] | null }>();
  const result = answer?.connector === connector ? answer?.methods : undefined;
  // The list kept from an earlier session, for the single pane while the first read runs.
  const stored = useMemo(() => {
    try { return connector?.paymentMethods ? storedMethods(context().baseUrl) : null; } catch { return null; }
  }, [connector, context]);
  const [held, setHeld] = useState<readonly PaymentMethodDescriptor[]>();
  const [reading, setReading] = useState(false);
  const retry = useRef<() => void>(() => {});
  const warned = useRef(false);
  useEffect(() => {
    let cancelled = false;
    let running = false;
    let unsaved = false;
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
      let notFound = false;
      let empty = false;
      let notSwitchedOff = false;
      // The connector gives one result for a 404 and unreadable rows, and one for no rows, rows switched off and unreadable switches or limits.
      const notingFetch: typeof fetch = async (input, init) => {
        const response = await fetchWithDeadline(input, init);
        if (!String(input).endsWith('/payment-methods')) return response;
        notFound = response.status === 404;
        // A body that is not JSON is the connector's to refuse.
        const body = response.ok ? await response.clone().json().catch(() => undefined) : undefined;
        const sent: unknown[] = Array.isArray(body?.methods) ? body.methods : [];
        empty = Array.isArray(body?.methods) && sent.length === 0;
        notSwitchedOff = sent.some(row => (row as { pos_enabled?: unknown } | null)?.pos_enabled !== false);
        return response;
      };
      try {
        request = context();
        const sent = await connector.paymentMethods({ ...request, fetch: notingFetch });
        if (cancelled) return;
        // No rows is Cash alone, kept like any other answer: the store's newest answer outranks the kept list (front desk, 27 Dec 2026).
        const methods = empty ? [APP_PAYMENT_METHODS[0]] : sent;
        const tiles = tillPaymentMethods(methods);
        const builtIn = tiles === APP_PAYMENT_METHODS && methods !== tiles;
        // A plugin update answers 404 for some seconds: with a stored list that is a failed read, not an old plugin.
        // Rows not switched off and none left is one too: the connector could not read them.
        if ((builtIn && (!notFound || storedMethods(request.baseUrl))) || (notSwitchedOff && methods.length === 0)) {
          throw new Error('The store sent no usable payment list.');
        }
        setAnswer({ connector, methods: tiles });
        // No rows, or nothing to take a payment with, is an answer, but not one to sell on for long: ask again, as after a failure.
        if (empty || tiles.length === 0) timer = setTimeout(read, 60_000);
        // Every answer of the store replaces the stored list; the till's own Cash and Card are not one.
        if (builtIn) return;
        const lists = storedLists();
        lists[request.baseUrl] = methods;
        try { globalThis.localStorage.setItem(KEY, JSON.stringify(lists)); unsaved = false; } catch { unsaved = true; }
      } catch (error) {
        if (cancelled) return;
        if (!warned.current) console.warn('till payment methods:', error);
        warned.current = true;
        // A failed read never takes away the list the till has in memory. The stored one comes first, because Orders reads and
        // stores the list too and its answer can be newer; not when storage refused this till's last answer.
        const kept = request ? storedMethods(request.baseUrl) : null;
        setAnswer(now => {
          const own = now?.connector === connector ? now?.methods : null;
          return { connector, methods: (unsaved ? own ?? kept : kept ?? own) ?? null };
        });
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
  // After the effect above: on mount its first read is already running, so this adds none.
  useEffect(() => { if (saleId) retry.current(); }, [saleId]);

  // Keep the first usable tiles in an open payment, never its loading or problem message.
  useEffect(() => {
    if (!hold) setHeld(undefined);
    else if (result?.length) setHeld(previous => previous ?? result);
  }, [hold, result]);
  const shown = !connector?.paymentMethods ? APP_PAYMENT_METHODS : hold && held && result !== undefined ? held : result;
  const problem = shown === null ? 'unread' as const : shown?.length === 0 ? 'none' as const : undefined;
  return {
    methods: shown ?? [], ready: !!shown?.length, problem, reading, stored,
    retry: () => { retry.current(); },
  };
}

/** What the single payment pane offers: the store's own Cash and Card taken by hand (it runs no reader), Cash first. Until the store has answered, its kept list; with none, Cash alone. */
export function useSinglePaymentMethods(
  list: Pick<ReturnType<typeof useTillPaymentMethods>, 'methods' | 'ready' | 'problem' | 'stored'>,
  /** A payment is on the sale. */
  entered: boolean,
): readonly PaymentMethodDescriptor[] {
  const rows = list.ready ? list.methods : list.problem === 'none' ? [] : list.stored ?? [APP_PAYMENT_METHODS[0]];
  const offered = APP_PAYMENT_METHODS.flatMap(({ id }) => rows.find(method => method.id === id && method.capture.mode === 'manual' && !method.unavailable) ?? []);
  // A payment on the sale keeps the tiles it was taken with.
  const [kept, setKept] = useState<readonly PaymentMethodDescriptor[]>();
  if (!entered && kept) setKept(undefined);
  if (entered && !kept && offered.length > 0) setKept(offered);
  return (entered && kept) || offered;
}
