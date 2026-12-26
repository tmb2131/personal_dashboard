import { and, between, eq, gt, gte, inArray, isNull, lte, ne, or } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { eventsByDay, type DayGroupedEvents } from "@/lib/calendar-days";
import {
  db,
  gcalEventColumns,
  notionCategoryColumns,
  notionPageColumns,
  schema,
  todoistProjectColumns,
  todoistTaskColumns,
} from "@/lib/db";
import { bySoonest, dueSortMs, nextSubtask } from "@/lib/subtask-order";
import { isTravelEventsCategory, makeDayBuckets } from "@/lib/utils";
import { localTimeZone } from "@/lib/wall-clock";
import {
  parseTodoistDue,
  todoistDueHasTime as todoistDueHasTimeOf,
  type TodoistDueLike,
} from "@/lib/todoist-due";
import { getDataVersion } from "@/lib/sync/data-version";
import { pairFieldsFromNotion, pairFieldsFromTodoist, pickPairDate } from "@/lib/sync/mappings";
import {
  collectRecurringProjectIds,
  normalizeProjectName,
  TODOIST_INBOX_FLAGS,
  TODOIST_INBOX_PROJECT_NAME,
} from "@/lib/sync/todoist-projects";
import type { NotionPage, TodoistTask } from "@/lib/sync/mappings";

type TodoistProject = InferSelectModel<typeof schema.todoistProjects>;

export type Subtask = {
  key: string;
  title: string;
  description: string | null;
  status: NotionPage["status"] | null;
  done: boolean;
  date: Date | null;
  dateHasTime: boolean;
  priority: NotionPage["priority"] | null;
  source: "notion" | "todoist" | "both";
  notionPageId: string | null;
  todoistTaskId: string | null;
  inProgress: boolean;
  /** The Notion project it is filed under, if any */
  projectId: string | null;
  projectTitle: string | null;
  /** That project's category or, for a task that only Todoist has, its project there */
  categoryTitle: string | null;
  /** Todoist task from the Recurring project folder; hidden from Today by default, reveal via toggle */
  hasRecurringTag: boolean;
  /**
   * Whether it has a repeat rule in Todoist ("every day at 7pm"). Distinct from
   * `hasRecurringTag`, which is only about the project folder. A new date moves
   * just the next occurrence, and the time belongs to the rule, so the lists
   * don't offer to change that.
   */
  dueIsRecurring: boolean;
  /**
   * Whole days the task has slipped past its date (≥ 1), or null when it is
   * not overdue.
   */
  overdueDays: number | null;
  /**
   * Row's last write time. Neither cache stores a completion timestamp, so this
   * stands in for "completed today" — both the dashboard toggle and the Todoist
   * sync bump it when `done`/`checked` flips.
   */
  updatedAt: Date | null;
};

export type Project = {
  id: string;
  title: string;
  status: NotionPage["status"] | null;
  focus: NotionPage["focus"] | null;
  tripStatus: NotionPage["tripStatus"] | null;
  isLifeArea: boolean;
  categoryId: string | null;
  categoryTitle: string | null;
  dateStart: Date | null;
  dateEnd: Date | null;
  keyNextStep: string | null;
  notes: string | null;
  /** The open ones, and what was finished or due today. */
  subtasks: Subtask[];
  openSubtasks: number;
  daysSinceUpdate: number | null;
};

export type ProjectGroups = {
  focus: Project[];
  nonFocus: Project[];
  all: Project[];
};

/**
 * One Notion category with the open projects filed under it. The category layer
 * already exists in Notion (e.g. "Nilan" holds `OCI`, `Valaikappu`, …), so this
 * is a regrouping of `ProjectGroups.all` rather than a separate hierarchy.
 */
export type CategoryGroup = {
  /** `null` for the synthetic "Uncategorized" bucket. */
  id: string | null;
  title: string;
  projects: Project[];
  /** Sum of open sub-tasks across `projects`, for the collapsed header count. */
  openSubtasks: number;
};

export type SourceKey = "notion" | "todoist" | "gcal";

export type SourceHealth = {
  lastSyncAt: Date | null;
};

