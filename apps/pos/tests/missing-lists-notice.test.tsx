import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MissingListsNotice } from '../components/missing-lists-notice';
import type { MissingLists } from '../lib/catalogue/missing-lists';
import { setBeforeLeave, type BeforeLeave } from '../lib/sale/before-leave';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';

const FLAG = 'tallywoo.parked-missed.till';
const PARKED = 'Parked sales could not be opened. They are still stored on this device. A sale parked earlier may have to be rung up again; its old copy comes back when the list opens.';
const EMAILS = 'Receipt emails that were waiting to be sent could not be opened. They are still stored on this device. Sending a receipt by email is off until then.';
const SETTINGS = 'Some settings could not be loaded and use their defaults: sync interval, printers. The stored ones are left as they are.';
const CANNOT_PARK = "Parked sales could not be opened, so this sale can't be parked. Finish or void it first.";
const none: MissingLists = { parkedCarts: false, receiptEmails: false, settings: [] };
const reload = vi.fn();

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => {
  setBeforeLeave(null);
  act(() => dismissToast());
  cleanup();
  reload.mockReset();
  vi.unstubAllGlobals();
});

const draw = (missing: Partial<MissingLists> = {}, parkedCameBack = 0) =>
  render(<MissingListsNotice missing={{ ...none, ...missing }} parkedCameBack={parkedCameBack} databaseName="till" />);
const text = (id: string) => screen.queryByTestId(id)?.textContent;
const drawn = () => ['missing-parked', 'missing-emails', 'missing-settings', 'parked-came-back'].map(text);

test('N-1: nothing is drawn when nothing is missing', () => {
  expect(draw().container.innerHTML).toBe('');
});

test.each<[string, Partial<MissingLists>, (string | undefined)[]]>([
  ['the parked sales', { parkedCarts: true }, [PARKED, undefined, undefined, undefined]],
  ['the waiting emails', { receiptEmails: true }, [undefined, EMAILS, undefined, undefined]],
  ['settings', { settings: ['sync interval', 'printers'] }, [undefined, undefined, SETTINGS, undefined]],
  ['all of them', { parkedCarts: true, receiptEmails: true, settings: ['sync interval', 'printers'] }, [PARKED, EMAILS, SETTINGS, undefined]],
])('N-2: what is missing is said, with one way to try again: %s', (_what, missing, lines) => {
  draw(missing);
  expect(screen.getByTestId('missing-lists-notice').getAttribute('role')).toBe('alert');
  expect(drawn()).toEqual(lines);
  expect(screen.getAllByTestId('missing-try-again')).toHaveLength(1);
  expect(screen.queryByTestId('parked-came-back-ok')).toBeNull();
});

test.each<[string, BeforeLeave | null, string[], number]>([
  ['a cart with lines stays', async () => CANNOT_PARK, [CANNOT_PARK], 0],
  ['a payment in progress stays', async () => 'Finish or cancel the payment first.', ['Finish or cancel the payment first.'], 0],
  ['an empty cart loads the page again', async () => null, [], 1],
])('N-3: Try again asks the open sale first: %s', async (_what, beforeLeave, said, reloads) => {
  setBeforeLeave(beforeLeave);
  draw({ parkedCarts: true });
  await act(async () => { fireEvent.click(screen.getByTestId('missing-try-again')); });
  expect(getToasts().map(({ title }) => title)).toEqual(said);
  expect(reload).toHaveBeenCalledTimes(reloads);
});

test.each([
  [1, '1 parked sale is back. Remove it if it was rung up again meanwhile.'],
  [3, '3 parked sales are back. Remove any that were rung up again meanwhile.'],
])('N-4: %i parked back is said until OK, also when the till is drawn again', (count, line) => {
  localStorage.setItem(FLAG, '1');
  draw({}, count).unmount();
  expect(localStorage.getItem(FLAG)).toBe('1');
  const { unmount } = draw({}, count);
  expect(drawn()).toEqual([undefined, undefined, undefined, line]);
  expect(screen.queryByTestId('missing-try-again')).toBeNull();
  fireEvent.click(screen.getByTestId('parked-came-back-ok'));
  expect([screen.queryByTestId('missing-lists-notice'), localStorage.getItem(FLAG)]).toEqual([null, null]);
  unmount();
  // The catalogue keeps the count of its start.
  draw({}, count);
  expect(screen.queryByTestId('missing-lists-notice')).toBeNull();
});

test('N-5: OK leaves the line of a list that is still missing', () => {
  localStorage.setItem(FLAG, '1');
  draw({ receiptEmails: true }, 2);
  fireEvent.click(screen.getByTestId('parked-came-back-ok'));
  expect(drawn()).toEqual([undefined, EMAILS, undefined, undefined]);
});

test.each<[string, Partial<MissingLists>, boolean, number]>([
  ['parked sales', { parkedCarts: true }, true, 1],
  ['waiting emails', { receiptEmails: true }, true, 1],
  ['settings only', { settings: ['printers'] }, true, 0],
  ['no page to open', { parkedCarts: true, receiptEmails: true }, false, 0],
])('N-show: what is stored can be looked at: %s', (_what, missing, page, buttons) => {
  const onShow = vi.fn();
  render(<MissingListsNotice missing={{ ...none, ...missing }} parkedCameBack={0} databaseName="till" onShow={page ? onShow : undefined} />);
  const shown = screen.queryAllByTestId('missing-show');
  expect(shown.map(button => button.textContent)).toEqual(Array(buttons).fill('Show what is stored'));
  shown.forEach(button => fireEvent.click(button));
  expect(onShow).toHaveBeenCalledTimes(buttons);
});
