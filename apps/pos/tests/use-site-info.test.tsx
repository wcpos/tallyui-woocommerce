import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SyncContext } from '@tallyui/core';
import type { WooSiteInfo } from '@tallyui/connector-woocommerce';
import { useSiteInfo } from '../lib/health/use-site-info';
import { fetchWithDeadline } from '../lib/online/fetch-with-deadline';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';

const { read } = vi.hoisted(() => ({
  read: vi.fn<(context: SyncContext) => Promise<WooSiteInfo | undefined>>(),
}));
vi.mock('@tallyui/connector-woocommerce', async importOriginal => ({
  ...await importOriginal<typeof import('@tallyui/connector-woocommerce')>(), readWooSiteInfo: read,
}));

const contextOf = (baseUrl: string) => vi.fn((): SyncContext => ({ connectorId: 'woocommerce', baseUrl, headers: {} }));
// Reads that the test answers itself, in the order they were made.
let answers: ((info: WooSiteInfo | undefined) => void)[];
const answer = (index: number, info: WooSiteInfo | undefined) => act(async () => { answers[index](info); });

function mount(first: () => SyncContext, enabled = true) {
  const online: { status: OnlineStatus } = { status: 'online-website-available' };
  let value = { ...online };
  const hook = renderHook(props => useSiteInfo(props.context, props.enabled), {
    initialProps: { context: first, enabled },
    wrapper: ({ children }) => <OnlineStatusContext.Provider value={value}>{children}</OnlineStatusContext.Provider>,
  });
  const show = (context: () => SyncContext, on = true) => hook.rerender({ context, enabled: on });
  return { ...hook, show, goOfflineAndBack: (context: () => SyncContext) => {
    value = { status: 'offline' };
    show(context);
    value = { status: 'online-website-available' };
    show(context);
  } };
}

beforeEach(() => {
  answers = [];
  read.mockReset().mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('H1: many renders make one read, with the context and the deadline fetch', async () => {
  const context = contextOf('https://a.test');
  const { result, show } = mount(context);
  show(context);
  expect(result.current).toBeUndefined();
  await answer(0, { wordpress: '6.9' });
  show(context);
  expect(result.current).toEqual({ wordpress: '6.9' });
  expect(read).toHaveBeenCalledExactlyOnceWith(
    { connectorId: 'woocommerce', baseUrl: 'https://a.test', headers: {}, fetch: fetchWithDeadline });
});

test('H2: a failed read is made again when the till comes back online, not on a rerender', async () => {
  const context = contextOf('https://a.test');
  const { result, show, goOfflineAndBack } = mount(context);
  await answer(0, undefined);
  show(context);
  expect(read).toHaveBeenCalledTimes(1);
  goOfflineAndBack(context);
  expect(read).toHaveBeenCalledTimes(2);
  await answer(1, { wcpos: '2.0.11' });
  expect(result.current).toEqual({ wcpos: '2.0.11' });
});

test('H3: after a good read, coming back online reads nothing', async () => {
  const context = contextOf('https://a.test');
  const { result, goOfflineAndBack } = mount(context);
  await answer(0, { wordpress: '6.9' });
  goOfflineAndBack(context);
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current).toEqual({ wordpress: '6.9' });
});

test("H4: a new context forgets the old answer at once and ignores the old context's late one", async () => {
  const [a, b, c] = ['a', 'b', 'c'].map(name => contextOf(`https://${name}.test`));
  const seen: (WooSiteInfo | undefined)[] = [];
  const { result, rerender } = renderHook(({ context }) => {
    const info = useSiteInfo(context, true);
    seen.push(info);
    return info;
  }, { initialProps: { context: a } });
  await answer(0, { wordpress: 'a' });
  expect(result.current).toEqual({ wordpress: 'a' });
  seen.length = 0;
  rerender({ context: b });
  expect(seen[0]).toBeUndefined();
  rerender({ context: c });
  await answer(2, { wordpress: 'c' });
  await answer(1, { wordpress: 'b' });
  expect(result.current).toEqual({ wordpress: 'c' });
  expect(read.mock.calls.map(([context]) => context.baseUrl)).toEqual(['https://a.test', 'https://b.test', 'https://c.test']);
});

test('H5: while not enabled the context is never called; once enabled it reads', () => {
  const context = contextOf('https://a.test');
  const { show } = mount(context, false);
  show(context, false);
  expect(context).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  show(context);
  expect(read).toHaveBeenCalledTimes(1);
});

test('H6: an answer after unmount sets nothing and logs nothing', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { result, unmount } = mount(contextOf('https://a.test'));
  unmount();
  await answer(0, { wordpress: '6.9' });
  expect(result.current).toBeUndefined();
  expect(errors).not.toHaveBeenCalled();
  expect(warnings).not.toHaveBeenCalled();
});
