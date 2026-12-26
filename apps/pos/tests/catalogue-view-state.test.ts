import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AppCatalogueViewState } from '../lib/catalogue/catalogue-view-state';
import { CATALOGUE_VIEW_DEFAULTS, CATALOGUE_VIEW_KEY, dragProductsWidth, loadCatalogueView, moveProductsWidth, readBrowseBy, saveCatalogueView, useCatalogueView } from '../lib/catalogue/catalogue-view-state';
import { memoryStorage } from './memory-storage';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

test('empty storage loads the defaults', () => {
  expect(loadCatalogueView(memoryStorage())).toEqual(CATALOGUE_VIEW_DEFAULTS);
  expect(CATALOGUE_VIEW_DEFAULTS.columns).toEqual([
    { id: 'name', visible: true }, { id: 'price', visible: true },
    { id: 'stock', visible: true }, { id: 'category', visible: true },
    { id: 'sku', visible: false }, { id: 'barcode', visible: false },
  ]);
  expect(CATALOGUE_VIEW_DEFAULTS.tileFields).toEqual({ name: true, price: true, tax: false, on_sale: false, category: false, sku: false, barcode: false, stock: false });
  expect(Object.keys(CATALOGUE_VIEW_DEFAULTS.tileFields)).toEqual(['name', 'price', 'tax', 'on_sale', 'category', 'sku', 'barcode', 'stock']);
});

test('saves the exact JSON and round-trips a table state', () => {
  const storage = memoryStorage();
  const state: AppCatalogueViewState = {
    view: 'table', gridColumns: 6, sort: { field: 'price', dir: 'desc' }, categoryId: null,
    columns: CATALOGUE_VIEW_DEFAULTS.columns.map(c => ({ ...c, visible: c.id === 'sku' ? true : c.id === 'category' ? false : c.visible })),
    tileFields: { ...CATALOGUE_VIEW_DEFAULTS.tileFields, sku: true, price: false },
    position: 'right',
    width: 37.5,
    showOutOfStock: true,
    browseBy: 'all',
    variationsStyle: 'inline',
  };
  saveCatalogueView(state, storage);
  expect(storage.getItem(CATALOGUE_VIEW_KEY)).toBe(JSON.stringify(state));
  expect(loadCatalogueView(storage)).toEqual(state);
});

test.each(['{not json', 'null', '42', '{"view":"list","gridColumns":99,"sort":{"field":"","dir":"up"}}'])('invalid stored value %s loads the defaults', raw => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, raw);
  expect(loadCatalogueView(storage)).toEqual(CATALOGUE_VIEW_DEFAULTS);
});

test('preserves an explicit null sort and table view', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, '{"sort":null,"view":"table"}');
  expect(loadCatalogueView(storage)).toEqual({ ...CATALOGUE_VIEW_DEFAULTS, view: 'table', sort: null });
});

test('showOutOfStock loads only a stored true', () => {
  const storage = memoryStorage();
  const load = (raw: string) => { storage.setItem(CATALOGUE_VIEW_KEY, raw); return loadCatalogueView(storage).showOutOfStock; };
  expect(load('{"showOutOfStock":"yes"}')).toBe(false);
  expect(load('{"showOutOfStock":true}')).toBe(true);
});

test('a stored value without position loads products left', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table"}');
  expect(loadCatalogueView(storage).position).toBe('left');
});

test.each(['right', 'left', 'top', 7, null])('position %s normalises', position => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ position }));
  expect(loadCatalogueView(storage).position).toBe(position === 'right' ? 'right' : 'left');
});

test('ignores storage read and write errors', () => {
  const storage = memoryStorage();
  storage.getItem = () => { throw new Error('unreadable'); };
  storage.setItem = () => { throw new Error('unwritable'); };
  expect(loadCatalogueView(storage)).toEqual(CATALOGUE_VIEW_DEFAULTS);
  expect(() => saveCatalogueView(CATALOGUE_VIEW_DEFAULTS, storage)).not.toThrow();
});

test('updates in-memory state even when saving fails', () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new Error('unwritable'); };
  vi.stubGlobal('localStorage', storage);
  const { result } = renderHook(() => useCatalogueView());
  const next: AppCatalogueViewState = { ...CATALOGUE_VIEW_DEFAULTS, view: 'table' };
  act(() => result.current[1](next));
  expect(result.current[0]).toEqual(next);
});

test('normalizes stored columns in order, keeping name visible and placing missing defaults after their neighbour', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ columns: [
    { id: 'sku', visible: true }, { id: 'bogus', visible: true }, { id: 'name', visible: false },
    { id: 'price', visible: 'yes' }, { id: 'sku', visible: false },
  ] }));
  expect(loadCatalogueView(storage).columns).toEqual([
    { id: 'sku', visible: true }, { id: 'barcode', visible: false }, { id: 'name', visible: true },
    { id: 'price', visible: true }, { id: 'stock', visible: true }, { id: 'category', visible: true },
  ]);
});

test('invalid columns fall back independently of the stored view', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table","columns":"x"}');
  const state = loadCatalogueView(storage);
  expect(state).toEqual({ ...CATALOGUE_VIEW_DEFAULTS, view: 'table' });
  expect(state.columns).not.toBe(CATALOGUE_VIEW_DEFAULTS.columns);
});

