import { act, cleanup, renderHook } from '@testing-library/react';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { ShippingMethodOption } from '@tallyui/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fetchWithDeadline } from '../lib/online/fetch-with-deadline';
import { useShippingMethods } from '../lib/sale/use-shipping-methods';
import { memoryStorage } from './memory-storage';

const key = 'tallywoo.shipping_methods.v1';
const baseUrl = 'https://shop.example/wp-json/wcpos/v2';
const other = 'https://other.example/wp-json/wcpos/v2';
const context = () => ({ connectorId: 'woo', baseUrl, headers: {} });
const rows = [{ id: 'flat_rate', label: 'Flat rate' }];
const older = [{ id: 'local_pickup', label: 'Local pickup' }];
const seed = (list: unknown = older) => localStorage.setItem(key, JSON.stringify({ [baseUrl]: list }));
const stored = () => JSON.parse(localStorage.getItem(key) ?? '{}');
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test.each([true, false])('reads once and replaces the kept list when the store answers (older list: %s)', async kept => {
  if (kept) seed();
  const shippingMethods = vi.fn().mockResolvedValue(rows);
  const connector = { ...createWooCommerceConnector(), shippingMethods };
  const { result, rerender } = renderHook(() => useShippingMethods(connector, () => ({ ...context(), fetch: globalThis.fetch })));
  expect(result.current).toEqual(kept ? older : []);
  expect(shippingMethods).toHaveBeenCalledWith({ ...context(), fetch: fetchWithDeadline });
  await advance();
  expect(result.current).toEqual(rows);
  expect(stored()).toEqual({ [baseUrl]: rows });
  rerender();
  await advance(60_000);
  expect(shippingMethods).toHaveBeenCalledTimes(1);
});

test('an empty answer clears the kept list and ends the requests', async () => {
  seed();
  const shippingMethods = vi.fn().mockResolvedValue([]);
  const connector = { ...createWooCommerceConnector(), shippingMethods };
  const { result } = renderHook(() => useShippingMethods(connector, context));
  expect(result.current).toEqual(older);
  await advance();
  expect(result.current).toEqual([]);
  expect(stored()).toEqual({ [baseUrl]: [] });
  await advance(60_000);
  expect(shippingMethods).toHaveBeenCalledTimes(1);
});

test.each([true, false])('failure keeps the list and retries with the latest context until success (older list: %s)', async kept => {
  if (kept) seed();
  const error = new Error('Unavailable');
  const shippingMethods = vi.fn().mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValue(rows);
  const connector = { ...createWooCommerceConnector(), shippingMethods };
  const { result, rerender } = renderHook((token: string) => useShippingMethods(connector,
    () => ({ ...context(), headers: { Authorization: token } })), { initialProps: 'first' });
  await advance();
  rerender('refreshed');
  await advance(59_999);
  expect(shippingMethods).toHaveBeenCalledTimes(1);
  expect(result.current).toEqual(kept ? older : []);
  expect(localStorage.getItem(key)).toBe(kept ? JSON.stringify({ [baseUrl]: older }) : null);
  await advance(1);
  expect(shippingMethods).toHaveBeenCalledTimes(2);
  expect(shippingMethods).toHaveBeenLastCalledWith({ ...context(), headers: { Authorization: 'refreshed' }, fetch: fetchWithDeadline });
  expect(console.warn).toHaveBeenCalledTimes(1);
  expect(console.warn).toHaveBeenCalledWith('shipping methods:', error);
  await advance(60_000);
  expect(result.current).toEqual(rows);
  expect(stored()).toEqual({ [baseUrl]: rows });
  await advance(60_000);
  expect(shippingMethods).toHaveBeenCalledTimes(3);
});

test('a failure preparing the request leaves the sale without a list', () => {
  const error = new Error('Missing token');
  const connector = { ...createWooCommerceConnector(), shippingMethods: vi.fn() };
  const { result } = renderHook(() => useShippingMethods(connector, () => { throw error; }));
  expect(result.current).toEqual([]);
  expect(connector.shippingMethods).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith('shipping methods:', error);
});

