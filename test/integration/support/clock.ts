export type FixedClock = { now: () => Date };

function cairoDate(reference: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(reference);

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));

  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
  };
}

function cairoOffsetMinutes(instant: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second),
  );

  return (asUtc - instant.getTime()) / 60_000;
}

/**
 * A clock pinned to a wall-clock time in Cairo on the day of the reference
 * instant, so business rules see the same moment no matter when the suite runs.
 */
export function cairoClockAt(
  hour: number,
  minute: number,
  reference: Date = new Date(),
): FixedClock {
  const { year, month, day } = cairoDate(reference);
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let instant = new Date(naive - cairoOffsetMinutes(new Date(naive)) * 60_000);
  instant = new Date(naive - cairoOffsetMinutes(instant) * 60_000);

  return { now: () => new Date(instant.getTime()) };
}
