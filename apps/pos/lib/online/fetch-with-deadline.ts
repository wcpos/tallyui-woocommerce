// The library's own limit for an order request; every request the start waits for gets the same.
export const START_REQUEST_TIMEOUT_MS = 30_000;

/** The store did not answer in time. Not named AbortError, so the request meter counts a failure. */
export class StoreTimeoutError extends Error {}

/** `fetch` that ends after START_REQUEST_TIMEOUT_MS, for the requests the till waits for at start. It returns once the
 *  whole body is in, so a body that stalls fails the call itself: only for the small answers of the start. */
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
  try {
    const response = await globalThis.fetch(input, { ...init, signal: controller.signal });
    // A copy is read to its end, so the caller gets the original unread.
    await response.clone().text();
    return response;
  } catch (error) {
    // An aborted fetch or body may reject with a plain AbortError instead of the signal's reason.
    throw late ?? error;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', passOn);
  }
};
