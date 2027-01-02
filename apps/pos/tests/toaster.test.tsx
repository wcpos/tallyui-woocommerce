import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Toaster } from '../components/toaster';
import { dismissToast, getToasts, toast } from '../lib/toast/toast';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(() => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('shows a typed toast with its title, description and v2 test id', () => {
  render(<Toaster />);
  let id!: string;
  act(() => { id = toast({ type: 'success', title: 'Saved', description: 'All done' }); });
  const notification = within(screen.getByTestId('success-toast'));
  expect(notification.getByText('Saved')).not.toBeNull();
  expect(notification.getByText('All done')).not.toBeNull();
  expect(typeof id).toBe('string');
});

test('an untyped toast uses the default-toast test id', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Hello' }); });
  expect(within(screen.getByTestId('default-toast')).getByText('Hello')).not.toBeNull();
});

test.each(['error', 'info', 'warning'] as const)('each type gets its own test id', type => {
  render(<Toaster />);
  act(() => { toast({ type, title: 'Notice' }); });
  expect(within(screen.getByTestId(`${type}-toast`)).getByText('Notice')).not.toBeNull();
});

test('closes itself after 4000 ms, or after its own duration', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Default duration' }); });
  act(() => { vi.advanceTimersByTime(3999); });
  expect(screen.getByText('Default duration')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText('Default duration')).toBeNull();
  act(() => { toast({ title: 'Short duration', duration: 1000 }); });
  expect(screen.getByText('Short duration')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.queryByText('Short duration')).toBeNull();
});

test('the same id updates the toast in place and restarts its timer', () => {
  render(<Toaster />);
  act(() => { toast({ id: 'x', title: 'One' }); });
  act(() => { vi.advanceTimersByTime(3000); });
  act(() => { toast({ id: 'x', title: 'Two' }); });
  expect(screen.getAllByTestId('default-toast')).toHaveLength(1);
  expect(screen.getByText('Two')).not.toBeNull();
  expect(screen.queryByText('One')).toBeNull();
  act(() => { vi.advanceTimersByTime(3000); });
  expect(screen.getByText('Two')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.queryByText('Two')).toBeNull();
});

test('shows at most three, newest first, dropping the oldest', () => {
  render(<Toaster />);
  act(() => {
    for (const title of ['A', 'B', 'C', 'D']) toast({ title });
  });
  const notifications = screen.getAllByTestId('default-toast');
  expect(notifications).toHaveLength(3);
  ['D', 'C', 'B'].forEach((title, index) => {
    expect(within(notifications[index]).getByText(title)).not.toBeNull();
  });
  expect(screen.queryByText('A')).toBeNull();
});

test('the close button dismisses that toast', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'First' }); toast({ title: 'Second' }); });
  fireEvent.click(screen.getAllByRole('button', { name: 'Close toast' })[0]);
  expect(screen.queryByText('Second')).toBeNull();
  expect(screen.getByText('First')).not.toBeNull();
  expect(screen.getAllByTestId('default-toast')).toHaveLength(1);
});

test('a toast raised before the host mounts shows when it mounts', () => {
  act(() => { toast({ title: 'Already saved' }); });
  render(<Toaster />);
  expect(screen.getByText('Already saved')).not.toBeNull();
});

test('renders nothing when there are no toasts', () => {
  render(<Toaster />);
  expect(screen.queryByTestId('toaster')).toBeNull();
});

test('a toast with an action shows it, and pressing it runs the action and closes the toast', () => {
  render(<Toaster />);
  const onPress = vi.fn();
  act(() => { toast({ type: 'success', title: 'Order removed', action: { label: 'Undo', onPress } }); });
  const action = screen.getByTestId('toast-action');
  expect(within(action).getByText('Undo')).not.toBeNull();
  fireEvent.click(action);
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('success-toast')).toBeNull();
});

test('a toast without an action shows no action button', () => {
  render(<Toaster />);
  act(() => { toast({ type: 'success', title: 'Saved' }); });
  expect(screen.queryByTestId('toast-action')).toBeNull();
});

