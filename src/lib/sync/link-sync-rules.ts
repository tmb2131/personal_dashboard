/**
 * Rules for a linked Notion page and Todoist task, kept free of the database
 * and both APIs so they can be tested on their own. The orchestrator, the
 * reconcile scan and the Notion sync all act on these.
 */

import { formatDateOnlyLocal } from "@/lib/date-utils";
import { formatHHMM } from "@/lib/utils";
import { changedSince, type PairField, type Side } from "@/lib/sync/link-record";
import {
  IN_PROGRESS_LABEL,
  pairFieldsFromNotion,
  pairFieldsFromTodoist,
  pickPairDate,
  todoistDueIsDatetime,
  type NotionPage,
  type PairFields,
  type TodoistTask,
} from "@/lib/sync/mappings";

/**
 * What a pair that has been in step before should look like on both sides now.
 *
 * - Changed on one side: the other follows.
 * - Changed on both: `leader` wins. That is the side the app heard from last.
 * - Changed on neither, and different all the same: again `leader`, except that a
 *   task that was done takes no edits, so then the page is ahead.
 *
 * A status the app has no name for (see `readOption`) reads as `null` here. It
 * stays, until somebody changes the status in Todoist.
 */
export function resolvePair(
  record: string,
  page: NotionPage,
  task: TodoistTask,
  leader: Side,
): PairFields {
  const sides = { notion: pairFieldsFromNotion(page), todoist: pairFieldsFromTodoist(task) };
  const changes = changedSince(record, page, task);
  // New ticks have been passed on before it gets to this (see `isNewTick`), so this
  // page is behind. The task says where it is now.
  const pageIsBehind = isDoneButStillRepeating(page, task);

  const whoSays = (field: PairField): Side => {
    if (pageIsBehind && (field === "status" || field === "date")) return "todoist";
    if (!changes) return leader;
    const inNotion = changes.notion.has(field);
    const inTodoist = changes.todoist.has(field);
    if (inNotion !== inTodoist) return inNotion ? "notion" : "todoist";
    if (inNotion) return leader;
    const pageIsAhead = changes.taskWasDone || (field === "status" && page.status == null);
    return pageIsAhead ? "notion" : leader;
  };

  return {
    title: sides[whoSays("title")].title,
    status: sides[whoSays("status")].status,
    date: sides[whoSays("date")].date,
    priority: sides[whoSays("priority")].priority,
  };
}

/**
 * What a pair that was linked by title should look like on both sides.
 *
 * For a pair that has been in step before, a blank field means that somebody
 * cleared it. In a pair that has only just met, it means nobody ever filled it in,
 * so it must never erase what the other side knows.
 *
 * - A filled field beats a blank one.
 * - On the same day, a date with a time beats one without.
 * - A repeating task keeps its own date. Its repeat rule depends on it.
 * - In progress on either side means in progress.
 * - Where both sides are filled in and disagree, the newer one wins.
 */
export function mergePairFields(page: NotionPage, task: TodoistTask): PairFields {
  const notion = pairFieldsFromNotion(page);
  const todoist = pairFieldsFromTodoist(task);
  const [newer, older] =
    page.updatedAt.getTime() >= task.updatedAt.getTime() ? [notion, todoist] : [todoist, notion];

  return {
    title: newer.title,
    status:
      page.status === "In progress" || task.labels.includes(IN_PROGRESS_LABEL)
        ? "In progress"
        : "Not started",
    date: task.dueIsRecurring ? todoist.date : pickPairDate(newer.date, older.date),
    priority: newer.priority ?? older.priority,
  };
}

/**
 * A page that says Done while its repeating task is open. Ticking such a task
 * completes one occurrence and moves it to the next date, so either the tick has
 * yet to reach Todoist, or the page has yet to follow the task to that date.
 */
export function isDoneButStillRepeating(
  page: Pick<NotionPage, "status">,
  task: Pick<TodoistTask, "checked" | "dueIsRecurring">,
): boolean {
  return page.status === "Done" && task.dueIsRecurring && !task.checked;
}

/**
 * Whether Done on the page of a repeating task is a tick Todoist has yet to hear
 * about. If so, one occurrence gets completed there and the page follows the task
 * to its next date.
 *
 * It isn't when the page said so all along. Nor is it when the task has gone to
 * another date since: that occurrence is over, and completing it "again" would
 * skip the next one.
 */
export function isNewTick(
  record: string,
  page: NotionPage,
  task: TodoistTask,
  leader: Side,
): boolean {
  if (!isDoneButStillRepeating(page, task)) return false;
  const changes = changedSince(record, page, task);
  if (!changes) return leader === "notion";
  return changes.notion.has("status") && !changes.todoist.has("date");
}

