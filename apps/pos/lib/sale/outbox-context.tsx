import { createContext, useContext, useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type { RxStorage } from 'rxdb';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { getDeviceId, outboxLogger, useOrderOutbox } from '@tallyui/pos';
import type { CommandTransport } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { useSession } from '../auth/session-context';
import { useCatalogue } from '../catalogue/catalogue-context';
import { openOrderStore, ordersDatabaseName } from './order-store';
import { orderTransport, ownerToken } from './order-transport';

// The key this device's id is kept under in web storage, sent on every order command (getDeviceId)
const DEVICE_ID_KEY = 'tallywoo.device_id';
// An order store still opening after this long counts as failed, so the cashier is told to reload; a late open still makes the till ready.
// Kept apart from the register list's 15 s wait: tests tell the two timers apart by their delay.
const ORDER_STORE_OPEN_LIMIT_MS = 20_000;

type Outbox = (ReturnType<typeof useOrderOutbox> & { enabled: true; openFailed: boolean }) | { enabled: false };
const OutboxContext = createContext<Outbox>({ enabled: false });

export function OutboxProvider({ children, transportFor, storage }: {
  children: ReactNode;
  transportFor?: (session: Session) => CommandTransport<OrderCreateEnvelope> | null;
  storage?: RxStorage<any, any>;
}): JSX.Element {
  const { session } = useSession();
  const { catalogue } = useCatalogue();
  const latest = useRef(session);
  const latestCatalogue = useRef(catalogue);
  latest.current = session;
  latestCatalogue.current = catalogue;
  const storeKey = session ? ordersDatabaseName(session) : null;
  const transport = useMemo(() => {
    const createTransport = transportFor ?? (s => orderTransport(s, ownerToken(s, () => latest.current),
      () => latestCatalogue.current?.capabilities?.multiplePayments === true,
      () => latestCatalogue.current?.capabilities?.coupons === true));
    return session ? createTransport(session) : null;
  }, [storeKey]);
  const [lastOpen, setLastOpen] = useState<{ key: string; failed: boolean } | null>(null);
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
    // Without the store maximum, every first send is capped at v3; v7 carries the note (TallyUI ADR-083).
    getMaxOrderCreateVersion: () => latestCatalogue.current?.capabilities?.orderCreate,
    // ADR-099: the store's custom-line facts, read on a first send; absent means none (order.create 14 only for listed facts).
    getCustomLineFacts: () => latestCatalogue.current?.capabilities?.customLineFacts,
    deviceId: transport ? getDeviceId(typeof localStorage === 'undefined' ? null : localStorage, DEVICE_ID_KEY) : '',
  });
  const openFailed = lastOpen?.key === storeKey && lastOpen.failed;
  return <OutboxContext.Provider value={transport ? { ...outbox, enabled: true, openFailed } : { enabled: false }}>{children}</OutboxContext.Provider>;
}

export function useOutbox(): Outbox {
  return useContext(OutboxContext);
}
