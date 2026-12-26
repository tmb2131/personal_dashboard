/**
 * Link-aware sync orchestration (M3): keep each linked Notion page and Todoist
 * task in step, and leave audit trails.
 *
 * A link remembers what both sides said when they last agreed (`link-record.ts`).
 * So an edit on one side goes to the other, whichever side the app was told about.
 * The direction of a mirror only decides who wins where both changed the same
 * field. Callers store what they heard first; this module works from the cache.
 *
 * Repeating tasks need care in both directions. Notion can't show that a task
 * repeats, so nothing said there may end the repetition. And Todoist never
 * finishes one: completing it moves the same task to its next date. A tick in
 * Notion therefore completes one occurrence, after which the page reopens with
 * the next date.
 */

import { TodoistApi } from "@doist/todoist-api-typescript";
import { and, eq, isNull, lt, ne, or, type SQL } from "drizzle-orm";
import { rangeEndAfterMove } from "@/lib/date-utils";
import { db, notionPageColumns, schema, todoistTaskColumns } from "@/lib/db";
import { logAudit } from "@/lib/sync/audit";
import {
  IN_PROGRESS_LABEL,
  pairFieldsFromNotion,
  pairFieldsFromTodoist,
  PRIORITY_NOTION_TO_TODOIST,
  type NotionPage,
  type PairFields,
  type TodoistTask,
} from "@/lib/sync/mappings";
import {
  isInStep,
  NEW_LINK_HASH,
  recordOf,
  UNMERGED_LINK_HASH,
  type PairField,
  type Side,
} from "@/lib/sync/link-record";
import {
  isDoneButStillRepeating,
  isNewTick,
  isNotionObjectNotFound,
  isRemovedInNotion,
  isTodoistNotFound,
  mergePairFields,
  resolvePair,
  shouldCloseTodoistForRemovedPage,
  todoistDueChange,
} from "@/lib/sync/link-sync-rules";
import {
  markNotionPagesGone,
  syncNotionEntitiesByIds,
  updateNotionTodoFields,
  updateNotionTodoStatus,
  type NotionTodoFieldUpdate,
} from "@/lib/sync/notion";
import {
  deleteTodoistTaskCacheRow,
  mapTodoistTaskToRow,
  todoistDueArgs,
  upsertTodoistTasks,
} from "@/lib/sync/todoist";
import { moveTodoistOccurrence, readRecurrence } from "@/lib/sync/todoist-recurrence";

function todoistToken(): string {
  const token = process.env.TODOIST_TOKEN;
  if (!token) throw new Error("TODOIST_TOKEN missing");
  return token;
}

function todoistApi() {
  return new TodoistApi(todoistToken());
}

/**
 * Todoist has no "In progress", so a label stands in for it. A done task keeps what
 * it has, and so does one whose page has a status the app doesn't know.
 */
function labelsForStatus(labels: string[], status: NotionPage["status"]): string[] {
  const wantLabel = status === "In progress";
  if (status == null || status === "Done") return labels;
  if (labels.includes(IN_PROGRESS_LABEL) === wantLabel) return labels;
  return wantLabel
    ? [...labels, IN_PROGRESS_LABEL]
    : labels.filter((l) => l !== IN_PROGRESS_LABEL);
}

async function setRecord(linkId: string, record: string) {
  await db
    .update(schema.taskLinks)
    .set({ lastSyncHash: record, lastSyncAt: new Date(), pendingOrigin: null })
    .where(eq(schema.taskLinks.id, linkId));
}

/** Remember a pair as in step, the way its two sides are here. */
export async function recordInStep(linkId: string, { page, task }: Pair) {
  await setRecord(linkId, recordOf(pairFieldsFromNotion(page), pairFieldsFromTodoist(task)));
}

/**
 * Link a page and a task, one of which was just made from the other.
 *
 * Follow this with a mirror led by the original. That is what compares the two and
 * records them as in step, and it takes along whatever was edited in the meantime.
 *
 * A webhook about the new row can get here first and link the two by their title.
 * That is fine, as long as it is the same pair.
 */