export type DashboardMeta = {
  /** Open tasks due today excluding Recurring project-folder tasks (default overview) */
  todayOpenCount: number;
  /** Open Recurring project-folder tasks due today (add to hero count when toggle is on) */
  todayOpenRecurringCount: number;
  /** Open overdue tasks excluding Recurring project-folder tasks */
  overdueOpenCount: number;
  /** Open overdue Recurring project-folder tasks (add to hero count when toggle is on) */
  overdueOpenRecurringCount: number;
  /** Events today that have a time; a birthday is no meeting */
  todayMeetingCount: number;
  nextEvent: { summary: string; start: Date } | null;
  sources: Record<SourceKey, SourceHealth>;
  /** When Notion and Todoist were last compared in full, which should be every night. */
  reconciledAt: Date | null;
};

export type DashboardData = {
  now: Date;
  /** The clock the dates here are meant for; see `@/lib/wall-clock`. */
  timeZone: string;
  todayTasks: Subtask[];
  /** Open tasks whose date is in the past, oldest first */
  overdueTasks: Subtask[];
  personalTasks: Subtask[];
  next7DaysTasks: Subtask[];
  /** Top-level Notion "Task name" rows for choosing a parent when posting Todoist → Notion. */
  notionProjectPicklist: { id: string; title: string }[];
  /** Active Notion categories (relation target) for the "+ New project" form. */
  notionCategoryPicklist: { id: string; title: string }[];
  next3Days: DayGroupedEvents[];
  projects: ProjectGroups;
  /** `projects.all` regrouped by Notion category, for the Categories view. */
  projectsByCategory: CategoryGroup[];
  upcomingTrips: Project[];
  datelessTrips: Project[];
  lifeAreas: Project[];
  meta: DashboardMeta;
  /** What `getDataVersion` said. An open page redraws once it says something else. */
  dataVersion: string;
  isEmpty: boolean;
};

function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function endOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}
function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function dateInRange(date: Date | null, start: Date, end: Date) {
  return Boolean(date && date >= start && date <= end);
}

function normalizedTitle(title: string | null | undefined): string | null {
  const v = (title ?? "").trim();
  if (!v || v === "0" || v === "(untitled)") return null;
  return v;
}

function todoistRawDue(t: TodoistTask): TodoistDueLike {
  const raw = t.raw as { due?: TodoistDueLike } | null;
  return raw?.due ?? null;
}

function todoistDueDate(t: TodoistTask): Date | null {
  return t.dueDate ?? parseTodoistDue(todoistRawDue(t));
}

function todoistDueHasTime(t: TodoistTask): boolean {
  return todoistDueHasTimeOf(todoistRawDue(t));
}

function isTodoistInboxProject(project: TodoistProject): boolean {
  const raw = project.raw as Record<string, unknown> | null;
  return (
    normalizeProjectName(project.name) === TODOIST_INBOX_PROJECT_NAME ||
    TODOIST_INBOX_FLAGS.some((flag) => raw?.[flag] === true)
  );
}

function todoistPriorityToNotion(priority: number): NotionPage["priority"] | null {
  return priority === 4 ? "High" : priority === 3 ? "Medium" : priority === 2 ? "Low" : null;
}

const PRIORITIES = ["High", "Medium", "Low"];

function priorityRank({ priority }: Subtask): number {
  return priority ? PRIORITIES.indexOf(priority) : PRIORITIES.length;
}

/** When the next step of a project is due: of the one named in Notion, if it is a sub-task. */
function nextStepDueMs(p: Project): number {
  const named = p.keyNextStep
    ? p.subtasks.find((s) => !s.done && s.date && s.title === p.keyNextStep)
    : undefined;
  return dueSortMs((named ?? nextSubtask(p.subtasks))?.date ?? null);
}

function sortProjectsByNextStepDue(a: Project, b: Project): number {
  const at = nextStepDueMs(a);
  const bt = nextStepDueMs(b);
  if (at !== bt) return at - bt;
  const ad = a.daysSinceUpdate ?? 999;
  const bd = b.daysSinceUpdate ?? 999;
  if (ad !== bd) return ad - bd;
  return b.openSubtasks - a.openSubtasks || a.title.localeCompare(b.title);
}

