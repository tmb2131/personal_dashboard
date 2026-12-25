import { describe, expect, it } from "vitest";
import {
  formatDateOnlyLocal,
  msUntilNextLocalMidnight,
  parseDateOnlyLocal,
  parseDateOnlyLocalStrict,
  parseDateTimeLocal,
  rangeEndAfterMove,
} from "./date-utils";

describe("date-utils", () => {
  it("parses date-only inputs as local calendar days", () => {
    const parsed = parseDateOnlyLocal("2026-05-08");

    expect(parsed).toBeInstanceOf(Date);
    expect(formatDateOnlyLocal(parsed!)).toBe("2026-05-08");
    expect(parsed!.getHours()).toBe(0);
    expect(parsed!.getMinutes()).toBe(0);
  });

  it("rejects invalid date-only inputs", () => {
    expect(parseDateOnlyLocal("2026-02-31")).toBeNull();
    expect(parseDateOnlyLocal("05/08/2026")).toBeNull();
    expect(() => parseDateOnlyLocalStrict("2026-02-31")).toThrow("Invalid date");
  });

  it("combines date and time inputs without UTC date shifting", () => {
    const parsed = parseDateTimeLocal("2026-05-08", "09:30");

    expect(parsed).toBeInstanceOf(Date);
    expect(formatDateOnlyLocal(parsed!)).toBe("2026-05-08");
    expect(parsed!.getHours()).toBe(9);
    expect(parsed!.getMinutes()).toBe(30);
  });
});

describe("rangeEndAfterMove", () => {
  const at = (month: number, day: number, hour = 0, minute = 0) =>
    new Date(2026, month - 1, day, hour, minute);
  const allDay = (start: Date, end: Date | null) => ({ start, end, isDatetime: false });
  const timed = (start: Date, end: Date | null) => ({ start, end, isDatetime: true });

  it("keeps the exact length of a range with times", () => {
    const meeting = timed(at(8, 3, 15), at(8, 3, 16, 30));
    expect(rangeEndAfterMove(meeting, { start: at(8, 5, 9), isDatetime: true })).toEqual(
      at(8, 5, 10, 30),
    );
  });

  it("keeps the number of days of an all-day range when the clocks change in between", () => {
    // In London they go back on 25 October 2026, which makes that day 25 hours long.
    const to = { start: at(10, 24), isDatetime: false };
    expect(rangeEndAfterMove(allDay(at(10, 1), at(10, 3)), to)).toEqual(at(10, 26));
  });

  it("counts days when only one of the two has a time", () => {
    const to = { start: at(8, 10), isDatetime: false };
    expect(rangeEndAfterMove(timed(at(8, 3, 15), at(8, 5, 11)), to)).toEqual(at(8, 12));
  });

  it("has no range left when a meeting loses its times", () => {
    const to = { start: at(8, 10), isDatetime: false };
    expect(rangeEndAfterMove(timed(at(8, 3, 15), at(8, 3, 16)), to)).toBeNull();
  });

  it("does not turn a single date into a range", () => {
    const to = { start: at(8, 10), isDatetime: false };
    expect(rangeEndAfterMove(allDay(at(8, 3), null), to)).toBeNull();
    expect(rangeEndAfterMove({ start: null, end: null, isDatetime: false }, to)).toBeNull();
  });
});

describe("msUntilNextLocalMidnight", () => {
  function landsOnNextLocalDay(now: Date) {
    const target = new Date(now.getTime() + msUntilNextLocalMidnight(now));
    const expectedDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return {
      dayKey: formatDateOnlyLocal(target),
      expectedDayKey: formatDateOnlyLocal(expectedDay),
      hours: target.getHours(),
      minutes: target.getMinutes(),
    };
  }

  it("lands just past midnight on the next local day", () => {
    const result = landsOnNextLocalDay(new Date(2026, 4, 8, 14, 30, 0));

    expect(result.dayKey).toBe(result.expectedDayKey);
    expect(result.hours).toBe(0);
    expect(result.minutes).toBe(0);
  });

  it("rolls over correctly from one minute before midnight", () => {
    const result = landsOnNextLocalDay(new Date(2026, 4, 8, 23, 59, 0));

    expect(result.dayKey).toBe("2026-05-09");
    expect(result.hours).toBe(0);
  });

  it("crosses month and year boundaries", () => {
    expect(landsOnNextLocalDay(new Date(2026, 11, 31, 22, 0, 0)).dayKey).toBe("2027-01-01");
    expect(landsOnNextLocalDay(new Date(2026, 1, 28, 22, 0, 0)).dayKey).toBe("2026-03-01");
  });

  it("stays within a day even across a DST transition", () => {
    // 2026-03-29 is the UK/EU spring-forward date; that local day is 23h long.
    const ms = msUntilNextLocalMidnight(new Date(2026, 2, 28, 12, 0, 0));

    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(25 * 3_600_000);
    expect(landsOnNextLocalDay(new Date(2026, 2, 28, 12, 0, 0)).dayKey).toBe("2026-03-29");
  });

  it("never returns a non-positive delay", () => {
    const atMidnight = new Date(2026, 4, 8, 0, 0, 0);

    expect(msUntilNextLocalMidnight(atMidnight)).toBeGreaterThan(0);
  });
});
