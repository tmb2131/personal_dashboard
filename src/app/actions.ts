"use server";

import * as chrono from "chrono-node";
import { TodoistApi } from "@doist/todoist-api-typescript";
import { and, eq, isNull, sql } from "drizzle-orm";
import { auth } from "@/lib/auth";
import {
  formatDateOnlyLocal,
  parseDateOnlyLocalStrict,
  parseDateTimeLocal,
  rangeEndAfterMove,
} from "@/lib/date-utils";
import { db, schema } from "@/lib/db";
import { extractPriority, extractProject, toTodoistApiPriority } from "@/lib/quick-add";
import {
  formatHHMM,
  formatRelativeDay,
  formatTimeWithSuffix,
  isTravelEventsCategory,
} from "@/lib/utils";
import { logAudit } from "@/lib/sync/audit";
import {
  pairFieldsFromNotion,
  pairFieldsFromTodoist,
  pickPairDate,
  type PairFields,
} from "@/lib/sync/mappings";
import {
  applyDashboardToggle,
  mirrorTodoistFromNotion,
  settleAfterDashboardEdit,
} from "@/lib/sync/orchestrator";
import { pushNotionPageToTodoist, pushTodoistTaskToNotion } from "@/lib/sync/cross-post";
import {
  createNotionProject,
  syncNotionEntitiesByIds,
  updateNotionFocus,
  updateNotionTaskDate,
  updateNotionTaskParent,
  updateNotionTripDates,
  updateNotionTodoFields,
  updateNotionTodoStatus,
  trashNotionPage,
} from "@/lib/sync/notion";
import { reconcileAllLinks, type ReconcileSummary } from "@/lib/sync/reconcile";
import {
  addTodoistTask,
  deleteTodoistTask,
  fetchTodoistProjects,
  findTodoistProject,
  getMirrorProject,
  mirrorProjectOf,
  syncTodoistTasksByIds,
  todoistDueArgs,
} from "@/lib/sync/todoist";
import {
  asRecord,
  moveTodoistOccurrence,
  readRecurrence,
  type RecurrenceSnapshot,
} from "@/lib/sync/todoist-recurrence";

export type QuickAddResult =
  | { ok: true; summary?: string; warning?: string }
  | { ok: false; error: string };
const DEFAULT_QUICK_ADD_PROJECT = "Inbox";

function quickAddIdempotencyKey(args: {
  text: string;
  due: Date | null;
  notionProjectPageId: string | null;
  notionProjectTitle: string | null;
}): string {
  return JSON.stringify({
    text: args.text.trim().toLowerCase(),
    // "Call mum today" and "call mum tomorrow" are two tasks.
    due: args.due?.toISOString() ?? null,
    notionProjectPageId: args.notionProjectPageId,
    notionProjectTitle: args.notionProjectTitle?.trim().toLowerCase() ?? null,
  });
}

