// Single source of truth for Notion <-> Todoist field translation.
// Keep this file flat and pure so M3 (sync engine) and M4 (write actions) can both depend on it.

import type { InferSelectModel } from "drizzle-orm";
import type { schema } from "@/lib/db";
import { formatDateOnlyLocal } from "@/lib/date-utils";
import { todoistDueHasTime, type TodoistDueLike } from "@/lib/todoist-due";

export type NotionPage = InferSelectModel<typeof schema.notionPages>;
export type TodoistTask = InferSelectModel<typeof schema.todoistTasks>;

export const PRIORITY_NOTION_TO_TODOIST: Record<
  NonNullable<NotionPage["priority"]>,
  number
> = {
  Low: 2,
  Medium: 3,
  High: 4,
};

export const PRIORITY_TODOIST_TO_NOTION: Record<number, NotionPage["priority"]> = {
  1: null,
  2: "Low",
  3: "Medium",
  4: "High",
};

export const IN_PROGRESS_LABEL = "in-progress";

/**
 * Title key used to decide whether two rows are talking about the same task.
 * A heuristic, never a substitute for `task_links` — it backs the link
 * proposals in `link-backfill.ts` and the duplicate guard in
 * `mirror-backfill.ts`, both of which treat a match as a reason to ask or to
 * hold off rather than as a link.
 */
export function normalizeTitleForMatch(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Takes any row shaped like a Notion page rather than the full model, so bulk
 * callers can read through `notionPageColumns` and leave the fat `raw` column
 * on the server.
 */
export function notionShouldMirrorToTodoist(p: Omit<NotionPage, "raw">): boolean {
  if (p.archived || p.ignore) return false;
  if (p.status === "Done") return false;
  return Boolean(p.dateStart || p.focus === "Yes" || p.parentId);
}

export function notionStatusFromTodoist(t: TodoistTask): NotionPage["status"] {
  if (t.checked) return "Done";
  return t.labels.includes(IN_PROGRESS_LABEL) ? "In progress" : "Not started";
}

export function todoistCheckedFromNotion(p: Pick<NotionPage, "status">): boolean {
  return p.status === "Done";
}

/**
 * Whether a cached Todoist task is due at a time rather than on a day.
 *
 * Only `raw.due` can answer that. `dueString` holds what the user typed ("every
 * day 7pm"), so it says nothing reliable about the shape of the date.
 */
export function todoistDueIsDatetime(t: Pick<TodoistTask, "dueDate" | "raw">): boolean {
  if (!t.dueDate) return false;
  const raw = t.raw as { due?: TodoistDueLike } | null;
  return todoistDueHasTime(raw?.due);
}

/** The fields a linked pair keeps in step, in Notion's terms, read from either side. */
export type PairFields = {
  title: string;
  status: NotionPage["status"];
  date: { value: Date; isDatetime: boolean } | null;
  priority: NotionPage["priority"];
};

export function pairFieldsFromNotion(p: Omit<NotionPage, "raw">): PairFields {
  return {
    title: p.title,
    status: p.status,
    date: p.dateStart ? { value: p.dateStart, isDatetime: p.dateIsDatetime } : null,
    priority: p.priority,
  };
}

export function pairFieldsFromTodoist(t: TodoistTask): PairFields {
  return {
    title: t.content,
    status: notionStatusFromTodoist(t),
    date: t.dueDate ? { value: t.dueDate, isDatetime: todoistDueIsDatetime(t) } : null,
    priority: PRIORITY_TODOIST_TO_NOTION[t.priority] ?? null,
  };
}

/**
 * Which date to go by when the two sides of a pair have one each. That is
 * `preferred`, unless the other one means the same day and also knows the time.
 */
export function pickPairDate(
  preferred: PairFields["date"],
  other: PairFields["date"],
): PairFields["date"] {
  if (!preferred || !other) return preferred ?? other;
  const addsTime =
    other.isDatetime &&
    !preferred.isDatetime &&
    formatDateOnlyLocal(other.value) === formatDateOnlyLocal(preferred.value);
  return addsTime ? other : preferred;
}

export function syncHash(args: {
  title: string;
  status: NotionPage["status"] | null;
  date: Date | null;
  priority: NotionPage["priority"] | null;
  categoryOrProjectId: string | null;
  /**
   * Todoist-side authoritative fields, folded into the hash so a change that
   * originates in Todoist (e.g. a due date moved to another day) busts the hash
   * even when the mirrored Notion page is untouched. Without this, the drift
   * detector — which only ever saw the Notion side — treated such a pair as
   * in-sync and never mirrored the change into Notion, so the dashboard kept
   * showing the stale Notion date.
   */
  todoist?: {
    content: string;
    checked: boolean;
    dueDate: Date | null;
    priority: number;
  };
}): string {
  const parts = [
    args.title.trim().toLowerCase(),
    args.status ?? "",
    args.date?.toISOString() ?? "",
    args.priority ?? "",
    args.categoryOrProjectId ?? "",
  ];
  if (args.todoist) {
    parts.push(
      args.todoist.content.trim().toLowerCase(),
      args.todoist.checked ? "1" : "0",
      args.todoist.dueDate?.toISOString() ?? "",
      String(args.todoist.priority),
    );
  }
  // Lightweight hash; not cryptographic. djb2 variant.
  let h = 5381;
  const s = parts.join("");
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}
