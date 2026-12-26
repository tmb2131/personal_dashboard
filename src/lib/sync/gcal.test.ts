/**
 * The open dashboard asks for the calendar every 30 seconds and redraws when the
 * answer says that something changed. That has to be true exactly when it did.
 */
import { installSyncHarness, auditTrail, day, minutesPass } from "@/test/sync-harness";
import type { calendar_v3 } from "googleapis";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/lib/db";
import { asc } from "drizzle-orm";
import { syncCalendar, syncGcal } from "./gcal";

type Event = calendar_v3.Schema$Event;

/** Google's side: what `events.list` answers for each calendar. */
const google = vi.hoisted(() => ({
  calendars: new Map<string, Event[] | Error>(),
  pageSize: 250,
}));

vi.mock("googleapis", () => {
  const instant = (at: Event["start"]) => new Date(at!.dateTime ?? `${at!.date}T00:00:00`).getTime();
  const list = async (args: calendar_v3.Params$Resource$Events$List) => {
    const calendar = google.calendars.get(args.calendarId!) ?? new Error("Not Found");
    if (calendar instanceof Error) throw calendar;
    const [from, to] = [Date.parse(args.timeMin!), Date.parse(args.timeMax!)];
    const listed = calendar.filter((e) => instant(e.end) > from && instant(e.start) < to);
    const at = Number(args.pageToken ?? 0);
    const next = at + google.pageSize;
    return {
      data: {
        items: structuredClone(listed.slice(at, next)),
        nextPageToken: next < listed.length ? String(next) : undefined,
      },
    };
  };
  return {
    google: {
      auth: { OAuth2: class { setCredentials() {} } },
      calendar: () => ({ events: { list } }),
    },
  };
});

installSyncHarness();

const TOM = "tom@example.com";
const SRIYA = "sriya@example.com";

let changes = 0;
const stamp = () => ({ etag: `"${++changes}"` });

const timed = (id: string, date: string, from: string, to: string, more: Event = {}): Event => ({
  ...stamp(),
  id,
  summary: id,
  start: { dateTime: `${date}T${from}:00+01:00` },
  end: { dateTime: `${date}T${to}:00+01:00` },
  ...more,
});

/** `until` is the first day it no longer covers, the way Google puts it. */
const allDay = (id: string, from: string, until: string): Event => ({
  ...stamp(),
  id,
  summary: id,
  start: { date: from },
  end: { date: until },
});

/** An edit made in Google Calendar. */
function edit(calendarId: string, id: string, fields: Event) {
  const events = google.calendars.get(calendarId) as Event[];
  Object.assign(events.find((e) => e.id === id)!, fields, stamp());
}

function remove(calendarId: string, id: string) {
  const events = google.calendars.get(calendarId) as Event[];
  google.calendars.set(calendarId, events.filter((e) => e.id !== id));
}

const poll = () => syncGcal(async () => "token");
const stored = () => db.select().from(schema.gcalEvents).orderBy(asc(schema.gcalEvents.id));
const storedIds = async () => (await stored()).map((row) => row.eventId);

beforeEach(() => {
  vi.stubEnv("GCAL_CALENDAR_IDS", `${TOM},${SRIYA}`);
  google.pageSize = 250;
  google.calendars.set(TOM, [
    timed("Standup", day(0), "10:00", "10:15", { attendees: [{ responseStatus: "needsAction" }] }),
    allDay("Offsite", day(-1), day(2)),
  ]);
  google.calendars.set(SRIYA, [timed("Yoga", day(1), "18:00", "19:00")]);
});

describe("asking for the calendar again", () => {
  it("says nothing changed when nothing did, and leaves the stored events alone", async () => {
    expect(await poll()).toMatchObject({ ok: true, calendars: 2, events: 3, changed: true });
    const before = await stored();
    minutesPass(1);

    expect(await poll()).toMatchObject({ ok: true, events: 3, changed: false });
    expect(await stored()).toEqual(before);
  });

  const edits: Record<string, Event> = {
    "a new title": { summary: "Daily standup" },
    "a new time": { start: { dateTime: `${day(0)}T11:00:00+01:00` } },
    "a removed place": { location: null },
    "an answer to the invitation": { attendees: [{ responseStatus: "accepted" }] },
    "a link to the call, which has no column of its own": { hangoutLink: "https://meet.google.com/x" },
  };
  for (const [what, fields] of Object.entries(edits)) {
    it(`notices ${what}`, async () => {
      edit(TOM, "Standup", { location: "Room 1" });
      await poll();
      edit(TOM, "Standup", fields);

      expect((await poll()).changed).toBe(true);
      const row = (await stored()).find((e) => e.eventId === "Standup")!;
      expect(row.raw).toMatchObject(fields);
      expect((await poll()).changed).toBe(false);
    });
  }

  it("reads every page of a full calendar", async () => {
    google.pageSize = 1;
    await poll();
    expect(await storedIds()).toEqual(["Yoga", "Offsite", "Standup"]);
  });
});

describe("events that are gone from Google", () => {
  it("go from the dashboard, and that counts as a change", async () => {
    await poll();
    remove(TOM, "Standup");
    expect((await poll()).changed).toBe(true);
    expect(await storedIds()).toEqual(["Yoga", "Offsite"]);
  });

  it("go when they had already begun before today", async () => {
    await poll();
    remove(TOM, "Offsite");
    expect((await poll()).changed).toBe(true);
    expect(await storedIds()).toEqual(["Yoga", "Standup"]);
  });

  it("go when the calendar is empty now", async () => {
    await poll();
    google.calendars.set(TOM, []);
    await poll();
    expect(await storedIds()).toEqual(["Yoga"]);
  });

  it("does not take events outside the two weeks for deleted ones", async () => {
    await poll();
    minutesPass(3 * 24 * 60); // Three days on, none of these are in the answer.
    expect((await poll()).changed).toBe(false);
    expect(await storedIds()).toEqual(["Yoga", "Offsite", "Standup"]);
  });
});

describe("a calendar that Google refuses", () => {
  it("is named, and does not keep the other from arriving", async () => {
    await poll();
    google.calendars.set(SRIYA, new Error("Not Found"));
    edit(TOM, "Standup", { summary: "Daily standup" });

    expect(await poll()).toMatchObject({
      ok: false,
      error: `${SRIYA}: Not Found`,
      changed: true,
    });
    expect((await stored()).map((e) => e.summary)).toContain("Daily standup");
    expect(await auditTrail()).toMatchObject([
      { op: "window_sync_error", payload: { calendarId: SRIYA }, error: "Not Found" },
    ]);
  });

  it("is not blamed when they all fail", async () => {
    vi.stubEnv("GOOGLE_REFRESH_TOKEN", undefined);
    for (const id of [TOM, SRIYA]) google.calendars.set(id, new Error("invalid_grant"));
    const result = await poll();
    expect(result.error).toMatch(/^Google access was revoked/);
    expect((await auditTrail()).map((entry) => entry.op)).toEqual(
      Array(2).fill("window_auth_error"),
    );
  });
});

describe("syncCalendar", () => {
  it("only touches the calendar it is asked about", async () => {
    await poll();
    google.calendars.set(TOM, []);
    const { google: api } = await import("googleapis");
    await syncCalendar(api.calendar({ version: "v3" }), SRIYA);
    expect(await storedIds()).toEqual(["Yoga", "Offsite", "Standup"]);
  });
});
