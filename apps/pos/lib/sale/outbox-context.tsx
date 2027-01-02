import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { JSX, ReactNode } from 'react';
import type { RxStorage } from 'rxdb';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { getDeviceId, outboxLogger, useOrderOutbox } from '@tallyui/pos';
import type { CommandTransport } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { useSession } from '../auth/session-context';
import { useCatalogue } from '../catalogue/catalogue-context';
import { useIsOnline } from '../online/online-status';
import { holdTill } from '../till-hold';
import { openOrderStore, ordersDatabaseName } from './order-store';
import { orderTransport, ownerToken } from './order-transport';
import { storeVersion } from './store-version';
import { useTenderCorrection, type CorrectTender } from './tender-correction';

// The key this device's id is kept under in web storage, sent on every order command (getDeviceId)
const DEVICE_ID_KEY = 'tallywoo.device_id';
// An order store still opening after this long counts as failed, so the cashier is told to reload; a late open still makes the till ready.
// Kept apart from the register list's 15 s wait: tests tell the two timers apart by their delay.
export const ORDER_STORE_OPEN_LIMIT_MS = 20_000;

// After this many failed reads in a row the wait is not a hiccup, so the till says what to do at the store.
const STORE_STUCK_READS = 4;

/** What the cashier reads while `storeStuck`; `sales` names them as the screen does. */
export const storeStuckText = (sales: 'new sales' | 'its sales') => `This till still cannot read the store's settings, so ${sales} wait here. `
  + 'In WordPress, open Plugins and check that WCPOS is active and up to date. If a security plugin runs there, let it allow addresses '
  + 'that contain /wcpos/v2/. The sales go out by themselves once the store answers.';

type Outbox = (ReturnType<typeof useOrderOutbox> & {
  enabled: true; openFailed: boolean; offline?: boolean; storeUnread?: boolean; storeStuck?: boolean;
  /** The store can change the payment method of a finished sale, and this till can write it down. */
  tenderCorrectionReady: boolean;
  /** Says which register and session this till is at; `null` takes the reader away. */
  bindTill: ReturnType<typeof useTenderCorrection>['bindTill'];
})
  | { enabled: false };
const OutboxContext = createContext<Outbox>({ enabled: false });

export function OutboxProvider({ children, transportFor, storage }: {
  children: ReactNode;
  transportFor?: (session: Session) => (CommandTransport<OrderCreateEnvelope> & {
    readCapabilities?: ReturnType<typeof orderTransport>['readCapabilities'];
    correctTender?: CorrectTender;
  }) | null;
  storage?: RxStorage<any, any>;
}): JSX.Element {
  const { session } = useSession();
  const { catalogue } = useCatalogue();
  const online = useIsOnline();
  const latest = useRef(session);
  const latestCatalogue = useRef(catalogue);
  latest.current = session;
  latestCatalogue.current = catalogue;
  const storeKey = session ? ordersDatabaseName(session) : null;
  const transport = useMemo(() => {
    const createTransport = transportFor ?? (s => orderTransport(s, ownerToken(s, () => latest.current)));
    return session ? createTransport(session) : null;
  }, [storeKey]);
  // Test transports without a store reader keep using the catalogue alone.
  const version = useMemo(() => transport?.readCapabilities
    ? storeVersion(transport.readCapabilities, () => latestCatalogue.current?.capabilities)
    : undefined, [transport, storeKey]);
  const waiting = useSyncExternalStore(version?.subscribe ?? (() => () => {}), version?.waiting ?? (() => undefined), () => undefined);
  useEffect(() => {
    version?.start();
    return () => version?.stop();
  }, [version]);
  useEffect(() => { if (online) version?.wake(); }, [version, online]);
  useEffect(() => { version?.wake(); }, [version, catalogue?.capabilities]);
  const [lastOpen, setLastOpen] = useState<{ key: string; failed: boolean } | null>(null);
  // Always there, as the outbox looks for it once, when it opens. What it answers needs the outbox's own orders, so it is set below.
  const correctionOffer = useRef<ReturnType<typeof useTenderCorrection>['offer']>(() => undefined);
  const outbox = useOrderOutbox({
    storeKey: transport ? storeKey : null,
    open: async name => {
      const opening = { key: name, failed: false };
      setLastOpen(opening);
      const markFailed = () => setLastOpen(current => current === opening ? { key: name, failed: true } : current);
      const limit = setTimeout(markFailed, ORDER_STORE_OPEN_LIMIT_MS);
      try {
        return await openOrderStore(name, storage);
      } catch (error) {
        markFailed();
        outboxLogger.error('Order store could not open', { error: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        clearTimeout(limit);
      }
    },
    transport: () => transport!,
    getMaxOrderCreateVersion: version?.getMaxOrderCreateVersion ?? (() => latestCatalogue.current?.capabilities?.orderCreate),
    getCustomLineFacts: version?.getCustomLineFacts ?? (() => latestCatalogue.current?.capabilities?.customLineFacts),
    deviceId: transport ? getDeviceId(typeof localStorage === 'undefined' ? null : localStorage, DEVICE_ID_KEY) : '',
    tenderCorrection: () => correctionOffer.current(),
  });
  const correction = useTenderCorrection({ orders: outbox.orders, listed: !!catalogue?.capabilities?.tenderCorrection, correct: transport?.correctTender });
  correctionOffer.current = correction.offer;
  // An order on its way to the store gets its answer written down before another tab takes the till.
  const { sending } = outbox.state;
  useEffect(() => sending ? holdTill('write') : undefined, [sending]);
  const openFailed = lastOpen?.key === storeKey && lastOpen.failed;
  const value: Outbox = transport ? { ...outbox, enabled: true, openFailed, ...(!online && { offline: true }),
    tenderCorrectionReady: correction.ready, bindTill: correction.bindTill } : { enabled: false };
  if (value.enabled && version && waiting) {
    const { nextAt, failed } = waiting;
    value.storeUnread = true;
    value.storeStuck = online && failed >= STORE_STUCK_READS;
    // An older answer about another send does not say why these sales wait.
    value.state = { ...outbox.state, refused: undefined, backendMissing: undefined,
      sending: nextAt === undefined, nextAttemptAt: nextAt, lastRetryReason: 'store_unread' };
    value.flush = () => { version.wake(); return outbox.flush(); };
  }
  return <OutboxContext.Provider value={value}>{children}</OutboxContext.Provider>;
}

export function useOutbox(): Outbox {
  return useContext(OutboxContext);
}
