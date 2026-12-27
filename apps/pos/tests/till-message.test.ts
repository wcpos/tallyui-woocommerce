import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LONG_MESSAGE_DURATION, sayAtTill, TILL_MESSAGE_TOAST_ID } from '../lib/toast/till-message';
import { dismissToast, getToasts, toast } from '../lib/toast/toast';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  dismissToast();
  vi.useRealTimers();
});

const titles = () => getToasts().map(item => item.title);

test('a message is one warning toast, the next one replaces it, and it closes after 4 s', () => {
  sayAtTill('x');
  expect(getToasts()).toMatchObject([{ id: TILL_MESSAGE_TOAST_ID, type: 'warning', title: 'x' }]);
  vi.advanceTimersByTime(3000);
  sayAtTill('y');
  expect(titles()).toEqual(['y']);
  vi.advanceTimersByTime(3999);
  expect(titles()).toEqual(['y']);
  vi.advanceTimersByTime(1);
  expect(titles()).toEqual([]);
});

test('a message of 81 characters stays for 10 s, one of 80 for 4 s', () => {
  sayAtTill('x'.repeat(81));
  vi.advanceTimersByTime(9900);
  expect(titles()).toEqual(['x'.repeat(81)]);
  vi.advanceTimersByTime(LONG_MESSAGE_DURATION - 9900);
  expect(titles()).toEqual([]);
  sayAtTill('x'.repeat(80));
  vi.advanceTimersByTime(3999);
  expect(titles()).toEqual(['x'.repeat(80)]);
  vi.advanceTimersByTime(1);
  expect(titles()).toEqual([]);
});

test.each([undefined, ''])('%j closes the till message and leaves another toast open', nothing => {
  toast({ id: 'other', title: 'Other' });
  sayAtTill('x');
  expect(titles()).toEqual(['x', 'Other']);
  sayAtTill(nothing);
  expect(titles()).toEqual(['Other']);
});
