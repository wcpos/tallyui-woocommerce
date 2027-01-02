import { act, cleanup, render } from '@testing-library/react';
import { getStorageHealth, type StorageHealth } from '@tallyui/database';
import { BehaviorSubject } from 'rxjs';
import type { ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { PermissionsRead } from '../lib/auth/permissions-refresh';
import type { HealthScreen } from '../components/health-screen';
import type { ReopenRefused } from '../lib/orders/use-reopen-refused';
import type { PosOrder } from '@tallyui/pos';
import HealthDatabase from '../app/health/database';
import { dismissToast, getToasts } from '../lib/toast/toast';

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
  router: { dismissTo: vi.fn() },
  reopen: vi.fn<ReopenRefused>(),
}));

vi.mock('@tallyui/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@tallyui/database')>()),
  getStorageHealth: vi.fn(),
}));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, session: { site: { name: 'S' }, tokens: { accessToken: mocks.token } }, hold: mocks.hold }),
}));
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, error: null }),
}));
vi.mock('../components/session-hold-banner', () => ({ SessionHoldBanner: () => null }));
vi.mock('../components/catalogue-unavailable', () => ({ CatalogueUnavailable: () => null }));
vi.mock('expo-router', () => ({ Redirect: () => null, useRouter: () => mocks.router }));
vi.mock('../lib/orders/use-reopen-refused', () => ({ useReopenRefused: () => mocks.reopen }));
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

test('HR-1: a reopened sale is named in a toast and the till opens, once', async () => {
  mocks.reopen.mockResolvedValueOnce({ reopened: true });
  render(<HealthDatabase />);
  const order = { id: 'r1' } as PosOrder;
  expect(await mocks.props!.onReopen!(order, true)).toEqual({ reopened: true });
  expect(mocks.reopen).toHaveBeenCalledExactlyOnceWith(order, true);
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Sale reopened.', description: 'It is with the open orders.' }]);
  expect(mocks.router.dismissTo).toHaveBeenCalledExactlyOnceWith('/catalogue');
  act(() => dismissToast());
});

test('HR-2: a sale that did not reopen keeps the cashier on the page, without a toast', async () => {
  const answer = { reopened: false as const, text: 'No.', final: true };
  mocks.reopen.mockResolvedValueOnce(answer);
  render(<HealthDatabase />);
  expect(await mocks.props!.onReopen!({ id: 'r1' } as PosOrder)).toBe(answer);
  expect(getToasts()).toEqual([]);
  expect(mocks.router.dismissTo).not.toHaveBeenCalled();
});

test('HR-3: a cashier who left the page before the answer gets the toast and stays where they are', async () => {
  let end!: (answer: { reopened: true }) => void;
  mocks.reopen.mockReturnValueOnce(new Promise(resolve => { end = resolve; }));
  const { unmount } = render(<HealthDatabase />);
  const running = mocks.props!.onReopen!({ id: 'r1' } as PosOrder);
  unmount();
  end({ reopened: true });
  expect(await running).toEqual({ reopened: true });
  expect(getToasts()).toMatchObject([{ type: 'success', title: 'Sale reopened.' }]);
  expect(mocks.router.dismissTo).not.toHaveBeenCalled();
  act(() => dismissToast());
});
