const formats = new Map<string, Intl.DateTimeFormat>();

export function zoneParts(date: Date, zone?: string): { key: string; hour: number; minute: number } {
  if (zone && !formats.has(zone)) {
    try {
      formats.set(zone, new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }));
    } catch (error) { if (!(error instanceof RangeError)) throw error; }
  }
  // The format throws on a date that is no date; the device's getters answer NaN, so a bad stamp cannot stop a screen.
  const format = zone && !Number.isNaN(date.getTime()) && formats.get(zone);
  if (!format) return {
    key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    hour: date.getHours(), minute: date.getMinutes(),
  };
  const parts = Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]));
  return { key: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}

/** The store's zone for the library, which throws on one the browser does not know: then, as with none, the device's. */
export function libraryZone(zone?: string): string {
  if (zone) zoneParts(new Date(0), zone);
  return zone && formats.has(zone) ? zone : 'device';
}

/** The calendar day before a `yyyy-MM-dd` day. */
export const dayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

/** What this device's clock shows (`HH:mm`) when the clock in `zone` next shows `storeTime`, from `now`'s own minute on. */
export function deviceTime(storeTime: string, zone: string | undefined, now: Date): string {
  const [hours, minutes] = storeTime.split(':').map(Number) as [number, number];
  const until = (at: Date) => {
    const { hour, minute } = zoneParts(at, zone);
    return (hours * 60 + minutes - hour * 60 - minute + 1440) % 1440;
  };
  const near = new Date(now.getTime() + until(now) * 60_000);
  // The zone's clocks may have changed in between: then `near` is off by that change.
  const { hour, minute } = zoneParts(new Date(near.getTime() + ((until(near) + 720) % 1440 - 720) * 60_000));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
