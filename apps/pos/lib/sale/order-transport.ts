import type { OrderCreateEnvelope, ServerCapabilities } from '@tallyui/core';
import { createWooCommandTransport, createWooCommerceConnector, readWooCapabilities } from '@tallyui/connector-woocommerce';
import type { CommandTransport } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { fetchWithDeadline } from '../online/fetch-with-deadline';
import { trusted } from './store-version';

const connector = createWooCommerceConnector();

export class CashierChangedError extends Error {}

/** The live access token, but only while the live session is `owner`'s cashier at `owner`'s site. */
export function ownerToken(owner: Session, getLive: () => Session | null): () => string {
  return () => {
    const live = getLive();
    if (live && live.site.home === owner.site.home && live.tokens.user.uuid === owner.tokens.user.uuid) {
      return live.tokens.accessToken;
    }
    throw new CashierChangedError('The signed-in cashier changed; this order waits for its own cashier.');
  };
}

export function orderTransport(session: Session, getToken: () => string): CommandTransport<OrderCreateEnvelope> & {
  readCapabilities(): Promise<ServerCapabilities | undefined>;
} {
  // G3: WCPOS 1.10.x push (M3-spike-paid-push.md).
  // getToken reads the latest token, because the session refreshes it.
  const baseUrl = session.site.wcposApiUrl;
  const getHeaders = () => connector.auth.getHeaders({ token: getToken() });
  return {
    ...createWooCommandTransport({ baseUrl, getHeaders }),
    async readCapabilities() {
      // The connector also reports 3 when either of these requests fails.
      let status = false, site = false;
      try {
        const capabilities = await readWooCapabilities({
          connectorId: connector.id, baseUrl, headers: getHeaders(),
          async fetch(input, init) {
            const response = await fetchWithDeadline(input, init);
            const url = String(input);
            if (response.ok && (url.endsWith('/status') || url.endsWith('/site'))) {
              const body = await response.clone().json();
              if (body && typeof body === 'object' && !Array.isArray(body)) {
                if (url.endsWith('/status')) status = true;
                else site = typeof body.wcpos_version === 'string' && body.wcpos_version.length > 0;
              }
            }
            return response;
          },
        });
        return trusted(capabilities) || (status && site) ? capabilities : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
