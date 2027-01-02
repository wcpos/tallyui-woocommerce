import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { checkLoginToken, discoverSite, DISCOVERY_TIMEOUT_MS, normalizeSiteUrl, SiteError, TOKEN_CHECK_TIMEOUT_MS } from '../lib/auth/site';
import { memoryStorage } from './memory-storage';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const home = 'https://claudes-mac-mini.tail6a20e3.ts.net:10000';
const index = {
  name: 'TallyUI WooCommerce dev store', url: home, home,
  namespaces: ['oembed/1.0', 'wcpos/v1', 'wcpos/v2', 'wc/v3', 'wp/v2'],
  authentication: { wcpos: { endpoints: { authorization: `${home}/wcpos-auth/` } } },
};

test.each([
  [' shop.example ', 'https://shop.example'],
  ['https://shop.example/', 'https://shop.example'],
  ['http://shop.example', 'https://shop.example'],
  ['http://shop.example:8080/pos/', 'https://shop.example:8080/pos'],
  ['https://shop.example/shop/?orderby=price#top', 'https://shop.example/shop'],
  ['https://shop.example/?page_id=5', 'https://shop.example'],
  ['http://localhost:8480', 'http://localhost:8480'],
  ['http://127.0.0.1:8480/', 'http://127.0.0.1:8480'],
])('normalizes %s', (input, expected) => {
  expect(normalizeSiteUrl(input)).toBe(expected);
});

test.each(['', 'https://bad host'])('rejects invalid URL %s', input => {
  expect(() => normalizeSiteUrl(input)).toThrow(SiteError);
  expect(() => normalizeSiteUrl(input)).toThrow(expect.objectContaining({ code: 'invalid_url' }));
});

