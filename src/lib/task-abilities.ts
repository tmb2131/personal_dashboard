import type { Subtask } from "@/lib/dashboard-data";

/**
 * Whether a task can go under a project. One that only Todoist has gets a page
 * in Notion with it, except from the Recurring folder, which stays there. A page
 * that is a project itself is nobody's sub-task.
 */
export function canBeFiled(
  t: Pick<Subtask, "notionPageId" | "todoistTaskId" | "projectId" | "hasRecurringTag">,
): boolean {
  return t.notionPageId ? t.projectId !== null : Boolean(t.todoistTaskId) && !t.hasRecurringTag;
}

/** A repeating task's time belongs to its rule, which only Todoist can change. */
export function canEditTime(
  t: Pick<Subtask, "notionPageId" | "todoistTaskId" | "done" | "dueIsRecurring" | "date">,
): boolean {
  return (
    !t.done && !t.dueIsRecurring && t.date !== null && Boolean(t.todoistTaskId || t.notionPageId)
  );
}
