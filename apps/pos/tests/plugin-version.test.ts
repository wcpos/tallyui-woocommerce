import { afterEach, expect, test, vi } from 'vitest';
import { isPluginOutdated, readPluginOutdated } from '../lib/auth/plugin-version';

const v2 = { namespaces: ['wp/v2', 'wcpos/v2'] };
const api = 'https://store.test/wp-json';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test.each([
  [{ namespaces: ['wcpos/v1'] }, false],
  [{ namespaces: ['wp/v2', 'wcpos/v1'], wcpos_version: '1.9.17' }, true],
  [{ namespaces: ['wcpos/v1'], wcpos_version: '2.0.11' }, false],
  [{ ...v2, wcpos_version: '1.9.12' }, true],
  [{ ...v2, wcpos_version: 'v1.9' }, true],
  [{ ...v2, wcpos_version: '0.11.0' }, true],
  [{ ...v2, wcpos_version: '1.10.0' }, false],
  [{ ...v2, wcpos_version: '1.10.20' }, false],
  [{ ...v2, wcpos_version: 'v2.0.11' }, false],
  [{ ...v2, wcpos_version: '2.1.0-beta.1' }, false],
  [{ namespaces: ['wcpos/v1', 'wcpos/v2'], wcpos_version: '1.10' }, false],
  [v2, false],
  [{ ...v2, wcpos_version: 'nonsense' }, false],
  [{ ...v2, wcpos_version: 1.9 }, false],
  [{ namespaces: ['wp/v2'], wcpos_version: '1.9' }, false],
  [{}, false],
  [null, false],
  [[], false],
  ['wcpos/v1', false],
] as const)('isPluginOutdated(%j) returns %s', (index, expected) => {
  expect(isPluginOutdated(index)).toBe(expected);
});

test('the public index GET has no headers and uses the time of each request', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ namespaces: ['wcpos/v1'], wcpos_version: '1.9.17' }))
    .mockResolvedValueOnce(Response.json({ ...v2, wcpos_version: '1.10.0' }));
  vi.stubGlobal('fetch', request);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
  expect(await readPluginOutdated(api)).toBe(true);
  clock.mockReturnValue(200);
  expect(await readPluginOutdated(api)).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
  request.mock.calls.forEach(([url, init], i) => {
    expect(String(url)).toBe(`${api}/?wcpos=1&_fields=namespaces,wcpos_version&_wcpos_nocache=${[100, 200][i]}`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.headers).toBeUndefined();
  });
});

test('a failed or unreadable index gives no answer', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ namespaces: ['wcpos/v1'] }, { status: 500 }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response('<html>'))
    .mockResolvedValueOnce(Response.json({ wcpos_version: '1.9' })));
  for (let i = 0; i < 4; i++) expect(await readPluginOutdated(api)).toBeUndefined();
});
