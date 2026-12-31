import { act, cleanup, render, screen } from '@testing-library/react';
import { BehaviorSubject } from 'rxjs';
import { afterEach, expect, test } from 'vitest';
import { ClockSkewNotice } from '../components/clock-skew-notice';
import { skewText } from '../lib/online/clock-skew';

afterEach(cleanup);

test('R-8: the notice follows the skew and lets go of it on unmount', () => {
  const skew$ = new BehaviorSubject<number | undefined>(undefined);
  const { unmount } = render(<ClockSkewNotice skew$={skew$} />);
  expect(screen.queryByTestId('db-clock-skew')).toBeNull();
  act(() => skew$.next(300));
  expect(screen.getByTestId('db-clock-skew').textContent).toContain('5 min ahead');
  expect(screen.getByTestId('db-clock-skew').textContent).toBe(skewText(300));
  act(() => skew$.next(undefined));
  expect(screen.queryByTestId('db-clock-skew')).toBeNull();
  expect(skew$.observed).toBe(true);
  unmount();
  expect(skew$.observed).toBe(false);
});

test('R-8: a skew known before the page opened shows on mount', () => {
  render(<ClockSkewNotice skew$={new BehaviorSubject<number | undefined>(-300)} />);
  expect(screen.getByTestId('db-clock-skew').textContent).toContain('5 min behind');
});
