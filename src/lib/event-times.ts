import type { DayEvent } from "@/lib/calendar-days";
import { formatTimeWithSuffix } from "@/lib/utils";

type EventTimes = Pick<DayEvent, "start" | "end" | "allDay">;

/**
 * What goes before an event in the list of one day: when it starts or, on the
 * morning after a long night, when it ends. Empty when it takes the whole day.
 */
export function eventTimeOn(dayStart: Date, { start, end, allDay }: EventTimes): string {
  if (allDay) return "";
  if (start >= dayStart) return formatTimeWithSuffix(start);
  const nextDay = new Date(dayStart);
  nextDay.setDate(nextDay.getDate() + 1);
  return end && end <= nextDay ? `until ${formatTimeWithSuffix(end)}` : "";
}

/** The whole of it: "2p – 3:30p", "Fri 10p – Sat 1a", "All day" or "5 Sep – 8 Sep". */
export function eventSpan({ start, end, allDay }: EventTimes): string {
  if (allDay) {
    if (!end) return "All day";
    // The end is the first day after.
    const lastDay = new Date(end);
    lastDay.setDate(lastDay.getDate() - 1);
    const dayMonth = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    return lastDay > start ? `${dayMonth(start)} – ${dayMonth(lastDay)}` : "All day";
  }
  if (!end) return formatTimeWithSuffix(start);
  const isOneDay = start.toDateString() === end.toDateString();
  const at = (d: Date) =>
    isOneDay
      ? formatTimeWithSuffix(d)
      : `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${formatTimeWithSuffix(d)}`;
  return `${at(start)} – ${at(end)}`;
}

/** Whether it is behind us. One without an end counts as over once it has begun. */
export function isOver({ start, end, allDay }: EventTimes, now: Date): boolean {
  return !allDay && (end ?? start) <= now;
}
