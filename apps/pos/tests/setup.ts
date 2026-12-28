import { configure, getConfig } from '@testing-library/react';

// A request that a test does not answer fails at once. A real one fails only after a DNS lookup of any
// length, and until then the screen shows its loading state (#692). A test's own stub replaces this.
globalThis.fetch = (input) => {
  const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
  // A store without the list.
  if (new URL(url, 'https://shop.example').pathname.endsWith('/payment-methods')) return Promise.resolve(new Response(null, { status: 404 }));
  return Promise.reject(new TypeError(`Tests do not use the network: ${url}`));
};

// React runs passive effects in a setImmediate, which can come after Testing Library's own setTimeout(0): a
// wait then ends before the effects of the render it waited for (#692). Two real turns, inside the callback
// while the act environment is still off, let them run first.
const realSetImmediate = globalThis.setImmediate;
const nextTurn = () => new Promise<void>((resolve) => { realSetImmediate(() => resolve()); });
const { asyncWrapper } = getConfig();
configure({
  asyncWrapper: (callback) => asyncWrapper(async () => {
    const result = await callback();
    await nextTurn();
    await nextTurn();
    return result;
  }),
});
