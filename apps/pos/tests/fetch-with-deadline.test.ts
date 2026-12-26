import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fetchWithDeadline, START_REQUEST_TIMEOUT_MS } from '../lib/online/fetch-with-deadline';

const URL_ = 'https://shop.example/wp-json/wcpos/v2/stores';
const TOO_LATE = 'The store did not answer in 30 seconds.';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** As a browser does: `end` gets the signal's reason once it is aborted, at once when it already was. */
function onAbort(signal: AbortSignal | null | undefined, end: (reason: unknown) => void) {
  if (signal?.aborted) end(signal.reason);
  else signal?.addEventListener('abort', () => end(signal.reason));
}

function stubFetch(answer?: (init?: RequestInit) => Response | Promise<Response>) {
  const stub = vi.fn<typeof fetch>((_input, init) => new Promise((resolve, reject) => {
    onAbort(init?.signal, reject);
    if (answer) resolve(answer(init));
  }));
  vi.stubGlobal('fetch', stub);
  return stub;
}

/** Tells when the promise ended, and keeps its rejection from being unhandled. */
function watch(promise: Promise<unknown>) {
  const ended = vi.fn();
  promise.then(ended, ended);
  return ended;
}

test('D1: a request that is never answered ends after 30 seconds', async () => {
  stubFetch();
  const request = fetchWithDeadline(URL_);
  const ended = watch(request);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledTimes(1);
  // The request meter leaves out an AbortError, so the name matters.
  await expect(request).rejects.toMatchObject({ name: 'Error', message: TOO_LATE });
});

test('D2: a body that never ends counts against the same 30 seconds', async () => {
  stubFetch(init => new Response(new ReadableStream({ start: body => onAbort(init?.signal, reason => body.error(reason)) })));
  const response = await fetchWithDeadline(URL_);
  const read = response.json();
  const ended = watch(read);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(read).rejects.toThrow(TOO_LATE);
});

test('D3: an answer comes back as it is, and the limit passing afterwards changes nothing', async () => {
  const answer = Response.json({ ok: true });
  const stub = stubFetch(() => answer);
  const init = { method: 'POST', headers: { 'X-WCPOS': '1' }, body: '{}' };
  const response = await fetchWithDeadline(URL_, init);
  expect(response).toBe(answer);
  expect(stub).toHaveBeenCalledExactlyOnceWith(URL_, { ...init, signal: expect.any(AbortSignal) });
  expect(await response.json()).toEqual({ ok: true });
  await vi.advanceTimersByTimeAsync(START_REQUEST_TIMEOUT_MS);
  expect(vi.getTimerCount()).toBe(0);
});

test('D4: the caller\'s own signal ends the request with its own reason, during it or before it', async () => {
  stubFetch();
  const during = new AbortController();
  const request = fetchWithDeadline(URL_, { signal: during.signal });
  const ended = watch(request);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ended).not.toHaveBeenCalled();
  const left = new Error('left the page');
  during.abort(left);
  await expect(request).rejects.toBe(left);
  const before = new AbortController();
  const gone = new Error('already gone');
  before.abort(gone);
  await expect(fetchWithDeadline(URL_, { signal: before.signal })).rejects.toBe(gone);
});

test('D5: a request that fails gives the same error and leaves no timer', async () => {
  const offline = new TypeError('Failed to fetch');
  stubFetch(() => Promise.reject(offline));
  await expect(fetchWithDeadline(URL_)).rejects.toBe(offline);
  expect(vi.getTimerCount()).toBe(0);
});