test('discovers the real WCPOS index and sends the discovery header', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json(index));
  expect(await discoverSite(home, fetchImpl as unknown as typeof fetch)).toEqual({
    name: index.name, home, wpApiUrl: `${home}/wp-json`,
    wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/`,
  });
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
    `${home}/wp-json/?wcpos=1&_fields=name,url,home,namespaces,authentication`,
    { headers: { 'X-WCPOS': '1' }, signal: expect.any(AbortSignal) },
  );
});

test('uses the index home with its trailing slash removed', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({ ...index, home: `${home}/` }));
  expect((await discoverSite('shop.example', fetchImpl as unknown as typeof fetch)).home).toBe(home);
});

test("maps a network error to unreachable with v2's copy", async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockRejectedValue(new TypeError('offline'));
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
    code: 'unreachable', message: "Couldn't reach the site — check the connection and try again",
  });
});

test("gives up after v2's 10 s with the timeout copy", async () => {
  vi.useFakeTimers();
  // A store that never answers: the fake settles only when its signal aborts, as fetch does.
  const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  let failure: unknown;
  void discoverSite(home, fetchImpl as unknown as typeof fetch).catch((error: unknown) => { failure = error; });
  expect(DISCOVERY_TIMEOUT_MS).toBe(10_000);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(failure).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(failure).toMatchObject({
    code: 'timeout', message: 'The site took too long to respond — check the server and try again',
  });
});

// v2 use-api-discovery.ts:164-182 isRestrictedApi.
test("shows the store's own message for a 403 JSON block", async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValue(Response.json({ code: 'rest_forbidden', message: 'Blocked by Shield' }, { status: 403 }));
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
    code: 'rest_restricted', message: 'Blocked by Shield',
  });
});

test("shows v2's restricted copy for a 401 JSON without a message", async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValue(Response.json({ code: 'rest_not_logged_in' }, { status: 401 }));
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
    code: 'rest_restricted',
    message: 'The WordPress REST API on this site requires authentication. A security plugin may be blocking public access to the REST API.',
  });
});

test.each(['challenge', ' Challenge '])('names a Cloudflare challenge (cf-mitigated: %j)', async value => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValue(new Response('<html>Just a moment...</html>', { status: 403, headers: { 'cf-mitigated': value } }));
  const onStage = vi.fn();
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch, onStage)).rejects.toMatchObject({
    code: 'bot_challenge', message: "This store's hosting setup is blocking the app — the details page names the exact cause and fix.",
  });
  expect(onStage.mock.calls).toEqual([['finding-store']]);
});

test('a 403 without cf-mitigated: challenge stays not_wordpress', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValue(new Response('<html>Forbidden</html>', { status: 403, headers: { 'cf-mitigated': 'block' } }));
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
    code: 'not_wordpress', message: 'Site does not seem to be a WordPress site',
  });
});

test.each([new Response('<html>Store</html>'), Response.json({ name: 'Store' })])(
  'rejects a response without a WordPress index', async response => {
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(response);
    await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code: 'not_wordpress' });
  },
);

test.each([{ ...index, namespaces: ['wp/v2'] }, { ...index, authentication: {} }])(
  'requires WCPOS v2 and its login URL', async body => {
    const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json(body));
    await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
      code: 'no_wcpos', message: expect.stringContaining('WCPOS Free plugin 1.10 or later'),
    });
  },
);

test('reports the discovery stages in order', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json(index));
  const onStage = vi.fn();
  await discoverSite(home, fetchImpl as unknown as typeof fetch, onStage);
  expect(onStage.mock.calls.map(call => call[0])).toEqual(['finding-store', 'checking-wordpress', 'checking-wcpos']);
});

test('stops reporting at the check that fails', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(new Response('<html>Store</html>'));
  const onStage = vi.fn();
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch, onStage)).rejects.toMatchObject({
    code: 'not_wordpress', message: 'Site does not seem to be a WordPress site',
  });
  expect(onStage.mock.calls.map(call => call[0])).toEqual(['finding-store', 'checking-wordpress']);
});

test('reports an older WCPOS API as outdated', async () => {
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValue(Response.json({ ...index, namespaces: ['wcpos/v1', 'wp/v2'] }));
  await expect(discoverSite(home, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
    code: 'wcpos_outdated', message: 'Please update your WCPOS plugin',
  });
});

const shop = 'https://shop.example';
const page = `${shop}/shop`;
const indexPath = '/wp-json/?wcpos=1&_fields=name,url,home,namespaces,authentication';
const apiLink = `<${shop}/wp-json/>; rel="https://api.w.org/"`;
const indexInit = { headers: { 'X-WCPOS': '1' }, signal: expect.any(AbortSignal) };
const requests = [
  [page + indexPath, indexInit],
  [`${page}/?_method=HEAD`, { method: 'HEAD', signal: expect.any(AbortSignal) }],
  [shop + indexPath, indexInit],
];

const unreachable = () => { throw new TypeError('Failed to fetch'); };
const html404 = () => new Response('<html>Not found</html>', { status: 404 });
const linkedPage = () => new Response(null, { headers: { Link: apiLink } });
const neverAnswers = (init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
});

function pageFetch(
  first: (init?: RequestInit) => Response | Promise<Response>,
  head: (init?: RequestInit) => Response | Promise<Response> = linkedPage,
  root = () => Response.json({ ...index, home: shop }),
  rootUrl = shop + indexPath,
) {
  return vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    .mockImplementation(async (input, init) => {
      if (input === page + indexPath && !init?.method) return first(init);
      if (input === `${page}/?_method=HEAD` && init?.method === 'HEAD') return head(init);
      if (input === rootUrl && !init?.method) return root();
      throw new Error(`Unexpected request to ${input}`);
    });
}

test('R-1: uses the advertised index.php path for both APIs', async () => {
  const rootUrl = `${shop}/index.php${indexPath}`;
  const Link = `<${shop}/index.php/wp-json/>; rel="https://api.w.org/"`;
  const fetchImpl = pageFetch(html404, () => new Response(null, { headers: { Link } }), undefined, rootUrl);
  const site = await discoverSite(page, fetchImpl as unknown as typeof fetch);
  expect(fetchImpl.mock.calls).toStrictEqual([...requests.slice(0, 2), [rootUrl, indexInit]]);
  expect(site).toMatchObject({
    home: shop, wpApiUrl: `${shop}/index.php/wp-json`, wcposApiUrl: `${shop}/index.php/wp-json/wcpos/v2`,
  });
});

test('R-2: finds a renamed API at the typed store address after a 404 HTML index', async () => {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === shop + indexPath && !init?.method) return html404();
    if (input === `${shop}/?_method=HEAD` && init?.method === 'HEAD') {
      return new Response(null, { headers: { Link: `<${shop}/api/>; rel="https://api.w.org/"` } });
    }
    if (input === shop + indexPath.replace('/wp-json/', '/api/') && !init?.method) return Response.json({ ...index, home: shop });
    throw new Error(`Unexpected request to ${input}`);
  });
  expect((await discoverSite(shop, fetchImpl as unknown as typeof fetch)).wpApiUrl).toBe(`${shop}/api`);
});

test('R-3: upgrades an uppercase HTTP API link without a trailing slash', async () => {
  const Link = '<HTTP://shop.example/api>; rel="https://api.w.org/"';
  const rootUrl = shop + indexPath.replace('/wp-json/', '/api/');
  const fetchImpl = pageFetch(unreachable, () => new Response(null, { headers: { Link } }), undefined, rootUrl);
  expect((await discoverSite(page, fetchImpl as unknown as typeof fetch)).wpApiUrl).toBe(`${shop}/api`);
});

test('R-5: keeps the advertised wp-json root (passes on the old code)', async () => {
  const fetchImpl = pageFetch(html404);
  expect((await discoverSite(page, fetchImpl as unknown as typeof fetch)).wpApiUrl).toBe(`${shop}/wp-json`);
});

test('R-6: uses index home when the typed www address answers directly (passes on the old code)', async () => {
  const fetchImpl = vi.fn(async () => Response.json({ ...index, home: shop }));
  const site = await discoverSite('https://www.shop.example', fetchImpl as unknown as typeof fetch);
  expect(site.wpApiUrl).toBe(`${shop}/wp-json`);
});

test('finds the store from a page when the browser rejects the first index request', async () => {
  const fetchImpl = pageFetch(unreachable);
  const site = await discoverSite(page, fetchImpl as unknown as typeof fetch);
  expect(site.home).toBe(shop);
  expect(fetchImpl.mock.calls).toStrictEqual(requests);
  expect(fetchImpl.mock.calls[1][1]).not.toHaveProperty('headers');
});

test('finds the store from the Link on a 404 page after a 404 HTML index', async () => {
  const fetchImpl = pageFetch(html404, () => new Response(null, { status: 404, headers: { Link: apiLink } }));
  expect((await discoverSite(page, fetchImpl as unknown as typeof fetch)).home).toBe(shop);
  expect(fetchImpl.mock.calls).toStrictEqual(requests);
});

test.each([
  ['the second of three links', `<${shop}/other/wp-json/>; rel="alternate"; title="JSON", ${apiLink}, <${shop}/?p=45>; rel=shortlink`],
  ['an HTTP link', '<http://shop.example/wp-json/>; rel="https://api.w.org/"'],
])('uses the HTTPS root index for %s', async (_label, link) => {
  const fetchImpl = pageFetch(unreachable, () => new Response(null, { headers: { Link: link } }));
  expect((await discoverSite(page, fetchImpl as unknown as typeof fetch)).home).toBe(shop);
  expect(fetchImpl.mock.calls).toStrictEqual(requests);
});

test('B-2: a page challenge takes precedence over a usable Link', async () => {
  const fetchImpl = pageFetch(unreachable, () => new Response(null, { headers: { 'cf-mitigated': 'challenge', Link: apiLink } }));
  await expect(discoverSite(page, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code: 'bot_challenge' });
  expect(fetchImpl.mock.calls).toStrictEqual(requests.slice(0, 2));
});

for (const code of ['unreachable', 'not_wordpress']) {
  test(`B-1: reports a page challenge after ${code}`, async () => {
    const fetchImpl = pageFetch(code === 'unreachable' ? unreachable : html404,
      () => new Response(null, { status: 403, headers: { 'cf-mitigated': 'Challenge ' } }));
    await expect(discoverSite(page, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({
      code: 'bot_challenge', message: "This store's hosting setup is blocking the app — the details page names the exact cause and fix.",
    });
    expect(fetchImpl.mock.calls).toStrictEqual(requests.slice(0, 2));
  });

  test.each([
    ['B-3: cf-mitigated block without a Link (already passes)', () => new Response(null, { headers: { 'cf-mitigated': 'block' } })],
    ['no Link header', () => new Response(null)],
    ['other relations', () => new Response(null, { headers: { Link: `<${shop}/wp-json/>; rel="https://api.w.org/other"` } })],
    ['plain permalinks', () => new Response(null, { headers: { Link: `<${shop}/?rest_route=/>; rel="https://api.w.org/"` } })],
    ['R-4: index.php with a query', () => new Response(null, { headers: { Link: `<${shop}/index.php?rest_route=/>; rel="https://api.w.org/"` } })],
    ['R-4: a bare host', () => new Response(null, { headers: { Link: `<${shop}/>; rel="https://api.w.org/"` } })],
    ['R-4: a relative path', () => new Response(null, { headers: { Link: '</api/>; rel="https://api.w.org/"' } })],
    ['R-4: a relative path with two parts', () => new Response(null, { headers: { Link: '</index.php/wp-json/>; rel="https://api.w.org/"' } })],
    ['R-4: a fragment', () => new Response(null, { headers: { Link: `<${shop}/api/#x>; rel="https://api.w.org/"` } })],
    ['the same address', () => new Response(null, { headers: { Link: `<${page}/wp-json/>; rel="https://api.w.org/"` } })],
    ['a rejected page request', unreachable],
  ] as const)(`keeps ${code} for %s`, async (_label, head) => {
    const fetchImpl = pageFetch(code === 'unreachable' ? unreachable : html404, head);
    await expect(discoverSite(page, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code });
    expect(fetchImpl.mock.calls).toStrictEqual(requests.slice(0, 2));
  });
}