export async function insertTaskLinkForPair(
  notionPageId: string,
  todoistTaskId: string,
): Promise<void> {
  const inserted = await db
    .insert(schema.taskLinks)
    .values({
      id: crypto.randomUUID(),
      notionPageId,
      todoistTaskId,
      lastSyncHash: NEW_LINK_HASH,
      lastSyncAt: new Date(),
      pendingOrigin: null,
    })
    .onConflictDoNothing()
    .returning({ id: schema.taskLinks.id });
  if (inserted.length) return;

  const pair = and(
    eq(schema.taskLinks.notionPageId, notionPageId),
    eq(schema.taskLinks.todoistTaskId, todoistTaskId),
  );
  if (!(await findLink(pair))) throw new Error("One of these tasks is already linked to another one");
}

/** Read a task back from Todoist and store it. */
async function refetchAndUpsertTodoistTask(api: TodoistApi, todoistTaskId: string) {
  const readAt = new Date();
  const row = mapTodoistTaskToRow(await api.getTask(todoistTaskId), new Date());
  await upsertTodoistTasks([row], readAt);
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
  const [[page], [task]] = await Promise.all([
    db.select(notionPageColumns).from(schema.notionPages).where(eq(schema.notionPages.id, link.notionPageId)),
    db.select(todoistTaskColumns).from(schema.todoistTasks).where(eq(schema.todoistTasks.id, link.todoistTaskId)),
  ]);
  return page && task ? { page, task } : null;
}

// ---------- Writing one side ----------

type Written = {
  /** What was changed. Empty means that nothing was sent. */
  fields: PairField[];
  /**
   * What this side says now, as far as this run knows. A field that was not written
   * is as it was when the run looked. Should it turn out to read differently, then
   * that is somebody's edit, and it still has to go across.
   */
  says: PairFields;
};

const only = (fields: PairField[], from: PairFields): Partial<PairFields> =>
  Object.fromEntries(fields.map((field) => [field, from[field]]));

/** Bring an open Todoist task in line with `wanted`, cached row included. */
async function writeTodoistFields(
  api: TodoistApi,
  task: TodoistTask,
  wanted: PairFields,
): Promise<Written> {
  const says = pairFieldsFromTodoist(task);
  const args: Record<string, unknown> = {};
  const fields: PairField[] = [];

  if (wanted.title !== task.content) {
    args.content = wanted.title;
    fields.push("title");
  }
  const priority = wanted.priority ? PRIORITY_NOTION_TO_TODOIST[wanted.priority] : 1;
  if (priority !== task.priority) {
    args.priority = priority;
    fields.push("priority");
  }
  const labels = labelsForStatus(task.labels, wanted.status);
  if (labels !== task.labels) {
    args.labels = labels;
    fields.push("status");
  }

  const recurrence = readRecurrence(task);
  let due = todoistDueChange(wanted.date, task);
  // Moving a repeating task means sending its rule along. Without one, leave it be.
  if (due?.kind === "move" && !recurrence.ruleString) due = null;
  if (due) fields.push("date");
  if (due?.kind === "clear") args.dueString = "no date";
  else if (due?.kind === "set") Object.assign(args, todoistDueArgs(due));

  if (!fields.length) return { fields, says };
  if (Object.keys(args).length) await api.updateTask(task.id, args as never);
  if (due?.kind === "move") {
    await moveTodoistOccurrence({
      token: todoistToken(),
      taskId: task.id,
      to: due,
      recurrence,
    });
  }
  // Todoist may have tidied up what it was sent, so go by what it made of it.
  const stored = pairFieldsFromTodoist(await refetchAndUpsertTodoistTask(api, task.id));
  return { fields, says: { ...says, ...only(fields, stored) } };
}

