/**
 * What a link remembers: what each side said, field by field, when the two were
 * last in step.
 *
 * That is how the sync tells an edit from a difference. A field that still reads
 * the way it did then was not touched, whatever the other side says by now. So an
 * edit in Notion and another one in Todoist can both go across, even if the app
 * hears about them together.
 *
 * It lives in `task_links.last_sync_hash`, as one short hash per field: the four
 * of the page first, then the four of the task.
 */

import {
  pairFieldsFromNotion,
  pairFieldsFromTodoist,
  shortHash,
  type NotionPage,
  type PairFields,
  type TodoistTask,
} from "@/lib/sync/mappings";

export type Side = "notion" | "todoist";
export type PairField = keyof PairFields;

const FIELDS: readonly PairField[] = ["title", "status", "date", "priority"];

/**
 * Stands in for a record on a link whose two sides have never been compared,
 * because they were paired by title alone.
 *
 * Such a pair gets merged (`mergePairFields`) instead of mirrored.
 */
export const UNMERGED_LINK_HASH = "";

/**
 * Stands in for a record when one side was made from the other, or has to be made
 * from it again. The side that leads the next mirror fills in the other.
 */
export const NEW_LINK_HASH = "new";

const hashOf = (value: PairFields[PairField]) => shortHash(JSON.stringify(value));
const hashesOf = (fields: PairFields) => FIELDS.map((field) => hashOf(fields[field]));

export function recordOf(notion: PairFields, todoist: PairFields): string {
  return [...hashesOf(notion), ...hashesOf(todoist)].join(".");
}

export type PairChanges = {
  notion: Set<PairField>;
  todoist: Set<PairField>;
  /** The task was done when the two were last in step. */
  taskWasDone: boolean;
};

/** What each side has changed since, or `null` if the link doesn't say. */
export function changedSince(
  record: string,
  page: NotionPage,
  task: TodoistTask,
): PairChanges | null {
  const recorded = record.split(".");
  if (recorded.length !== 2 * FIELDS.length) return null;

  const pageThen = recorded.slice(0, FIELDS.length);
  const taskThen = recorded.slice(FIELDS.length);
  const changed = (then: string[], now: PairFields) => {
    const hashes = hashesOf(now);
    return new Set(FIELDS.filter((_, i) => hashes[i] !== then[i]));
  };
  return {
    notion: changed(pageThen, pairFieldsFromNotion(page)),
    todoist: changed(taskThen, pairFieldsFromTodoist(task)),
    taskWasDone: taskThen[FIELDS.indexOf("status")] === hashOf("Done"),
  };
}

/** Whether nothing has changed on either side since the link was last recorded. */
export function isInStep(record: string, page: NotionPage, task: TodoistTask): boolean {
  const changes = changedSince(record, page, task);
  if (!changes) return record === hashForPair(page, task);
  return changes.notion.size === 0 && changes.todoist.size === 0;
}

/**
 * The single hash over the whole pair that links held before their fields were
 * recorded one by one. It can tell that something changed, but not what or where.
 * The reconcile replaces it as soon as it finds the pair in step.
 *
 * Links in the database still hold these, so what goes in must stay as it is.
 */
export function hashForPair(page: NotionPage, task: TodoistTask): string {
  return shortHash(
    [
      page.title.trim().toLowerCase(),
      page.status ?? "",
      page.dateStart?.toISOString() ?? "",
      page.priority ?? "",
      page.categoryId ?? task.projectId ?? "",
      task.content.trim().toLowerCase(),
      task.checked ? "1" : "0",
      task.dueDate?.toISOString() ?? "",
      String(task.priority),
    ].join("\u0001"),
  );
}

/** See `hashForPair`. */
export const isWholePairHash = (record: string) => /^[0-9a-f]{1,8}$/.test(record);
