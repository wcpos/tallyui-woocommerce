import { fetchWithDeadline } from '../online/fetch-with-deadline';
import { usableToken, type AuthTokens } from './login';
import type { StoreSite } from './site';

// epoch ms when this cashier came onto this till (signed in or switched to); absent on sessions saved before it was recorded
export interface Session { site: StoreSite; tokens: AuthTokens; signedInAt?: number }
export const SESSION_KEY = 'tallywoo.session';
export const PENDING_KEY = 'tallywoo.auth.pending';
// The other cashiers signed in at this till, by site home; the active one stays under SESSION_KEY
export const CASHIERS_KEY = 'tallywoo.cashiers';
export const REFRESH_WINDOW_SECONDS = 360;

// A stored value without its store or its user is no session. One whose token is broken or whose uuid is missing still is:
// the till holds the first (#737), and Clear All Local Data must find the databases of the second.
export function loadSession(storage?: Storage): Session | null {
  try {
    const stored = JSON.parse((storage ?? globalThis.localStorage).getItem(SESSION_KEY) ?? 'null');
    const user = stored?.tokens?.user;
    return typeof stored?.site?.home === 'string' && typeof user === 'object' && user !== null ? stored : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session, storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).setItem(SESSION_KEY, JSON.stringify(session));
  } catch {}
}

export function clearSession(storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).removeItem(SESSION_KEY);
  } catch {}
}

export function loadCashiers(storage?: Storage): Record<string, Session[]> {
  try {
    return JSON.parse((storage ?? globalThis.localStorage).getItem(CASHIERS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function saveCashiers(cashiers: Record<string, Session[]>, storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).setItem(CASHIERS_KEY, JSON.stringify(cashiers));
  } catch {}
}

export class SessionExpiredError extends Error {}
/** A renewal answered with a token no request can carry: the store's answer is broken, the sign-in has not ended. */
export class UnusableTokenError extends Error {}

const askRenewal = (session: Session, fetchImpl: typeof fetch) => fetchImpl(`${session.site.wcposApiUrl}/auth/refresh`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-WCPOS': '1' },
  body: JSON.stringify({ refresh_token: session.tokens.refreshToken }),
});

/** Asks the store whether it has ended this saved sign-in. Only its own invalid_grant says so (1.10.20 sends that with a 200);
 *  a busy store, a firewall or no connection does not. The answer's token is dropped: nothing stored changes. */
export async function signInEnded(session: Session, fetchImpl: typeof fetch = fetchWithDeadline): Promise<boolean> {
  try {
    const response = await askRenewal(session, fetchImpl);
    return response.status < 500 && (await response.json())?.error === 'invalid_grant';
  } catch {
    return false;
  }
}

export async function refreshSession(
  session: Session, fetchImpl: typeof fetch = fetchWithDeadline, nowSeconds = Math.floor(Date.now() / 1000),
): Promise<Session> {
  if (usableToken(session.tokens.accessToken) && session.tokens.expiresAt - REFRESH_WINDOW_SECONDS > nowSeconds) return session;
  const response = await askRenewal(session, fetchImpl);
  if (response.status >= 500) throw new Error(`refresh failed: ${response.status}`);
  if (response.status >= 400) {
    // A firewall, a proxy or a busy store answers 403, 404 or 429 too: the code alone says nothing about the sign-in. The store's
    // own refusal names itself in the body; 401 alone counts because a security plugin can hide that body.
    const ended = response.status === 401
      || ['invalid_grant', 'invalid_request'].includes((await response.json().catch(() => null))?.error);
    throw ended ? new SessionExpiredError() : new Error(`refresh failed: ${response.status}`);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error('refresh failed: bad body');
  }
  // No token at all is a refusal: WCPOS can answer invalid_grant with a 200.
  if (typeof body?.access_token !== 'string') throw new SessionExpiredError();
  if (!usableToken(body.access_token)) throw new UnusableTokenError();
  return {
    ...session,
    tokens: {
      ...session.tokens,
      accessToken: body.access_token,
      expiresAt: body.expires_at == null
        ? nowSeconds + Number.parseInt(String(body.expires_in), 10)
        : Number.parseInt(String(body.expires_at), 10),
    },
  };
}
