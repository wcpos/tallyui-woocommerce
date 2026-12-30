import { useState } from 'react';
import { presetRange } from '@tallyui/pos';

/** The date the Reports presets are read from. It moves on when `now` reaches another day in `timezone` (v2
 *  reports/index.tsx `rollover`) and is the same object until then, so memos and the store read hang on it safely.
 *  While `held` it stays, and catches up in the first render after. */
export function useReportDay(now: Date, timezone: string, held: boolean): Date {
  const [day, setDay] = useState(now);
  const dayOf = (date: Date) => presetRange('today', date, timezone).from;
  // Set during render: an effect would draw one frame with the old day.
  if (!held && dayOf(now) !== dayOf(day)) setDay(now);
  return day;
}