test('normalizes tile fields individually and drops unknown keys', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ tileFields: { sku: true, price: 'no', name: false, bogus: true } }));
  const fields = loadCatalogueView(storage).tileFields;
  expect(fields).toEqual({ name: false, price: true, tax: false, on_sale: false, category: false, sku: true, barcode: false, stock: false });
  expect(Object.keys(fields)).toEqual(['name', 'price', 'tax', 'on_sale', 'category', 'sku', 'barcode', 'stock']);
});

test.each(['{"view":"table","tileFields":[true]}', '{"view":"table","tileFields":"x"}'])('invalid tile fields fall back independently of the stored view: %s', raw => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, raw);
  const state = loadCatalogueView(storage);
  expect(state).toEqual({ ...CATALOGUE_VIEW_DEFAULTS, view: 'table' });
  expect(state.tileFields).not.toBe(CATALOGUE_VIEW_DEFAULTS.tileFields);
});

test('a stored value without width loads 60', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table"}');
  expect(loadCatalogueView(storage).width).toBe(60);
});

test.each([[40, 40], [37.25, 37.25], [10, 25], [90, 75], ['50', 60], [null, 60], [Number.NaN, 60]])('width %s normalises to %s', (width, expected) => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ width }));
  expect(loadCatalogueView(storage).width).toBe(expected);
});

test('moveProductsWidth moves the handle and clamps', () => {
  expect(moveProductsWidth(60, 5, 'left')).toBe(65);
  expect(moveProductsWidth(60, -5, 'left')).toBe(55);
  expect(moveProductsWidth(72, 5, 'left')).toBe(75);
  expect(moveProductsWidth(60, -100, 'left')).toBe(25);
  expect(moveProductsWidth(60, 5, 'right')).toBe(55);
  expect(moveProductsWidth(60, 100, 'right')).toBe(25);
});

test('dragProductsWidth turns pixels into points', () => {
  expect(dragProductsWidth(60, 100, 1000, 'left')).toBe(70);
  expect(dragProductsWidth(60, 100, 1000, 'right')).toBe(50);
  expect(dragProductsWidth(60, -1000, 1000, 'left')).toBe(25);
  expect(dragProductsWidth(60, 50, 0, 'left')).toBe(60);
  expect(dragProductsWidth(80, 0, 1000, 'left')).toBe(75);
});

test('Restore defaults include the default width', () => {
  expect(CATALOGUE_VIEW_DEFAULTS.width).toBe(60);
});

test('shares updates between mounted hooks and persists them', () => {
  const a = renderHook(() => useCatalogueView());
  const b = renderHook(() => useCatalogueView());
  act(() => a.result.current[1]({ ...CATALOGUE_VIEW_DEFAULTS, variationsStyle: 'inline' }));
  expect(b.result.current[0].variationsStyle).toBe('inline');
  expect(JSON.parse(localStorage.getItem(CATALOGUE_VIEW_KEY)!)).toMatchObject({ variationsStyle: 'inline' });
});

test('shares updates between mounted hooks even when saving fails', () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new Error('unwritable'); };
  vi.stubGlobal('localStorage', storage);
  const a = renderHook(() => useCatalogueView());
  const b = renderHook(() => useCatalogueView());
  act(() => a.result.current[1]({ ...CATALOGUE_VIEW_DEFAULTS, variationsStyle: 'inline' }));
  expect(b.result.current[0].variationsStyle).toBe('inline');
});

test('loads defaults from fresh storage after a failed save to the previous storage', () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new Error('unwritable'); };
  vi.stubGlobal('localStorage', storage);
  const a = renderHook(() => useCatalogueView());
  act(() => a.result.current[1]({ ...CATALOGUE_VIEW_DEFAULTS, variationsStyle: 'inline' }));
  a.unmount();
  vi.stubGlobal('localStorage', memoryStorage());
  const b = renderHook(() => useCatalogueView());
  expect(b.result.current[0].variationsStyle).toBe('drill');
  expect(b.result.current[0]).toEqual(CATALOGUE_VIEW_DEFAULTS);
});

test('loads storage populated before mounting instead of a stale module cache', () => {
  const storage = memoryStorage();
  storage.setItem(CATALOGUE_VIEW_KEY, '{"view":"table"}');
  vi.stubGlobal('localStorage', storage);
  const { result } = renderHook(() => useCatalogueView());
  expect(result.current[0].view).toBe('table');
});

test('keeps the snapshot and update references stable on rerender', () => {
  const { result, rerender } = renderHook(() => useCatalogueView());
  const [state, update] = result.current;
  rerender();
  expect(result.current[0]).toBe(state);
  expect(result.current[1]).toBe(update);
});

test('continues updating after another hook unmounts', () => {
  const a = renderHook(() => useCatalogueView());
  const b = renderHook(() => useCatalogueView());
  b.unmount();
  expect(() => act(() => a.result.current[1]({ ...CATALOGUE_VIEW_DEFAULTS, variationsStyle: 'inline' }))).not.toThrow();
  expect(a.result.current[0].variationsStyle).toBe('inline');
});

test('readBrowseBy knows shortcuts, and brands still reads as the default', () => {
  expect(readBrowseBy('shortcuts')).toBe('shortcuts');
  expect(readBrowseBy('brands')).toBe('categories');
});
