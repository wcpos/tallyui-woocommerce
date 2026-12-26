import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BeatingCount } from '../components/count-beat';

// react-native-web swaps Animated for a mock that ends every animation at once when it loads under NODE_ENV=test.
vi.hoisted(() => { vi.stubEnv('NODE_ENV', 'development'); });
vi.unstubAllEnvs();

/** `null`: no cart is settled yet. */
const beating = (value: number, identity: string | null = 'cart-1') => (
  <BeatingCount value={value} text={value > 0 ? String(value) : 'New'} identity={identity ?? undefined} testID="badge" textTestID="count" />
);

type Look = { x: number; y: number; opacity: number; number: string | null; old: string[]; oldOpacity: number };
const REST = { x: 1, y: 1, opacity: 1, old: [] as string[] };

/** What the badge looks like now, from the rendered styles. */
function look(): Look {
  const badge = screen.getByTestId('badge');
  const [, x, y] = /scaleX\(([^)]+)\) scaleY\(([^)]+)\)/.exec(badge.style.transform)!;
  const old = Array.from(badge.querySelectorAll<HTMLElement>('[aria-hidden="true"]'));
  return { x: Number(x), y: Number(y), opacity: Number(screen.getByTestId('count').parentElement!.style.opacity),
    number: screen.getByTestId('count').textContent, old: old.map(node => node.textContent ?? ''), oldOpacity: Number(old[0]?.style.opacity ?? 0) };
}

/** Steps `ms` of animation a frame at a time; every frame's look, the one before the first step included. */
function play(ms = 2000): Look[] {
  const frames = [look()];
  for (let passed = 0; passed < ms; passed += 16) {
    act(() => { vi.advanceTimersByTime(16); });
    frames.push(look());
  }
  return frames;
}
const peak = (frames: Look[]) => Math.max(...frames.map(frame => frame.y));
const moved = (frames: Look[]) => frames.some(({ x, y, opacity, old }) => x !== 1 || y !== 1 || opacity !== 1 || old.length > 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the badge is still on first render', () => {
  const view = render(beating(3));
  expect(moved(play())).toBe(false);
  expect(look().number).toBe('3');
  view.rerender(beating(4));
  expect(moved(play())).toBe(true);
});

test.each([[0, 1, 'New'], [1, 2, '1']])('an added product swells the badge (%i to %i)', (from, to, old) => {
  const view = render(beating(from));
  view.rerender(beating(to));
  // Before any frame: the new number is there and see-through, the old one is still in full.
  expect(look()).toMatchObject({ y: 1, number: String(to), opacity: 0, old: [old], oldOpacity: 1 });
  const frames = play();
  expect(peak(frames)).toBeGreaterThan(1.25);
  expect(peak(frames)).toBeLessThanOrEqual(1.3);
  const widest = frames.find(frame => frame.y === peak(frames))!;
  expect(widest.x - 1).toBeCloseTo((widest.y - 1) * 0.55);
  // The spring runs past its rest before it settles.
  expect(Math.min(...frames.map(frame => frame.y))).toBeLessThan(0.95);
  expect(frames.some(frame => frame.oldOpacity > 0 && frame.oldOpacity < 1)).toBe(true);
  expect(frames.some(frame => frame.opacity > 0 && frame.opacity < 1)).toBe(true);
  expect(look()).toMatchObject({ ...REST, number: String(to) });
});

test.each([[3, 2, '2'], [1, 0, 'New']])('a removed product changes the number without the swell (%i to %i)', (from, to, text) => {
  const view = render(beating(from));
  view.rerender(beating(to));
  expect(look()).toMatchObject({ number: text, opacity: 0, old: [String(from)], oldOpacity: 1 });
  const frames = play();
  expect(frames.every(({ x, y }) => x === 1 && y === 1)).toBe(true);
  expect(look()).toMatchObject({ ...REST, number: text });
  view.rerender(beating(to + 1));
  expect(peak(play())).toBeGreaterThan(1.25);
});

test('switching carts moves nothing', () => {
  const view = render(beating(1));
  for (const [count, cart, text] of [[5, 'cart-2', '5'], [0, 'cart-3', 'New'], [0, 'cart-4', 'New']] as const) {
    view.rerender(beating(count, cart));
    expect(look()).toMatchObject({ ...REST, number: text });
    expect(moved(play())).toBe(false);
  }
  view.rerender(beating(1, 'cart-4'));
  expect(moved(play(100))).toBe(true);
  // Another cart in the middle of that beat: at rest at once, and it stays there.
  view.rerender(beating(2, 'cart-5'));
  expect(look()).toMatchObject({ ...REST, number: '2' });
  expect(moved(play())).toBe(false);
});

test('a count that changes before a cart is settled moves nothing, and the first add after it beats', () => {
  const view = render(beating(0, null));
  for (const [count, cart] of [[1, null], [2, null], [2, 'cart-1'], [2, null], [2, 'cart-1']] as const) {
    view.rerender(beating(count, cart));
    expect(look()).toMatchObject({ ...REST, number: String(count) });
    expect(moved(play())).toBe(false);
  }
  view.rerender(beating(3));
  expect(peak(play())).toBeGreaterThan(1.25);
});

test('a re-render with the same count moves nothing', () => {
  const view = render(beating(2));
  view.rerender(beating(2));
  expect(moved(play())).toBe(false);
  view.rerender(beating(3));
  expect(moved(play())).toBe(true);
  view.rerender(beating(3));
  expect(moved(play())).toBe(false);
});

test('reduced motion changes the number at once', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
  const reduced = render(beating(1));
  reduced.rerender(beating(2));
  expect(look()).toMatchObject({ ...REST, number: '2' });
  expect(moved(play())).toBe(false);
  reduced.unmount();
  vi.unstubAllGlobals();
  const view = render(beating(1));
  view.rerender(beating(2));
  expect(moved(play())).toBe(true);
});

test('a second add during the first beat starts from where the badge is, with one old number, and ends at rest', () => {
  const view = render(beating(1));
  view.rerender(beating(2));
  const before = play(64).at(-1)!;
  expect(before.y).toBeGreaterThan(1);
  view.rerender(beating(3));
  expect(look()).toMatchObject({ x: before.x, y: before.y, number: '3', old: ['2'] });
  const frames = play();
  expect(frames.every(frame => frame.old.length <= 1)).toBe(true);
  expect(peak(frames)).toBeGreaterThan(1.25);
  expect(look()).toMatchObject({ ...REST, number: '3' });
});

test('unmounting mid-beat stops the animations', () => {
  const view = render(beating(1));
  view.rerender(beating(2));
  play(48);
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  view.unmount();
  act(() => { vi.advanceTimersByTime(32); });
  expect(vi.getTimerCount()).toBe(0);
});
