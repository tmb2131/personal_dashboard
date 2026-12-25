import { describe, expect, it } from "vitest";
import { eventsByDay } from "./calendar-days";
import { DEFAULT_CALENDAR_IDS } from "./calendars";
import { eventSpan, eventTimeOn, isOver } from "./event-times";
import { makeDayBuckets } from "./utils";

/** A moment in June 2027, on the local clock. The 4th is a Friday. */
const at = (day: number, hour = 0, minute = 0) => new Date(2027, 5, day, hour, minute);

type Stored = Parameters<typeof eventsByDay>[0][number];

const stored = (overrides: Partial<Stored>): Stored => ({
  calendarId: "someone@example.com",
  summary: "Event",
  location: null,
  start: at(4, 9),
  end: at(4, 10),
  allDay: false,
  htmlLink: null,
  raw: {},
  ...overrides,
});

const summariesByDay = (events: Stored[]) =>
  eventsByDay(events, makeDayBuckets(at(4, 12), 3)).map((day) => day.events.map((e) => e.summary));

describe("eventsByDay", () => {
  it("puts an event that runs past midnight on both days", () => {
    expect(
      summariesByDay([stored({ summary: "Party", start: at(4, 22), end: at(5, 1) })]),
    ).toEqual([["Party"], ["Party"], []]);
  });

  it("leaves out the day that only begins when it ends", () => {
    expect(
      summariesByDay([
        stored({ summary: "Until twelve", start: at(4, 20), end: at(5) }),
        stored({ summary: "Holiday", start: at(4), end: at(5), allDay: true }),
      ]),
    ).toEqual([["Holiday", "Until twelve"], [], []]);
  });

  it("puts an event without an end on the day it starts", () => {
    expect(summariesByDay([stored({ start: at(5, 9), end: null })])).toEqual([[], ["Event"], []]);
  });

  it("merges the copies of one event, but not two that only share a name", () => {
    const [mine, theirs] = DEFAULT_CALENDAR_IDS;
    const [today] = eventsByDay(
      [
        stored({ calendarId: mine, summary: "Dinner", start: at(4, 19), end: at(4, 21) }),
        stored({ calendarId: theirs, summary: "dinner ", start: at(4, 19), end: at(4, 21) }),
        stored({ calendarId: theirs, summary: "Dinner", start: at(4, 12), end: at(4, 13) }),
      ],
      makeDayBuckets(at(4, 12), 1),
    );

    expect(today.events.map((e) => [e.start.getHours(), e.owners])).toEqual([
      [12, ["sriya"]],
      [19, ["thomas", "sriya"]],
    ]);
  });

  it("names nobody for a calendar it doesn't know", () => {
    const [today] = eventsByDay([stored({})], makeDayBuckets(at(4), 1));

    expect(today.events[0].owners).toEqual([]);
  });
});

describe("the time beside an event", () => {
  const night = { start: at(4, 22), end: at(6, 1, 30), allDay: false };

  it("is when it starts, on the day it does", () => {
    expect(eventTimeOn(at(4), night)).toBe("10p");
  });

  it("is when it ends, on the last day", () => {
    expect(eventTimeOn(at(6), night)).toBe("until 1:30a");
  });

  it("is left out on a day that it takes up whole", () => {
    expect(eventTimeOn(at(5), night)).toBe("");
    expect(eventTimeOn(at(4), { start: at(4), end: at(5), allDay: true })).toBe("");
  });

  it("says that it lasts until midnight", () => {
    const evening = { start: at(4, 20), end: at(6), allDay: false };

    expect(eventTimeOn(at(5), evening)).toBe("until 12a");
  });
});

describe("eventSpan", () => {
  it.each([
    ["2p – 3:30p", { start: at(4, 14), end: at(4, 15, 30), allDay: false }],
    ["Fri 10p – Sat 1a", { start: at(4, 22), end: at(5, 1), allDay: false }],
    ["2p", { start: at(4, 14), end: null, allDay: false }],
    ["All day", { start: at(4), end: at(5), allDay: true }],
    ["All day", { start: at(4), end: null, allDay: true }],
    ["4 Jun – 7 Jun", { start: at(4), end: at(8), allDay: true }],
  ])("reads %s", (text, event) => {
    expect(eventSpan(event)).toBe(text);
  });
});

describe("isOver", () => {
  it("goes by the end, or by the start where there is none", () => {
    const lunch = { start: at(4, 12), end: at(4, 13), allDay: false };

    expect(isOver(lunch, at(4, 12, 59))).toBe(false);
    expect(isOver(lunch, at(4, 13))).toBe(true);
    expect(isOver({ ...lunch, end: null }, at(4, 12))).toBe(true);
  });

  it("never counts an all-day event as over on the days that show it", () => {
    expect(isOver({ start: at(4), end: at(5), allDay: true }, at(4, 23))).toBe(false);
  });
});