/** Bring a Notion page in line with `wanted`, cached row included, in one request. */
async function writeNotionFields(
  page: NotionPage,
  wanted: PairFields,
  { repeats }: { repeats: boolean },
): Promise<Written> {
  const says = pairFieldsFromNotion(page);
  const update: NotionTodoFieldUpdate = {};
  const cachePatch: Partial<NotionPage> = {};
  const fields: PairField[] = [];

  if (wanted.title !== page.title) {
    update.title = wanted.title;
    cachePatch.title = wanted.title;
    fields.push("title");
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
    update.date = wanted.date && { ...wanted.date, end };
    cachePatch.dateStart = wanted.date?.value ?? null;
    cachePatch.dateEnd = end;
    cachePatch.dateIsDatetime = wanted.date?.isDatetime ?? false;
    fields.push("date");
  }
  // "No status" is what a status looks like that the app has no name for. A page
  // that has one is open, so telling it that would only wipe it.
  const sameStatus =
    wanted.status === page.status ||
    wanted.status == null ||
    (page.status == null && wanted.status === "Not started");
  // On its next date a repeating task is open. Say so even if the page seems to be
  // that already: it may have been ticked without the app having heard of it.
  const isNextOccurrence = repeats && !sameDate && wanted.status != null;
  if (!sameStatus || isNextOccurrence) {
    update.status = wanted.status;
    cachePatch.status = wanted.status;
    fields.push("status");
  }
  if (wanted.priority !== page.priority) {
    update.priority = wanted.priority;
    cachePatch.priority = wanted.priority;
    fields.push("priority");
  }

  if (!fields.length) return { fields, says };
  await updateNotionTodoFields(page.id, update);
  const now = new Date();
  await db
    .update(schema.notionPages)
    .set({ ...cachePatch, updatedAt: now, lastSyncedAt: now })
    .where(eq(schema.notionPages.id, page.id));
  return { fields, says: { ...says, ...only(fields, wanted) } };
}

// ---------- Completing and reopening ----------

/**
 * Complete a task in Todoist and cache what became of it. Resolves `true` if it
 * is still open: a repeating task has moved on to its next date.
 */
async function completeTodoistTask(
  api: TodoistApi,
  task: Pick<TodoistTask, "id" | "dueIsRecurring" | "dueDate">,
): Promise<boolean> {
  if (task.dueIsRecurring) {
    // The tick was for the occurrence the app knows about. If Todoist has gone to
    // another date since, that one was ticked there too, or moved. Completing the
    // task now would skip an occurrence nobody has ticked.
    const now = await refetchAndUpsertTodoistTask(api, task.id);
    if (now.checked) return false;
    if (now.dueDate?.getTime() !== task.dueDate?.getTime()) return true;
  }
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
    if (!isTodoistNotFound(e)) throw e;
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
  const { errors } = await syncNotionEntitiesByIds([notionPageId]);
  const [page] = await db
    .select(notionPageColumns)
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
  const { fields } = await writeNotionFields(
    pair.page,
    { ...pairFieldsFromNotion(pair.page), status, date },
    { repeats: true },
  );
  if (fields.length) await auditNotionWrite(link, fields);
  return fields.length > 0;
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
      const recordedInStep = pair && isInStep(link.lastSyncHash, pair.page, pair.task);
      if (recordedInStep && (await mirrorNotionFromTodoist(link.todoistTaskId))) caughtUp++;
    } catch {
      // The mirror has logged it, and the mark on the link brings it back next time.
    }
  }
  return caughtUp;
}

function auditNotionWrite(link: TaskLinkRow, changedFields: PairField[]) {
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
function needsMerge(record: string, { page, task }: Pair): boolean {
  return record === UNMERGED_LINK_HASH && page.status !== "Done" && !task.checked;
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
    if (link.pendingOrigin != null) await clearPending(link.id);
    return false;
  }
  await completeTodoistTask(todoistApi(), task);
  await logAudit({
    source: "orchestrator",
    op: "todoist.close_from_notion_archived",
    payload: { notionPageId: link.notionPageId, todoistTaskId: link.todoistTaskId, reason },
  });
  // Closed because its page went, not because it was finished. If the page comes
  // back, the task is to become whatever the page says then.
  await setRecord(link.id, NEW_LINK_HASH);
  return true;
}

/**
 * Compare both sides with what the link remembers, take across what has changed,
 * and remember the outcome. Resolves `true` if anything was written.
 *
 * Todoist goes first. Its half of a Done comes last there, because a done task
 * takes no more edits.
 */
