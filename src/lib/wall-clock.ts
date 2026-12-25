/**
 * The dashboard runs on one clock, that of the home it was made for (see
 * `src/instrumentation.ts`). A task for "7pm" means seven on that clock, and a
 * date starts at its midnight.
 *
 * A browser on a trip reads the same moments on another clock. West of home
 * every all-day task landed a day early, "7pm" became "2pm", and what the
 * server had drawn no longer matched what the page drew. So on the way in,
 * every date is turned into one that reads the same on the local clock.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const known = formatters.get(timeZone);
  if (known) return known;
  const made = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  formatters.set(timeZone, made);
  return made;
}

export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A date whose local day and time are what a clock in `timeZone` shows at `moment`. */
export function toWallClock(moment: Date, timeZone: string): Date {
  if (timeZone === localTimeZone()) return moment;
  const read: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const { type, value } of formatterFor(timeZone).formatToParts(moment)) {
    read[type] = Number(value);
  }
  return new Date(
    read.year!,
    read.month! - 1,
    read.day!,
    read.hour!,
    read.minute!,
    read.second!,
    moment.getMilliseconds(),
  );
}

/** The same data, with every date in it on the wall clock of `timeZone`. */
export function withWallClock<T>(data: T, timeZone: string): T {
  if (timeZone === localTimeZone()) return data;
  const convert = (value: unknown): unknown => {
    if (value instanceof Date) return toWallClock(value, timeZone);
    if (Array.isArray(value)) return value.map(convert);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, convert(v)]));
    }
    return value;
  };
  return convert(data) as T;
}
