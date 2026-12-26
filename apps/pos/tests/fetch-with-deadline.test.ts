import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fetchWithDeadline, START_REQUEST_TIMEOUT_MS, StoreTimeoutError } from '../lib/online/fetch-with-deadline';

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
  await expect(request).rejects.toBeInstanceOf(StoreTimeoutError);
});

test.each([
  { how: 'the signal\'s reason', reject: (reason: unknown) => reason },
  { how: 'a plain AbortError', reject: () => new DOMException('The operation was aborted.', 'AbortError') },
])('D2: a body that never ends, and is aborted with $how, ends the request itself after the same 30 seconds', async ({ reject }) => {
  stubFetch(init => new Response(new ReadableStream({ start: body => onAbort(init?.signal, reason => body.error(reject(reason))) })));
  const request = fetchWithDeadline(URL_);
  const ended = watch(request);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledTimes(1);
  await expect(request).rejects.toMatchObject({ name: 'Error', message: TOO_LATE });
  await expect(request).rejects.toBeInstanceOf(StoreTimeoutError);
});

test('D3: an answer comes back as it is, still unread, and leaves no timer', async () => {
  const answer = Response.json({ ok: true });
  const stub = stubFetch(() => answer);
  const init = { method: 'POST', headers: { 'X-WCPOS': '1' }, body: '{}' };
  const response = await fetchWithDeadline(URL_, init);
  expect(vi.getTimerCount()).toBe(0);
  expect(response).toBe(answer);
  expect(stub).toHaveBeenCalledExactlyOnceWith(URL_, { ...init, signal: expect.any(AbortSignal) });
  expect(await response.json()).toEqual({ ok: true });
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

test('D4: an answered request leaves no listener on the caller\'s signal', async () => {
  stubFetch(() => Response.json({ ok: true }));
  const { signal } = new AbortController();
  const add = vi.spyOn(signal, 'addEventListener');
  const remove = vi.spyOn(signal, 'removeEventListener');
  await fetchWithDeadline(URL_, { signal });
  expect(add).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledExactlyOnceWith('abort', add.mock.calls[0][1]);
});

test('D5: a request that fails gives the same error and leaves no timer', async () => {
  const offline = new TypeError('Failed to fetch');
  stubFetch(() => Promise.reject(offline));
  await expect(fetchWithDeadline(URL_)).rejects.toBe(offline);
  expect(vi.getTimerCount()).toBe(0);
});

test('D6: a 401 comes at once even when its body never ends, and the body still has 30 seconds', async () => {
  const stub = stubFetch(init => new Response(new ReadableStream({
    start: body => onAbort(init?.signal, reason => body.error(reason)),
  }), { status: 401 }));
  const request = fetchWithDeadline(URL_);
  const ended = watch(request);
  await vi.advanceTimersByTimeAsync(0);
  expect(ended).toHaveBeenCalledTimes(1);
  const response = await request;
  expect(response.status).toBe(401);
  const signal = stub.mock.calls[0][1]!.signal!;
  const body = response.text();
  const rejected = expect(body).rejects.toBeInstanceOf(StoreTimeoutError);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal.aborted).toBe(true);
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});

test('D7: a 401 whose body breaks off leaves no timer or caller listener', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  stubFetch(() => new Response(new ReadableStream({ start(body) { stream = body; } }), { status: 401 }));
  const { signal } = new AbortController();
  const add = vi.spyOn(signal, 'addEventListener');
  const remove = vi.spyOn(signal, 'removeEventListener');
  const request = fetchWithDeadline(URL_, { signal });
  const ended = watch(request);
  await vi.advanceTimersByTimeAsync(0);
  expect(ended).toHaveBeenCalledTimes(1);
  expect((await request).status).toBe(401);
  expect(add).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  stream.error(new TypeError('Body broke off'));
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledExactlyOnceWith('abort', add.mock.calls[0][1]);
});

test('D8: the caller can read the complete body of a 401 and no timer is left', async () => {
  stubFetch(() => new Response('Unauthorized', { status: 401 }));
  const response = await fetchWithDeadline(URL_);
  expect(response.status).toBe(401);
  expect(await response.text()).toBe('Unauthorized');
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});
