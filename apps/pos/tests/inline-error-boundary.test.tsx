// The inline error bar a navigation-area page shows when it throws (v2 error-boundary/fallback.tsx, area-page.tsx:53-57).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AreaErrorBar } from '../components/inline-error-boundary';

afterEach(() => { cleanup(); });

test('T1 a page that threw an Error shows the bar with its message', () => {
  render(<AreaErrorBar error={new Error('boom')} retry={vi.fn(async () => {})} />);
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.getByTestId('error-boundary-fallback-title').textContent).toBe('Something went wrong:');
  expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('boom');
});

test('T2 a thrown non-Error value is the message', () => {
  // expo-router types `error` as Error, but a page may throw anything.
  render(<AreaErrorBar error={'plain' as unknown as Error} retry={vi.fn(async () => {})} />);
  expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('plain');
});

test('T3 Dismiss calls retry once', () => {
  const retry = vi.fn(async () => {});
  render(<AreaErrorBar error={new Error('boom')} retry={retry} />);
  const dismiss = screen.getByTestId('error-boundary-fallback-dismiss');
  expect(dismiss.getAttribute('aria-label')).toBe('Dismiss');
  fireEvent.click(dismiss);
  expect(retry).toHaveBeenCalledTimes(1);
});
