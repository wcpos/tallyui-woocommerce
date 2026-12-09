// v2's SyncButton (monorepo packages/core/src/screens/main/components/sync-button.tsx): a tap syncs; given a
// clearAndSync, a long press opens Sync and, after a separator, Clear and Refresh, with no confirmation.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { PortalHost } from '@tallyui/primitives';
import { SyncButton, TableCount, useCatalogueSync } from '../components/table-surface';

const mocks = vi.hoisted(() => ({ catalogue: null as unknown }));
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, products: [], status: 'ready' }),
}));

afterEach(() => { vi.useRealTimers(); cleanup(); mocks.catalogue = null; });

/** Holds the button past react-native-web's 500 ms long-press delay, then lets go (as quick-filter-chip-menu.test.tsx). */
function longPress(element: HTMLElement): void {
  vi.useFakeTimers();
  fireEvent.mouseDown(element, { button: 0, buttons: 1 });
  act(() => { vi.advanceTimersByTime(800); });
  fireEvent.mouseUp(element, { button: 0 });
  vi.useRealTimers();
}

const button = () => screen.getByTestId('data-table-sync');
const MORE = 'Press to sync, long press for more options';

test('S1: without onClearAndSync the button reads Sync, a press syncs once and a long press opens no menu', () => {
  const onSync = vi.fn();
  render(<><SyncButton active={false} onSync={onSync} /><PortalHost /></>);
  expect(button().getAttribute('aria-label')).toBe('Sync');
  fireEvent.click(button());
  expect(onSync).toHaveBeenCalledTimes(1);
  longPress(button());
  expect(screen.queryByTestId('data-table-sync-menu-clear')).toBeNull();
  expect(screen.queryByTestId('data-table-sync-menu-sync')).toBeNull();
});

test('S2: with onClearAndSync a press only syncs, and a long press opens Sync and Clear and Refresh without a tap', () => {
  const onSync = vi.fn();
  const onClearAndSync = vi.fn();
  render(<><SyncButton active={false} onSync={onSync} onClearAndSync={onClearAndSync} /><PortalHost /></>);
  expect(button().getAttribute('aria-label')).toBe(MORE);
  fireEvent.click(button());
  expect(onSync).toHaveBeenCalledTimes(1);
  expect(onClearAndSync).not.toHaveBeenCalled();
  expect(screen.queryByTestId('data-table-sync-menu-clear')).toBeNull();
  longPress(button());
  expect(screen.getByTestId('data-table-sync-menu-sync').textContent).toBe('Sync');
  expect(screen.getByTestId('data-table-sync-menu-clear').textContent).toBe('Clear and Refresh');
  // react-native-web fires onPress from the click that follows the mouseup: the long press must swallow it.
  fireEvent.click(button());
  // The long press opened the menu and fired no second tap.
  expect(onSync).toHaveBeenCalledTimes(1);
  expect(onClearAndSync).not.toHaveBeenCalled();
});

test('S3: in the menu, Clear and Refresh resets without syncing, and Sync syncs once', () => {
  const onSync = vi.fn();
  const onClearAndSync = vi.fn();
  render(<><SyncButton active={false} onSync={onSync} onClearAndSync={onClearAndSync} /><PortalHost /></>);
  longPress(button());
  fireEvent.click(screen.getByTestId('data-table-sync-menu-clear'));
  expect(onClearAndSync).toHaveBeenCalledTimes(1);
  expect(onSync).not.toHaveBeenCalled();
  longPress(button());
  fireEvent.click(screen.getByTestId('data-table-sync-menu-sync'));
  expect(onSync).toHaveBeenCalledTimes(1);
  expect(onClearAndSync).toHaveBeenCalledTimes(1);
});

function fakeCatalogue() {
  const replication = () => ({ reSync: vi.fn(), awaitInSync: vi.fn(async () => {}) });
  return { replication: replication(), couponReplication: replication(), clearAndSync: vi.fn(async () => {}) };
}

/** Wired as coupons-screen.tsx and products-screen.tsx wire the footer. */
function Footer({ name, clear }: { name: 'products' | 'coupons'; clear(): void }) {
  const sync = useCatalogueSync(name);
  return <><TableCount shown={1} total={1} active={sync.active} onSync={sync.sync}
    onClearAndSync={sync.clearAndSync ? () => { clear(); sync.clearAndSync!(); } : undefined} /><PortalHost /></>;
}

test("S4: the Coupons footer's Sync re-syncs coupons, not products, and Clear and Refresh resets coupons", async () => {
  const catalogue = fakeCatalogue();
  mocks.catalogue = catalogue;
  const clear = vi.fn();
  render(<Footer name="coupons" clear={clear} />);
  await act(async () => { fireEvent.click(button()); });
  expect(catalogue.couponReplication.reSync).toHaveBeenCalledTimes(1);
  expect(catalogue.replication.reSync).not.toHaveBeenCalled();
  longPress(button());
  await act(async () => { fireEvent.click(screen.getByTestId('data-table-sync-menu-clear')); });
  expect(catalogue.clearAndSync).toHaveBeenCalledTimes(1);
  expect(catalogue.clearAndSync).toHaveBeenCalledWith('coupons');
  expect(clear).toHaveBeenCalledTimes(1);
});

test("S5: the Products footer's Clear and Refresh resets products", async () => {
  const catalogue = fakeCatalogue();
  mocks.catalogue = catalogue;
  render(<Footer name="products" clear={vi.fn()} />);
  longPress(button());
  await act(async () => { fireEvent.click(screen.getByTestId('data-table-sync-menu-clear')); });
  expect(catalogue.clearAndSync).toHaveBeenCalledTimes(1);
  expect(catalogue.clearAndSync).toHaveBeenCalledWith('products');
  expect(catalogue.couponReplication.reSync).not.toHaveBeenCalled();
});
