import { act, cleanup, render } from '@testing-library/react';
import { getStorageHealth, type StorageHealth } from '@tallyui/database';
import { BehaviorSubject } from 'rxjs';
import type { ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { HealthScreen } from '../components/health-screen';
import HealthDatabase from '../app/health/database';
import { dismissToast, getToasts } from '../lib/toast/toast';

const mocks = vi.hoisted(() => ({
  props: null as ComponentProps<typeof HealthScreen> | null,
  catalogue: {
    receiptEmails: {}, db: { products: {} }, coupons: {}, parkedCarts: {},
    replication: { resume: vi.fn(async () => {}) },
    couponReplication: { resume: vi.fn(async () => {}) },
    clearAndSync: vi.fn(async (_key: string) => {}),
  },
}));

vi.mock('@tallyui/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@tallyui/database')>()),
  getStorageHealth: vi.fn(),
}));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, session: { site: { name: 'S' } } }),
}));
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, error: null }),
}));
vi.mock('../components/session-hold-banner', () => ({ SessionHoldBanner: () => null }));
vi.mock('../components/catalogue-unavailable', () => ({ CatalogueUnavailable: () => null }));
vi.mock('expo-router', () => ({ Redirect: () => null }));
vi.mock('../components/health-screen', () => ({
  HealthScreen: (props: ComponentProps<typeof HealthScreen>) => { mocks.props = props; return null; },
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

test('the coupons row checks for changes through the coupon replication', async () => {
  render(<HealthDatabase />);
  const { collections } = mocks.props!;
  await collections.find(row => row.key === 'coupons')!.onSyncNow!();
  expect(mocks.catalogue.couponReplication.resume).toHaveBeenCalledTimes(1);
  expect(mocks.catalogue.replication.resume).not.toHaveBeenCalled();
  await collections.find(row => row.key === 'products')!.onSyncNow!();
  expect(mocks.catalogue.replication.resume).toHaveBeenCalledTimes(1);
  expect(collections.find(row => row.key === 'parked')!.onSyncNow).toBeUndefined();
});

test('each Clear action clears its own collection, and parked sales have none', async () => {
  render(<HealthDatabase />);
  const { collections } = mocks.props!;
  await collections.find(row => row.key === 'coupons')!.onClear!();
  expect(mocks.catalogue.clearAndSync.mock.calls).toEqual([['coupons']]);
  await collections.find(row => row.key === 'products')!.onClear!();
  expect(mocks.catalogue.clearAndSync.mock.calls).toEqual([['coupons'], ['products']]);
  expect(collections.find(row => row.key === 'parked')!.onClear).toBeUndefined();
});

test('S-7: the health of the catalogue database reaches Send again', () => {
  const health = new BehaviorSubject<StorageHealth>({ status: 'ok', stalledWrites: 0 });
  const { db } = mocks.catalogue as { db: unknown };
  vi.mocked(getStorageHealth).mockImplementation(asked => asked === db ? health : undefined);
  render(<HealthDatabase />);
  expect([mocks.props!.storageRefuses!(), getToasts()]).toEqual([false, []]);
  act(() => health.next({ status: 'dead', stalledWrites: 1 }));
  expect(mocks.props!.storageRefuses!()).toBe(true);
  expect(getToasts()).toMatchObject([{ type: 'error', title: 'Local database unavailable — reload the app before sending a sale to the store.' }]);
  act(() => dismissToast());
});
