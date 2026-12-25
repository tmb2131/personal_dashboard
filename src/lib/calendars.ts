/**
 * The calendars on the dashboard, and whose they are.
 *
 * Synced as they are when GCAL_CALENDAR_IDS is unset. Without that the list
 * resolved empty, and an empty list made every sync a silent no-op that still
 * reported success — the calendar went 77 days stale with nothing surfaced in
 * the UI.
 */
export const KNOWN_CALENDARS = [
  { id: "thomas.brosens@gmail.com", owner: "thomas", name: "Tom" },
  { id: "sriya.sundaresan@gmail.com", owner: "sriya", name: "Sriya" },
] as const;

export type CalendarOwner = (typeof KNOWN_CALENDARS)[number]["owner"];

export const DEFAULT_CALENDAR_IDS: string[] = KNOWN_CALENDARS.map((calendar) => calendar.id);

/** Whose calendar this is, or `undefined` for one the dashboard has no name for. */
export function knownCalendar(calendarId: string) {
  const id = calendarId.toLowerCase();
  return KNOWN_CALENDARS.find((calendar) => calendar.id === id);
}
