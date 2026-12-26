import { formatDateOnlyLocal } from "@/lib/date-utils";

/** Where things live in the apps they come from. */
export const notionPageUrl = (pageId: string): string =>
  `https://www.notion.so/${pageId.replaceAll("-", "")}`;

export const todoistTaskUrl = (taskId: string): string =>
  `https://app.todoist.com/app/task/${taskId}`;

export function googleCalendarDayUrl(day: Date): string {
  // Without leading zeros: 2026/9/5.
  const date = formatDateOnlyLocal(day).split("-").map(Number).join("/");
  return `https://calendar.google.com/calendar/u/0/r/day/${date}`;
}