async function settleFields(link: TaskLinkRow, leader: Side): Promise<boolean> {
  const api = todoistApi();
  let record = link.lastSyncHash;
  let wrote = false;

  // Writing to Todoist reads the task back, which can turn up an edit that no
  // webhook has mentioned yet. The second round takes that one across.
  for (let round = 1; round <= 2; round++) {
    const pair = await loadPair(link);
    if (!pair || isRemovedInNotion(pair.page)) break;
    const { page, task } = pair;
    if (round === 2 && (isInStep(record, page, task) || isNewTick(record, page, task, leader))) {
      break;
    }

    const merging = needsMerge(record, pair);
    const wanted = merging ? mergePairFields(page, task) : resolvePair(record, page, task, leader);
    const wantDone = wanted.status === "Done";
    const audit = (op: string, details?: object) =>
      logAudit({
        source: "orchestrator",
        op,
        payload: { notionPageId: page.id, todoistTaskId: task.id, ...details },
      });

    if (task.checked && !wantDone) {
      wrote = true;
      if (!(await reopenTodoistTask(api, task.id))) return true;
      await audit("todoist.reopen_from_notion");
    }
    const todoist: Written =
      task.checked && wantDone
        ? { fields: [], says: pairFieldsFromTodoist(task) }
        : await writeTodoistFields(api, { ...task, checked: false }, wanted);
    if (todoist.fields.length && !merging) {
      await audit("todoist.fields_from_notion", { changedFields: todoist.fields });
    }
    if (wantDone && !task.checked) {
      wrote = true;
      await completeTodoistTask(api, task);
      todoist.says.status = "Done";
      await audit("todoist.close_from_notion");
    }

    const notion = await writeNotionFields(page, wanted, { repeats: task.dueIsRecurring });
    if (notion.fields.length && !merging) await auditNotionWrite(link, notion.fields);

    if (todoist.fields.length || notion.fields.length) {
      wrote = true;
      if (merging) {
        await audit("pair_merged", {
          todoistFields: todoist.fields,
          notionFields: notion.fields,
        });
      }
    }
    record = recordOf(notion.says, todoist.says);
    await setRecord(link.id, record);
  }
  return wrote;
}

/**
 * Run `work` on a pair. If it fails because the page is gone, record that and
 * settle the pair like any removed page, instead of failing on every pass. Any
 * other failure is logged and passed on.
 */
async function onPair(
  link: TaskLinkRow,
  leader: Side,
  work: () => Promise<boolean>,
): Promise<boolean> {
  const payload = { notionPageId: link.notionPageId, todoistTaskId: link.todoistTaskId };
  try {
    try {
      return await work();
    } catch (e) {
      const pair = isNotionObjectNotFound(e) && (await loadPair(link));
      if (!pair) throw e;
      await markNotionPagesGone([link.notionPageId]);
      await logAudit({ source: "orchestrator", op: "notion.page_gone", payload });
      await settleRemovedNotionPage(link, pair.task, "deleted");
      return true;
    }
  } catch (e) {
    await logAudit({
      source: "orchestrator",
      op: leader === "notion" ? "mirrorTodoistFromNotion_error" : "mirrorNotionFromTodoist_error",
      payload,
      error: (e as Error).message,
    });
    throw e;
  }
}

/**
 * Bring a linked pair in step. What was edited on one side goes to the other, and
 * `leader` wins where both were. Resolves `true` if anything was written, so that
 * callers can count real repairs only.
 */
async function bringInStep(link: TaskLinkRow | undefined, leader: Side): Promise<boolean> {
  const pair = link && (await loadPair(link));
  if (!link || !pair) return false;
  const { page, task } = pair;

  return onPair(link, leader, async () => {
    // Checked before the record is, which has nothing to say about a page being
    // archived or ignored. A removed page takes no writes: Notion refuses edits to
    // trashed pages, and a deleted one is not there.
    if (isRemovedInNotion(page)) {
      return settleRemovedNotionPage(link, task, page.archived ? "archived" : "ignored");
    }

    // Todoist decides here, and it says this task has another occurrence to come.
    // A page left on Done is behind, even if the link was once recorded that way.
    const pageIsBehind = leader === "todoist" && isDoneButStillRepeating(page, task);
    // Nothing has changed since. That is also how the echo of our own write looks.
    if (
      link.pendingOrigin == null &&
      !pageIsBehind &&
      isInStep(link.lastSyncHash, page, task)
    ) {
      return false;
    }

    // The run that is passing on a tick may still have a new title or priority to
    // take from the page to Todoist. Bring the page along, and leave the rest to it.
    if (leader === "todoist" && isTickInHand(link)) return movePageOn(link);

    let ticked = false;
    if (link.pendingOrigin === "todoist" || isNewTick(link.lastSyncHash, page, task, leader)) {
      const tick = await passOnTick(link, task, "notion");
      if (tick === "in-hand") return false;
      if (tick === "outdated") {
        return bringInStep(await findLink(eq(schema.taskLinks.id, link.id)), leader);
      }
      if (tick === "moved-on") await movePageOn(link);
      await logAudit({
        source: "orchestrator",
        op: "todoist.close_from_notion",
        payload: { notionPageId: page.id, todoistTaskId: task.id, tick },
      });
      ticked = true;
    } else if (isDoneButStillRepeating(page, task)) {
      // So that this Done isn't taken for a new tick, should Notion refuse the update.
      await claimTick(link.id);
    }

    return (await settleFields(link, leader)) || ticked;
  });
}