test('leaving a toast resumes its last second', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Saved' }); });
  act(() => { vi.advanceTimersByTime(3000); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('Saved')).not.toBeNull();
  fireEvent.pointerLeave(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(999); });
  expect(screen.getByText('Saved')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText('Saved')).toBeNull();
});

test('each toast resumes with its own time left', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Old' }); });
  act(() => { vi.advanceTimersByTime(2000); });
  act(() => { toast({ title: 'New' }); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('Old')).not.toBeNull();
  expect(screen.getByText('New')).not.toBeNull();
  fireEvent.pointerLeave(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(2000); });
  expect(screen.queryByText('Old')).toBeNull();
  expect(screen.getByText('New')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(screen.queryByText('New')).toBeNull();
});

test('a toast raised under the pointer keeps its full duration', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'First' }); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  act(() => { toast({ title: 'Second' }); });
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('First')).not.toBeNull();
  expect(screen.getByText('Second')).not.toBeNull();
  fireEvent.pointerLeave(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(3999); });
  expect(screen.getByText('Second')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText('Second')).toBeNull();
});

test('updating a held toast restores its full duration', () => {
  render(<Toaster />);
  act(() => { toast({ id: 'x', title: 'One' }); });
  act(() => { vi.advanceTimersByTime(3000); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  act(() => { toast({ id: 'x', title: 'Two' }); });
  fireEvent.pointerLeave(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(3999); });
  expect(screen.getByText('Two')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText('Two')).toBeNull();
});

test('closing the last toast releases the pointer hold without a leave event', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'First' }); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  fireEvent.click(screen.getByRole('button', { name: 'Close toast' }));
  act(() => { toast({ title: 'Second' }); });
  act(() => { vi.advanceTimersByTime(4000); });
  expect(screen.queryByText('Second')).toBeNull();
});

test('closing one of two toasts leaves the other held', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'First' }); toast({ title: 'Second' }); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  fireEvent.click(screen.getAllByRole('button', { name: 'Close toast' })[0]);
  expect(screen.queryByText('Second')).toBeNull();
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('First')).not.toBeNull();
});

test('a hidden page pauses the time left until shown', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Saved' }); });
  act(() => { vi.advanceTimersByTime(1000); });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('Saved')).not.toBeNull();
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => { vi.advanceTimersByTime(2999); });
  expect(screen.getByText('Saved')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText('Saved')).toBeNull();
});

test('leaving a toast while the page is hidden keeps it held', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Saved' }); });
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  fireEvent.pointerLeave(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('Saved')).not.toBeNull();
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => { vi.advanceTimersByTime(4000); });
  expect(screen.queryByText('Saved')).toBeNull();
});

test('mounting on a hidden page holds a waiting toast', () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => { toast({ title: 'Saved' }); });
  render(<Toaster />);
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('Saved')).not.toBeNull();
});

test.each(['pointer', 'hidden'])('unmounting releases the %s hold', reason => {
  const { unmount } = render(<Toaster />);
  act(() => { toast({ title: 'Saved' }); });
  if (reason === 'pointer') fireEvent.pointerEnter(screen.getByTestId('toaster'));
  else {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  }
  unmount();
  act(() => { vi.advanceTimersByTime(4000); });
  expect(getToasts()).toHaveLength(0);
});

test.each([[-3600000, 4000], [3600000, 1]])('bounds the time left after a clock change of %i ms', (delta, wait) => {
  render(<Toaster />);
  act(() => { toast({ title: 'Saved' }); });
  act(() => { vi.advanceTimersByTime(1000); });
  vi.setSystemTime(Date.now() + delta);
  fireEvent.pointerEnter(screen.getByTestId('toaster'));
  expect(screen.getByText('Saved')).not.toBeNull();
  fireEvent.pointerLeave(screen.getByTestId('toaster'));
  act(() => { vi.advanceTimersByTime(wait); });
  expect(screen.queryByText('Saved')).toBeNull();
});

test('dismissing all toasts leaves a hidden page holding new toasts', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'First' }); });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => dismissToast());
  act(() => { toast({ title: 'Second' }); });
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByText('Second')).not.toBeNull();
});
