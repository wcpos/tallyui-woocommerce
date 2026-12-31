import { cleanup, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { BehaviorSubject } from 'rxjs';
import { afterEach, expect, test, vi } from 'vitest';
import type { PermissionsRead } from '../lib/auth/permissions-refresh';
import type { HealthScreen } from '../components/health-screen';
import HealthDatabase from '../app/health/database';

const mocks = vi.hoisted(() => ({
  props: null as ComponentProps<typeof HealthScreen> | null,
  catalogue: {
    receiptEmails: {}, db: { products: {} }, coupons: {}, parkedCarts: {},
    replication: { resume: vi.fn(async () => {}) },
    couponReplication: { resume: vi.fn(async () => {}) },
    clearAndSync: vi.fn(async (_key: string) => {}),
    permissions: { reading$: {}, refresh: vi.fn<() => Promise<PermissionsRead | undefined>>() },
    clockSkew$: undefined as BehaviorSubject<number | undefined> | undefined,
  },
  token: 't1',
  hold: vi.fn(),
}));

vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, session: { site: { name: 'S' }, tokens: { accessToken: mocks.token } }, hold: mocks.hold }),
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

test('R-11: the screen gets the catalogue\'s own clock skew', () => {
  mocks.catalogue.clockSkew$ = new BehaviorSubject<number | undefined>(300);
  render(<HealthDatabase />);
  expect(mocks.props!.clockSkew$).toBe(mocks.catalogue.clockSkew$);
});

test.each<[PermissionsRead['kind'], string[][]]>([['expired', [['t1']]], ['refused', []]])(
  'P-5: a read by hand that ends %s holds the sign-in of the press only when it has expired', async (kind, held) => {
    const result = { kind, kept: true } as PermissionsRead;
    let end!: (read: PermissionsRead) => void;
    mocks.catalogue.permissions.refresh.mockReturnValueOnce(new Promise(resolve => { end = resolve; }));
    mocks.token = 't1';
    const { rerender } = render(<HealthDatabase />);
    expect(mocks.props!.permissions!.reading$).toBe(mocks.catalogue.permissions.reading$);
    const running = mocks.props!.permissions!.refresh();
    mocks.token = 't2';
    rerender(<HealthDatabase />);
    end(result);
    expect(await running).toBe(result);
    expect(mocks.hold.mock.calls).toEqual(held);
  });
