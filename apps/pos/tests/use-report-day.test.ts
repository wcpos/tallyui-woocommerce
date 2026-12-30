import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { useReportDay } from '../lib/reports/use-report-day';

afterEach(cleanup);

const berlin = 'Europe/Berlin';
const newYork = 'America/New_York';

/** Each call is one render with that clock; it returns the day the hook gave. */
function reportDay(zone: string, first: Date) {
  const { result, rerender } = renderHook(({ now, timezone, held }) => useReportDay(now, timezone, held),
    { initialProps: { now: first, timezone: zone, held: false } });
  expect(result.current).toBe(first);
  return (now: Date, { timezone = zone, held = false } = {}) => {
    rerender({ now, timezone, held });
    return result.current;
  };
}

test('the day is the same object until midnight in Berlin, and again after it', () => {
  const first = new Date('2026-12-30T22:58Z');
  const at = reportDay(berlin, first);
  expect(at(new Date('2026-12-30T22:59Z'))).toBe(first);
  const midnight = new Date('2026-12-30T23:00Z');
  expect(at(midnight)).toBe(midnight);
  expect(at(new Date('2026-12-30T23:01Z'))).toBe(midnight);
});

test('New York changes day at its own midnight, not at that of UTC', () => {
  const first = new Date('2026-12-30T22:58Z');
  const at = reportDay(newYork, first);
  expect(at(new Date('2026-12-31T04:59Z'))).toBe(first);
  const midnight = new Date('2026-12-31T05:00Z');
  expect(at(midnight)).toBe(midnight);
});

test("with no store zone the day changes at the device's midnight", () => {
  const at = reportDay('device', new Date(2026, 11, 30, 23, 59));
  const midnight = new Date(2026, 11, 31, 0, 0);
  expect(at(midnight)).toBe(midnight);
});

test('a held day stays past midnight and catches up in the first render that does not hold it', () => {
  const first = new Date('2026-12-30T22:58Z');
  const at = reportDay(berlin, first);
  const midnight = new Date('2026-12-30T23:00Z');
  expect(at(midnight, { held: true })).toBe(first);
  expect(at(midnight)).toBe(midnight);
});

test('a changed zone alone does not replace the date', () => {
  const first = new Date('2026-12-30T23:30Z');
  const at = reportDay(berlin, first);
  expect(at(new Date('2026-12-30T23:31Z'), { timezone: newYork })).toBe(first);
});

test('a clock that is put back over midnight takes the day back', () => {
  const at = reportDay(berlin, new Date('2026-12-30T23:30Z'));
  const back = new Date('2026-12-30T22:30Z');
  expect(at(back)).toBe(back);
});
