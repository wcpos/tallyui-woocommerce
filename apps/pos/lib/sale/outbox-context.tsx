import { createContext, useContext, useMemo, useRef } from 'react';
import type { JSX, ReactNode } from 'react';
import type { RxStorage } from 'rxdb';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { getDeviceId, useOrderOutbox } from '@tallyui/pos';
import type { CommandTransport } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { useSession } from '../auth/session-context';
import { useCatalogue } from '../catalogue/catalogue-context';
import { openOrderStore, ordersDatabaseName } from './order-store';
import { orderTransport, ownerToken } from './order-transport';

// The key this device's id is kept under in web storage, sent on every order command (getDeviceId)
const DEVICE_ID_KEY = 'tallywoo.device_id';

type Outbox = (ReturnType<typeof useOrderOutbox> & { enabled: true }) | { enabled: false };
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
  const outbox = useOrderOutbox({
    storeKey: transport ? storeKey : null,
    open: name => openOrderStore(name, storage),
    transport: () => transport!,
    // Without the store maximum, every first send is capped at v3; v7 carries the note (TallyUI ADR-083).
    getMaxOrderCreateVersion: () => latestCatalogue.current?.capabilities?.orderCreate,
    // ADR-099: the store's custom-line facts, read on a first send; absent means none (order.create 14 only for listed facts).
    getCustomLineFacts: () => latestCatalogue.current?.capabilities?.customLineFacts,
    deviceId: transport ? getDeviceId(typeof localStorage === 'undefined' ? null : localStorage, DEVICE_ID_KEY) : '',
  });
  return <OutboxContext.Provider value={transport ? { ...outbox, enabled: true } : { enabled: false }}>{children}</OutboxContext.Provider>;
}

export function useOutbox(): Outbox {
  return useContext(OutboxContext);
}
