import type { Logger } from '@tallyui/pos';
import { BehaviorSubject, type Observable } from 'rxjs';
import { syncLogger } from '../logs/log-store';

const MAX_SKEW_SECONDS = 60;
// The middle of a longer request says little about when the store wrote its date: the computer may have slept.
const MAX_REQUEST_MS = 20_000;

/** How far the store's clock is ahead of this device's, in whole seconds; undefined when the answer cannot tell. */
export function clockSkew(dateHeader: string | null, startedAt: number, answeredAt: number): number | undefined {
  const took = answeredAt - startedAt;
  const serverTime = dateHeader === null ? NaN : Date.parse(dateHeader);
  if (Number.isNaN(serverTime) || took < 0 || took > MAX_REQUEST_MS) return undefined;
  return Math.round((serverTime - (startedAt + took / 2)) / 1000);
}

export function skewText(seconds: number): string {
  const size = Math.abs(seconds);
  const amount = size < 7200 ? `${Math.round(size / 60)} min` : `${(size / 3600).toFixed(1)} h`;
  return `Your server's clock is about ${amount} ${seconds > 0 ? 'ahead of' : 'behind'} this device. `
    + "Check the server's date, time and timezone settings — order times, receipts and reports may be wrong until the clocks agree.";
}

/** Compares the Date of the store's answers with this device's clock (v2 clock-skew.ts). Unlike v2 it judges every
 *  answer, so a clock that was put right takes the warning away. */
export function watchClock({ logger = syncLogger, now = Date.now }: { logger?: Pick<Logger, 'warn'>; now?(): number } = {}): {
  skew$: Observable<number | undefined>; watch(fetch: typeof globalThis.fetch): typeof globalThis.fetch;
} {
  const skew$ = new BehaviorSubject<number | undefined>(undefined);
  let logged = false;
  return {
    skew$,
    watch: fetch => async (input, init) => {
      const startedAt = now();
      const response = await fetch(input, init);
      const answeredAt = now();
      try {
        const date = response.headers.get('Date');
        const seconds = clockSkew(date, startedAt, answeredAt);
        if (seconds === undefined) return response;
        const apart = Math.abs(seconds) > MAX_SKEW_SECONDS;
        skew$.next(apart ? seconds : undefined);
        if (!apart || logged) return response;
        logged = true;
        logger.warn(`Server clock is ${Math.abs(seconds)}s ${seconds > 0 ? 'ahead of' : 'behind'} the device clock`, {
          code: 'CLIENT171', skewSeconds: seconds, serverDate: new Date(date!).toISOString(),
          deviceDate: new Date((startedAt + answeredAt) / 2).toISOString(),
        });
      } catch { /* the request is the caller's; watching it never fails it */ }
      return response;
    },
  };
}
