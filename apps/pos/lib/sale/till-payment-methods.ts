import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultPaymentMethods, paymentMethodOf, type PaymentMethodDescriptor, type SyncContext, type TallyConnector } from '@tallyui/core';
import { deepEqual } from 'rxdb/plugins/utils';
import { fetchWithDeadline } from '../online/fetch-with-deadline';
import { codeOnlyCoupon } from '../orders/sent-addresses';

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

// The store's newest answer per address, for every reader on the page (#766): the read that STARTED last wins, whichever
// answers last. Storage only carries it over a page load.
const newest = new Map<string, { read: number; methods: readonly PaymentMethodDescriptor[]; tiles: readonly PaymentMethodDescriptor[]; again: boolean }>();
const readers = new Set<(baseUrl: string) => void>();
let started = 0;

/** The list to fall back on. */
const keptTiles = (baseUrl: string) => newest.get(baseUrl)?.tiles ?? storedMethods(baseUrl);

/** For tests only: empties the record, as a page load does. */
export function forgetPaymentMethods() { newest.clear(); }

export function useTillPaymentMethods(
  connector: Pick<TallyConnector, 'paymentMethods'> | undefined,
  context: () => SyncContext,
  hold = false,
  /** The sale that has something in it. A new one reads the list again (#739). */
  saleId?: string,
  /** Whether the store gets each payment's own method id: without them an open payment never holds a list the store cannot record. */
  methodIdsSent = true,
) {
  // undefined while loading, null after a failure with no list to fall back on.
  const [answer, setAnswer] = useState<{ connector: typeof connector; methods: readonly PaymentMethodDescriptor[] | null }>();
  const result = answer?.connector === connector ? answer?.methods : undefined;
  // The page's record or the list kept from an earlier session, for the single pane while the first read runs.
  const stored = useMemo(() => {
    try { return connector?.paymentMethods ? keptTiles(context().baseUrl) : null; } catch { return null; }
  }, [connector, context]);
  const [held, setHeld] = useState<readonly PaymentMethodDescriptor[]>();
  const [reading, setReading] = useState(false);
  const retry = useRef<() => void>(() => {});
  const warned = useRef(false);
  useEffect(() => {
    let cancelled = false;
    let running = false;
    let address: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setAnswer(undefined);
    setHeld(undefined);
    setReading(false);
    function show(baseUrl: string) {
      const record = newest.get(baseUrl);
      if (cancelled || baseUrl !== address || !record) return;
      setAnswer({ connector, methods: record.tiles });
      clearTimeout(timer);
      // No rows, or nothing to take a payment with, is an answer, but not one to sell on for long: ask again, as after a failure.
      if (record.again) timer = setTimeout(read, 60_000);
    }
    async function read() {
      if (cancelled || running || !connector?.paymentMethods) return;
      clearTimeout(timer);
      running = true;
      setReading(true);
      const number = ++started;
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
        address = request.baseUrl;
        const sent = await connector.paymentMethods({ ...request, fetch: notingFetch });
        if (cancelled) return;
        // No rows is Cash alone, kept like any other answer: the store's newest answer outranks the kept list (front desk, 27 Dec 2026).
        const methods = empty ? [APP_PAYMENT_METHODS[0]] : sent;
        const tiles = tillPaymentMethods(methods);
        const builtIn = tiles === APP_PAYMENT_METHODS && methods !== tiles;
        // A plugin update answers 404 for some seconds: with a list to fall back on that is a failed read, not an old plugin.
        // Rows not switched off and none left is one too: the connector could not read them.
        if ((builtIn && (!notFound || keptTiles(request.baseUrl))) || (notSwitchedOff && methods.length === 0)) {
          throw new Error('The store sent no usable payment list.');
        }
        // Every answer of the store can be the record; the till's own Cash and Card are not one.
        if (builtIn) {
          clearTimeout(timer);
          setAnswer({ connector, methods: tiles });
          return;
        }
        if (number < (newest.get(address)?.read ?? 0)) {
          show(address);
          return;
        }
        newest.set(address, { read: number, methods, tiles, again: empty || tiles.length === 0 });
        const lists = storedLists();
        lists[address] = methods;
        try { globalThis.localStorage.setItem(KEY, JSON.stringify(lists)); } catch { /* The record has it. */ }
        for (const reader of readers) reader(address);
      } catch (error) {
        if (cancelled) return;
        if (!warned.current) console.warn('till payment methods:', error);
        warned.current = true;
        // A failed read never takes away the list this reader shows; the page's record or the stored list comes first.
        const kept = request ? keptTiles(request.baseUrl) : null;
        setAnswer(now => ({ connector, methods: kept ?? (now?.connector === connector ? now?.methods : null) ?? null }));
        // Another reader's answer may have armed it while this read ran.
        clearTimeout(timer);
        timer = setTimeout(read, 60_000);
      } finally {
        running = false;
        if (!cancelled) setReading(false);
      }
    }
    retry.current = read;
    readers.add(show);
    void read();
    return () => { cancelled = true; readers.delete(show); clearTimeout(timer); };
  }, [connector, context]);
  // After the effect above: on mount its first read is already running, so this adds none.
  useEffect(() => { if (saleId) retry.current(); }, [saleId]);

  // Keep the first usable tiles in an open payment, never its loading or problem message. Tiles no longer usable make way for the next.
  useEffect(() => {
    setHeld(previous => hold ? [previous, result].find(list => usable(list, methodIdsSent)) ?? undefined : undefined);
  }, [hold, result, methodIdsSent]);
  const shown = !connector?.paymentMethods ? APP_PAYMENT_METHODS : hold && usable(held, methodIdsSent) && result !== undefined ? held : result;
  const problem = shown === null ? 'unread' as const : shown?.length === 0 ? 'none' as const : undefined;
  return {
    methods: shown ?? [], ready: !!shown?.length, problem, reading, stored,
    retry: () => { retry.current(); },
  };
}

/** The `order.create` version from which a payment's own method id is sent (`@tallyui/pos` src/pos-order/command.ts, `methodIds`). */
const METHOD_ID_ORDER_CREATE_VERSION = 10;

/** Whether the store gets each payment's own method id. A sale with a code-only coupon goes in an older form without them. */
export const sendsMethodIds = (orderCreate: number, order: Parameters<typeof codeOnlyCoupon>[0]): boolean =>
  orderCreate >= METHOD_ID_ORDER_CREATE_VERSION && !codeOnlyCoupon(order);

type SplitList = Pick<ReturnType<typeof useTillPaymentMethods>, 'methods' | 'ready' | 'problem'>;

/** What the split pane offers: when the store gets no method ids it records any other manual method as Card, so only Cash and Card are taken by hand. */
export function recordedMethods(list: SplitList, methodIdsSent: boolean): SplitList {
  if (methodIdsSent || list.methods.length === 0) return list;
  const methods = tillPaymentMethods(list.methods.filter(({ id, capture }) => capture.mode !== 'manual' || APP_PAYMENT_METHODS.some(own => own.id === id)));
  return methods.length > 0 ? { ...list, methods } : { ...list, methods, ready: false, problem: 'none' };
}

/** Whether the split pane can take a payment with this list. */
const usable = (methods: readonly PaymentMethodDescriptor[] | null | undefined, methodIdsSent: boolean): boolean =>
  !!methods && recordedMethods({ methods, ready: true, problem: undefined }, methodIdsSent).methods.length > 0;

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
