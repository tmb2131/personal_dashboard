import type { InferSelectModel } from "drizzle-orm";
import { knownCalendar, type CalendarOwner } from "@/lib/calendars";
import type { schema } from "@/lib/db";
import { extractMeetingUrl } from "@/lib/meeting-url";
import type { DayBucket } from "@/lib/utils";

type StoredEvent = Pick<
  InferSelectModel<typeof schema.gcalEvents>,
  "calendarId" | "summary" | "location" | "start" | "end" | "allDay" | "htmlLink" | "raw"
>;

export type DayEvent = {
  /** The same for one event on two calendars, which makes it one row. */
  id: string;
  /** Whose calendars it is on. Empty for a calendar the dashboard has no name for. */
  owners: CalendarOwner[];
  summary: string | null;
  location: string | null;
  start: Date;
  end: Date | null;
  allDay: boolean;
  meetingUrl: string | null;
  htmlLink: string | null;
};

export type DayGroupedEvents = {
  bucket: DayBucket;
  events: DayEvent[];
};

const tidy = (s: string | null) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Whether any part of an event falls on the day that begins at `dayStart`. */
function isOnDay(event: DayEvent, dayStart: Date): boolean {
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  if (event.start >= dayEnd) return false;
  // The end is the first moment after: midnight for an all-day event, and for a
  // party that lasts until twelve. Neither is on the day that begins there.
  return event.start >= dayStart || (event.end !== null && event.end > dayStart);
}

/** The events of each day, on every day they cover, and once if both calendars have them. */
export function eventsByDay(stored: StoredEvent[], days: DayBucket[]): DayGroupedEvents[] {
  const merged = new Map<string, DayEvent>();
  for (const e of stored) {
    if (!e.start) continue;
    const id = [
      e.start.toISOString(),
      e.end?.toISOString() ?? "",
      tidy(e.summary),
      tidy(e.location),
    ].join("|");
    const owner = knownCalendar(e.calendarId)?.owner;
    const meetingUrl = extractMeetingUrl({ raw: e.raw, location: e.location });

    const known = merged.get(id);
    if (known) {
      if (owner && !known.owners.includes(owner)) known.owners.push(owner);
      // Only one of the two copies may carry the link to the call.
      known.meetingUrl ??= meetingUrl;
      known.htmlLink ??= e.htmlLink;
      continue;
    }
    merged.set(id, {
      id,
      owners: owner ? [owner] : [],
      summary: e.summary,
      location: e.location,
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      meetingUrl,
      htmlLink: e.htmlLink,
    });
  }

  const events = [...merged.values()].sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() || (a.summary ?? "").localeCompare(b.summary ?? ""),
  );
  return days.map((bucket) => ({
    bucket,
    events: events.filter((event) => isOnDay(event, bucket.date)),
  }));
}
