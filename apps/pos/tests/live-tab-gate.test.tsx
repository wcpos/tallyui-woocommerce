import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { LiveTabGate } from '../components/live-tab-gate';
import { createTillTab, type TillTab, type TillTabOptions, type TillTabState } from '../lib/live-tab';
import { textPropsOf } from './classes-of';

afterEach(cleanup);

const fakeTab = (state: TillTabState, waitingFor?: 'payment' | 'write') => ({
  start: vi.fn(), getState: () => state, getWaitingFor: () => waitingFor, subscribe: () => () => {}, takeOver: vi.fn(),
}) satisfies TillTab;
const text = (testID: string) => screen.getByTestId(testID).textContent;

const ELSEWHERE = ['The till is open in another tab', 'Only one tab can run the register.'];
test.each<[TillTabState, string, string, string, boolean]>([
  ['held', ELSEWHERE[0], ELSEWHERE[1], 'bg-muted', true],
  ['parked', ELSEWHERE[0], ELSEWHERE[1], 'bg-muted', true],
  ['leaving', ELSEWHERE[0], ELSEWHERE[1], 'bg-muted', false],
  ['taking', 'Taking over…', 'Waiting for the other tab to hand over.', 'bg-muted', false],
  ['blocked', "The other tab isn't answering", 'Close it, or reload it, to continue here.', 'bg-warning-bg', false],
])('%s: says why the till is not here', (state, title, description, disc, enabled) => {
  const tab = fakeTab(state);
  render(<LiveTabGate tab={tab}><span>Till</span></LiveTabGate>);
  expect(tab.start).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Till')).toBeNull();
  expect(text('parked-tab-content-title')).toBe(title);
  expect(text('parked-tab-content-description')).toBe(description);
  expect(textPropsOf(screen.getByTestId('parked-tab-content-screen').firstElementChild as HTMLElement).classes).toContain(disc);
  expect(screen.queryByText('Log out')).toBeNull();
  const button = screen.getByTestId('parked-tab-take-over');
  expect(button.textContent).toBe('Take over here');
  expect(button.getAttribute('aria-disabled') === 'true').toBe(!enabled);
  fireEvent.click(button);
  expect(tab.takeOver).toHaveBeenCalledTimes(enabled ? 1 : 0);
});

test.each([
  ['payment', 'Waiting for the other tab to finish a payment.'],
  ['write', 'Waiting for the other tab to finish saving.'],
  [undefined, 'Waiting for the other tab to hand over.'],
] as const)('taking while the other tab is held for %s says so', (reason, description) => {
  render(<LiveTabGate tab={fakeTab('taking', reason)}><span>Till</span></LiveTabGate>);
  expect(text('parked-tab-content-title')).toBe('Taking over…');
  expect(text('parked-tab-content-description')).toBe(description);
  expect(screen.getByTestId('parked-tab-take-over').getAttribute('aria-disabled')).toBe('true');
});

test('live draws the till, and nothing is drawn while it checks', () => {
  const { container, rerender } = render(<LiveTabGate tab={fakeTab('checking')}><span>Till</span></LiveTabGate>);
  expect(container.innerHTML).toBe('');
  rerender(<LiveTabGate tab={fakeTab('live')}><span>Till</span></LiveTabGate>);
  expect(screen.getByText('Till')).not.toBeNull();
  expect(screen.queryByTestId('parked-tab')).toBeNull();
});

/** Two tabs' locks and channels; live-tab.test.ts has the full lock manager. */
function browser(): Pick<TillTabOptions, 'locks' | 'createChannel'> {
  const held = new Set<string>();
  const queue: { name: string; grant: () => void }[] = [];
  const hold = async (name: string, callback: (lock: unknown) => unknown) => {
    held.add(name);
    try { return await callback({}); } finally {
      held.delete(name);
      const next = queue.findIndex(waiting => waiting.name === name);
      if (next >= 0) queue.splice(next, 1)[0].grant();
    }
  };
  const request = async (name: string, { ifAvailable, signal }: LockOptions, callback: (lock: unknown) => unknown) => {
    if (ifAvailable && signal) throw new DOMException('signal and ifAvailable', 'NotSupportedError');
    await Promise.resolve();
    if (held.has(name) && ifAvailable) return callback(null);
    if (held.has(name)) await new Promise<void>(resolve => { queue.push({ name, grant: resolve }); });
    return hold(name, callback);
  };
  type Channel = ReturnType<NonNullable<TillTabOptions['createChannel']>>;
  const channels = new Map<Channel, string>();
  return {
    locks: { request } as Pick<LockManager, 'request'>,
    createChannel(name) {
      const channel: Channel = {
        onmessage: null,
        postMessage(data) { for (const [other, otherName] of channels) if (other !== channel && otherName === name) queueMicrotask(() => other.onmessage?.({ data })); },
        close() { channels.delete(channel); },
      };
      channels.set(channel, name);
      return channel;
    },
  };
}

test('the till is unmounted before its databases close', async () => {
  const shared = browser();
  const log: string[] = [];
  function Till() {
    useEffect(() => () => { log.push('unmounted'); }, []);
    return <span>Till</span>;
  }
  const tabOf = (close: () => Promise<void>) => createTillTab({ ...shared, close, events: new EventTarget(), reload: vi.fn(), heldFor: () => undefined });
  render(<LiveTabGate tab={tabOf(async () => { log.push('close'); })}><Till /></LiveTabGate>);
  await screen.findByText('Till');
  const second = tabOf(async () => {});
  await act(async () => { second.start(); });
  await waitFor(() => expect(second.getState()).toBe('held'));
  // Outside act, as in the browser: act would hold the render back.
  second.takeOver();
  await waitFor(() => expect(second.getState()).toBe('live'));
  expect(log).toEqual(['unmounted', 'close']);
  expect(screen.getByTestId('parked-tab-take-over').getAttribute('aria-disabled')).not.toBe('true');
});