test('keeps the first error after the page request gets its own 10 seconds', async () => {
  vi.useFakeTimers();
  const fetchImpl = pageFetch(() => new Promise<Response>(resolve => setTimeout(() => resolve(html404()), 1_000)), neverAnswers);
  let failure: unknown;
  void discoverSite(page, fetchImpl as unknown as typeof fetch).catch((error: unknown) => { failure = error; });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fetchImpl.mock.calls).toStrictEqual(requests.slice(0, 2));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(failure).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(failure).toMatchObject({ code: 'not_wordpress' });
  expect(fetchImpl.mock.calls).toStrictEqual(requests.slice(0, 2));
});

test.each([
  ['timeout', neverAnswers],
  ['bot_challenge', () => new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge' } })],
  ['rest_restricted', () => Response.json({ message: 'Forbidden' }, { status: 403 })],
  ['wcpos_outdated', () => Response.json({ ...index, namespaces: ['wcpos/v1'] })],
  ['no_wcpos', () => Response.json({ ...index, namespaces: ['wp/v2'] })],
] as const)('does not ask the page after %s', async (code, first) => {
  vi.useFakeTimers();
  const fetchImpl = pageFetch(first);
  const result = expect(discoverSite(page, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code });
  await vi.advanceTimersByTimeAsync(10_000);
  await result;
  expect(fetchImpl.mock.calls).toStrictEqual(requests.slice(0, 1));
});

test.each([
  ['no_wcpos', () => Response.json({ ...index, namespaces: ['wp/v2'] })],
  ['unreachable', unreachable],
] as const)('reports %s from the root index and stops', async (code, root) => {
  const fetchImpl = pageFetch(html404, linkedPage, root);
  await expect(discoverSite(page, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ code });
  expect(fetchImpl.mock.calls).toStrictEqual(requests);
});

test('reports each stage once when the first index is not WordPress and the root succeeds', async () => {
  const fetchImpl = pageFetch(html404);
  const onStage = vi.fn();
  await discoverSite(page, fetchImpl as unknown as typeof fetch, onStage);
  expect(onStage.mock.calls).toEqual([['finding-store'], ['checking-wordpress'], ['checking-wcpos']]);
  expect(fetchImpl.mock.calls).toStrictEqual(requests);
});

const shopSite = { name: 'Shop', home: shop, wpApiUrl: `${shop}/wp-json`, wcposApiUrl: `${shop}/wp-json/wcpos/v2`, authUrl: `${shop}/wcpos-auth/` };
const echo = (received: unknown, v = 1) => ({ v, headers: { authorization: { received, length: received === true ? 24 : 0 } } });
const echoFetch = (answer: (init?: RequestInit) => Response | Promise<Response>) =>
  vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => answer(init));
