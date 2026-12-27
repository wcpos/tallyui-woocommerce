const formats = new Map<string, Intl.DateTimeFormat>();

export function zoneParts(date: Date, zone?: string): { key: string; hour: number; minute: number } {
  if (zone && !formats.has(zone)) {
    try {
      formats.set(zone, new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }));
    } catch (error) { if (!(error instanceof RangeError)) throw error; }
  }
  const format = zone && formats.get(zone);
  if (!format) return {
    key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    hour: date.getHours(), minute: date.getMinutes(),
  };
  const parts = Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]));
  return { key: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}
