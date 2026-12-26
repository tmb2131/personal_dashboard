import { TodoistApi } from "@doist/todoist-sdk";
import { db, schema } from "@/lib/db";
import { incomingDiffers, takeIncoming } from "@/lib/db/upsert";
import { and, eq, lte, notInArray } from "drizzle-orm";
import { formatDateOnlyLocal } from "@/lib/date-utils";
import { isTodoistNotFound } from "@/lib/sync/link-sync-rules";
import { parseTodoistDue, type TodoistDueLike } from "@/lib/todoist-due";

let _api: TodoistApi | null = null;
function api() {
  if (!_api) _api = new TodoistApi(process.env.TODOIST_TOKEN!);
  return _api;
}

type TodoistTask = {
  id: string;
  projectId?: string | null;
  parentId?: string | null;
  content: string;
  description?: string | null;
  due?: (TodoistDueLike & { string?: string; isRecurring?: boolean }) | null;
  priority: number;
  isCompleted?: boolean;
  checked?: boolean;
  isDeleted?: boolean;
  labels?: string[];
};

type TodoistProject = {
  id: string;
  name: string;
  parentId?: string | null;
  color?: string;
  isArchived?: boolean;
  /** Only on personal projects. */
  inboxProject?: boolean;
};

/** The most Todoist hands out per request. It answers with 50 unless asked for more. */
const PAGE_SIZE = 200;

/** Read a whole list, however many requests that takes. */
async function readAll<T>(
  readPage: (args: { cursor: string | null; limit: number }) => Promise<{
    results: T[];
    nextCursor: string | null;
  }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: { results: T[]; nextCursor: string | null } = await readPage({
      cursor,
      limit: PAGE_SIZE,
    });
    items.push(...page.results);
    // A cursor that does not move would keep this going until the function is cut off.
    cursor = page.nextCursor === cursor ? null : page.nextCursor;
  } while (cursor);
  return items;
}

/** Every project, straight from Todoist. */
export async function fetchTodoistProjects(): Promise<TodoistProject[]> {
  return readAll((args) => api().getProjects(args));
}

async function fetchAllTasks(): Promise<TodoistTask[]> {
  return readAll((args) => api().getTasks(args));
}

/**
 * The project with this name, give or take spaces around it and capitals. A hyphen
 * counts as a space, because that is how a name is typed after an @.
 */
export function findTodoistProject<P extends { name: string }>(
  projects: P[],
  name: string,
): P | undefined {
  const plain = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, " ");
  const want = plain(name);
  return projects.find((p) => plain(p.name) === want);
}

function inboxOf(projects: TodoistProject[]): TodoistProject {
  const inbox = projects.find((p) => p.inboxProject) ?? findTodoistProject(projects, "Inbox");
  if (!inbox) throw new Error("Todoist inbox project not found");
  return inbox;
}

/** Where Todoist files anything that is created without a project of its own. */
export async function getInboxProjectId(): Promise<string> {
  return inboxOf(await fetchTodoistProjects()).id;
}

export async function getTodoistProjectIdByName(name: string): Promise<string> {
  const match = findTodoistProject(await fetchTodoistProjects(), name);
  if (!match) throw new Error(`Todoist project named "${name.trim()}" not found`);
  return match.id;
}

/**
 * Where tasks that belong to a Notion page live in Todoist: a project called
 * "Notion". The dashboard reads the Todoist inbox as the "Personal" list, where a
 * project's sub-tasks do not belong.
 */
export const MIRROR_PROJECT_NAME = "Notion";

/**
 * That project, or the inbox if somebody has renamed or deleted it. Looking it up
 * by name with nothing to fall back on is what broke every write to Todoist when
 * the "Personal" project was deleted.
 */
export function mirrorProjectOf(projects: TodoistProject[]): TodoistProject {
  return findTodoistProject(projects, MIRROR_PROJECT_NAME) ?? inboxOf(projects);
}

export async function getMirrorProject(): Promise<TodoistProject> {
  return mirrorProjectOf(await fetchTodoistProjects());
}

function dueToDate(t: TodoistTask): Date | null {
  return parseTodoistDue(t.due);
}

