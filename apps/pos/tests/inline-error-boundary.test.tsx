// The inline error bar a navigation-area page shows when it throws (v2 error-boundary/fallback.tsx, area-page.tsx:53-57).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { InlineErrorBoundary } from '../components/inline-error-boundary';

let thrown: { value: unknown } | null = null;
function Page() {
  if (thrown) throw thrown.value;
  return <span data-testid="page">page</span>;
}

beforeEach(() => { thrown = null; vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('T1 a page that throws shows the bar with its message, and a sibling outside stays', () => {
  thrown = { value: new Error('boom') };
  render(<><span data-testid="nav">nav</span><InlineErrorBoundary><Page /></InlineErrorBoundary></>);
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.getByTestId('error-boundary-fallback-title').textContent).toBe('Something went wrong:');
  expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('boom');
  expect(screen.getByTestId('nav')).not.toBeNull();
  expect(screen.queryByTestId('page')).toBeNull();
});

test('T2 Dismiss mounts the page again', () => {
  thrown = { value: new Error('boom') };
  render(<InlineErrorBoundary><Page /></InlineErrorBoundary>);
  const dismiss = screen.getByTestId('error-boundary-fallback-dismiss');
  expect(dismiss.getAttribute('aria-label')).toBe('Dismiss');
  thrown = null;
  fireEvent.click(dismiss);
  expect(screen.getByTestId('page')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
});

test('T3 a new resetKey clears the bar; the same resetKey keeps it', () => {
  thrown = { value: new Error('boom') };
  const { rerender } = render(<InlineErrorBoundary resetKey="/settings/tax"><Page /></InlineErrorBoundary>);
  thrown = null;
  rerender(<InlineErrorBoundary resetKey="/settings/tax"><Page /></InlineErrorBoundary>);
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.queryByTestId('page')).toBeNull();
  rerender(<InlineErrorBoundary resetKey="/settings/theme"><Page /></InlineErrorBoundary>);
  expect(screen.getByTestId('page')).not.toBeNull();
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
});

test('T4 a thrown string is the message', () => {
  thrown = { value: 'plain' };
  render(<InlineErrorBoundary><Page /></InlineErrorBoundary>);
  expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('plain');
});

test('T5 a thrown undefined still shows the bar', () => {
  thrown = { value: undefined };
  render(<InlineErrorBoundary><Page /></InlineErrorBoundary>);
  expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
  expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('undefined');
});
