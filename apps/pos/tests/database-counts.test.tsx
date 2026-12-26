import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { PortalHost } from '@tallyui/primitives';
import { DatabaseCounts, type DatabaseCountRow } from '../components/database-counts';
import { OnlineStatusContext } from '../lib/online/online-status';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { classesOf } from './classes-of';

const toasts = () => getToasts().map(({ type, title, description }) => ({ type, title, description }));

let db: RxDatabase;
let products: RxCollection;
let coupons: RxCollection;
let rows: DatabaseCountRow[];
beforeEach(async () => {
  db = await createRxDatabase({ name: `database_counts_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  const schema = { version: 0, primaryKey: 'id', type: 'object', properties: { id: { type: 'string', maxLength: 100 } }, required: ['id'] };
  ({ products, coupons } = await db.addCollections({ products: { schema }, coupons: { schema } }));
  rows = [{ key: 'products', label: 'Products', collection: products }, { key: 'coupons', label: 'Coupons', collection: coupons }];
});
afterEach(async () => { act(() => dismissToast()); cleanup(); await db.close(); });

test('counts each collection and follows writes', async () => {
  await products.bulkInsert([{ id: 'a' }, { id: 'b' }]);
  render(<DatabaseCounts rows={rows} />);
  expect(screen.getByTestId('db-table')).not.toBeNull();
  expect(screen.getByText('Collection')).not.toBeNull();
  expect(screen.getByText('On device')).not.toBeNull();
  await waitFor(() => expect(screen.getByTestId('db-row-count-products').textContent).toBe('2'));
  await waitFor(() => expect(screen.getByTestId('db-row-count-coupons').textContent).toBe('0'));
  await act(async () => { await coupons.insert({ id: 'c' }); });
  await waitFor(() => expect(screen.getByTestId('db-row-count-coupons').textContent).toBe('1'));
  await act(async () => { await (await products.findOne('a').exec())!.remove(); });
  await waitFor(() => expect(screen.getByTestId('db-row-count-products').textContent).toBe('1'));
});

const renderCounts = () => render(<><DatabaseCounts rows={rows} /><PortalHost /></>);

test('v2\'s Size column: a caption head, ≈ size per row, — when empty', async () => {
  await products.bulkInsert([{ id: 'a' }, { id: 'b' }]);
  renderCounts();
  expect(screen.getByTestId('db-head-size').textContent).toBe('Size');
  expect(classesOf('db-head-size')).toEqual(expect.arrayContaining(['w-20', 'text-right', 'uppercase']));
  await waitFor(() => expect(screen.getByTestId('db-row-size-products').textContent).toMatch(/^≈ \d+ B$/), { timeout: 4000 });
  expect(classesOf('db-row-size-products')).toEqual(expect.arrayContaining([
    'w-20', 'text-right', 'tabular-nums', 'text-sm', 'text-muted-foreground',
  ]));
  expect(screen.getByTestId('db-row-size-coupons').textContent).toBe('—');
});

test('the size follows writes after the debounce', async () => {
  renderCounts();
  expect(screen.getByTestId('db-row-size-products').textContent).toBe('—');
  await act(async () => { await products.insert({ id: 'a' }); });
  await waitFor(() => expect(screen.getByTestId('db-row-size-products').textContent).toMatch(/^≈ /), { timeout: 4000 });
});

test('a failed size sample shows — and the next write estimates again', async () => {
  await products.bulkInsert([{ id: 'a' }, { id: 'b' }]);
  const find = vi.spyOn(products, 'find').mockImplementation(() => { throw new Error('sample failed'); });
  renderCounts();
  await waitFor(() => expect(find).toHaveBeenCalled(), { timeout: 4000 });
  expect(screen.getByTestId('db-row-size-products').textContent).toBe('—');
  expect(screen.getByTestId('db-row-count-products').textContent).toBe('2');
  find.mockRestore();
  await act(async () => { await products.insert({ id: 'c' }); });
  await waitFor(() => expect(screen.getByTestId('db-row-size-products').textContent).toMatch(/^≈ \d+ B$/), { timeout: 4000 });
}, 10000);

/** Open a row's ⋮ menu and press Check for changes now (v2 health/database.tsx:347-360). */
function syncNow(key: string) {
  fireEvent.click(screen.getByTestId(`db-row-menu-${key}`));
  fireEvent.click(screen.getByTestId(`db-row-sync-now-${key}`));
}

test('v2\'s row menu: a ⋮ labelled More actions holds Check for changes now, no inline button', () => {
  const onSyncNow = vi.fn(async () => {});
  rows[0].onSyncNow = onSyncNow;
  renderCounts();
  expect(screen.getByTestId('db-row-menu-products').getAttribute('aria-label')).toBe('More actions');
  // The menu is closed: no Check for changes now anywhere until it opens
  expect(screen.queryByText('Check for changes now')).toBeNull();
  expect(screen.queryByTestId('db-row-sync-now-products')).toBeNull();
  expect(screen.queryByTestId('db-row-menu-coupons')).toBeNull();
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  expect(screen.getByTestId('db-row-sync-now-products').textContent).toBe('Check for changes now');
  expect(screen.queryByTestId('db-row-clear-products')).toBeNull();
  expect(screen.getByTestId('db-row-products').textContent).not.toContain('Check for changes now');
  fireEvent.click(screen.getByTestId('db-row-sync-now-products'));
  expect(onSyncNow).toHaveBeenCalledTimes(1);
});

test('the row offers both actions, and Cancel leaves the two products alone', async () => {
  await products.bulkInsert([{ id: 'a' }, { id: 'b' }]);
  const onSyncNow = vi.fn(async () => {});
  const onClear = vi.fn(async () => {});
  rows[0].onSyncNow = onSyncNow;
  rows[0].onClear = onClear;
  renderCounts();
  await waitFor(() => expect(screen.getByTestId('db-row-size-products').textContent).toMatch(/^≈ \d+ B$/), { timeout: 4000 });
  const size = screen.getByTestId('db-row-size-products').textContent;
  expect(screen.queryByTestId('db-row-menu-coupons')).toBeNull();
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  expect(screen.getByTestId('db-row-sync-now-products').textContent).toBe('Check for changes now');
  expect(screen.getByTestId('db-row-clear-products').textContent).toBe('Clear & re-download…');
  fireEvent.click(screen.getByTestId('db-row-clear-products'));
  expect(onSyncNow).not.toHaveBeenCalled();
  expect(onClear).not.toHaveBeenCalled();
  expect(screen.getByText('Clear Products from this device?')).not.toBeNull();
  expect(screen.getByTestId('db-row-clear-body-products').textContent).toBe(
    `2 products (${size}) will be removed and re-downloaded fresh from your server. Sales and orders are not affected. You can keep selling — search may be incomplete for a minute.`);
  fireEvent.click(screen.getByTestId('db-row-clear-cancel-products'));
  expect(screen.queryByTestId('db-row-clear-body-products')).toBeNull();
  expect(onClear).not.toHaveBeenCalled();
});

test('Confirm starts one re-download, showing the live count until it finishes', async () => {
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  const onClear = vi.fn(() => pending);
  rows[0].onClear = onClear;
  renderCounts();
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  expect(screen.queryByTestId('db-row-sync-now-products')).toBeNull();
  fireEvent.click(screen.getByTestId('db-row-clear-products'));
  fireEvent.click(screen.getByTestId('db-row-clear-confirm-products'));
  expect(screen.queryByTestId('db-row-clear-body-products')).toBeNull();
  expect(onClear).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('db-row-menu-products').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  expect(screen.queryByTestId('db-row-clear-products')).toBeNull();
  expect(screen.getByTestId('db-row-clearing-products').textContent).toBe('Re-downloading — 0 so far');
  await act(async () => { await products.insert({ id: 'a' }); });
  await waitFor(() => expect(screen.getByTestId('db-row-clearing-products').textContent).toBe('Re-downloading — 1 so far'));
  expect(toasts()).toEqual([]);
  await act(async () => { resolve(); await pending; });
  expect(toasts()).toEqual([{ type: 'success', title: 'Products re-downloaded fresh from your server' }]);
  expect(screen.queryByTestId('db-row-clearing-products')).toBeNull();
  expect(screen.getByTestId('db-row-menu-products').getAttribute('aria-disabled')).not.toBe('true');
});

const clearError = { type: 'error', title: 'Couldn’t finish re-downloading Products',
  description: 'Check your connection and try again. If it keeps failing, reload the app.' };

test('a failed re-download shows the error and releases the row', async () => {
  const onClear = vi.fn().mockRejectedValue(new Error('reset failed'));
  rows[0].onClear = onClear;
  renderCounts();
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  fireEvent.click(screen.getByTestId('db-row-clear-products'));
  fireEvent.click(screen.getByTestId('db-row-clear-confirm-products'));
  expect(onClear).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(toasts()).toEqual([clearError]));
  expect(screen.queryByTestId('db-row-clearing-products')).toBeNull();
  expect(screen.getByTestId('db-row-menu-products').getAttribute('aria-disabled')).not.toBe('true');
});

test.each(['offline', 'online-website-unavailable'] as const)('%s, Confirm shows the error without clearing the local copy', status => {
  const onClear = vi.fn(async () => {});
  rows[0].onClear = onClear;
  render(<OnlineStatusContext.Provider value={{ status }}><DatabaseCounts rows={rows} /><PortalHost /></OnlineStatusContext.Provider>);
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  fireEvent.click(screen.getByTestId('db-row-clear-products'));
  fireEvent.click(screen.getByTestId('db-row-clear-confirm-products'));
  expect(onClear).not.toHaveBeenCalled();
  expect(screen.queryByTestId('db-row-clear-body-products')).toBeNull();
  expect(toasts()).toEqual([clearError]);
});

test('Check for changes now runs only that row\'s sync, once at a time', async () => {
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  const onSyncNow = vi.fn(() => pending);
  rows[0].onSyncNow = onSyncNow;
  renderCounts();
  expect(screen.queryByTestId('db-row-menu-coupons')).toBeNull();
  syncNow('products');
  // While it runs the ⋮ is disabled, so the item cannot be reached again
  fireEvent.click(screen.getByTestId('db-row-menu-products'));
  expect(screen.queryByTestId('db-row-sync-now-products')).toBeNull();
  expect(onSyncNow).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(); await pending; });
  syncNow('products');
  expect(onSyncNow).toHaveBeenCalledTimes(2);
  expect(toasts()).toEqual([]);
});

test('a failed check toasts v2’s error and hint, a good one is quiet', async () => {
  const onSyncNow = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  rows[0].onSyncNow = onSyncNow;
  renderCounts();
  syncNow('products');
  await waitFor(() => expect(toasts()).toEqual([{ type: 'error', title: 'Couldn’t sync with the server.',
    description: 'Check your connection and try again. Logs has the details.' }]));
  expect(screen.queryByTestId('db-sync-failed-products')).toBeNull();
  expect(screen.getByTestId('db-row-products').textContent).not.toContain('Couldn’t sync with the server.');
  act(() => dismissToast());
  // The ⋮ comes back once the failed sync settles
  await waitFor(() => expect(screen.getByTestId('db-row-menu-products').getAttribute('aria-disabled')).not.toBe('true'));
  syncNow('products');
  expect(onSyncNow).toHaveBeenCalledTimes(2);
  // Settled once the ⋮ is enabled again: a good check leaves no toast
  await waitFor(() => expect(screen.getByTestId('db-row-menu-products').getAttribute('aria-disabled')).not.toBe('true'));
  expect(toasts()).toEqual([]);
});

test('offline, Check for changes now toasts v2’s Sync didn’t run warning and does not sync', () => {
  // v2 use-manual-sync.ts:40-53 (health.database.sync_skipped, sync_skipped_offline)
  const onSyncNow = vi.fn(async () => {});
  rows[0].onSyncNow = onSyncNow;
  render(<OnlineStatusContext.Provider value={{ status: 'offline' }}><DatabaseCounts rows={rows} /><PortalHost /></OnlineStatusContext.Provider>);
  syncNow('products');
  expect(onSyncNow).not.toHaveBeenCalled();
  expect(toasts()).toEqual([{ type: 'warning', title: 'Sync didn’t run.', description: 'This device is offline.' }]);
});

test('v2\'s flat table: caption-rank heads, ruled rows at 61 px, no inner box', async () => {
  render(<DatabaseCounts rows={rows} />);
  for (const head of ['db-head-collection', 'db-head-local']) {
    expect(classesOf(head)).toEqual(expect.arrayContaining(['uppercase', 'text-muted-foreground', 'text-xs', 'tracking-wide']));
  }
  expect(classesOf('db-table-head')).toContain('border-b');
  expect(classesOf('db-row-products')).toEqual(expect.arrayContaining(['border-b', 'border-border', 'min-h-[61px]']));
  expect(classesOf('db-table')).not.toContain('border');
  expect(classesOf('db-table')).not.toContain('rounded-lg');
  // v2's on-device column (database.tsx:267 `w-20 items-end`), the count in tabular figures (:413)
  expect(classesOf('db-head-local')).toEqual(expect.arrayContaining(['w-20', 'text-right']));
  expect(classesOf('db-row-count-products')).toEqual(expect.arrayContaining(['w-20', 'text-right', 'tabular-nums']));
  expect(screen.queryByText('On server')).toBeNull();
  expect(screen.queryByText('Coverage')).toBeNull();
  await waitFor(() => expect(screen.getByTestId('db-row-count-products').textContent).toBe('0'));
});
