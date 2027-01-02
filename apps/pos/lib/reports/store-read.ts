import { useMemo } from 'react';
import type { SyncContext, TallyConnector } from '@tallyui/core';
import type { PosOrder, StoreOrdersInRange } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { mergeRoomOrders, type ReportStatusMode, type RoomOrder } from './room-orders';

export type ReportScope = 'store' | 'till';

// useStoreRefundsInRange skips a different createdVia but marks an undefined one unscoped.
// Every POS order has createdVia, so a returned order without it is from another source.
export function posRefundsConnector(connector: TallyConnector): TallyConnector {
  const { getOrders } = connector;
  if (!getOrders) return connector;
  return {
    ...connector,
    getOrders: async (context, ids, options) => (await getOrders(context, ids, options)).map(order =>
      order.createdVia === undefined ? { ...order, createdVia: '' } : order),
  };
}

/**
 * useStoreOrdersInRange restarts its read at page 1 for a new context object, so there is one per connector and site.
 * Its headers read that site's newest token at each request; after a sign-out or a site change it keeps the last one.
 */
export function useReportContext(connector: TallyConnector | undefined, session: Session | null): SyncContext | null {
  const url = session?.site.wcposApiUrl;
  const own = useMemo(() => {
    if (!connector || !session || !url) return null;
    const holder: { session: Session; context: SyncContext } = { session, context: { connectorId: connector.id, baseUrl: url,
      get headers() { return { ...connector.auth.getHeaders({ token: holder.session.tokens.accessToken }) }; },
    } };
    return holder;
  }, [connector, url]);
  if (own && session) own.session = session;
  return own?.context ?? null;
}

export type StoreRoom = { orders: RoomOrder[] | null; line: string | null };

/**
 * The figures count the store's orders only when the whole read landed (reports-plan §4 Fallback);
 * until then, or when any order could not be read, the till's own figures stand.
 */
export function storeRoom(read: StoreOrdersInRange, local: readonly PosOrder[], replaced?: ReadonlySet<string>, mode: ReportStatusMode = 'done'): StoreRoom {
  if (read.complete && read.error === null && read.unreadable === 0) {
    return { orders: mergeRoomOrders(read.orders, local, mode, replaced), line: null };
  }
  if (read.progress) {
    const { downloaded, total } = read.progress;
    return { orders: null, line: 'Reading store orders ' + downloaded + (total === null ? '' : ' of ' + total) };
  }
  return { orders: null, line: "Store unreachable: this till's sales only" };
}