/**
 * Which pages, tasks and links the dashboard needs.
 *
 * Finished tasks stay in the database, apart from those finished or due today: no
 * list shows any other. There are more of them every day, and all of them used to
 * come along with every page load, and then on to the browser.
 *
 * The other half of anything that is shown comes along whatever its state, because
 * the two halves of a task are only right together.
 */
function rowsToShow(todayStart: Date, todayEnd: Date) {
  const { notionPages: page, todoistTasks: task, taskLinks: link } = schema;
  const byItself = {
    page: and(
      eq(page.archived, false),
      or(
        isNull(page.status),
        ne(page.status, "Done"),
        gte(page.updatedAt, todayStart),
        between(page.dateStart, todayStart, todayEnd),
        // Projects, trips and whatever else has tasks under it, for their titles.
        isNull(page.parentId),
        inArray(page.id, db.select({ id: page.parentId }).from(page)),
      ),
    ),
    task: or(
      eq(task.checked, false),
      gte(task.updatedAt, todayStart),
      between(task.dueDate, todayStart, todayEnd),
    ),
  };
  const links = or(
    inArray(link.notionPageId, db.select({ id: page.id }).from(page).where(byItself.page)),
    inArray(link.todoistTaskId, db.select({ id: task.id }).from(task).where(byItself.task)),
  );
  const linkedPages = db.select({ id: link.notionPageId }).from(link).where(links);
  const linkedTasks = db.select({ id: link.todoistTaskId }).from(link).where(links);
  return {
    pages: and(eq(page.archived, false), or(byItself.page, inArray(page.id, linkedPages))),
    tasks: or(byItself.task, inArray(task.id, linkedTasks)),
    links,
  };
}