export async function quickAddAction(
  raw: string,
  opts?: { notionProjectPageId?: string | null; notionProjectTitle?: string | null },
): Promise<QuickAddResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!process.env.TODOIST_TOKEN) return { ok: false, error: "TODOIST_TOKEN missing" };

  const { text: textAfterProject, projectName } = extractProject(raw);
  const { text, priority } = extractPriority(textAfterProject);
  if (!text) return { ok: false, error: "Empty task" };

  // chrono-node parses dates from natural language. We strip the matched date span
  // so the task content stays clean ("reply to investor" rather than "reply to investor tomorrow 9am").
  const parsed = chrono.parse(text, new Date(), { forwardDate: true })[0];
  const dueDate = parsed?.start.date() ?? null;
  // "In 2 hours" comes back to the millisecond. Whole minutes are all the two apps show.
  dueDate?.setSeconds(0, 0);
  const dueHasTime = parsed?.start.isCertain("hour") === true;
  const content = parsed
    ? (text.slice(0, parsed.index) + text.slice(parsed.index + parsed.text.length)).replace(/\s+/g, " ").trim()
    : text;
  if (!content) return { ok: false, error: "That is only a date. What is the task?" };

  const notionProjectPageId = opts?.notionProjectPageId?.trim() || null;
  const notionProjectTitle = opts?.notionProjectTitle?.trim() || null;
  const idempotencyKey = quickAddIdempotencyKey({
    text: content,
    due: dueDate,
    notionProjectPageId,
    notionProjectTitle,
  });
  const [prior] = await db
    .select({ id: schema.auditLog.id, payload: schema.auditLog.payload })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.source, "dashboard"),
        eq(schema.auditLog.op, "quick_add_success"),
        sql`payload->>'idempotencyKey' = ${idempotencyKey}`,
        sql`${schema.auditLog.ts} > now() - interval '2 minutes'`,
      ),
    )
    .limit(1);
  if (prior) {
    return { ok: true, summary: "Already added recently" };
  }

  try {
    const projects = await fetchTodoistProjects();
    const project = notionProjectPageId
      ? mirrorProjectOf(projects)
      : findTodoistProject(projects, projectName ?? DEFAULT_QUICK_ADD_PROJECT);
    const projectLabel = notionProjectTitle ?? projectName ?? null;

    const task = await addTodoistTask({
      content,
      ...todoistDueArgs(dueDate && { value: dueDate, isDatetime: dueHasTime }),
      ...(project ? { projectId: project.id } : {}),
      ...(projectLabel ? { labels: [projectLabel.slice(0, 60)] } : {}),
      ...(priority ? { priority: toTodoistApiPriority(priority) } : {}),
    });

    let destination = notionProjectTitle ?? project?.name ?? DEFAULT_QUICK_ADD_PROJECT;
    let warning: string | undefined;
    if (notionProjectPageId) {
      try {
        await pushTodoistTaskToNotion(task.id, notionProjectPageId);
      } catch (e) {
        // The thought is safe in Todoist, which is what counts. Reporting a failure
        // would have it typed a second time. The next reconcile makes the page.
        const error = (e as Error).message;
        await logAudit({
          source: "dashboard",
          op: "quick_add_partial",
          payload: { idempotencyKey, todoistTaskId: task.id },
          error,
        });
        destination = "Todoist";
        warning = `Not in Notion yet: ${error}`;
      }
    } else if (projectName != null && !project) {
      // A typed @mention that matches no project lands the task in the inbox. Losing
      // it would be worse, but say where it went.
      warning = `No Todoist project "${projectName}" — added to Inbox`;
    }

    await logAudit({
      source: "dashboard",
      op: "quick_add_success",
      payload: { idempotencyKey, todoistTaskId: task.id },
    });

    const summary = [`Added to ${destination}`];
    if (dueDate) {
      const day = formatRelativeDay(dueDate);
      summary.push(dueHasTime ? `${day} ${formatTimeWithSuffix(dueDate)}` : day);
    }
    if (priority) summary.push(`p${priority}`);
    return { ok: true, summary: summary.join(" · "), ...(warning ? { warning } : {}) };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "quick_add_error",
      payload: { idempotencyKey },
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

export type CrossPostResult = { ok: true } | { ok: false; error: string };

async function updateTodoistTaskDueViaRest(args: {
  token: string;
  taskId: string;
  payload: { due_date?: string; due_datetime?: string; due_string?: string };
}) {
  let lastError = "Todoist update failed";
  const endpoints = [
    `https://api.todoist.com/api/v1/tasks/${args.taskId}`,
    `https://api.todoist.com/rest/v2/tasks/${args.taskId}`,
  ];

  for (const endpoint of endpoints) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${args.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(args.payload),
        cache: "no-store",
      });

      if (res.ok) return;
      const body = await res.text().catch(() => "");
      lastError = body || `HTTP ${res.status}: ${res.statusText}`;

      // Todoist occasionally returns transient 5xx responses; retry once.
      if (res.status >= 500 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      break;
    }
  }
  throw new Error(lastError);
}

type DueInput = {
  dueDate: string | null;
  dueTime: string | null;
  dueAt: Date | null;
  todoistPayload: { due_date?: string; due_datetime?: string; due_string?: string };
};

