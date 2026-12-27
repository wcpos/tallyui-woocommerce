import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadOpenCartCounts, saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { memoryStorage } from './memory-storage';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

test('O1: saving a count or clearing it leaves other databases alone', () => {
  saveOpenCartCount('first', 1);
  saveOpenCartCount('second', 2);
  expect(loadOpenCartCounts()).toEqual({ first: 1, second: 2 });
  saveOpenCartCount('first', 0);
  expect(loadOpenCartCounts()).toEqual({ second: 2 });
  expect(JSON.parse(localStorage.getItem('tallywoo.open_carts.v1')!)).toEqual({ second: 2 });
});

test.each(['{', '[1]', '{"a":-1}', '{"a":1.5}', '{"a":"2"}', '{"a":0}'])('O1: ignores invalid counts in %s', raw => {
  localStorage.setItem('tallywoo.open_carts.v1', raw);
  expect(loadOpenCartCounts()).toEqual({});
});

test('O1: a storage write failure does not escape', () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new Error('denied'); };
  expect(() => saveOpenCartCount('first', 1, storage)).not.toThrow();
});