/**
 * How to bring a Todoist due in line with a date. `null` means leave it alone.
 *
 * `set` and `clear` replace the whole due, which is all Todoist's REST API can
 * do, and which ends any repetition. `move` is for repeating tasks: this
 * occurrence goes to another day or time and the rule stays (see
 * `moveTodoistOccurrence`).
 */
export type TodoistDueChange =
  | { kind: "clear" }
  | { kind: "set"; value: Date; isDatetime: boolean }
  | { kind: "move"; dueDate: string; dueTime: string | null; dueAt: Date };

export function todoistDueChange(
  wanted: PairFields["date"],
  task: Pick<TodoistTask, "dueDate" | "dueIsRecurring" | "raw">,
): TodoistDueChange | null {
  const hasTime = todoistDueIsDatetime(task);

  if (!wanted) {
    // Notion can't show that a task repeats, so a blank date there is not a
    // request to stop repeating. Ending a repeat takes an edit that can see one:
    // in Todoist, or on the dashboard.
    return task.dueDate && !task.dueIsRecurring ? { kind: "clear" } : null;
  }

  const day = formatDateOnlyLocal(wanted.value);
  const unchanged =
    task.dueDate != null &&
    (wanted.isDatetime
      ? hasTime && task.dueDate.getTime() === wanted.value.getTime()
      : formatDateOnlyLocal(task.dueDate) === day);
  if (unchanged) return null;
  if (!task.dueIsRecurring) return { kind: "set", ...wanted };

  if (wanted.isDatetime) {
    return { kind: "move", dueDate: day, dueTime: formatHHMM(wanted.value), dueAt: wanted.value };
  }
  if (!task.dueDate || !hasTime) {
    return { kind: "move", dueDate: day, dueTime: null, dueAt: wanted.value };
  }
  // A new day without a time moves the day. "Every day 7pm" is still at 7pm.
  const dueAt = new Date(wanted.value);
  dueAt.setHours(task.dueDate.getHours(), task.dueDate.getMinutes(), 0, 0);
  return { kind: "move", dueDate: day, dueTime: formatHHMM(dueAt), dueAt };
}

/**
 * A Notion page that has left the task list: archived, marked Ignore, trashed
 * or deleted. The last two reach the cache as `archived`.
 *
 * Nothing about such a pair syncs any more. Its Todoist half is closed (see
 * `shouldCloseTodoistForRemovedPage`) and that is the end of it.
 */
export function isRemovedInNotion(page: { archived: boolean; ignore: boolean }): boolean {
  return page.archived || page.ignore;
}

/**
 * Whether to close the Todoist task of a pair whose Notion page was removed.
 *
 * A closed task needs nothing. A recurring one is left open: closing it in
 * Todoist only moves it to its next date, so every pass would push it one
 * occurrence further instead of retiring it.
 */
export function shouldCloseTodoistForRemovedPage(task: {
  checked: boolean;
  dueIsRecurring: boolean;
}): boolean {
  return !task.checked && !task.dueIsRecurring;
}

/**
 * The Notion API's answer for something that was deleted, or is not shared with the
 * integration. `isPageGone` tells a page that has gone from a database that has.
 */
export function isNotionObjectNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "object_not_found";
}

/** The Todoist client's answer for a task or project that was deleted. */
export function isTodoistNotFound(error: unknown): boolean {
  return (error as { httpStatusCode?: unknown } | null)?.httpStatusCode === 404;
}

/**
 * Cached Notion rows a full sync did not see, to be checked one by one.
 *
 * The data source query never returns trashed or deleted pages, and an upsert
 * cannot notice a row that stopped coming back. Without this, a page deleted
 * while its webhook was missed stays live in the cache for good: still drawn
 * on the dashboard, still linked, and written to by every reconcile.
 *
 * Absence alone is not proof. A page created seconds ago may not be in the
 * query results yet, so rows synced after `syncedBefore` are skipped and the
 * caller confirms each candidate with Notion before changing anything.
 * `limit` keeps those confirmations inside Notion's rate budget; the rows
 * missing longest go first.
 */
export function selectVanishedPageIds(args: {
  cached: { id: string; archived: boolean; lastSyncedAt: Date }[];
  seenIds: Set<string>;
  syncedBefore: Date;
  limit: number;
}): string[] {
  const cutoff = args.syncedBefore.getTime();
  return args.cached
    .filter((p) => !p.archived && !args.seenIds.has(p.id) && p.lastSyncedAt.getTime() < cutoff)
    .sort((a, b) => a.lastSyncedAt.getTime() - b.lastSyncedAt.getTime())
    .slice(0, Math.max(0, args.limit))
    .map((p) => p.id);
}
