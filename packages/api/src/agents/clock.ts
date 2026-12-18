const zoned = /(?:Z|[+-]\d{2}:\d{2})$/i;
export function timestampHasZone(value: string): boolean {
  return zoned.test(value);
}

/** Time representation only: never performs business aggregation or invents an undeclared zone. */
export function timestampInstant(value: string, timeZone?: string): number {
  const text = value.replace(' ', 'T');
  if (zoned.test(text)) return Date.parse(text);
  const wall = Date.parse(text + 'Z');
  if (!timeZone || !Number.isFinite(wall)) return wall;
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const local = (instant: number): number => {
      const parts = Object.fromEntries(
        formatter.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
      );
      return Date.parse(
        `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`,
      );
    };
    let instant = wall;
    for (let index = 0; index < 3; index++) instant = wall - (local(instant) - instant);
    return local(instant) === wall ? instant : Number.NaN;
  } catch {
    return Number.NaN;
  }
}