/** Bring a pair in step after something happened to its Notion page. */
export async function mirrorTodoistFromNotion(notionPageId: string): Promise<boolean> {
  return bringInStep(await findLink(eq(schema.taskLinks.notionPageId, notionPageId)), "notion");
}

/** Bring a pair in step after something happened to its Todoist task. */
export async function mirrorNotionFromTodoist(todoistTaskId: string): Promise<boolean> {
  return bringInStep(await findLink(eq(schema.taskLinks.todoistTaskId, todoistTaskId)), "todoist");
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
  const settled = await loadPair(link);
  if (settled) await recordInStep(link.id, settled);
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
  if (tick === "finished") {
    // Done for good. The caller takes it from here, like any other task.
    await clearPending(link.id);
    return false;
  }
  if (tick === "moved-on") {
    try {
      await onPair(link, "todoist", async () => {
        await movePageOn(link);
        return settleFields(link, "todoist");
      });
    } catch {
      // The tick went through, so trouble in Notion is no reason to report a
      // failure. It has been logged, and `catchUpPagesLeftOnDone` retries.
    }
  }
  return true;
}

/**
 * Bring a linked pair in step after the dashboard has edited it, and take along
 * whatever else has changed on either side.
 *
 * The edit itself went through, so trouble here is no reason to report a failure.
 * It has been logged, and until the pair is recorded as in step, every pass tries
 * again.
 */
export async function settleAfterDashboardEdit(linkId: string) {
  // Todoist leads, because the page of a repeating task may still say Done from its
  // last occurrence. With Notion in the lead that could pass for a new tick.
  await bringInStep(await findLink(eq(schema.taskLinks.id, linkId)), "todoist").catch(() => {});
}

/**
 * End-to-end toggle from the dashboard: mutate external APIs, refresh cache rows,
 * and bring the rest of a linked pair in step (`settleAfterDashboardEdit`).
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
    ? await db.select(notionPageColumns).from(schema.notionPages).where(eq(schema.notionPages.id, notionPageId))
    : [];
  const [task] = todoistTaskId
    ? await db.select(todoistTaskColumns).from(schema.todoistTasks).where(eq(schema.todoistTasks.id, todoistTaskId))
    : [];

  const notionAlready = !notionPageId || page?.status === notionTarget;
  let todoistAlready = !todoistTaskId || task?.checked === args.done;
  if (notionAlready && todoistAlready) {
    if (link) await settleAfterDashboardEdit(link.id);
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

    if (notionPageId) {
      await updateNotionTodoStatus(notionPageId, notionTarget);
      await db
        .update(schema.notionPages)
        .set({ status: notionTarget, updatedAt: new Date() })
        .where(eq(schema.notionPages.id, notionPageId));
    }

    if (todoistTaskId && !todoistAlready) {
      if (args.done) {
        await completeTodoistTask(
          api,
          task ?? { id: todoistTaskId, dueIsRecurring: false, dueDate: null },
        );
      } else {
        await reopenTodoistTask(api, todoistTaskId);
      }
    }

    if (link) await settleAfterDashboardEdit(link.id);

    await logAudit({ source: "dashboard", op: "toggle_task", payload: args });
    return { rolledForward: false };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "toggle_task_error_retryable",
      payload: args,
      error: (e as Error).message,
    });
    throw e;
  }
}
