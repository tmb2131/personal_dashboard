import { describe, expect, it } from "vitest";
import { extractDue } from "./quick-add-due";

/** A Friday, and Christmas: most dates typed on it are in the next year. */
const NOW = new Date(2026, 11, 25, 14, 0);
const due = (s: string) => extractDue(s, NOW).due;

describe("extractDue", () => {
  it("takes the date out of the text", () => {
    expect(extractDue("Reply to Sam tomorrow 9am", NOW)).toEqual({
      text: "Reply to Sam",
      due: new Date(2026, 11, 26, 9, 0),
      hasTime: true,
    });
    expect(extractDue("Tomorrow at 9am reply to Sam", NOW).text).toBe("reply to Sam");
    expect(extractDue("Reply tomorrow to Sam", NOW).text).toBe("Reply to Sam");
  });

  it("reads the day before the month", () => {
    expect(due("Dentist 3/1")?.toDateString()).toBe(new Date(2027, 0, 3).toDateString());
    expect(due("Dentist 10/3 9am")).toEqual(new Date(2027, 2, 10, 9, 0));
    expect(due("Dentist 3/10/2027")?.toDateString()).toBe(new Date(2027, 9, 3).toDateString());
    expect(due("Dentist 5 Jan")?.toDateString()).toBe(new Date(2027, 0, 5).toDateString());
  });

  it("knows a day from a time on it", () => {
    expect(extractDue("Reply to Sam on Monday", NOW)).toMatchObject({ hasTime: false });
    expect(due("Reply to Sam on Monday")?.toDateString()).toBe(
      new Date(2026, 11, 28).toDateString(),
    );
    expect(extractDue("Reply to Sam at 9:30", NOW)).toEqual({
      text: "Reply to Sam",
      // It is past half nine already.
      due: new Date(2026, 11, 26, 9, 30),
      hasTime: true,
    });
  });

  it("counts in whole minutes", () => {
    const now = new Date(2026, 11, 25, 14, 0, 41, 312);
    expect(extractDue("Take it out in 2 hours", now).due).toEqual(new Date(2026, 11, 25, 16, 0));
  });

  it("leaves text without a date as it is", () => {
    expect(extractDue("Buy  paint", NOW)).toEqual({ text: "Buy  paint", due: null, hasTime: false });
  });
});