export function mapTodoistTaskToRow(t: TodoistTask, updatedAt: Date) {
  return {
    id: t.id,
    projectId: t.projectId ?? null,
    parentId: t.parentId ?? null,
    content: t.content,
    description: t.description ?? null,
    dueDate: dueToDate(t),
    dueString: t.due?.string ?? null,
    dueIsRecurring: Boolean(t.due?.isRecurring),
    priority: t.priority ?? 1,
    // A deleted task counts as finished. It looks the same to the poll, which
    // only sees that the task has gone from the list.
    checked: Boolean(t.isCompleted ?? t.checked) || Boolean(t.isDeleted),
    labels: t.labels ?? [],
    raw: t as unknown,
    updatedAt,
  };
}

const tasks = schema.todoistTasks;
const projects = schema.todoistProjects;

/**
 * The columns the dashboard reads. A task in which none of these changed is not
 * written at all.
 *
 * This replaced a `SELECT *` over the whole table that ran on every 30s poll.
 * That read pulled the `raw` jsonb of every task purely to diff it in JS, and
 * was burning the project's entire monthly Neon transfer allowance in days.
 *
 * `raw` is deliberately absent. Todoist's payload carries fields that differ
 * on every poll, so including it would mark every row changed and undo the
 * whole point. The `raw` subtree anything actually reads (`raw.due`) is
 * shadowed by the scalar columns compared here, so a change that matters
 * still lands.
 */
const TASK_CONTENT = {
  projectId: tasks.projectId,
  parentId: tasks.parentId,
  content: tasks.content,
  description: tasks.description,
  dueDate: tasks.dueDate,
  dueString: tasks.dueString,
  dueIsRecurring: tasks.dueIsRecurring,
  priority: tasks.priority,
  checked: tasks.checked,
  labels: tasks.labels,
};

/**
 * Store tasks read from Todoist, and return the ids of those that are new or
 * have changed.
 *
 * Leaving the others unwritten also preserves their `updatedAt`: reconcile
 * tie-breaks conflicts by newer-side-wins, so that column must approximate when
 * the task last changed rather than when it was last read.
 *
 * `readAt` is when the tasks were asked for. A row stored after that came from a
 * webhook or a click that overtook this read, and what it holds is newer.
 */
export async function upsertTodoistTasks(
  rows: ReturnType<typeof mapTodoistTaskToRow>[],
  readAt: Date,
): Promise<string[]> {
  if (!rows.length) return [];
  const changed = await db
    .insert(tasks)
    .values(rows)
    .onConflictDoUpdate({
      target: tasks.id,
      set: takeIncoming({ ...TASK_CONTENT, raw: tasks.raw, updatedAt: tasks.updatedAt }),
      setWhere: and(incomingDiffers(TASK_CONTENT), lte(tasks.updatedAt, readAt)),
    })
    .returning({ id: tasks.id });
  return changed.map((row) => row.id);
}

const PROJECT_CONTENT = {
  name: projects.name,
  parentId: projects.parentId,
  color: projects.color,
  archived: projects.archived,
};