const checkToken = (fetchImpl: ReturnType<typeof echoFetch>) => checkLoginToken(shopSite, fetchImpl as unknown as typeof fetch);

test('T-1: asks the store once whether the login token arrives', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_791_239_000_123);
  const fetchImpl = echoFetch(() => Response.json(echo(true)));
  await expect(checkToken(fetchImpl)).resolves.toBeUndefined();
  expect(fetchImpl.mock.calls).toStrictEqual([[`${shop}/wp-json/wcpos/v2/echo?_=1791239000123`, {
    headers: { Authorization: 'Bearer mock.connect.test', 'X-WCPOS': '1' }, signal: expect.any(AbortSignal),
  }]]);
});

test('T-2: names a host that strips the login token', async () => {
  const failure = await checkToken(echoFetch(() => Response.json(echo(false)))).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SiteError);
  expect(failure).toMatchObject({
    code: 'token_blocked', message: "The store's server is blocking the login token — ask your host about the Authorization header.",
  });
});

test.each([
  ['a failed request', unreachable],
  ['a 404 that says no', () => Response.json(echo(false), { status: 404 })],
  ['HTML', () => new Response('<html>Store</html>')],
  ['null', () => Response.json(null)],
  ['an empty object', () => Response.json({})],
  ['another version', () => Response.json(echo(false, 2))],
  ['no headers', () => Response.json({ v: 1 })],
  ['a null authorization', () => Response.json({ v: 1, headers: { authorization: null } })],
  ['a string', () => Response.json(echo('false'))],
  ['a zero', () => Response.json(echo(0))],
] as const)('T-3: %s is no reason to stop', async (_label, answer) => {
  const fetchImpl = echoFetch(answer);
  await expect(checkToken(fetchImpl)).resolves.toBeUndefined();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

// A body that only its signal ends, with an error, as the browser does.
const endlessBody = (init?: RequestInit) => new Response(new ReadableStream({
  start(body) { init?.signal?.addEventListener('abort', () => body.error(new DOMException('Aborted', 'AbortError'))); },
}));

test.each([['request', neverAnswers], ['body', endlessBody]] as const)('T-4: a %s that never ends holds the login for 3 s', async (_label, answer) => {
  vi.useFakeTimers();
  let done = false;
  const check = checkToken(echoFetch(answer)).then(() => { done = true; });
  expect(TOKEN_CHECK_TIMEOUT_MS).toBe(3_000);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await check;
  expect(done).toBe(true);
});

test.each([true, false])('T-5: leaves no timer after received: %s', async received => {
  vi.useFakeTimers();
  const outcome = await checkToken(echoFetch(() => Response.json(echo(received)))).then(() => 'resolved', (error: SiteError) => error.code);
  expect(outcome).toBe(received ? 'resolved' : 'token_blocked');
  expect(vi.getTimerCount()).toBe(0);
});
