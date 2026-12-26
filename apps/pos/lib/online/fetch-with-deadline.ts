// The library's own limit for an order request; every request the start waits for gets the same.
export const START_REQUEST_TIMEOUT_MS = 30_000;

/** The store did not answer in time. Not named AbortError, so the request meter counts a failure. */
export class StoreTimeoutError extends Error {}

/** `fetch` that ends after START_REQUEST_TIMEOUT_MS, for the small answers the till waits for at start.
 *  A successful response waits for the whole body, so a stalled body fails the call itself.
 *  An error response returns at the headers while its body is read in the background under the same limit. */
export const fetchWithDeadline: typeof fetch = async (input, init) => {
  // No AbortSignal.any or AbortSignal.timeout: older browsers and React Native lack them.
  const controller = new AbortController();
  const caller = init?.signal;
  const passOn = () => controller.abort(caller?.reason);
  if (caller?.aborted) passOn();
  else caller?.addEventListener('abort', passOn, { once: true });
  let late: StoreTimeoutError | undefined;
  const timer = setTimeout(() => {
    late = new StoreTimeoutError('The store did not answer in 30 seconds.');
    controller.abort(late);
  }, START_REQUEST_TIMEOUT_MS);
  let background: Promise<string> | undefined;
  try {
    const response = await globalThis.fetch(input, { ...init, signal: controller.signal });
    // A copy is read to its end, so the caller gets the original unread.
    const body = response.clone().text();
    if (response.ok) await body;
    else background = body;
    return response;
  } catch (error) {
    // An aborted fetch or body may reject with a plain AbortError instead of the signal's reason.
    throw late ?? error;
  } finally {
    const cleanup = () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', passOn);
    };
    if (background) void background.then(cleanup, cleanup);
    else cleanup();
  }
};
