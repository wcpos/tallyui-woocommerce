import { useEffect, useMemo, useRef } from 'react';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorUnauthorizedError, type SyncContext } from '@tallyui/core';
import { useStoreSettings, type StoreSettingsState } from '@tallyui/pos';
import { usableToken } from '../auth/login';
import type { Session } from '../auth/session';
import { fetchWithDeadline } from '../online/fetch-with-deadline';

/** The store refused the sign-in itself (401). A 403 is not one: signing in again returns the same user. */
export function isRefusedSignIn(error: unknown): boolean {
  return error instanceof ConnectorUnauthorizedError && error.status === 401;
}

/** `hold` is told which access token the store refused, so the banner offers Log in; a later token asks again by itself.
 *  A refused refresh leaves the previous settings ready. */
export function useTillStoreSettings(session: Session | null, hold?: (accessToken: string) => void): StoreSettingsState {
  const latest = useRef(session);
  latest.current = session;
  const url = session?.site.wcposApiUrl;
  const connector = useMemo(() => createWooCommerceConnector(), [url]);
  // The Authorization header of the last request the store refused: one read can outlive a renewal or a cashier switch,
  // so only the request itself knows which token was refused.
  const refusedHeader = useRef<string | null>(null);
  const context = useMemo<SyncContext>(() => ({
    connectorId: connector.id,
    baseUrl: url ?? '',
    fetch: async (input, init) => {
      const response = await fetchWithDeadline(input, init);
      if (response.status === 401) refusedHeader.current = new Headers(init?.headers).get('Authorization');
      return response;
    },
    get headers() {
      const token = latest.current?.tokens.accessToken ?? '';
      // The connector refuses an empty token before any request: remembered here, so that a later token is asked with.
      if (token === '') refusedHeader.current = '';
      return { ...connector.auth.getHeaders({ token }) };
    },
  }), [connector, url]);
  const store = useStoreSettings({ connector, context, loadChoice: () => undefined, saveChoice: () => {} });
  const token = session?.tokens.accessToken;
  // `session` is a dependency because every new session object clears the hold, one with the same token string too.
  useEffect(() => {
    if (!session || (store.state !== 'error' && store.state !== 'ready')) return;
    if (!isRefusedSignIn(store.state === 'ready' ? store.refreshError : store.error)) return;
    const refused = refusedHeader.current;
    // With nothing recorded, or a token no header carries unchanged, it holds: asking again could go on for ever.
    if (!usableToken(token) || refused === null || refused === connector.auth.getHeaders({ token }).Authorization) hold?.(session.tokens.accessToken);
    else if (store.state === 'ready') store.refresh();
    else store.retry();
  }, [store, session, token, hold, connector]);
  return store;
}
