export interface StoreSite {
  name: string;
  home: string;
  wpApiUrl: string;
  wcposApiUrl: string;
  authUrl: string;
}

export type DiscoveryStage = 'finding-store' | 'checking-wordpress' | 'checking-wcpos';
export type ConnectStage = DiscoveryStage | 'checking-token' | 'saving';

export class SiteError extends Error {
  constructor(readonly code: 'invalid_url' | 'unreachable' | 'timeout' | 'rest_restricted' | 'not_wordpress' | 'no_wcpos' | 'wcpos_outdated' | 'bot_challenge' | 'token_blocked', message: string) {
    super(message);
  }
}

// v2: packages/core/src/screens/auth/hooks/use-url-discovery.ts:26 DISCOVERY_PROBE_TIMEOUT_MS.
export const DISCOVERY_TIMEOUT_MS = 10_000;
// v2: packages/core/src/screens/auth/hooks/use-site-connect.ts:237-276.
export const TOKEN_CHECK_TIMEOUT_MS = 3_000;

export function normalizeSiteUrl(input: string): string {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new SiteError('invalid_url', 'Enter a valid store URL.');
  }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    url.protocol = 'https:';
  }
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export async function discoverSite(input: string, fetchImpl: typeof fetch = fetch, onStage?: (stage: DiscoveryStage) => void): Promise<StoreSite> {
  const normalized = normalizeSiteUrl(input);
  const typedRoot = `${normalized}/wp-json`;
  const reported = new Set<DiscoveryStage>();
  const report = (stage: DiscoveryStage) => {
    if (reported.has(stage)) return;
    reported.add(stage);
    onStage?.(stage);
  };
  report('finding-store');
  try {
    return await lookupIndex(typedRoot, fetchImpl, report);
  } catch (firstError) {
    // Browsers can reject the index request under a page URL as unreachable.
    if (!(firstError instanceof SiteError) || !['unreachable', 'not_wordpress'].includes(firstError.code)) {
      throw firstError;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
    let page: Response;
    let advertisedRoot: string;
    try {
      // WCPOS exposes Link to browsers only with _method=HEAD and no custom headers.
      page = await fetchImpl(`${normalized}/?_method=HEAD`, { method: 'HEAD', signal: controller.signal });
    } catch { throw firstError; }
    finally { clearTimeout(timer); }
    throwIfBotChallenge(page);
    try {
      const link = page.headers.get('Link')?.match(/<([^>]+)>[^,]*?;\s*rel\s*=\s*"https:\/\/api\.w\.org\/"(?=\s*(?:[,;]|$))/)?.[1];
      if (!link || !/^https?:\/\//i.test(link) || /[?#]/.test(link)) throw firstError;
      advertisedRoot = normalizeSiteUrl(link);
      if (new URL(advertisedRoot).pathname === '/') throw firstError;
    } catch {
      throw firstError;
    }
    if (advertisedRoot === typedRoot) throw firstError;
    return lookupIndex(advertisedRoot, fetchImpl, report, true);
  }
}

// v2: screens/auth/hooks/bot-challenge.ts.
function throwIfBotChallenge(response: Response) {
  if (response.headers.get('cf-mitigated')?.trim().toLowerCase() === 'challenge') {
    throw new SiteError('bot_challenge', "This store's hosting setup is blocking the app — the details page names the exact cause and fix.");
  }
}

async function lookupIndex(root: string, fetchImpl: typeof fetch, onStage: (stage: DiscoveryStage) => void, fromLink = false): Promise<StoreSite> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(`${root}/?wcpos=1&_fields=name,url,home,namespaces,authentication`, {
      headers: { 'X-WCPOS': '1' }, signal: controller.signal,
    });
  } catch {
    // v2 copy: auth.site_took_too_long_to_respond, auth.could_not_reach_the_site (use-api-discovery.ts:145).
    throw controller.signal.aborted
      ? new SiteError('timeout', 'The site took too long to respond — check the server and try again')
      : new SiteError('unreachable', "Couldn't reach the site — check the connection and try again");
  } finally {
    clearTimeout(timer);
  }
  throwIfBotChallenge(response);
  onStage?.('checking-wordpress');
  let index;
  try {
    index = await response.json();
  } catch {
    throw new SiteError('not_wordpress', 'Site does not seem to be a WordPress site');
  }
  // v2: use-api-discovery.ts:164-182 isRestrictedApi, a security plugin blocking the REST API.
  if (response.status === 401 || response.status === 403) {
    throw new SiteError('rest_restricted', typeof index?.message === 'string' && index.message ? index.message
      : 'The WordPress REST API on this site requires authentication. A security plugin may be blocking public access to the REST API.');
  }
  if (!Array.isArray(index?.namespaces)) {
    throw new SiteError('not_wordpress', 'Site does not seem to be a WordPress site');
  }
  onStage?.('checking-wcpos');
  const authUrl = index.authentication?.wcpos?.endpoints?.authorization;
  if (!index.namespaces.includes('wcpos/v2') &&
    index.namespaces.some((namespace: unknown) => typeof namespace === 'string' && namespace.startsWith('wcpos/'))) {
    throw new SiteError('wcpos_outdated', 'Please update your WCPOS plugin');
  }
  if (!index.namespaces.includes('wcpos/v2') || !authUrl) {
    throw new SiteError('no_wcpos', 'The store needs the WCPOS Free plugin 1.10 or later.');
  }
  const home = index.home.replace(/\/+$/, '');
  const wpApiUrl = fromLink ? root : `${home}/wp-json`;
  return { name: index.name, home, wpApiUrl, wcposApiUrl: `${wpApiUrl}/wcpos/v2`, authUrl };
}

/** Throws `token_blocked` only when the store itself says the Authorization header did not arrive; anything less clear resolves. */
export async function checkLoginToken(site: StoreSite, fetchImpl: typeof fetch = fetch): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_CHECK_TIMEOUT_MS);
  let blocked = false;
  try {
    // The number keeps a cached answer to another request from being read as this one's.
    const response = await fetchImpl(`${site.wcposApiUrl}/echo?_=${Date.now()}`, {
      headers: { Authorization: 'Bearer mock.connect.test', 'X-WCPOS': '1' }, signal: controller.signal,
    });
    const answer = response.ok ? await response.json() : null;
    blocked = answer?.v === 1 && answer.headers?.authorization?.received === false;
  } catch {
    // No answer is no reason to stop: an older plugin has no such route.
  } finally {
    clearTimeout(timer);
  }
  if (blocked) {
    throw new SiteError('token_blocked', "The store's server is blocking the login token — ask your host about the Authorization header.");
  }
}