/** Like tasks, written only when something changed: open pages go by that. */
async function upsertProjects(list: TodoistProject[], now: Date) {
  if (!list.length) return;
  await db
    .insert(projects)
    .values(
      list.map((p) => ({
        id: p.id,
        name: p.name,
        parentId: p.parentId ?? null,
        color: p.color ?? null,
        archived: Boolean(p.isArchived),
        raw: p as unknown,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: projects.id,
      set: takeIncoming({ ...PROJECT_CONTENT, raw: projects.raw, updatedAt: projects.updatedAt }),
      setWhere: incomingDiffers(PROJECT_CONTENT),
    });
}

type AddTaskArgs = Parameters<TodoistApi["addTask"]>[0];

/**
 * Create a task and cache it.
 *
 * If it is to get a Notion page as well, make that one second. A webhook about the
 * page can arrive before the two are linked, and by then this task is there for it
 * to find.
 */
export async function addTodoistTask(args: AddTaskArgs) {
  const readAt = new Date();
  const row = mapTodoistTaskToRow(await api().addTask(args), new Date());
  await upsertTodoistTasks([row], readAt);
  return row;
}

/** How to say a due date when creating or updating a task: as a day or as a moment. */
export function todoistDueArgs(
  due: { value: Date; isDatetime: boolean } | null,
): { dueDatetime: string } | { dueDate: string } | Record<string, never> {
  if (!due) return {};
  return due.isDatetime
    ? { dueDatetime: due.value.toISOString() }
    : { dueDate: formatDateOnlyLocal(due.value) };
}

export async function deleteTodoistTask(taskId: string) {
  await api().deleteTask(taskId);
  await deleteTodoistTaskCacheRow(taskId);
}

export type SyncTodoistResult = {
  projects: number;
  tasks: number;
  changedTaskIds: string[];
  completedTaskIds: string[];
};

export async function syncTodoist(): Promise<SyncTodoistResult> {
  const readAt = new Date();
  const [allProjects, openTasks] = await Promise.all([fetchTodoistProjects(), fetchAllTasks()]);
  const now = new Date();

  await upsertProjects(allProjects, now);
  const changedTaskIds = await upsertTodoistTasks(
    openTasks.map((t) => mapTodoistTaskToRow(t, now)),
    readAt,
  );

  // Anything still open locally that the API no longer lists has been completed or
  // deleted. A repeating task isn't among them after a tick: it stays listed, with
  // its next date. A task stored since the list was asked for is no evidence
  // either way, because it may have been added in the meantime.
  // Guarded on a non-empty response: an API hiccup returning zero tasks would
  // otherwise mark the entire table complete and mirror that to Notion.
  const completed = openTasks.length
    ? await db
        .update(tasks)
        .set({ checked: true, updatedAt: now })
        .where(
          and(
            eq(tasks.checked, false),
            lte(tasks.updatedAt, readAt),
            notInArray(
              tasks.id,
              openTasks.map((t) => t.id),
            ),
          ),
        )
        .returning({ id: tasks.id })
    : [];

  await db
    .insert(schema.syncState)
    .values({
      source: "todoist",
      lastFullSyncAt: now,
    })
    .onConflictDoUpdate({
      target: schema.syncState.source,
      set: { lastFullSyncAt: now },
    });

  return {
    projects: allProjects.length,
    tasks: openTasks.length,
    changedTaskIds,
    completedTaskIds: completed.map((row) => row.id),
  };
}

/** Fetch and upsert specific tasks (incremental webhook path). */
export async function syncTodoistTasksByIds(
  taskIds: string[],
  opt?: {
    /** Tasks Todoist has just reported as ticked. */
    assumedCompletedIds?: Set<string>;
  },
) {
  const results = { upserted: 0, assumedComplete: 0, deleted: 0, errors: [] as string[] };

  for (const id of taskIds) {
    try {
      const readAt = new Date();
      const task = await api().getTask(id);
      await upsertTodoistTasks([mapTodoistTaskToRow(task, new Date())], readAt);
      results.upserted++;
    } catch (e) {
      // A ticked task that can't be read back is finished all the same, unless it
      // repeats. Then the tick moved it to its next date, and only Todoist knows
      // which. The next poll finds out.
      const finished = opt?.assumedCompletedIds?.has(id)
        ? await db
            .update(tasks)
            .set({ checked: true, updatedAt: new Date() })
            .where(
              and(eq(tasks.id, id), isTodoistNotFound(e) ? undefined : eq(tasks.dueIsRecurring, false)),
            )
            .returning({ id: tasks.id })
        : [];
      if (finished.length) results.assumedComplete++;
      else results.errors.push(id);
    }
  }

  const now = new Date();
  await db
    .insert(schema.syncState)
    .values({ source: "todoist", lastIncrementalAt: now })
    .onConflictDoUpdate({
      target: schema.syncState.source,
      set: { lastIncrementalAt: now },
    });

  return results;
}

export async function deleteTodoistTaskCacheRow(taskId: string) {
  await db.delete(schema.todoistTasks).where(eq(schema.todoistTasks.id, taskId));
}

/**
 * Fetch and upsert specific projects (incremental webhook path for `project:*`).
 * Avoids the full `syncTodoist()` re-pull on simple renames / archives.
 */
export async function syncTodoistProjectsByIds(projectIds: string[]) {
  const now = new Date();
  const results = { upserted: 0, missing: 0, errors: [] as string[] };

  for (const id of projectIds) {
    try {
      await upsertProjects([await api().getProject(id)], now);
      results.upserted++;
    } catch (e) {
      // Deleted in Todoist.
      if (isTodoistNotFound(e)) {
        await markTodoistProjectArchived(id);
        results.missing++;
      } else {
        results.errors.push(`${id}: ${(e as Error).message}`);
      }
    }
  }

  await db
    .insert(schema.syncState)
    .values({ source: "todoist", lastIncrementalAt: now })
    .onConflictDoUpdate({
      target: schema.syncState.source,
      set: { lastIncrementalAt: now },
    });

  return results;
}

export async function markTodoistProjectArchived(projectId: string) {
  const now = new Date();
  await db
    .update(schema.todoistProjects)
    .set({ archived: true, updatedAt: now })
    .where(eq(schema.todoistProjects.id, projectId));
}
