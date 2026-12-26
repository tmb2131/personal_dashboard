import { parseDateOnlyLocal } from "@/lib/date-utils";
import { daysBetween } from "@/lib/utils";

type TripDates = { dateStart: Date | null; dateEnd: Date | null };

/** How far off a trip is, as a figure and what it counts. Null while it has no dates. */
export function tripCountdown(
  { dateStart, dateEnd }: TripDates,
  now: Date,
): { figure: string; unit: string } | null {
  if (!dateStart) return null;
  const days = daysBetween(now, dateStart);
  if (days > 0) return { figure: String(days), unit: days === 1 ? "day" : "days" };

  const length = dateEnd ? daysBetween(dateStart, dateEnd) + 1 : 1;
  return { figure: "Now", unit: length > 1 ? `day ${1 - days}/${length}` : "today" };
}

/** From here on "3 Nov" could be taken for the one that comes first, so the year goes with it. */
const DAYS_WITHOUT_YEAR = 330;

/** "3–7 Sep · 4 nights", "28 Dec – 2 Jan · 5 nights". */
export function tripDatesLabel({ dateStart, dateEnd }: TripDates, now: Date): string | null {
  if (!dateStart) return null;
  const month = (d: Date) => d.toLocaleDateString("en-GB", { month: "short" });
  const label = (d: Date) => `${d.getDate()} ${month(d)}`;
  const year = (d: Date) =>
    daysBetween(now, dateStart) > DAYS_WITHOUT_YEAR ? ` ${d.getFullYear()}` : "";
  const nights = dateEnd ? daysBetween(dateStart, dateEnd) : 0;
  if (!dateEnd || nights < 1) return label(dateStart) + year(dateStart);

  const inOneMonth =
    dateStart.getMonth() === dateEnd.getMonth() &&
    dateStart.getFullYear() === dateEnd.getFullYear();
  const start = inOneMonth ? `${dateStart.getDate()}–` : `${label(dateStart)} – `;
  return `${start}${label(dateEnd)}${year(dateEnd)} · ${nights} ${nights === 1 ? "night" : "nights"}`;
}

/** What is wrong with the two dates as typed into a form, if anything. */
export function tripDatesProblem(start: string, end: string): string | null {
  if (end && !start) return "It needs a start date too";
  const from = parseDateOnlyLocal(start);
  const to = parseDateOnlyLocal(end);
  return from && to && to < from ? "It ends before it starts" : null;
}