test('unmount cancels a scheduled retry', async () => {
  const shippingMethods = vi.fn().mockRejectedValue(new Error('Offline'));
  const connector = { ...createWooCommerceConnector(), shippingMethods };
  const { unmount } = renderHook(() => useShippingMethods(connector, context));
  await advance();
  unmount();
  await advance(60_000);
  expect(shippingMethods).toHaveBeenCalledTimes(1);
});

test.each([true, false])('without a shipping reader the kept list stays hidden and untouched (connector present: %s)', present => {
  seed();
  const connector = present ? { ...createWooCommerceConnector(), shippingMethods: undefined } : undefined;
  const request = vi.fn(context);
  const { result } = renderHook(() => useShippingMethods(connector, request));
  expect(result.current).toEqual([]);
  expect(request).not.toHaveBeenCalled();
  expect(stored()).toEqual({ [baseUrl]: older });
});

test('a change of store hides the old list immediately and drops the late answer', async () => {
  seed();
  let answer!: (methods: ShippingMethodOption[]) => void;
  const shippingMethods = vi.fn().mockReturnValueOnce(new Promise(resolve => { answer = resolve; })).mockResolvedValue(rows);
  const connector = { ...createWooCommerceConnector(), shippingMethods };
  const { result, rerender } = renderHook((url: string) => useShippingMethods(connector,
    () => ({ ...context(), baseUrl: url })), { initialProps: baseUrl });
  expect(result.current).toEqual(older);
  rerender(other);
  expect(result.current).toEqual([]);
  expect(shippingMethods).toHaveBeenCalledTimes(2);
  expect(shippingMethods).toHaveBeenLastCalledWith(expect.objectContaining({ baseUrl: other }));
  await advance();
  expect(result.current).toEqual(rows);
  answer([]);
  await advance();
  expect(result.current).toEqual(rows);
  expect(stored()).toEqual({ [baseUrl]: older, [other]: rows });
});

test('a new connector asks again, and neither a replaced nor an unmounted reader can store a late answer', async () => {
  let first!: (methods: ShippingMethodOption[]) => void;
  let second!: (methods: ShippingMethodOption[]) => void;
  const shippingMethods = vi.fn().mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { second = resolve; }));
  const connector = { ...createWooCommerceConnector(), shippingMethods };
  const { result, rerender, unmount } = renderHook(current => useShippingMethods(current, context), { initialProps: connector });
  rerender({ ...connector });
  expect(shippingMethods).toHaveBeenCalledTimes(2);
  first(older);
  await advance();
  expect(result.current).toEqual([]);
  unmount();
  second(rows);
  await advance();
  expect(localStorage.getItem(key)).toBeNull();
});

test('only kept rows with a nonempty string id and a string label count', async () => {
  seed([null, {}, ...older, { id: '', label: 'Empty' }, { id: 1, label: 'Number' }, { id: 'bad', label: false }]);
  const connector = { ...createWooCommerceConnector(), shippingMethods: vi.fn().mockResolvedValue(rows) };
  const { result } = renderHook(() => useShippingMethods(connector, context));
  expect(result.current).toEqual(older);
  await advance();
  expect(result.current).toEqual(rows);
});

test.each([true, false])('a storage error does not prevent an answer (throws on read and write: %s)', async throws => {
  if (throws) {
    const fail = () => { throw new Error('Storage disabled'); };
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
  } else localStorage.setItem(key, '{');
  const connector = { ...createWooCommerceConnector(), shippingMethods: vi.fn().mockResolvedValue(rows) };
  const { result } = renderHook(() => useShippingMethods(connector, context));
  expect(result.current).toEqual([]);
  await advance();
  expect(result.current).toEqual(rows);
  if (!throws) expect(stored()).toEqual({ [baseUrl]: rows });
  expect(console.warn).not.toHaveBeenCalled();
});
