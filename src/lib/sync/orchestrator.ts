/**
 * Link-aware sync orchestration (M3): mirror Notion ↔ Todoist for paired tasks,
 * reconcile hashes on `task_links`, and leave audit trails.
 *
 * Conflict policy: callers upsert the authoritative side first; this module pushes
 * the mirror side to match using `mappings.ts`.
 *
 * Repeating tasks need care in both directions. Notion can't show that a task
 * repeats, so nothing said there may end the repetition. And Todoist never
 * finishes one: completing it moves the same task to its next date. A tick in
 * Notion therefore completes one occurrence, after which the page reopens with
 * the next date.
 */

import { TodoistApi } from "@doist/todoist-api-typescript";
import { and, eq, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { formatDateOnlyLocal, rangeEndAfterMove } from "@/lib/date-utils";
import { db, schema } from "@/lib/db";
import { logAudit } from "@/lib/sync/audit";
import {
  IN_PROGRESS_LABEL,
  pairFieldsFromNotion,
  pairFieldsFromTodoist,
  PRIORITY_NOTION_TO_TODOIST,
  syncHash,
  todoistCheckedFromNotion,
  type NotionPage,
  type PairFields,
  type TodoistTask,
} from "@/lib/sync/mappings";
import {
  isDoneButStillRepeating,
  isNotionObjectNotFound,
  isRemovedInNotion,
  isTodoistTaskNotFound,
  mergePairFields,
  shouldCloseTodoistForRemovedPage,
  todoistDueChange,
  UNMERGED_LINK_HASH,
} from "@/lib/sync/link-sync-rules";
import {
  markNotionPagesGone,
  syncNotionEntitiesByIds,
  updateNotionTodoFields,
  updateNotionTodoStatus,
  type NotionTodoFieldUpdate,
} from "@/lib/sync/notion";
import { deleteTodoistTaskCacheRow, mapTodoistTaskToRow } from "@/lib/sync/todoist";
import { moveTodoistOccurrence, readRecurrence } from "@/lib/sync/todoist-recurrence";

function todoistToken(): string {
  const token = process.env.TODOIST_TOKEN;
  if (!token) throw new Error("TODOIST_TOKEN missing");
  return token;
}

function todoistApi() {
  return new TodoistApi(todoistToken());
}

/** Todoist has no "In progress", so a label stands in for it. A done task keeps what it has. */
function labelsForStatus(labels: string[], status: NotionPage["status"]): string[] {
  const wantLabel = status === "In progress";
  if (status === "Done" || labels.includes(IN_PROGRESS_LABEL) === wantLabel) return labels;
  return wantLabel
    ? [...labels, IN_PROGRESS_LABEL]
    : labels.filter((l) => l !== IN_PROGRESS_LABEL);
}

export function hashForPair(page: NotionPage, task: TodoistTask): string {
  return syncHash({
    title: page.title,
    status: page.status,
    date: page.dateStart,
    priority: page.priority,
    categoryOrProjectId: page.categoryId ?? task.projectId ?? null,
    todoist: {
      content: task.content,
      checked: task.checked,
      dueDate: task.dueDate,
      priority: task.priority,
    },
  });
}

/** Record a pair as in step. One that still has to be merged stays marked as such. */
export async function refreshTaskLinkHash(linkId: string) {
  const link = await findLink(eq(schema.taskLinks.id, linkId));
  const pair = link && (await loadPair(link));
  if (!link || !pair) return;
  await setLinkHash(
    linkId,
    needsMerge(link, pair) ? UNMERGED_LINK_HASH : hashForPair(pair.page, pair.task),
  );
}

async function setLinkHash(linkId: string, lastSyncHash: string) {
  await db
    .update(schema.taskLinks)
    .set({ lastSyncHash, lastSyncAt: new Date(), pendingOrigin: null })
    .where(eq(schema.taskLinks.id, linkId));
}

/** Insert one `task_links` row after both sides exist in the DB (e.g. cross-post create). */
export async function insertTaskLinkForPair(
  notionPageId: string,
  todoistTaskId: string,
): Promise<{ linkId: string }> {
  const [page] = await db.select().from(schema.notionPages).where(eq(schema.notionPages.id, notionPageId));
  const [task] = await db.select().from(schema.todoistTasks).where(eq(schema.todoistTasks.id, todoistTaskId));
  if (!page || !task) throw new Error("Missing Notion page or Todoist task for link");
  const h = hashForPair(page as NotionPage, task as TodoistTask);
  const linkId = crypto.randomUUID();
  await db.insert(schema.taskLinks).values({
    id: linkId,
    notionPageId,
    todoistTaskId,
    lastSyncHash: h,
    lastSyncAt: new Date(),
    pendingOrigin: "dashboard",
  });
  await refreshTaskLinkHash(linkId);
  return { linkId };
}

const TODOIST_TASK_UPSERT_SET = {
  projectId: sql`excluded.project_id`,
  parentId: sql`excluded.parent_id`,
  content: sql`excluded.content`,
  description: sql`excluded.description`,
  dueDate: sql`excluded.due_date`,
  dueString: sql`excluded.due_string`,
  dueIsRecurring: sql`excluded.due_is_recurring`,
  priority: sql`excluded.priority`,
  checked: sql`excluded.checked`,
  labels: sql`excluded.labels`,
  raw: sql`excluded.raw`,
  updatedAt: sql`excluded.updated_at`,
} as const;

async function refetchAndUpsertTodoistTask(api: TodoistApi, todoistTaskId: string) {
  const fresh = await api.getTask(todoistTaskId);
  const row = mapTodoistTaskToRow(
    fresh as unknown as Parameters<typeof mapTodoistTaskToRow>[0],
    new Date(),
  );
  await db.insert(schema.todoistTasks).values(row).onConflictDoUpdate({
    target: schema.todoistTasks.id,
    set: TODOIST_TASK_UPSERT_SET,
  });
  return row;
}

type TaskLinkRow = typeof schema.taskLinks.$inferSelect;
type Pair = { page: NotionPage; task: TodoistTask };

async function findLink(where: SQL | undefined): Promise<TaskLinkRow | undefined> {
  const [link] = await db.select().from(schema.taskLinks).where(where);
  return link;
}

/** Both cached rows of a link, or `null` when either is missing. */
async function loadPair(
  link: Pick<TaskLinkRow, "notionPageId" | "todoistTaskId">,
): Promise<Pair | null> {
  const [page] = await db
    .select()
    .from(schema.notionPages)
    .where(eq(schema.notionPages.id, link.notionPageId));
  const [task] = await db
    .select()
    .from(schema.todoistTasks)
    .where(eq(schema.todoistTasks.id, link.todoistTaskId));
  return page && task ? { page, task } : null;
}

// ---------- Writing one side ----------

/**
 * Bring an open Todoist task in line with `wanted`, cached row included.
 * Resolves with the names of the fields that changed; none means nothing was sent.
 */
async function writeTodoistFields(
  api: TodoistApi,
  task: TodoistTask,
  wanted: PairFields,
): Promise<string[]> {
  const args: Record<string, unknown> = {};
  const changed: string[] = [];

  if (wanted.title !== task.content) {
    args.content = wanted.title;
    changed.push("content");
  }
  const priority = wanted.priority ? PRIORITY_NOTION_TO_TODOIST[wanted.priority] : 1;
  if (priority !== task.priority) {
    args.priority = priority;
    changed.push("priority");
  }
  const labels = labelsForStatus(task.labels, wanted.status);
  if (labels !== task.labels) {
    args.labels = labels;
    changed.push("labels");
  }

  // The API takes a day (`dueDate`), a moment (`dueDatetime`) or "no date".
  const recurrence = readRecurrence(task);
  let due = todoistDueChange(wanted.date, task);
  // Moving a repeating task means sending its rule along. Without one, leave it be.
  if (due?.kind === "move" && !recurrence.ruleString) due = null;
  if (due) changed.push("due");
  if (due?.kind === "clear") args.dueString = "no date";
  else if (due?.kind === "set" && due.isDatetime) args.dueDatetime = due.value.toISOString();
  else if (due?.kind === "set") args.dueDate = formatDateOnlyLocal(due.value);

  if (!changed.length) return changed;
  if (Object.keys(args).length) await api.updateTask(task.id, args as never);
  if (due?.kind === "move") {
    await moveTodoistOccurrence({
      token: todoistToken(),
      taskId: task.id,
      to: due,
      recurrence,
    });
  }
  await refetchAndUpsertTodoistTask(api, task.id);
  return changed;
}

/**
 * Bring a Notion page in line with `wanted`, cached row included, in one request.
 * Resolves with the names of the fields that changed; none means nothing was sent.
 */
async function writeNotionFields(page: NotionPage, wanted: PairFields): Promise<string[]> {
  const fields: NotionTodoFieldUpdate = {};
  const cachePatch: Partial<NotionPage> = {};
  const changed: string[] = [];

  if (wanted.title !== page.title) {
    fields.title = wanted.title;
    cachePatch.title = wanted.title;
    changed.push("title");
  }
  if (wanted.status != null && wanted.status !== page.status) {
    fields.status = wanted.status;
    cachePatch.status = wanted.status;
    changed.push("status");
  }
  const sameDate = wanted.date
    ? page.dateStart?.getTime() === wanted.date.value.getTime() &&
      page.dateIsDatetime === wanted.date.isDatetime
    : page.dateStart == null;
  if (!sameDate) {
    // Todoist only knows a start. A range set in Notion moves along with it.
    const end =
      wanted.date &&
      rangeEndAfterMove(
        { start: page.dateStart, end: page.dateEnd, isDatetime: page.dateIsDatetime },
        { start: wanted.date.value, isDatetime: wanted.date.isDatetime },
      );
    fields.date = wanted.date && { ...wanted.date, end };
    cachePatch.dateStart = wanted.date?.value ?? null;
    cachePatch.dateEnd = end;
    cachePatch.dateIsDatetime = wanted.date?.isDatetime ?? false;
    changed.push("date");
  }
  if (wanted.priority !== page.priority) {
    fields.priority = wanted.priority;
    cachePatch.priority = wanted.priority;
    changed.push("priority");
  }

  if (!changed.length) return changed;
  await updateNotionTodoFields(page.id, fields);
  await db
    .update(schema.notionPages)
    .set({ ...cachePatch, updatedAt: new Date() })
    .where(eq(schema.notionPages.id, page.id));
  return changed;
}

// ---------- Completing and reopening ----------

/**
 * Complete a task in Todoist and cache what became of it. Resolves `true` if it
 * is still open: a repeating task has moved on to its next date.
 */
async function completeTodoistTask(
  api: TodoistApi,
  task: Pick<TodoistTask, "id" | "dueIsRecurring">,
): Promise<boolean> {
  await api.closeTask(task.id);

  // From here on it is completed, and callers must not hear otherwise: trying
  // again would skip an occurrence. If the next date can't be read now, the task
  // is cached as done and the next poll brings it back.
  if (task.dueIsRecurring) {
    const next = await refetchAndUpsertTodoistTask(api, task.id).catch(() => null);
    if (next && !next.checked) {
      // "In progress" was about the occurrence that has just been completed.
      await writeTodoistFields(api, next, {
        ...pairFieldsFromTodoist(next),
        status: "Not started",
      }).catch(() => {});
      return true;
    }
  }

  await db
    .update(schema.todoistTasks)
    .set({ checked: true, updatedAt: new Date() })
    .where(eq(schema.todoistTasks.id, task.id));
  return false;
}

/**
 * Reopen a completed Todoist task. Resolves `false` if it has been deleted since.
 * The link and the cached row go then, so that the page counts as one without a
 * Todoist task and the create pass makes it a new one.
 */
async function reopenTodoistTask(api: TodoistApi, taskId: string): Promise<boolean> {
  try {
    await api.reopenTask(taskId);
    const { checked } = await refetchAndUpsertTodoistTask(api, taskId);
    if (!checked) return true;
  } catch (e) {
    if (!isTodoistTaskNotFound(e)) throw e;
  }
  await db.delete(schema.taskLinks).where(eq(schema.taskLinks.todoistTaskId, taskId));
  await deleteTodoistTaskCacheRow(taskId);
  await logAudit({ source: "orchestrator", op: "todoist.task_gone", payload: { taskId } });
  return false;
}

// ---------- Ticking a repeating task ----------

/** Longer than a run takes, so a claim this old was left behind by one that failed. */
const TICK_CLAIM_MS = 2 * 60 * 1000;

/**
 * Take charge of a tick on a linked repeating task. Resolves `false` if another
 * run already has.
 *
 * Completing such a task twice skips an occurrence, and one tick can reach the
 * app several times: Notion repeats webhooks, and a reconcile may be running as
 * well. So the link is marked before Todoist hears anything, and stays marked
 * until the page has followed the task to its next date.
 *
 * A mark that outlives its run means that Todoist has the last word on the pair.
 * If Notion refused that final update, the page still says Done, and the mark is
 * what stops the next webhook from taking it for a new tick.
 */
async function claimTick(linkId: string): Promise<boolean> {
  const claimed = await db
    .update(schema.taskLinks)
    .set({ pendingOrigin: "todoist", lastSyncAt: new Date() })
    .where(
      and(
        eq(schema.taskLinks.id, linkId),
        or(
          isNull(schema.taskLinks.pendingOrigin),
          ne(schema.taskLinks.pendingOrigin, "todoist"),
          lt(schema.taskLinks.lastSyncAt, new Date(Date.now() - TICK_CLAIM_MS)),
        ),
      ),
    )
    .returning({ id: schema.taskLinks.id });
  return claimed.length > 0;
}

function isTickInHand(link: TaskLinkRow): boolean {
  return (
    link.pendingOrigin === "todoist" && link.lastSyncAt.getTime() >= Date.now() - TICK_CLAIM_MS
  );
}

async function clearPending(linkId: string) {
  await db
    .update(schema.taskLinks)
    .set({ pendingOrigin: null })
    .where(eq(schema.taskLinks.id, linkId));
}

/**
 * Ask Notion again, now that no other run is at work on the pair. The cached page
 * may date from just before another run moved it on.
 */
async function isPageStillDone(notionPageId: string): Promise<boolean> {
  const { errors } = await syncNotionEntitiesByIds(
    [notionPageId],
    new Map([[notionPageId, "todo"]]),
  );
  const [page] = await db
    .select()
    .from(schema.notionPages)
    .where(eq(schema.notionPages.id, notionPageId));
  if (!page || isRemovedInNotion(page) || page.status !== "Done") return false;
  if (errors.length) throw new Error(errors[0]);
  return true;
}

/**
 * - `in-hand`: another run is dealing with this tick. Leave the pair alone.
 * - `outdated`: the page doesn't say Done any more, so there was no tick.
 * - `finished`: that was the last occurrence, and the task is closed.
 * - `moved-on`: the task is open on its next date, and the page has yet to follow.
 */
type TickOutcome = "in-hand" | "outdated" | "finished" | "moved-on";

/** Complete one occurrence of a linked repeating task in Todoist, exactly once. */
async function passOnTick(
  link: TaskLinkRow,
  task: TodoistTask,
  source: "notion" | "dashboard",
): Promise<TickOutcome> {
  if (!(await claimTick(link.id))) return "in-hand";

  // Already marked, by a run that failed. Todoist has heard about this tick, so
  // only the page is left to do.
  if (link.pendingOrigin === "todoist") return "moved-on";

  try {
    if (source === "notion" && !(await isPageStillDone(link.notionPageId))) {
      await clearPending(link.id);
      return "outdated";
    }
    const movedOn = await completeTodoistTask(todoistApi(), task);
    return movedOn ? "moved-on" : "finished";
  } catch (e) {
    await clearPending(link.id);
    throw e;
  }
}

/** Give a page the status and date its repeating task has now, and nothing else. */
async function movePageOn(link: TaskLinkRow): Promise<boolean> {
  const pair = await loadPair(link);
  if (!pair) return false;
  const { status, date } = pairFieldsFromTodoist(pair.task);
  const changedFields = await writeNotionFields(pair.page, {
    ...pairFieldsFromNotion(pair.page),
    status,
    date,
  });
  if (changedFields.length) await auditNotionWrite(link, changedFields);
  return changedFields.length > 0;
}

/**
 * Pages that still say Done although their repeating task has moved on to its
 * next date. Resolves with how many were put right.
 *
 * There are two kinds. After a tick, Notion refused the update or the run was cut
 * short: that link is still marked (see `claimTick`). Or the page was ticked
 * before the sync knew about repeating tasks, which left it on Done and recorded
 * the pair as in step. A tick that has only just come in is neither of those, and
 * is left to its own run.
 */
export async function catchUpPagesLeftOnDone(): Promise<number> {
  const { taskLinks, notionPages, todoistTasks } = schema;
  const candidates = await db
    .select({ link: taskLinks })
    .from(taskLinks)
    .innerJoin(notionPages, eq(notionPages.id, taskLinks.notionPageId))
    .innerJoin(todoistTasks, eq(todoistTasks.id, taskLinks.todoistTaskId))
    .where(
      or(
        and(
          eq(taskLinks.pendingOrigin, "todoist"),
          lt(taskLinks.lastSyncAt, new Date(Date.now() - TICK_CLAIM_MS)),
        ),
        and(
          isNull(taskLinks.pendingOrigin),
          eq(notionPages.status, "Done"),
          eq(notionPages.archived, false),
          eq(notionPages.ignore, false),
          eq(todoistTasks.dueIsRecurring, true),
          eq(todoistTasks.checked, false),
        ),
      ),
    );

  let caughtUp = 0;
  for (const { link } of candidates) {
    try {
      if (link.pendingOrigin != null) {
        // From Notion's side: a title typed along with the tick still has to go across.
        if (await mirrorTodoistFromNotion(link.notionPageId)) caughtUp++;
        continue;
      }
      const pair = await loadPair(link);
      const recordedInStep = pair && hashForPair(pair.page, pair.task) === link.lastSyncHash;
      if (recordedInStep && (await mirrorNotionFromTodoist(link.todoistTaskId))) caughtUp++;
    } catch {
      // The mirror has logged it, and the mark on the link brings it back next time.
    }
  }
  return caughtUp;
}

function auditNotionWrite(link: TaskLinkRow, changedFields: string[]) {
  return logAudit({
    source: "orchestrator",
    op: "notion.fields_from_todoist",
    payload: {
      notionPageId: link.notionPageId,
      todoistTaskId: link.todoistTaskId,
      changedFields,
    },
  });
}

// ---------- Mirroring a pair ----------

/** See `UNMERGED_LINK_HASH`. Once either side is done there is nothing left to merge. */
function needsMerge(link: TaskLinkRow, { page, task }: Pair): boolean {
  return link.lastSyncHash === UNMERGED_LINK_HASH && page.status !== "Done" && !task.checked;
}

/**
 * First contact between two rows that were linked by title: fill in on each side
 * what only the other one knows. If this fails halfway the link stays unmerged,
 * and the next pass, whichever way it goes, picks it up again.
 */
async function mergeNewPair(link: TaskLinkRow, { page, task }: Pair): Promise<boolean> {
  const merged = mergePairFields(page, task);
  const todoistFields = await writeTodoistFields(todoistApi(), task, merged);
  const notionFields = await writeNotionFields(page, merged);
  const wrote = todoistFields.length > 0 || notionFields.length > 0;
  if (wrote) {
    await logAudit({
      source: "orchestrator",
      op: "pair_merged",
      payload: { notionPageId: page.id, todoistTaskId: task.id, todoistFields, notionFields },
    });
  }
  const after = await loadPair(link);
  if (after) await setLinkHash(link.id, hashForPair(after.page, after.task));
  return wrote;
}

/**
 * Settle a pair whose Notion page was removed (archived, ignored, trashed or
 * deleted): close the Todoist task when `shouldCloseTodoistForRemovedPage`
 * says so, and write nothing else in either direction. Resolves `true` when it
 * closed the task.
 */
async function settleRemovedNotionPage(
  link: TaskLinkRow,
  task: TodoistTask,
  reason: "archived" | "ignored" | "deleted",
): Promise<boolean> {
  if (!shouldCloseTodoistForRemovedPage(task)) {
    // Nothing to write. An in-flight marker still has to clear, or the next pass retries.
    if (link.pendingOrigin != null) await refreshTaskLinkHash(link.id);
    return false;
  }
  try {
    await completeTodoistTask(todoistApi(), task);
    await logAudit({
      source: "orchestrator",
      op: "todoist.close_from_notion_archived",
      payload: { notionPageId: link.notionPageId, todoistTaskId: link.todoistTaskId, reason },
    });
    await refreshTaskLinkHash(link.id);
    return true;
  } catch (e) {
    await logAudit({
      source: "orchestrator",
      op: "mirrorTodoistFromNotion_error",
      payload: { notionPageId: link.notionPageId },
      error: (e as Error).message,
    });
    throw e;
  }
}

/**
 * After Notion is authoritative in DB: sync Todoist completion, labels, title, due, priority.
 * Resolves `true` when it wrote to Todoist, so callers can count real repairs only.
 */
export async function mirrorTodoistFromNotion(notionPageId: string): Promise<boolean> {
  const link = await findLink(eq(schema.taskLinks.notionPageId, notionPageId));
  const pair = link && (await loadPair(link));
  if (!link || !pair) return false;
  const { page, task } = pair;

  // Checked before the echo short-circuit below: the hash has no archived or
  // ignore bit, so archiving a page changes no hashed field, and the
  // short-circuit used to swallow the close.
  if (isRemovedInNotion(page)) {
    return settleRemovedNotionPage(link, task, page.archived ? "archived" : "ignored");
  }

  // Echo short-circuit: if both sides already match the hash and there's no in-flight write,
  // a webhook fired by our own previous push has nothing to do.
  if (link.pendingOrigin == null && hashForPair(page, task) === link.lastSyncHash) {
    return false;
  }

  try {
    const api = todoistApi();
    const payload = { notionPageId, todoistTaskId: link.todoistTaskId };
    let wrote = false;

    const wantChecked = todoistCheckedFromNotion(page);
    if (isDoneButStillRepeating(page, task) || link.pendingOrigin === "todoist") {
      const tick = await passOnTick(link, task, "notion");
      if (tick === "in-hand") return false;
      if (tick === "outdated") return await mirrorTodoistFromNotion(notionPageId);
      if (tick === "moved-on") await movePageOn(link);
      wrote = true;
      await logAudit({
        source: "orchestrator",
        op: "todoist.close_from_notion",
        payload: { ...payload, tick },
      });
    } else if (wantChecked !== task.checked) {
      wrote = true;
      if (wantChecked) {
        await completeTodoistTask(api, task);
        await logAudit({ source: "orchestrator", op: "todoist.close_from_notion", payload });
      } else if (await reopenTodoistTask(api, task.id)) {
        await logAudit({ source: "orchestrator", op: "todoist.reopen_from_notion", payload });
      }
    }

    const current = await loadPair(link);
    if (current && needsMerge(link, current)) {
      return (await mergeNewPair(link, current)) || wrote;
    }
    if (current && !current.task.checked) {
      const changedFields = await writeTodoistFields(
        api,
        current.task,
        pairFieldsFromNotion(current.page),
      );
      if (changedFields.length) {
        wrote = true;
        await logAudit({
          source: "orchestrator",
          op: "todoist.fields_from_notion",
          payload: { ...payload, changedFields },
        });
      }
    }

    await refreshTaskLinkHash(link.id);
    return wrote;
  } catch (e) {
    await logAudit({
      source: "orchestrator",
      op: "mirrorTodoistFromNotion_error",
      payload: { notionPageId },
      error: (e as Error).message,
    });
    throw e;
  }
}

/**
 * After Todoist is authoritative in DB: sync Notion status, title, due, priority.
 * Resolves `true` when it changed anything, so callers can count real repairs only.
 */
export async function mirrorNotionFromTodoist(todoistTaskId: string): Promise<boolean> {
  const link = await findLink(eq(schema.taskLinks.todoistTaskId, todoistTaskId));
  const pair = link && (await loadPair(link));
  if (!link || !pair) return false;
  const { page, task } = pair;

  // A removed page takes no writes: Notion refuses edits to trashed pages and a
  // deleted one is not there. The pair settles the same way whichever side
  // moved last.
  if (isRemovedInNotion(page)) {
    return settleRemovedNotionPage(link, task, page.archived ? "archived" : "ignored");
  }

  // Todoist decides here, and it says this task has another occurrence to come.
  // A page left on Done is behind, even if the link was once recorded that way.
  const pageIsBehind = isDoneButStillRepeating(page, task);
  if (
    link.pendingOrigin == null &&
    !pageIsBehind &&
    hashForPair(page, task) === link.lastSyncHash
  ) {
    return false;
  }

  try {
    // The run that is passing on a tick may still have a new title or priority to
    // take from the page to Todoist. Bring the page along, and leave the rest to it.
    if (isTickInHand(link)) return await movePageOn(link);

    if (needsMerge(link, pair)) return await mergeNewPair(link, pair);

    // So that this Done isn't taken for a new tick, should Notion refuse the update.
    if (pageIsBehind) await claimTick(link.id);

    const changedFields = await writeNotionFields(page, pairFieldsFromTodoist(task));
    if (changedFields.length) await auditNotionWrite(link, changedFields);
    await refreshTaskLinkHash(link.id);
    return changedFields.length > 0;
  } catch (e) {
    if (isNotionObjectNotFound(e)) {
      // Deleted in Notion without the cache hearing about it. Record that and
      // settle the pair like any removed page, instead of failing here on
      // every pass.
      await markNotionPagesGone([link.notionPageId]);
      await logAudit({
        source: "orchestrator",
        op: "notion.page_gone",
        payload: { notionPageId: link.notionPageId, todoistTaskId },
      });
      await settleRemovedNotionPage(link, task, "deleted");
      return true;
    }
    await logAudit({
      source: "orchestrator",
      op: "mirrorNotionFromTodoist_error",
      payload: { todoistTaskId },
      error: (e as Error).message,
    });
    throw e;
  }
}

/**
 * A task was deleted in Todoist: its Notion page becomes Done. That is also what
 * happens when the poll is the first to notice, since a deleted task and a
 * completed one both simply stop being listed.
 *
 * The page keeps everything else, and the link stays, so undoing the deletion in
 * Todoist reopens the page. Without a page there is nothing to keep.
 */
export async function settleDeletedTodoistTask(todoistTaskId: string): Promise<void> {
  const link = await findLink(eq(schema.taskLinks.todoistTaskId, todoistTaskId));
  if (!link) {
    await deleteTodoistTaskCacheRow(todoistTaskId);
    return;
  }

  // Notion goes first. Should it fail, the cached task still counts as open, so
  // the next poll finds it missing and tries again.
  const page = (await loadPair(link))?.page;
  if (page && !isRemovedInNotion(page) && page.status !== "Done") {
    try {
      await updateNotionTodoStatus(page.id, "Done");
      await db
        .update(schema.notionPages)
        .set({ status: "Done", updatedAt: new Date() })
        .where(eq(schema.notionPages.id, page.id));
    } catch (e) {
      if (!isNotionObjectNotFound(e)) throw e;
      await markNotionPagesGone([page.id]);
    }
  }
  await db
    .update(schema.todoistTasks)
    .set({ checked: true, updatedAt: new Date() })
    .where(eq(schema.todoistTasks.id, todoistTaskId));
  await refreshTaskLinkHash(link.id);
}

export type ToggleDashboardArgs = {
  notionPageId: string | null;
  todoistTaskId: string | null;
  done: boolean;
};

async function resolveTaskLink(args: ToggleDashboardArgs) {
  const { notionPageId, todoistTaskId } = args;
  if (!notionPageId && !todoistTaskId) return undefined;
  return findLink(
    and(
      notionPageId ? eq(schema.taskLinks.notionPageId, notionPageId) : undefined,
      todoistTaskId ? eq(schema.taskLinks.todoistTaskId, todoistTaskId) : undefined,
    ),
  );
}

/**
 * Tick a repeating task from the dashboard. Resolves `true` if it moved on to its
 * next date, `false` if this was the last one.
 *
 * Todoist goes first, and Notion only hears the outcome. A page that said Done
 * for even a moment would send a webhook about it, and that tick would complete
 * the next occurrence as well.
 */
async function tickFromDashboard(
  api: TodoistApi,
  link: TaskLinkRow | undefined,
  task: TodoistTask,
): Promise<boolean> {
  if (!link) return completeTodoistTask(api, task);

  const tick = await passOnTick(link, task, "dashboard");
  if (tick === "moved-on") {
    try {
      await mirrorNotionFromTodoist(task.id);
      await refreshTaskLinkHash(link.id);
    } catch {
      // The tick went through, so trouble in Notion is no reason to report a
      // failure. The mirror has logged it, and `catchUpPagesLeftOnDone` retries.
    }
  }
  return tick !== "finished";
}

/**
 * End-to-end toggle from the dashboard: mutate external APIs, refresh cache rows,
 * align labels for linked pairs, clear pending_origin via refreshTaskLinkHash.
 *
 * `rolledForward` is true when ticking a repeating task moved it to its next
 * date. It is still open then, so there is nothing to show as done.
 */
export async function applyDashboardToggle(
  args: ToggleDashboardArgs,
): Promise<{ rolledForward: boolean }> {
  const api = todoistApi();
  const link = await resolveTaskLink(args);
  // The dashboard may have been drawn before the two sides were linked.
  const { notionPageId, todoistTaskId } = link ?? args;
  const notionTarget: "Not started" | "Done" = args.done ? "Done" : "Not started";

  const [page] = notionPageId
    ? await db.select().from(schema.notionPages).where(eq(schema.notionPages.id, notionPageId))
    : [];
  const [task] = todoistTaskId
    ? await db.select().from(schema.todoistTasks).where(eq(schema.todoistTasks.id, todoistTaskId))
    : [];

  const notionAlready = !notionPageId || page?.status === notionTarget;
  let todoistAlready = !todoistTaskId || task?.checked === args.done;
  if (notionAlready && todoistAlready) {
    if (link) await refreshTaskLinkHash(link.id);
    await logAudit({ source: "dashboard", op: "toggle_task_noop", payload: args });
    return { rolledForward: false };
  }

  try {
    if (args.done && task?.dueIsRecurring && !todoistAlready) {
      if (await tickFromDashboard(api, link, task)) {
        await logAudit({
          source: "dashboard",
          op: "toggle_task",
          payload: { ...args, rolledForward: true },
        });
        return { rolledForward: true };
      }
      // That was the last one, so from here it is finished like any other task.
      todoistAlready = true;
    }

    if (link) {
      await db
        .update(schema.taskLinks)
        .set({ pendingOrigin: "dashboard" })
        .where(eq(schema.taskLinks.id, link.id));
    }

    if (notionPageId) {
      await updateNotionTodoStatus(notionPageId, notionTarget);
      await db
        .update(schema.notionPages)
        .set({ status: notionTarget, updatedAt: new Date() })
        .where(eq(schema.notionPages.id, notionPageId));
    }

    if (todoistTaskId && !todoistAlready) {
      if (args.done) {
        await completeTodoistTask(api, task ?? { id: todoistTaskId, dueIsRecurring: false });
      } else {
        await reopenTodoistTask(api, todoistTaskId);
      }
    }

    const pair = link && (await loadPair(link));
    if (pair && !pair.task.checked) {
      await writeTodoistFields(api, pair.task, {
        ...pairFieldsFromTodoist(pair.task),
        status: pair.page.status,
      });
    }

    if (link) await refreshTaskLinkHash(link.id);

    await logAudit({ source: "dashboard", op: "toggle_task", payload: args });
    return { rolledForward: false };
  } catch (e) {
    if (link) await clearPending(link.id);
    await logAudit({
      source: "dashboard",
      op: "toggle_task_error_retryable",
      payload: args,
      error: (e as Error).message,
    });
    throw e;
  }
}
