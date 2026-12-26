import { eq } from "drizzle-orm";
import { db, notionCategoryColumns, notionPageColumns, schema, todoistTaskColumns } from "@/lib/db";
import {
  IN_PROGRESS_LABEL,
  notionShouldMirrorToTodoist,
  pairFieldsFromNotion,
  PRIORITY_NOTION_TO_TODOIST,
  type NotionPage,
} from "@/lib/sync/mappings";
import { createTodoPageFromTodoistMirror } from "@/lib/sync/notion";
import {
  insertTaskLinkForPair,
  mirrorNotionFromTodoist,
  mirrorTodoistFromNotion,
} from "@/lib/sync/orchestrator";
import { addTodoistTask, getMirrorProject, todoistDueArgs } from "@/lib/sync/todoist";

/** Sub-task → parent row title; top-level → category title when set (Notion “project” context). */
async function notionProjectNameLabel(
  p: Pick<NotionPage, "parentId" | "categoryId">,
): Promise<string | null> {
  if (p.parentId) {
    const [parent] = await db
      .select(notionPageColumns)
      .from(schema.notionPages)
      .where(eq(schema.notionPages.id, p.parentId));
    const name = parent?.title?.trim();
    return name || null;
  }
  if (p.categoryId) {
    const [cat] = await db
      .select(notionCategoryColumns)
      .from(schema.notionCategories)
      .where(eq(schema.notionCategories.id, p.categoryId));
    return cat?.title?.trim() || null;
  }
  return null;
}

function truncateTodoistLabel(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, 60);
}

/**
 * Create a Todoist task from a Notion to-do row and link the two. It goes where
 * the reconcile would have put it, unless told otherwise.
 */
export async function pushNotionPageToTodoist(
  notionPageId: string,
  options?: { todoistProjectId?: string },
): Promise<void> {
  const [existing] = await db
    .select()
    .from(schema.taskLinks)
    .where(eq(schema.taskLinks.notionPageId, notionPageId));
  if (existing) throw new Error("This Notion task is already linked to Todoist");

  const [p] = await db.select(notionPageColumns).from(schema.notionPages).where(eq(schema.notionPages.id, notionPageId));
  if (!p) throw new Error("Notion page not found");
  if (p.archived || p.ignore) throw new Error("Cannot sync archived or ignored tasks");
  if (!notionShouldMirrorToTodoist(p)) {
    throw new Error(
      "This task needs a date, focus, or parent before it can appear in Todoist",
    );
  }
  if (p.status === "Done") throw new Error("Done tasks are not pushed to Todoist");

  const projectId = options?.todoistProjectId ?? (await getMirrorProject()).id;
  const projectLabel = await notionProjectNameLabel(p);
  const labels = [
    ...(projectLabel ? [truncateTodoistLabel(projectLabel)] : []),
    ...(p.status === "In progress" ? [IN_PROGRESS_LABEL] : []),
  ];

  const task = await addTodoistTask({
    content: p.title,
    projectId,
    ...todoistDueArgs(pairFieldsFromNotion(p).date),
    ...(p.notes?.trim() ? { description: p.notes.trim() } : {}),
    ...(p.priority ? { priority: PRIORITY_NOTION_TO_TODOIST[p.priority] } : {}),
    ...(labels.length ? { labels } : {}),
  });
  await insertTaskLinkForPair(notionPageId, task.id);
  // The pair exists now, so trouble from here on is not a failure to make it. The
  // mirror has logged it, and the next pass picks it up.
  await mirrorTodoistFromNotion(notionPageId).catch(() => {});
}

/**
 * Create the Notion side of a Todoist task and link the pair.
 *
 * Shared by the per-row "Add to Notion" action and the reconcile backfill. The
 * caller owns the destination: this does no validating of its own, because the
 * two callers establish the parent differently — one is handed a page id by the
 * user, the other resolves one from the cached project rows.
 */
export async function createNotionMirrorForTodoistTask(
  task: typeof schema.todoistTasks.$inferSelect,
  notionParentPageId: string,
): Promise<{ notionPageId: string }> {
  const { pageId } = await createTodoPageFromTodoistMirror({
    title: task.content,
    notionParentPageId,
    task,
  });

  await insertTaskLinkForPair(pageId, task.id);
  // As in `pushNotionPageToTodoist`: by now the pair exists.
  await mirrorNotionFromTodoist(task.id).catch(() => {});
  return { notionPageId: pageId };
}

/** Create a Notion sub-task under a top-level project row and insert `task_links`. */
export async function pushTodoistTaskToNotion(
  todoistTaskId: string,
  notionParentPageId: string,
): Promise<void> {
  const [existing] = await db
    .select()
    .from(schema.taskLinks)
    .where(eq(schema.taskLinks.todoistTaskId, todoistTaskId));
  if (existing) throw new Error("This Todoist task is already linked to Notion");

  const [row] = await db.select(todoistTaskColumns).from(schema.todoistTasks).where(eq(schema.todoistTasks.id, todoistTaskId));
  if (!row) throw new Error("Todoist task not found");

  const [parentPage] = await db
    .select(notionPageColumns)
    .from(schema.notionPages)
    .where(eq(schema.notionPages.id, notionParentPageId));
  if (!parentPage) throw new Error("Parent Notion page not found");
  if (parentPage.archived || parentPage.ignore) {
    throw new Error("Parent task cannot be archived or ignored");
  }
  if (parentPage.parentId) {
    throw new Error("Choose a top-level Notion project row as the parent");
  }

  await createNotionMirrorForTodoistTask(row, notionParentPageId);
}
