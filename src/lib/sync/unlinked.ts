/**
 * Open work that only one of the two apps knows about: what every pass that links
 * or copies tasks starts from.
 *
 * The database leaves out what is linked already. That is nearly everything,
 * finished tasks included, and what it sends back counts (see `notionPageColumns`).
 */

import { and, eq, inArray, isNotNull, isNull, ne, notExists, or } from "drizzle-orm";
import { db, notionPageColumns, schema, todoistTaskColumns } from "@/lib/db";

const { notionPages: page, todoistTasks: task, taskLinks: link } = schema;

/**
 * Notion sub-tasks without a Todoist task. A top-level page is a project, and no
 * Todoist task stands for one.
 */
export async function unlinkedNotionTasks(onlyPageIds?: string[]) {
  return db
    .select(notionPageColumns)
    .from(page)
    .where(
      and(
        onlyPageIds ? inArray(page.id, onlyPageIds) : undefined,
        isNotNull(page.parentId),
        eq(page.archived, false),
        eq(page.ignore, false),
        // A page can be without a status, and `<>` alone would leave it out.
        or(isNull(page.status), ne(page.status, "Done")),
        notExists(db.select({ id: link.id }).from(link).where(eq(link.notionPageId, page.id))),
      ),
    );
}

/** Todoist tasks without a Notion page. Habits are among them. */
export async function unlinkedTodoistTasks() {
  return db
    .select(todoistTaskColumns)
    .from(task)
    .where(
      and(
        eq(task.checked, false),
        notExists(db.select({ id: link.id }).from(link).where(eq(link.todoistTaskId, task.id))),
      ),
    );
}
