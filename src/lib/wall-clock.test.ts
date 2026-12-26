import { afterEach, describe, expect, it } from "vitest";
import { localTimeZone, toWallClock, withWallClock } from "./wall-clock";

const HOME = "Europe/London";
const ownTimeZone = process.env.TZ;

/** Run as a browser in that part of the world would. Node follows `TZ` at once. */
function travelTo(timeZone: string) {
  process.env.TZ = timeZone;
}

afterEach(() => {
  if (ownTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = ownTimeZone;
});

const readsAs = (d: Date) =>
  `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`;

/** Seven in the evening and midnight at home, in summer time. */
const DINNER = new Date("2026-08-05T19:00:00+01:00");
const MIDNIGHT = new Date("2026-08-05T00:00:00+01:00");

describe("toWallClock", () => {
  it.each(["America/New_York", "Asia/Tokyo", "Pacific/Auckland", "UTC"])(
    "reads the same in %s as at home",
    (timeZone) => {
      travelTo(timeZone);

      expect(readsAs(toWallClock(DINNER, HOME))).toBe("2026-8-5 19:0");
      // The first moment of a day is where being an hour off costs a whole day.
      expect(readsAs(toWallClock(MIDNIGHT, HOME))).toBe("2026-8-5 0:0");
    },
  );

  it("knows summer time at home from winter time", () => {
    travelTo("UTC");

    expect(readsAs(toWallClock(new Date("2026-12-25T12:00:00Z"), HOME))).toBe("2026-12-25 12:0");
    expect(readsAs(toWallClock(new Date("2026-08-05T12:00:00Z"), HOME))).toBe("2026-8-5 13:0");
  });

  it("leaves a date alone at home", () => {
    travelTo(HOME);

    expect(localTimeZone()).toBe(HOME);
    expect(toWallClock(DINNER, HOME)).toBe(DINNER);
  });
});

describe("withWallClock", () => {
  const data = {
    now: DINNER,
    title: "Dinner",
    open: 3,
    none: null,
    lists: [{ tasks: [{ date: MIDNIGHT, done: false }] }],
  };

  it("converts every date, however deep, and nothing else", () => {
    travelTo("America/New_York");

    const local = withWallClock(data, HOME);

    expect(local).toMatchObject({ title: "Dinner", open: 3, none: null });
    expect(readsAs(local.now)).toBe("2026-8-5 19:0");
    expect(readsAs(local.lists[0].tasks[0].date)).toBe("2026-8-5 0:0");
    expect(local.lists[0].tasks[0].done).toBe(false);
  });

  it("hands back the very same data at home", () => {
    travelTo(HOME);

    expect(withWallClock(data, HOME)).toBe(data);
  });
});