function parseDueInput(dueDateInput: string | null, dueTimeInput?: string | null): DueInput {
  const dueDate = dueDateInput?.trim() || null;
  const dueTime = dueTimeInput?.trim() || null;

  if (!dueDate) {
    if (dueTime) throw new Error("Choose a date before setting a time");
    return {
      dueDate: null,
      dueTime: null,
      dueAt: null,
      todoistPayload: { due_string: "no date" },
    };
  }

  if (dueTime) {
    const dueAt = parseDateTimeLocal(dueDate, dueTime);
    if (!dueAt) throw new Error("Invalid date/time");
    return {
      dueDate,
      dueTime,
      dueAt,
      todoistPayload: { due_datetime: dueAt.toISOString() },
    };
  }

  const dueAt = parseDateOnlyLocalStrict(dueDate);
  return {
    dueDate,
    dueTime: null,
    dueAt,
    todoistPayload: { due_date: dueDate },
  };
}

async function patchTodoistDueCache(
  taskId: string,
  due: DueInput,
  /** Set when the write preserved a repeat rule, so the cache keeps it too. */
  keptRecurrence?: RecurrenceSnapshot | null,
) {
  const [task] = await db
    .select({ raw: schema.todoistTasks.raw })
    .from(schema.todoistTasks)
    .where(eq(schema.todoistTasks.id, taskId));
  const raw = asRecord(task?.raw);
  const existingDue = asRecord(raw.due);
  // A preserved rule keeps its natural-language string ("every day 7pm");
  // otherwise the string just echoes the date we set.
  const dueString = keptRecurrence?.ruleString ?? due.dueDate;

  if (due.dueDate) {
    // Todoist API v1 has no `datetime` key — a timed due is a `date` carrying a
    // `T`. Write that shape so the patch matches what the next sync overwrites
    // it with, and keep `datetime` in step for any v2-era reader.
    const nextDue: Record<string, unknown> = {
      ...existingDue,
      date: due.dueTime ? `${due.dueDate}T${due.dueTime}:00` : due.dueDate,
      string: dueString,
    };
    if (keptRecurrence) nextDue.isRecurring = true;
    else if (typeof existingDue.isRecurring === "boolean") {
      nextDue.isRecurring = existingDue.isRecurring;
    }
    if (due.dueTime && due.dueAt) {
      nextDue.datetime = due.dueAt.toISOString();
    } else {
      delete nextDue.datetime;
    }
    raw.due = nextDue;
  } else {
    raw.due = null;
  }

  await db
    .update(schema.todoistTasks)
    .set({
      dueDate: due.dueAt,
      dueString,
      dueIsRecurring: Boolean(keptRecurrence),
      raw,
      updatedAt: new Date(),
    })
    .where(eq(schema.todoistTasks.id, taskId));
}

async function patchNotionDueCache(pageId: string, due: DueInput, dateEnd: Date | null) {
  await db
    .update(schema.notionPages)
    .set({
      dateStart: due.dueAt,
      dateEnd,
      dateIsDatetime: Boolean(due.dueTime),
      updatedAt: new Date(),
    })
    .where(eq(schema.notionPages.id, pageId));
}

/** What there is of a task: a Notion page, a Todoist task, or both. */
type TaskSides = { notionPageId: string | null; todoistTaskId: string | null };

/**
 * Give a task a new due on whichever sides it has, and nothing but the due: a
 * repeating task keeps its rule and a Notion date range keeps its length.
 */
