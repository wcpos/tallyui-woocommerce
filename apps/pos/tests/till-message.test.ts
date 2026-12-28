import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LONG_MESSAGE_DURATION, sayAboutCashier, sayAtTill, TILL_CASHIER_TOAST_ID, TILL_MESSAGE_TOAST_ID, unsayAtTill } from '../lib/toast/till-message';
import { dismissToast, getToasts, toast } from '../lib/toast/toast';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  dismissToast();
  vi.useRealTimers();
});

const titles = () => getToasts().map(item => item.title);

test('unsayAtTill closes the named message and leaves a replacement alone', () => {
  sayAtTill('x');
  sayAtTill('y');
  unsayAtTill('x');
  expect(titles()).toEqual(['y']);
  unsayAtTill('y');
  expect(titles()).toEqual([]);
});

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
  vi.advanceTimersByTime(9999);
  expect(titles()).toEqual(['x'.repeat(81)]);
  vi.advanceTimersByTime(10_000 - 9999);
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

test("a cashier switch's answer and the till's message neither replace nor close each other", () => {
  sayAtTill('till');
  sayAboutCashier('refused');
  sayAboutCashier('x'.repeat(81));
  expect(getToasts()).toMatchObject([
    { id: TILL_CASHIER_TOAST_ID, type: 'warning', title: 'x'.repeat(81), duration: LONG_MESSAGE_DURATION },
    { id: TILL_MESSAGE_TOAST_ID, type: 'warning', title: 'till' },
  ]);
  sayAboutCashier(undefined);
  expect(titles()).toEqual(['till']);
  sayAboutCashier('refused');
  sayAtTill('later');
  expect(titles()).toEqual(['refused', 'later']);
  sayAtTill(undefined);
  expect(titles()).toEqual(['refused']);
});