export async function loadDashboard(now = new Date()): Promise<DashboardData> {
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);
  const tomorrowStart = startOfDay(addDays(now, 1));
  const next7DaysEnd = endOfDay(addDays(now, 7));
  const horizon = endOfDay(addDays(now, 2));

  // Read first. A change that lands in between then costs one redraw too many. The
  // other way round, this would already count it, and the page would never show it.
  const dataVersion = await getDataVersion();
  const shown = rowsToShow(todayStart, todayEnd);
  const [
    events,
    pages,
    categories,
    tasks,
    links,
    todoistProjects,
    syncRows,
  ] = await Promise.all([
    // Everything that touches the coming days, so also what began before them.
    db
      .select(gcalEventColumns)
      .from(schema.gcalEvents)
      .where(
        and(
          lte(schema.gcalEvents.start, horizon),
          or(gte(schema.gcalEvents.start, todayStart), gt(schema.gcalEvents.end, todayStart)),
        ),
      ),
    db.select(notionPageColumns).from(schema.notionPages).where(shown.pages),
    db.select(notionCategoryColumns).from(schema.notionCategories),
    db.select(todoistTaskColumns).from(schema.todoistTasks).where(shown.tasks),
    db
      .select({
        notionPageId: schema.taskLinks.notionPageId,
        todoistTaskId: schema.taskLinks.todoistTaskId,
      })
      .from(schema.taskLinks)
      .where(shown.links),
    db.select(todoistProjectColumns).from(schema.todoistProjects),
    db.select().from(schema.syncState),
  ]);
  // Whichever ran most recently. `lastIncrementalAt ?? lastFullSyncAt` would
  // pin a source to an old incremental timestamp forever, because the window
  // sync writes only lastFullSyncAt — a calendar syncing fine every few hours
  // still reported "77d ago".
  const latestSyncOf = (s: { lastIncrementalAt: Date | null; lastFullSyncAt: Date | null }) => {
    const stamps = [s.lastIncrementalAt, s.lastFullSyncAt].filter((d): d is Date => Boolean(d));
    return stamps.length > 0
      ? new Date(Math.max(...stamps.map((d) => d.getTime())))
      : null;
  };

  function pickSyncFor(predicate: (source: string) => boolean): Date | null {
    return (
      syncRows
        .filter((s) => predicate(s.source))
        .map(latestSyncOf)
        .filter((d): d is Date => Boolean(d))
        .sort((a, b) => b.getTime() - a.getTime())[0] ?? null
    );
  }
  const sources: DashboardMeta["sources"] = {
    notion: { lastSyncAt: pickSyncFor((s) => s === "notion") },
    todoist: { lastSyncAt: pickSyncFor((s) => s === "todoist") },
    gcal: { lastSyncAt: pickSyncFor((s) => s === "gcal" || s.startsWith("gcal:")) },
  };

  const reconciledAt = syncRows.find((s) => s.source === "reconcile")?.lastFullSyncAt ?? null;

  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const todoistProjectById = new Map(todoistProjects.map((p) => [p.id, p]));
  const recurringProjectIds = collectRecurringProjectIds(todoistProjects);
  const isRecurringProjectTask = (projectId: string | null | undefined): boolean =>
    Boolean(projectId && recurringProjectIds.has(projectId));
  const linkByNotion = new Map(links.map((l) => [l.notionPageId, l]));
  const linkByTodoist = new Map(links.map((l) => [l.todoistTaskId, l]));
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));

  function overdueDaysFor(date: Date | null): number | null {
    if (!date || date.getTime() >= todayStart.getTime()) return null;
    return Math.max(
      1,
      Math.round((todayStart.getTime() - startOfDay(date).getTime()) / 86_400_000),
    );
  }

  // Project = top-level "Task name" row (no parent task)
  // Subtask = row linked via "Parent task" (sub-item)
  const projectPages = pages.filter((p) => !p.ignore && !p.parentId);
  const notionProjectPicklist = projectPages
    .filter((p) => !p.archived && p.status !== "Done" && p.focus !== "Life Area")
    .map((p) => ({ id: p.id, title: p.title }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const notionCategoryPicklist = categories
    .filter((c) => !c.archived && c.title && c.title !== "(untitled)")
    .map((c) => ({ id: c.id, title: c.title }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const subtaskPages = pages.filter((p) => !p.ignore && Boolean(p.parentId));

  const subtasksByParent = new Map<string, Subtask[]>();

  function notionToSubtask(p: NotionPage, parentProject: NotionPage | undefined): Subtask {
    const link = linkByNotion.get(p.id);
    const matched = link ? taskById.get(link.todoistTaskId) : undefined;
    const cat = parentProject?.categoryId
      ? categoryById.get(parentProject.categoryId)
      : p.categoryId
        ? categoryById.get(p.categoryId)
        : undefined;
    const due = pickPairDate(
      pairFieldsFromNotion(p).date,
      matched ? pairFieldsFromTodoist(matched).date : null,
    );
    const date = due?.value ?? null;
    return {
      key: `n:${p.id}`,
      title: p.title,
      description: p.notes ?? matched?.description ?? null,
      status: p.status,
      done: p.status === "Done" || Boolean(matched?.checked),
      date,
      dateHasTime: due?.isDatetime ?? false,
      priority: p.priority ?? null,
      source: matched ? "both" : "notion",
      notionPageId: p.id,
      todoistTaskId: matched?.id ?? null,
      inProgress: p.status === "In progress" || (matched?.labels.includes("in-progress") ?? false),
      projectId: parentProject?.id ?? null,
      projectTitle: parentProject?.title ?? null,
      categoryTitle: cat?.title ?? null,
      hasRecurringTag: isRecurringProjectTask(matched?.projectId),
      dueIsRecurring: Boolean(matched?.dueIsRecurring),
      overdueDays: overdueDaysFor(date),
      updatedAt: p.updatedAt ?? null,
    };
  }

  /** A task as Todoist has it, for one that no Notion sub-task stands for. */
  function todoistToSubtask(t: TodoistTask): Subtask {
    const link = linkByTodoist.get(t.id);
    const parentId = link ? pageById.get(link.notionPageId)?.parentId : null;
    const date = todoistDueDate(t);
    return {
      key: `t:${t.id}`,
      title: t.content,
      description: t.description ?? null,
      status: t.checked ? "Done" : "Not started",
      done: t.checked,
      date,
      dateHasTime: todoistDueHasTime(t),
      priority: todoistPriorityToNotion(t.priority),
      source: link ? "both" : "todoist",
      notionPageId: link?.notionPageId ?? null,
      todoistTaskId: t.id,
      inProgress: !t.checked && t.labels.includes("in-progress"),
      projectId: parentId ?? null,
      projectTitle: (parentId && pageById.get(parentId)?.title) || null,
      categoryTitle: (t.projectId && todoistProjectById.get(t.projectId)?.name) || null,
      hasRecurringTag: isRecurringProjectTask(t.projectId),
      dueIsRecurring: Boolean(t.dueIsRecurring),
      overdueDays: t.checked ? null : overdueDaysFor(date),
      updatedAt: t.updatedAt ?? null,
    };
  }

  for (const p of subtaskPages) {
    const parent = p.parentId ? pageById.get(p.parentId) : undefined;
    const sub = notionToSubtask(p, parent);
    if (p.parentId) {
      const arr = subtasksByParent.get(p.parentId) ?? [];
      arr.push(sub);
      subtasksByParent.set(p.parentId, arr);
    }
  }

  function buildProject(p: NotionPage): Project {
    const subs = subtasksByParent.get(p.id) ?? [];
    const cat = p.categoryId ? categoryById.get(p.categoryId) : undefined;
    const parentTitle = p.parentId ? pageById.get(p.parentId)?.title : null;
    const resolvedTitle =
      normalizedTitle(p.title) ??
      normalizedTitle(parentTitle) ??
      normalizedTitle(cat?.title) ??
      p.title;
    const days = p.updatedAt
      ? Math.max(0, Math.floor((now.getTime() - p.updatedAt.getTime()) / 86_400_000))
      : null;
    return {
      id: p.id,
      title: resolvedTitle,
      status: p.status,
      focus: p.focus,
      tripStatus: p.tripStatus,
      isLifeArea: p.focus === "Life Area",
      categoryId: p.categoryId,
      categoryTitle: cat?.title ?? null,
      dateStart: p.dateStart,
      dateEnd: p.dateEnd,
      keyNextStep: p.keyNextStep,
      notes: p.notes,
      subtasks: subs,
      openSubtasks: subs.filter((s) => !s.done).length,
      daysSinceUpdate: days,
    };
  }

  const allProjects = projectPages.map(buildProject);

  // ----- Today's tasks: sub-tasks (any project) due today, plus orphan Todoist
  const todayTasks: Subtask[] = [];
  const overdueTasks: Subtask[] = [];
  const personalProjectIds = new Set(
    todoistProjects
      .filter((p) => normalizeProjectName(p.name) === "personal" || isTodoistInboxProject(p))
      .map((p) => p.id),
  );
  const personalTasks: Subtask[] = [];
  const next7DaysTasks: Subtask[] = [];
  // Finished today, so it belongs in the Done group rather than vanishing —
  // see Subtask.updatedAt for why that timestamp stands in for completion time.
  const completedToday = (s: Subtask) =>
    s.done && Boolean(s.updatedAt && s.updatedAt.getTime() >= todayStart.getTime());

  for (const proj of allProjects) {
    for (const s of proj.subtasks) {
      if (dateInRange(s.date, todayStart, todayEnd)) {
        todayTasks.push(s);
      } else if (!s.done && s.overdueDays != null) {
        overdueTasks.push(s);
      } else if (s.overdueDays != null && completedToday(s)) {
        // Was overdue, ticked off today.
        todayTasks.push(s);
      } else if (
        !s.done &&
        !s.hasRecurringTag &&
        dateInRange(s.date, tomorrowStart, next7DaysEnd)
      ) {
        next7DaysTasks.push(s);
      }
    }
  }
  const openIn = (...lists: Subtask[][]) =>
    new Set(lists.flat().flatMap((s) => (!s.done && s.todoistTaskId ? [s.todoistTaskId] : [])));
  const shownAsDue = openIn(todayTasks, overdueTasks);
  const shownAsUpcoming = openIn(next7DaysTasks);
  // Direct Todoist rows. A linked task is usually shown by its Notion sub-task
  // already; it gets a row here when that one is behind, or when its page is a
  // project of its own, which is nobody's sub-task.
  for (const t of tasks) {
    const linked = linkByTodoist.has(t.id);
    const task = todoistToSubtask(t);
    const isDueToday = dateInRange(task.date, todayStart, todayEnd);

    // Overdue personal tasks surface in the Overdue block instead, mirroring
    // how due-today personal tasks only appear under Today.
    if (
      !task.done &&
      t.projectId &&
      personalProjectIds.has(t.projectId) &&
      !isDueToday &&
      task.overdueDays == null
    ) {
      personalTasks.push(task);
    }

    if (!task.date || (linked && (task.done || shownAsDue.has(t.id)))) continue;

    if (isDueToday) {
      todayTasks.push(task);
    } else if (task.overdueDays != null) {
      overdueTasks.push(task);
    } else if (overdueDaysFor(task.date) != null && completedToday(task)) {
      // Was overdue, ticked off today: keep it visible in the Done group.
      todayTasks.push(task);
    } else if (
      !task.done &&
      !task.hasRecurringTag &&
      !shownAsUpcoming.has(t.id) &&
      dateInRange(task.date, tomorrowStart, next7DaysEnd)
    ) {
      next7DaysTasks.push(task);
    }
  }
  overdueTasks.sort(bySoonest);
  // Most of a day's tasks have no time, so the priority decides among them, and then
  // the project, which keeps its tasks together. The title settles the rest. Without
  // it a task would jump down the list on every edit, because that is where the
  // database puts a row that was written last.
  todayTasks.sort(
    (a, b) =>
      Number(a.done) - Number(b.done) ||
      dueSortMs(a.date) - dueSortMs(b.date) ||
      priorityRank(a) - priorityRank(b) ||
      Number(a.projectTitle === null) - Number(b.projectTitle === null) ||
      (a.projectTitle ?? "").localeCompare(b.projectTitle ?? "") ||
      a.title.localeCompare(b.title),
  );
  personalTasks.sort(bySoonest);
  next7DaysTasks.sort(bySoonest);

  const next3Days = eventsByDay(events, makeDayBuckets(now, 3));

  // ----- Project groups
  // Exactly what the Trips view shows. "Anything about travel" would also leave
  // out projects that are in no view at all then.
  const isTrip = (p: Project) => isTravelEventsCategory(p.categoryTitle);
  const isLifeArea = (p: Project) => p.isLifeArea;
  // Skip accidental empty rows in Notion (no title, nothing to do, no notes/next step).
  // The DB still contains them but they're noise on the dashboard.
  const isEmptyShell = (p: Project) =>
    normalizedTitle(p.title) === null &&
    p.subtasks.length === 0 &&
    !p.keyNextStep &&
    !p.notes;

  const nonTripNonArea = allProjects.filter(
    (p) => !isTrip(p) && !isLifeArea(p) && p.status !== "Done" && !isEmptyShell(p),
  );
  const sortedProjects = [...nonTripNonArea].sort(sortProjectsByNextStepDue);

  const projects: ProjectGroups = {
    focus: sortedProjects.filter((p) => p.focus === "Yes"),
    nonFocus: sortedProjects.filter((p) => p.focus !== "Yes"),
    all: sortedProjects,
  };

  // ----- Categories: the same projects, regrouped by their Notion category.
  // Travel/Events is excluded because it holds ~110 rows and already has the
  // dedicated Trips view; a section that size would drown every other category.
  const projectsForCategory = new Map<string | null, Project[]>();
  for (const p of sortedProjects) {
    const key = p.categoryId ?? null;
    const arr = projectsForCategory.get(key) ?? [];
    arr.push(p);
    projectsForCategory.set(key, arr);
  }
  const toCategoryGroup = (
    id: string | null,
    title: string,
    list: Project[],
  ): CategoryGroup => ({
    id,
    title,
    projects: list,
    openSubtasks: list.reduce((sum, p) => sum + p.openSubtasks, 0),
  });
  // Every non-travel category is listed even when it currently has no open
  // projects, so the set of sections stays stable as work comes and goes.
  const listedCategoryIds = new Set<string>();
  const projectsByCategory: CategoryGroup[] = notionCategoryPicklist
    .filter((c) => !isTravelEventsCategory(c.title))
    .map((c) => {
      listedCategoryIds.add(c.id);
      return toCategoryGroup(c.id, c.title, projectsForCategory.get(c.id) ?? []);
    })
    .sort((a, b) => a.title.localeCompare(b.title));
  // Projects whose category is archived (so absent from the picklist) still have
  // to land somewhere — group them under their own stored title.
  const strayGroups = new Map<string, Project[]>();
  for (const [key, list] of projectsForCategory) {
    if (key === null || listedCategoryIds.has(key)) continue;
    const title = list[0]?.categoryTitle ?? "Uncategorized";
    strayGroups.set(title, [...(strayGroups.get(title) ?? []), ...list]);
  }
  for (const [title, list] of [...strayGroups].sort((a, b) => a[0].localeCompare(b[0]))) {
    projectsByCategory.push(toCategoryGroup(null, title, list));
  }
  const uncategorized = projectsForCategory.get(null) ?? [];
  if (uncategorized.length > 0) {
    projectsByCategory.push(toCategoryGroup(null, "Uncategorized", uncategorized));
  }

  // ----- Trips (Travel/Events only; include Done; not over yet)
  const upcomingTrips = allProjects
    .filter(isTrip)
    .filter((p) => {
      const lastDay = p.dateEnd ?? p.dateStart;
      return p.dateStart != null && lastDay != null && lastDay.getTime() >= todayStart.getTime();
    })
    .sort((a, b) => {
      const ad = a.dateStart?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bd = b.dateStart?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return ad - bd || a.title.localeCompare(b.title);
    });

  // ----- Dateless trips (Travel/Events with no start date; exclude Done and empty shells)
  const datelessTrips = allProjects
    .filter(isTrip)
    .filter((p) => p.dateStart == null && p.status !== "Done")
    .filter((p) => normalizedTitle(p.title) !== null)
    .sort((a, b) => {
      if (a.status !== b.status) {
        if (a.status === "In progress") return -1;
        if (b.status === "In progress") return 1;
      }
      return a.title.localeCompare(b.title);
    });

  // ----- Life areas (top-level pages with focus = Life Area)
  const lifeAreas = allProjects
    .filter((p) => p.isLifeArea)
    .sort((a, b) => a.title.localeCompare(b.title));

  // ----- Meta for hero header
  const meetings = next3Days[0].events.filter((e) => !e.allDay);
  const nextMeeting = meetings.find((e) => e.start > now);
  const openDueToday = todayTasks.filter((t) => !t.done);
  const todayOpenRecurringCount = openDueToday.filter((t) => t.hasRecurringTag).length;
  const overdueOpenRecurringCount = overdueTasks.filter((t) => t.hasRecurringTag).length;
  const meta: DashboardMeta = {
    todayOpenCount: openDueToday.length - todayOpenRecurringCount,
    todayOpenRecurringCount,
    overdueOpenCount: overdueTasks.length - overdueOpenRecurringCount,
    overdueOpenRecurringCount,
    todayMeetingCount: meetings.length,
    nextEvent: nextMeeting
      ? { summary: nextMeeting.summary ?? "(untitled)", start: nextMeeting.start }
      : null,
    sources,
    reconciledAt,
  };

  const isEmpty = events.length === 0 && pages.length === 0 && tasks.length === 0;

  return {
    now,
    timeZone: localTimeZone(),
    todayTasks,
    overdueTasks,
    personalTasks,
    next7DaysTasks,
    notionProjectPicklist,
    notionCategoryPicklist,
    next3Days,
    projects,
    projectsByCategory,
    upcomingTrips,
    datelessTrips,
    lifeAreas,
    meta,
    dataVersion,
    isEmpty,
  };
}

export type DashboardLoad =
  | { data: DashboardData }
  /** `needsSetup`: it can't work before someone changes something. Otherwise it may next time. */
  | { data: null; error: string; needsSetup: boolean };

export async function loadDashboardSafe(now = new Date()): Promise<DashboardLoad> {
  try {
    return { data: await loadDashboard(now) };
  } catch (e) {
    const error = rootCause(e);
    return { data: null, error: error.message, needsSetup: isSetupError(error) };
  }
}

/** Drizzle wraps what the database said in an error that quotes the whole query. */
function rootCause(error: unknown): Error {
  let deepest = error as Error;
  while (deepest.cause instanceof Error) deepest = deepest.cause;
  return deepest;
}

/** No database configured, or one whose tables or columns are not there yet. */
function isSetupError(error: Error & { code?: unknown }): boolean {
  return (
    error.message === "DATABASE_URL missing" || error.code === "42P01" || error.code === "42703"
  );
}