async function writeDue({ todoistTaskId, notionPageId }: TaskSides, due: DueInput): Promise<void> {
  if (todoistTaskId) {
    const token = process.env.TODOIST_TOKEN;
    if (!token) throw new Error("TODOIST_TOKEN missing");
    const [task] = await db
      .select()
      .from(schema.todoistTasks)
      .where(eq(schema.todoistTasks.id, todoistTaskId));
    const recurrence = readRecurrence(task);

    // Moving a repeating task means moving its next occurrence, not replacing
    // the rule — REST can only do the latter, so those go through the Sync API.
    // Clearing the date (no `dueDate`) genuinely does end the repeat, so it
    // stays on the REST path.
    const keepsRule = recurrence.isRecurring && recurrence.ruleString != null;
    if (keepsRule && due.dueDate) {
      await moveTodoistOccurrence({
        token,
        taskId: todoistTaskId,
        to: { dueDate: due.dueDate, dueTime: due.dueTime, dueAt: due.dueAt },
        recurrence,
      });
    } else {
      await updateTodoistTaskDueViaRest({
        token,
        taskId: todoistTaskId,
        payload: due.todoistPayload,
      });
    }
    await syncTodoistTasksByIds([todoistTaskId]).catch(() => {});
    await patchTodoistDueCache(todoistTaskId, due, keepsRule && due.dueDate ? recurrence : null);
  }

  if (notionPageId) {
    const [page] = await db
      .select()
      .from(schema.notionPages)
      .where(eq(schema.notionPages.id, notionPageId));
    const dateEnd =
      page && due.dueAt
        ? rangeEndAfterMove(
            { start: page.dateStart, end: page.dateEnd, isDatetime: page.dateIsDatetime },
            { start: due.dueAt, isDatetime: due.dueTime != null },
          )
        : null;
    await updateNotionTaskDate(
      notionPageId,
      due.dueDate ? { dueDate: due.dueDate, dueTime: due.dueTime, dateEnd } : null,
    );
    await patchNotionDueCache(notionPageId, due, dateEnd);
  }
}

/**
 * What a new day means for a task, coming from a form that knows nothing about
 * times. `null` when it is the day the task already has. Otherwise the task moves
 * to that day and keeps its time.
 */
function dueForDay(day: string | null, current: PairFields["date"]): DueInput | null {
  const dueDate = day?.trim() || null;
  if (dueDate === (current ? formatDateOnlyLocal(current.value) : null)) return null;
  return parseDueInput(dueDate, dueDate && current?.isDatetime ? formatHHMM(current.value) : null);
}

/** The date the dashboard shows for a sub-task. See `notionToSubtask`. */
async function shownDate({ notionPageId, todoistTaskId }: TaskSides): Promise<PairFields["date"]> {
  const [page] = notionPageId
    ? await db.select().from(schema.notionPages).where(eq(schema.notionPages.id, notionPageId))
    : [];
  const [task] = todoistTaskId
    ? await db.select().from(schema.todoistTasks).where(eq(schema.todoistTasks.id, todoistTaskId))
    : [];
  return pickPairDate(
    page ? pairFieldsFromNotion(page).date : null,
    task ? pairFieldsFromTodoist(task).date : null,
  );
}

async function patchNotionTripDatesCache(
  pageId: string,
  dates: { dateStart: Date | null; dateEnd: Date | null },
) {
  await db
    .update(schema.notionPages)
    .set({
      dateStart: dates.dateStart,
      dateEnd: dates.dateEnd,
      dateIsDatetime: false,
      updatedAt: new Date(),
    })
    .where(eq(schema.notionPages.id, pageId));
}

function normalizeOptionalYyyyMmDd(value: string | null | undefined): string | null {
  const t = value?.trim() ?? "";
  return t || null;
}

/**
 * Both sides of a task the dashboard wants to edit, and the link between them. Asking
 * matters: the dashboard may have been drawn before the two were linked.
 */
async function findSides(asked: {
  notionPageId?: string | null;
  todoistTaskId?: string | null;
}): Promise<TaskSides & { linkId: string | null }> {
  const notionPageId = asked.notionPageId?.trim() || null;
  const todoistTaskId = asked.todoistTaskId?.trim() || null;
  if (!notionPageId && !todoistTaskId) throw new Error("Missing task");

  const [link] = await db
    .select()
    .from(schema.taskLinks)
    .where(
      notionPageId
        ? eq(schema.taskLinks.notionPageId, notionPageId)
        : eq(schema.taskLinks.todoistTaskId, todoistTaskId!),
    );
  const sides = {
    linkId: link?.id ?? null,
    notionPageId: notionPageId ?? link?.notionPageId ?? null,
    todoistTaskId: todoistTaskId ?? link?.todoistTaskId ?? null,
  };
  if (sides.notionPageId && !process.env.NOTION_TOKEN) throw new Error("NOTION_TOKEN missing");
  if (sides.todoistTaskId && !process.env.TODOIST_TOKEN) throw new Error("TODOIST_TOKEN missing");
  return sides;
}

