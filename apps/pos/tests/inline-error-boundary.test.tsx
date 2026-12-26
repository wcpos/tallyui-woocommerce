// The inline error bar a navigation-area page shows when it throws (v2 error-boundary/fallback.tsx, area-page.tsx:53-57).
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AreaErrorBar, ListErrorBoundary } from '../components/inline-error-boundary';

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

describe('ListErrorBoundary', () => {
  let failure: { error: unknown } | null;
  function Row() {
    if (failure) throw failure.error;
    return <span>Row</span>;
  }

  beforeEach(() => {
    failure = { error: new Error('broken row') };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => { spy.mockRestore(); };
  });

  test('a render error replaces the row with the message and leaves the toolbar visible', () => {
    render(<><span>Toolbar</span><ListErrorBoundary><Row /></ListErrorBoundary></>);
    expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('broken row');
    expect(screen.getByText('Toolbar')).not.toBeNull();
    expect(screen.queryByText('Row')).toBeNull();
  });

  test('Dismiss shows the row once the cause is gone', () => {
    render(<ListErrorBoundary><Row /></ListErrorBoundary>);
    failure = null;
    fireEvent.click(screen.getByTestId('error-boundary-fallback-dismiss'));
    expect(screen.getByText('Row')).not.toBeNull();
    expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  });

  test('Dismiss shows the new error if the row still throws', () => {
    render(<ListErrorBoundary><Row /></ListErrorBoundary>);
    failure = { error: new Error('still broken') };
    fireEvent.click(screen.getByTestId('error-boundary-fallback-dismiss'));
    expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('still broken');
  });

  test('only a changed resetKey clears the bar on rerender', () => {
    const { rerender } = render(<ListErrorBoundary resetKey="a"><Row /></ListErrorBoundary>);
    failure = null;
    rerender(<ListErrorBoundary resetKey="a"><Row /></ListErrorBoundary>);
    expect(screen.getByTestId('error-boundary-fallback')).not.toBeNull();
    rerender(<ListErrorBoundary resetKey="b"><Row /></ListErrorBoundary>);
    expect(screen.getByText('Row')).not.toBeNull();
    expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  });

  test('Dismiss calls onDismiss once and tries the row again; a changed resetKey does not call it', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(<ListErrorBoundary resetKey="a" onDismiss={onDismiss}><Row /></ListErrorBoundary>);
    rerender(<ListErrorBoundary resetKey="b" onDismiss={onDismiss}><Row /></ListErrorBoundary>);
    expect(onDismiss).not.toHaveBeenCalled();
    failure = null;
    fireEvent.click(screen.getByTestId('error-boundary-fallback-dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Row')).not.toBeNull();
  });

  test('changing resetKey preserves child state when there is no error', () => {
    function StatefulRow() {
      const [selected, setSelected] = useState(false);
      return <button onClick={() => setSelected(true)}>{selected ? 'Selected' : 'Select'}</button>;
    }
    const { rerender } = render(<ListErrorBoundary resetKey="a"><StatefulRow /></ListErrorBoundary>);
    fireEvent.click(screen.getByText('Select'));
    rerender(<ListErrorBoundary resetKey="b"><StatefulRow /></ListErrorBoundary>);
    expect(screen.getByText('Selected')).not.toBeNull();
  });

  test('a thrown undefined still shows the bar', () => {
    failure = { error: undefined };
    render(<ListErrorBoundary><Row /></ListErrorBoundary>);
    expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('undefined');
  });

  test('a function child that throws shows the bar and leaves the toolbar visible', () => {
    render(<><span>Toolbar</span><ListErrorBoundary>{() => { throw new Error('broken build'); }}</ListErrorBoundary></>);
    expect(screen.getByTestId('error-boundary-fallback-message').textContent).toBe('broken build');
    expect(screen.getByText('Toolbar')).not.toBeNull();
  });

  test('a new function child on rerender preserves the state of what it draws', () => {
    function StatefulRow({ name }: { name: string }) {
      const [selected, setSelected] = useState(false);
      return <button onClick={() => setSelected(true)}>{`${name} ${selected ? 'selected' : 'idle'}`}</button>;
    }
    const { rerender } = render(<ListErrorBoundary>{() => <StatefulRow name="one" />}</ListErrorBoundary>);
    fireEvent.click(screen.getByText('one idle'));
    rerender(<ListErrorBoundary>{() => <StatefulRow name="two" />}</ListErrorBoundary>);
    expect(screen.getByText('two selected')).not.toBeNull();
  });
});
