import { afterEach, expect, test, vi } from 'vitest';
import { areaSortKey, loadAreaSort, saveAreaSort } from '../lib/area-sort';
import { memoryStorage } from './memory-storage';

const fields = ['name', 'price'] as const;
const name = { field: 'name', direction: 'asc' } as const;
const newest = { field: 'date_created_gmt', direction: 'desc' } as const;

afterEach(() => { vi.unstubAllGlobals(); });

test('each area starts with its default and keeps its own sort', () => {
  const storage = memoryStorage();
  const coupons = ['code', 'date_created_gmt'] as const;
  expect(loadAreaSort('products', fields, name, storage)).toEqual(name);
  expect(loadAreaSort('coupons', coupons, newest, storage)).toEqual(newest);
  const price = { field: 'price', direction: 'desc', label: 'Price' } as const;
  saveAreaSort('products', price, storage);
  saveAreaSort('coupons', { field: 'code', direction: 'asc' }, storage);
  expect(JSON.parse(storage.getItem('tallywoo.products_sort.v1')!)).toEqual({ field: 'price', direction: 'desc' });
  expect(loadAreaSort('products', fields, name, storage)).toEqual({ field: 'price', direction: 'desc' });
  expect(loadAreaSort('coupons', coupons, newest, storage)).toEqual({ field: 'code', direction: 'asc' });
  saveAreaSort('products', null, storage);
  expect(storage.getItem(areaSortKey('products'))).toBeNull();
  expect(storage.getItem(areaSortKey('coupons'))).not.toBeNull();
});

test.each(['{"field":"regular_price","direction":"desc"}', '{"field":"price","direction":"up"}', 'not JSON', 'null'])(
  'falls back to name order for %s', raw => {
    const storage = memoryStorage();
    storage.setItem(areaSortKey('products'), raw);
    expect(loadAreaSort('products', fields, name, storage)).toEqual(name);
  },
);

test('missing storage leaves the default and allows a sort change', () => {
  vi.stubGlobal('localStorage', undefined);
  expect(loadAreaSort('products', fields, name)).toEqual(name);
  expect(() => saveAreaSort('products', name)).not.toThrow();
});

test('storage errors on read, write and removal leave the list usable', () => {
  const fail = () => { throw new Error('Storage unavailable'); };
  const storage = { ...memoryStorage(), getItem: fail, setItem: fail, removeItem: fail };
  expect(loadAreaSort('products', fields, name, storage)).toEqual(name);
  expect(() => saveAreaSort('products', name, storage)).not.toThrow();
  expect(() => saveAreaSort('products', null, storage)).not.toThrow();
});