/**
 * Take an edit of a project or trip to its Todoist task, if it has one. Waiting for
 * Notion's own webhook would work too, but that can take a minute, or get lost.
 *
 * A failure is logged where it happens and retried by the next pass. The edit itself
 * went through.
 */
async function mirrorProjectEdit(notionPageId: string) {
  if (!process.env.TODOIST_TOKEN) return;
  await mirrorTodoistFromNotion(notionPageId).catch(() => {});
}

export async function pushNotionTaskToTodoistAction(notionPageId: string): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!notionPageId) return { ok: false, error: "Missing Notion page" };
  if (!process.env.TODOIST_TOKEN) return { ok: false, error: "TODOIST_TOKEN missing" };
  try {
    await pushNotionPageToTodoist(notionPageId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function pushTodoistTaskToNotionAction(args: {
  todoistTaskId: string;
  notionParentPageId: string;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.todoistTaskId || !args.notionParentPageId) {
    return { ok: false, error: "Missing task or parent" };
  }
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };
  try {
    await pushTodoistTaskToNotion(args.todoistTaskId, args.notionParentPageId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function moveTaskToProjectAction(args: {
  notionPageId: string | null;
  todoistTaskId: string | null;
  source: "notion" | "todoist" | "both";
  currentParentPageId: string | null;
  targetParentPageId: string;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.targetParentPageId) return { ok: false, error: "Missing target project" };

  if (args.currentParentPageId === args.targetParentPageId) {
    return { ok: true };
  }

  if (args.source === "todoist") {
    if (!args.todoistTaskId) return { ok: false, error: "Missing Todoist task" };
    if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };
    try {
      await pushTodoistTaskToNotion(args.todoistTaskId, args.targetParentPageId);
      await logAudit({ source: "dashboard", op: "move_task_to_project", payload: args });
      return { ok: true };
    } catch (e) {
      await logAudit({
        source: "dashboard",
        op: "move_task_to_project_error",
        payload: args,
        error: (e as Error).message,
      });
      return { ok: false, error: (e as Error).message };
    }
  }

  if (!args.notionPageId) return { ok: false, error: "Missing Notion page" };
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    await whileMoving(args.notionPageId, () =>
      updateNotionTaskParent(args.notionPageId!, args.targetParentPageId),
    );
    await logAudit({ source: "dashboard", op: "move_task_to_project", payload: args });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "move_task_to_project_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Keep the refile pass (`project-refile.ts`) away from a task whose page is on its way
 * to another project. It would go by the project that the page is leaving.
 */
async function whileMoving(notionPageId: string, move: () => Promise<void>) {
  const link = eq(schema.taskLinks.notionPageId, notionPageId);
  // Leaves a "todoist" mark alone: that one says a tick is being passed on.
  await db
    .update(schema.taskLinks)
    .set({ pendingOrigin: "dashboard" })
    .where(and(link, isNull(schema.taskLinks.pendingOrigin)));
  try {
    await move();
  } finally {
    await db
      .update(schema.taskLinks)
      .set({ pendingOrigin: null })
      .where(and(link, eq(schema.taskLinks.pendingOrigin, "dashboard")));
  }
}

// Toggle a task's done state. Updates Todoist + Notion APIs, linked mirrors, cache.
// `rolledForward`: it repeats, so ticking it moved it to its next date, still open.
export async function toggleTaskDoneAction(args: {
  notionPageId: string | null;
  todoistTaskId: string | null;
  done: boolean;
}) {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" } as const;

  if (args.notionPageId && !process.env.NOTION_TOKEN) {
    return { ok: false, error: "NOTION_TOKEN missing" } as const;
  }
  if (args.todoistTaskId && !process.env.TODOIST_TOKEN) {
    return { ok: false, error: "TODOIST_TOKEN missing" } as const;
  }

  try {
    const { rolledForward } = await applyDashboardToggle(args);
    return { ok: true, rolledForward } as const;
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "toggle_task_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message } as const;
  }
}

export async function setProjectFocusAction(args: {
  notionPageId: string;
  focus: "Yes" | "No";
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionPageId) return { ok: false, error: "Missing Notion page" };
  if (args.focus !== "Yes" && args.focus !== "No") {
    return { ok: false, error: "Invalid focus value" };
  }
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    await updateNotionFocus(args.notionPageId, args.focus);
    await db
      .update(schema.notionPages)
      .set({ focus: args.focus, updatedAt: new Date() })
      .where(eq(schema.notionPages.id, args.notionPageId));
    await logAudit({
      source: "dashboard",
      op: "set_project_focus",
      payload: args,
    });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "set_project_focus_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

export async function setTodoistTaskDueAction(args: {
  todoistTaskId?: string | null;
  notionPageId?: string | null;
  dueDate: string | null;
  dueTime?: string | null;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };

  try {
    const due = parseDueInput(args.dueDate, args.dueTime ?? null);
    const { linkId, ...task } = await findSides(args);
    await writeDue(task, due);
    if (linkId) await settleAfterDashboardEdit(linkId);
    await logAudit({
      source: "dashboard",
      op: "set_task_due",
      payload: { ...task, dueDate: due.dueDate, dueTime: due.dueTime },
    });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "set_task_due_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Add a sub-task to a project, in both apps. If one of them refuses, neither keeps it:
 * the form still holds what was typed, and trying again must not make a second one.
 */
export async function createProjectSubtaskAction(args: {
  notionParentPageId: string;
  title: string;
  dueDate: string | null;
  description?: string | null;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionParentPageId) return { ok: false, error: "Missing project page" };
  if (!args.title.trim()) return { ok: false, error: "Task title is required" };
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };
  if (!process.env.TODOIST_TOKEN) return { ok: false, error: "TODOIST_TOKEN missing" };

  try {
    const description = args.description?.trim();
    const due = args.dueDate
      ? { value: parseDateOnlyLocalStrict(args.dueDate), isDatetime: false }
      : null;
    const task = await addTodoistTask({
      content: args.title.trim(),
      projectId: (await getMirrorProject()).id,
      ...todoistDueArgs(due),
      ...(description ? { description } : {}),
    });
    try {
      await pushTodoistTaskToNotion(task.id, args.notionParentPageId);
    } catch (e) {
      await deleteTodoistTask(task.id).catch(() => {});
      throw e;
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Edit a task's title, description or day, on whichever sides it has. Leave out
 * whatever the user didn't touch: the forms that call this can't show a time of day,
 * so sending the day along with every edit is how times used to get lost.
 */
export async function updateTaskAction(args: {
  notionPageId?: string | null;
  todoistTaskId?: string | null;
  title?: string;
  description?: string;
  /** `YYYY-MM-DD`, or `null` to clear the date. */
  dueDate?: string | null;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  const title = args.title?.trim();
  if (title === "") return { ok: false, error: "Task title is required" };
  const description = args.description?.trim();

  try {
    const { linkId, ...task } = await findSides(args);
    const { notionPageId, todoistTaskId } = task;
    const due = args.dueDate === undefined ? null : dueForDay(args.dueDate, await shownDate(task));

    if (title !== undefined || description !== undefined) {
      if (notionPageId) {
        await updateNotionTodoFields(notionPageId, { title, notes: description });
        await syncNotionEntitiesByIds([notionPageId]);
      }
      if (todoistTaskId) {
        await new TodoistApi(process.env.TODOIST_TOKEN!).updateTask(todoistTaskId, {
          ...(title === undefined ? {} : { content: title }),
          ...(description === undefined ? {} : { description }),
        });
        await syncTodoistTasksByIds([todoistTaskId]).catch(() => {});
      }
    }
    if (due) await writeDue(task, due);
    if (linkId) await settleAfterDashboardEdit(linkId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function createProjectAction(args: {
  title: string;
  categoryId: string | null;
  focus: "Yes" | "No";
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.title.trim()) return { ok: false, error: "Project title is required" };
  if (args.focus !== "Yes" && args.focus !== "No") {
    return { ok: false, error: "Invalid focus value" };
  }
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    await createNotionProject({
      title: args.title.trim(),
      categoryId: args.categoryId?.trim() || null,
      focus: args.focus,
    });
    await logAudit({ source: "dashboard", op: "create_project", payload: args });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "create_project_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

export async function createTripAction(args: {
  title: string;
  dateStart: string | null;
  dateEnd: string | null;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.title.trim()) return { ok: false, error: "Trip title is required" };

  const dateStart = normalizeOptionalYyyyMmDd(args.dateStart);
  const dateEnd = normalizeOptionalYyyyMmDd(args.dateEnd);
  if (dateEnd && !dateStart) return { ok: false, error: "End date requires a start date" };
  if (dateStart && dateEnd) {
    const a = parseDateOnlyLocalStrict(dateStart);
    const b = parseDateOnlyLocalStrict(dateEnd);
    if (b.getTime() < a.getTime()) {
      return { ok: false, error: "End date must be on or after start date" };
    }
  }

  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    const categories = await db.select().from(schema.notionCategories);
    const travel = categories.find((c) => isTravelEventsCategory(c.title));
    if (!travel) return { ok: false, error: "Travel/Events category not found" };

    await createNotionProject({
      title: args.title.trim(),
      categoryId: travel.id,
      focus: "No",
      dateStart,
      dateEnd,
    });
    await logAudit({ source: "dashboard", op: "create_trip", payload: args });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "create_trip_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

export async function setTripDatesAction(args: {
  notionPageId: string;
  dateStart: string | null;
  dateEnd: string | null;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionPageId?.trim()) return { ok: false, error: "Missing Notion page" };

  const dateStart = normalizeOptionalYyyyMmDd(args.dateStart);
  const dateEnd = normalizeOptionalYyyyMmDd(args.dateEnd);
  if (dateEnd && !dateStart) return { ok: false, error: "End date requires a start date" };
  if (dateStart && dateEnd) {
    const a = parseDateOnlyLocalStrict(dateStart);
    const b = parseDateOnlyLocalStrict(dateEnd);
    if (b.getTime() < a.getTime()) {
      return { ok: false, error: "End date must be on or after start date" };
    }
  }

  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    await updateNotionTripDates(args.notionPageId, { dateStart, dateEnd });

    await patchNotionTripDatesCache(args.notionPageId, {
      dateStart: dateStart ? parseDateOnlyLocalStrict(dateStart) : null,
      dateEnd: dateEnd ? parseDateOnlyLocalStrict(dateEnd) : null,
    });
    await mirrorProjectEdit(args.notionPageId);

    await logAudit({ source: "dashboard", op: "set_trip_dates", payload: args });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "set_trip_dates_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Delete a trip: move its Notion page to the trash and hide it locally at once.
 * Refuses anything outside the Travel/Events category, so a stale or forged page
 * id can't trash a project through the trips UI.
 *
 * A trip linked to a Todoist task is mirrored through `mirrorTodoistFromNotion`,
 * which closes the Todoist task for an archived page. Sub-tasks are separate
 * Notion pages and are left alone; they stay restorable together with the trip.
 */
export async function deleteTripAction(args: { notionPageId: string }): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionPageId?.trim()) return { ok: false, error: "Missing Notion page" };
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    const [row] = await db
      .select({ categoryTitle: schema.notionCategories.title })
      .from(schema.notionPages)
      .leftJoin(
        schema.notionCategories,
        eq(schema.notionPages.categoryId, schema.notionCategories.id),
      )
      .where(eq(schema.notionPages.id, args.notionPageId));
    if (!row) return { ok: false, error: "Trip not found" };
    if (!isTravelEventsCategory(row.categoryTitle)) {
      return { ok: false, error: "Only trips can be deleted here" };
    }

    await trashNotionPage(args.notionPageId);
    await db
      .update(schema.notionPages)
      .set({ archived: true, updatedAt: new Date() })
      .where(eq(schema.notionPages.id, args.notionPageId));

    await mirrorProjectEdit(args.notionPageId);

    await logAudit({ source: "dashboard", op: "delete_trip", payload: args });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "delete_trip_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

export async function setProjectStatusAction(args: {
  notionPageId: string;
  status: "Not started" | "In progress" | "Done";
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionPageId) return { ok: false, error: "Missing Notion page" };
  if (!["Not started", "In progress", "Done"].includes(args.status)) {
    return { ok: false, error: "Invalid status" };
  }
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    await updateNotionTodoStatus(args.notionPageId, args.status);
    await db
      .update(schema.notionPages)
      .set({ status: args.status, updatedAt: new Date() })
      .where(eq(schema.notionPages.id, args.notionPageId));

    await mirrorProjectEdit(args.notionPageId);

    await logAudit({
      source: "dashboard",
      op: "set_project_status",
      payload: args,
    });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "set_project_status_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Rename a project row. The Trips view uses it so a trip whose plans changed can
 * be repurposed in place — name, dates and sub-tasks — instead of deleted and
 * re-added.
 *
 * Unlike the next step below, the title is a mirrored field, and a project row can
 * have a Todoist task of its own (a dated trip that was added to Todoist, or an
 * approved title match).
 */
export async function setProjectTitleAction(args: {
  notionPageId: string;
  title: string;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionPageId) return { ok: false, error: "Missing Notion page" };
  const title = args.title.trim();
  if (!title) return { ok: false, error: "Name is required" };
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  try {
    await updateNotionTodoFields(args.notionPageId, { title });
    await db
      .update(schema.notionPages)
      .set({ title, updatedAt: new Date() })
      .where(eq(schema.notionPages.id, args.notionPageId));

    await mirrorProjectEdit(args.notionPageId);

    await logAudit({ source: "dashboard", op: "set_project_title", payload: args });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "set_project_title_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

/** Max length accepted for a project's one-line next step. */
const KEY_NEXT_STEP_MAX = 200;

/**
 * Set (or clear) a project's "Key Next Step" — the one-line status shown under
 * each project row, written either by hand here or by Claude via the Notion MCP.
 *
 * No Todoist mirror: the next step is not one of the fields a pair shares
 * (`PairFields` in sync/mappings.ts).
 */
export async function setProjectKeyNextStepAction(args: {
  notionPageId: string;
  keyNextStep: string;
}): Promise<CrossPostResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  if (!args.notionPageId) return { ok: false, error: "Missing Notion page" };
  if (!process.env.NOTION_TOKEN) return { ok: false, error: "NOTION_TOKEN missing" };

  const value = args.keyNextStep.trim();
  if (value.length > KEY_NEXT_STEP_MAX) {
    return { ok: false, error: `Keep it under ${KEY_NEXT_STEP_MAX} characters` };
  }

  try {
    await updateNotionTodoFields(args.notionPageId, { keyNextStep: value });
    await db
      .update(schema.notionPages)
      .set({ keyNextStep: value || null, updatedAt: new Date() })
      .where(eq(schema.notionPages.id, args.notionPageId));

    await logAudit({
      source: "dashboard",
      op: "set_project_key_next_step",
      payload: args,
    });
    return { ok: true };
  } catch (e) {
    await logAudit({
      source: "dashboard",
      op: "set_project_key_next_step_error",
      payload: args,
      error: (e as Error).message,
    });
    return { ok: false, error: (e as Error).message };
  }
}

export type ReconcileResult =
  | ({ ok: true } & ReconcileSummary)
  | { ok: false; error: string };

/** Manual "reconcile sync" trigger from the dashboard. */
export async function reconcileSyncAction(): Promise<ReconcileResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Not signed in" };
  try {
    const summary = await reconcileAllLinks();
    return { ok: true, ...summary };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
