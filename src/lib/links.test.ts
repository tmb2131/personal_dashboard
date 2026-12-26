import { expect, it } from "vitest";
import { googleCalendarDayUrl, notionPageUrl, todoistTaskUrl } from "./links";

it("links to where things live", () => {
  expect(notionPageUrl("1f0e5f0e-1234-4abc-9def-0123456789ab")).toBe(
    "https://www.notion.so/1f0e5f0e12344abc9def0123456789ab",
  );
  expect(todoistTaskUrl("6X7rM8997g3RQmvh")).toBe(
    "https://app.todoist.com/app/task/6X7rM8997g3RQmvh",
  );
  // Google wants the day without leading zeros, and the one on the local clock.
  expect(googleCalendarDayUrl(new Date(2026, 8, 5, 23, 59))).toBe(
    "https://calendar.google.com/calendar/u/0/r/day/2026/9/5",
  );
});
