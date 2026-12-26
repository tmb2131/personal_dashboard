import { describe, expect, it } from "vitest";
import { formatAgo, isStale } from "./freshness";

const NOW = new Date("2026-08-05T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

describe("isStale", () => {
  it("expects Todoist and Calendar to have synced within the half hour", () => {
    for (const source of ["todoist", "gcal"] as const) {
      expect(isStale(source, minutesAgo(29), NOW)).toBe(false);
      expect(isStale(source, minutesAgo(30), NOW)).toBe(true);
    }
  });

  it("leaves Notion a day, because its changes arrive by themselves", () => {
    // Hours without a sync showed a red dot next to a Notion that was up to date.
    expect(isStale("notion", minutesAgo(8 * 60), NOW)).toBe(false);
    expect(isStale("notion", minutesAgo(26 * 60), NOW)).toBe(true);
  });

  it("notices the morning after when a night was missed", () => {
    // The schedule may start a run up to a quarter of an hour late.
    expect(isStale("reconcile", minutesAgo(24 * 60 + 15), NOW)).toBe(false);
    expect(isStale("reconcile", minutesAgo(26 * 60), NOW)).toBe(true);
  });

  it("counts a source that never synced as stale", () => {
    expect(isStale("notion", null, NOW)).toBe(true);
  });
});

describe("formatAgo", () => {
  it.each([
    ["never", null],
    ["just now", minutesAgo(0)],
    // The clock of the server can be a little ahead.
    ["just now", minutesAgo(-2)],
    ["1m ago", minutesAgo(1)],
    ["59m ago", minutesAgo(59)],
    ["1h ago", minutesAgo(60)],
    ["23h ago", minutesAgo(23 * 60 + 59)],
    ["2d ago", minutesAgo(48 * 60)],
  ])("says %s", (text, date) => {
    expect(formatAgo(date, NOW)).toBe(text);
  });
});
