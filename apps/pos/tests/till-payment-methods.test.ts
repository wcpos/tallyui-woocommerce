import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { defaultPaymentMethods, wireMethodOf, type PaymentMethodDescriptor } from '@tallyui/core';
import { afterEach, expect, test, vi } from 'vitest';
import { APP_PAYMENT_METHODS, tillPaymentMethods, useTillPaymentMethods } from '../lib/sale/till-payment-methods';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('undefined, empty and core defaults select the app cash and card descriptors', () => {
  for (const input of [undefined, [], defaultPaymentMethods()]) {
    expect(tillPaymentMethods(input)).toBe(APP_PAYMENT_METHODS);
  }
  expect(APP_PAYMENT_METHODS.map(method => method.id)).toEqual(['pos_cash', 'pos_card']);
  expect(APP_PAYMENT_METHODS.map(method => method.kind)).toEqual(['cash', 'card']);
  expect(APP_PAYMENT_METHODS.map(wireMethodOf)).toEqual(['cash', 'external']);
});

test('a fork list is returned unchanged with its cash rounding intact', () => {
  const [cash, card] = APP_PAYMENT_METHODS;
  const methods: PaymentMethodDescriptor[] = [
    { ...cash, defaults: { ...cash.defaults, rounding: { incrementMinor: 5, mode: 'nearest' } } }, card,
  ];
  const result = tillPaymentMethods(methods);
  expect(result).toBe(methods);
  expect(result[0].defaults.rounding).toEqual({ incrementMinor: 5, mode: 'nearest' });
});

test('reader-only methods select the app descriptors', () => {
  const readers = APP_PAYMENT_METHODS.map(method => ({ ...method, capture: { ...method.capture, mode: 'reader' } }));
  expect(tillPaymentMethods(readers)).toBe(APP_PAYMENT_METHODS);
});

test('the app descriptors never round', () => {
  for (const method of APP_PAYMENT_METHODS) expect(method.defaults.rounding).toBeNull();
});

test('a rejected paymentMethods request warns once and settles ready with the app descriptors', async () => {
  const error = new Error('Unavailable');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const connector = { paymentMethods: vi.fn().mockRejectedValue(error) };
  const context = () => ({ connectorId: 'woo', baseUrl: 'https://shop.example', headers: {} });
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.ready).toBe(false);
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  expect(connector.paymentMethods).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith('till payment methods:', error);
});

test('a connector without paymentMethods is ready at once with the app descriptors', () => {
  const connector = {};
  const context = vi.fn();
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.ready).toBe(true);
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  expect(context).not.toHaveBeenCalled();
});

test('a resolved fork list reaches the till with its cash rounding', async () => {
  const [cash, card] = APP_PAYMENT_METHODS;
  const methods: PaymentMethodDescriptor[] = [
    { ...cash, defaults: { ...cash.defaults, rounding: { incrementMinor: 5, mode: 'nearest' } } }, card,
  ];
  const connector = { paymentMethods: vi.fn().mockResolvedValue(methods) };
  const context = () => ({ connectorId: 'woo', baseUrl: 'https://shop.example', headers: {} });
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  expect(result.current.ready).toBe(false);
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.methods).toBe(methods);
  expect(result.current.methods[0].defaults.rounding).toEqual({ incrementMinor: 5, mode: 'nearest' });
  expect(connector.paymentMethods).toHaveBeenCalledTimes(1);
});

test('a resolved 404 (core defaults) settles ready with the app descriptors', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const connector = { paymentMethods: vi.fn().mockResolvedValue(defaultPaymentMethods()) };
  const context = () => ({ connectorId: 'woo', baseUrl: 'https://shop.example', headers: {} });
  const { result } = renderHook(() => useTillPaymentMethods(connector, context));
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.methods).toBe(APP_PAYMENT_METHODS);
  expect(warn).not.toHaveBeenCalled();
});
