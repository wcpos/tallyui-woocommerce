// The library's own limit for an order request; every request the start waits for gets the same.
export const START_REQUEST_TIMEOUT_MS = 30_000;

/** `fetch` that ends after START_REQUEST_TIMEOUT_MS, for the requests the till waits for at start. */
export const fetchWithDeadline: typeof fetch = async (input, init) => {
  // No AbortSignal.any or AbortSignal.timeout: older browsers and React Native lack them.
  const controller = new AbortController();
  const caller = init?.signal;
  const passOn = () => controller.abort(caller?.reason);
  if (caller?.aborted) passOn();
  else caller?.addEventListener('abort', passOn, { once: true });
  // Not named AbortError, so the request meter counts a failure.
  const timer = setTimeout(() => controller.abort(new Error('The store did not answer in 30 seconds.')), START_REQUEST_TIMEOUT_MS);
  try {
    // The timer keeps running when the headers arrive, so the limit covers the body too.
    return await globalThis.fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    caller?.removeEventListener('abort', passOn);
    throw error;
  }
};
