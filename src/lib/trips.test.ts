import { describe, expect, it } from "vitest";
import { tripCountdown, tripDatesLabel, tripDatesProblem } from "./trips";

const october = (day: number) => new Date(2026, 9, day);
/** Late in the evening, when a count of hours instead of nights goes wrong. */
const NOW = new Date(2026, 9, 5, 23, 30);

const trip = (dateStart: Date | null, dateEnd: Date | null = null) => ({ dateStart, dateEnd });

describe("tripCountdown", () => {
  it("counts the nights that are left", () => {
    expect(tripCountdown(trip(october(17)), NOW)).toEqual({ figure: "12", unit: "days" });
    expect(tripCountdown(trip(october(6)), NOW)).toEqual({ figure: "1", unit: "day" });
  });

  it("says how far along a trip is", () => {
    expect(tripCountdown(trip(october(5), october(9)), NOW)).toEqual({
      figure: "Now",
      unit: "day 1/5",
    });
    expect(tripCountdown(trip(october(3), october(5)), NOW)).toEqual({
      figure: "Now",
      unit: "day 3/3",
    });
  });

  it("calls a trip of one day today's", () => {
    expect(tripCountdown(trip(october(5)), NOW)).toEqual({ figure: "Now", unit: "today" });
  });

  it("counts nothing for a trip without dates", () => {
    expect(tripCountdown(trip(null), NOW)).toBeNull();
  });
});

describe("tripDatesLabel", () => {
  it.each([
    ["8–12 Oct · 4 nights", trip(october(8), october(12))],
    ["8–9 Oct · 1 night", trip(october(8), october(9))],
    ["8 Oct", trip(october(8))],
    ["8 Oct", trip(october(8), october(8))],
    ["28 Oct – 3 Nov · 6 nights", trip(october(28), new Date(2026, 10, 3))],
    ["28 Dec – 2 Jan · 5 nights", trip(new Date(2026, 11, 28), new Date(2027, 0, 2))],
    // On the way already: it started last month.
    ["28 Aug – 9 Oct · 42 nights", trip(new Date(2026, 7, 28), october(9))],
  ])("reads %s", (label, dates) => {
    expect(tripDatesLabel(dates, NOW)).toBe(label);
  });

  it("names the year only of a day that could be taken for an earlier one", () => {
    const label = (start: Date, end: Date | null = null) => tripDatesLabel(trip(start, end), NOW);
    expect(label(new Date(2027, 5, 2))).toBe("2 Jun");
    expect(label(new Date(2027, 9, 8))).toBe("8 Oct 2027");
    expect(label(new Date(2027, 9, 8), new Date(2027, 9, 9))).toBe("8–9 Oct 2027 · 1 night");
    expect(label(new Date(2027, 11, 30), new Date(2028, 0, 2))).toBe(
      "30 Dec – 2 Jan 2028 · 3 nights",
    );
    // The same month, but a year apart.
    expect(label(october(8), new Date(2027, 9, 8))).toBe("8 Oct – 8 Oct · 365 nights");
  });

  it("counts nights and not days of 24 hours", () => {
    // The clocks go back in this week, which makes it an hour longer.
    expect(tripDatesLabel(trip(october(23), october(26)), NOW)).toMatch(
      /3 nights$/,
    );
  });

  it("is empty without dates", () => {
    expect(tripDatesLabel(trip(null), NOW)).toBeNull();
  });
});

describe("tripDatesProblem", () => {
  it("lets a trip have no dates, one, or two in order", () => {
    expect(tripDatesProblem("", "")).toBeNull();
    expect(tripDatesProblem("2026-10-03", "")).toBeNull();
    expect(tripDatesProblem("2026-10-03", "2026-10-03")).toBeNull();
    expect(tripDatesProblem("2026-10-03", "2026-10-07")).toBeNull();
  });

  it("names what is wrong", () => {
    expect(tripDatesProblem("", "2026-10-07")).toBe("It needs a start date too");
    expect(tripDatesProblem("2026-10-07", "2026-10-03")).toBe("It ends before it starts");
  });
});
