import type { OrderCreateEnvelope, ServerCapabilities } from '@tallyui/core';
import { createWooCommandTransport, createWooCommerceConnector, readWooCapabilities } from '@tallyui/connector-woocommerce';
import { outboxLogger, type CommandTransport } from '@tallyui/pos';
import type { Session } from '../auth/session';
import { fetchWithDeadline } from '../online/fetch-with-deadline';
import { trusted } from './store-version';
import type { CorrectTender } from './tender-correction';

const connector = createWooCommerceConnector();

// /status counts as dead after this many reads in a row without a usable answer, the first of them at least this long ago.
// Both must hold, because pressing Retry four times is not proof. With the pauses in store-version.ts it takes about 35 s.
const DEAD_STATUS_READS = 4;
const DEAD_STATUS_MS = 30_000;
// From this order.create version on a sale carries its note; an assumed lower one is not used.
const ASSUMED_ORDER_CREATE_MIN = 7;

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

/** The body when it is a JSON object. Reads a clone, so the response keeps its own. */
async function jsonObject(response: Response): Promise<Record<string, unknown> | undefined> {
  const body = await response.clone().json().catch(() => undefined);
  return body && typeof body === 'object' && !Array.isArray(body) ? body : undefined;
}

// A sale with several payments asks /status before it goes out. A dead answer becomes a 500 here, because the outbox passes
// over a sale the store fails, but not over a lost connection. When /site rejects as well, the connection is lost.
const sendFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  if (!url.endsWith('/status')) return globalThis.fetch(input, init);
  let response: Response | undefined;
  try {
    response = await globalThis.fetch(input, init);
  } catch {
    await globalThis.fetch(url.replace(/status$/, 'site'), init);
  }
  return response && (!response.ok || await jsonObject(response)) ? response : new Response(null, { status: 500 });
};

export function orderTransport(session: Session, getToken: () => string): CommandTransport<OrderCreateEnvelope> & {
  readCapabilities(): Promise<ServerCapabilities | undefined>;
  /** Asks the store to record a finished sale's payment under another method. */
  correctTender: CorrectTender;
} {
  // G3: WCPOS 1.10.x push (M3-spike-paid-push.md).
  // getToken reads the latest token, because the session refreshes it.
  const baseUrl = session.site.wcposApiUrl;
  const getHeaders = () => connector.auth.getHeaders({ token: getToken() });
  let statusFailures = 0, statusFailedAt = 0;
  return {
    ...createWooCommandTransport({ baseUrl, getHeaders, fetch: sendFetch }),
    correctTender: async request => connector.tenderCorrection!({ connectorId: connector.id, baseUrl, headers: getHeaders() }, request),
    async readCapabilities() {
      // The connector also reports 3 when either of these requests fails.
      let status = false, site = false, assumed = false;
      try {
        const capabilities = await readWooCapabilities({
          connectorId: connector.id, baseUrl, headers: getHeaders(),
          async fetch(input, init) {
            const url = String(input);
            const response = await fetchWithDeadline(input, init).catch(error => {
              if (url.endsWith('/status')) return new Response(null, { status: 500 });
              throw error;
            });
            if (response.ok && (url.endsWith('/status') || url.endsWith('/site'))) {
              const body = await jsonObject(response);
              if (body) {
                if (url.endsWith('/status')) status = true;
                else site = typeof body.wcpos_version === 'string' && body.wcpos_version.length > 0;
              }
            }
            if (!url.endsWith('/status')) return response;
            if (status || response.status === 401) {
              statusFailures = 0;
              return response;
            }
            if (!statusFailures++) statusFailedAt = Date.now();
            assumed = statusFailures >= DEAD_STATUS_READS && Date.now() - statusFailedAt >= DEAD_STATUS_MS;
            // The connector goes by the plugin version on an empty object. A 403 would end the read before /site, a 500 does not.
            return new Response('{}', { status: assumed ? 200 : 500 });
          },
        });
        if (assumed) {
          if (!capabilities || !trusted(capabilities) || capabilities.orderCreate < ASSUMED_ORDER_CREATE_MIN) return undefined;
          outboxLogger.warn("The store's status could not be read, so its plugin version decides");
        }
        return trusted(capabilities) || (status && site) ? capabilities : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
