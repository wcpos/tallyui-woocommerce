import { useEffect, useMemo, useRef } from 'react';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorUnauthorizedError, type SyncContext } from '@tallyui/core';
import { useStoreSettings, type StoreSettingsState } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { fetchWithDeadline } from '../online/fetch-with-deadline';

/** The store refused the sign-in itself (401). A 403 is not one: signing in again returns the same user. */
export function isRefusedSignIn(error: unknown): boolean {
  return error instanceof ConnectorUnauthorizedError && error.status === 401;
}

/** `hold` is told which access token the store refused, so the banner offers Log in; a later token asks again by itself. */
export function useTillStoreSettings(session: Session | null, hold?: (accessToken: string) => void): StoreSettingsState {
  const latest = useRef(session);
  latest.current = session;
  const url = session?.site.wcposApiUrl;
  const connector = useMemo(() => createWooCommerceConnector(), [url]);
  const context = useMemo<SyncContext>(() => ({
    connectorId: connector.id,
    baseUrl: url ?? '',
    fetch: fetchWithDeadline,
    get headers() {
      return { ...connector.auth.getHeaders({ token: latest.current?.tokens.accessToken ?? '' }) };
    },
  }), [connector, url]);
  const store = useStoreSettings({ connector, context, loadChoice: () => undefined, saveChoice: () => {} });
  const token = session?.tokens.accessToken;
  // The token the running attempt began with; kept while that attempt stands refused.
  const askedWith = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!token) return;
    if (store.state === 'loading') {
      askedWith.current ??= token;
    } else if (store.state !== 'error' || !isRefusedSignIn(store.error)) {
      askedWith.current = undefined;
    } else if (askedWith.current === token) {
      hold?.(token);
    } else {
      askedWith.current = undefined;
      store.retry();
    }
  }, [store, token, hold]);
  return store;
}
