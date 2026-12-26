import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({
  gcalEvents: [] as unknown[],
  notionPages: [] as unknown[],
  notionCategories: [] as unknown[],
  todoistTasks: [] as unknown[],
  taskLinks: [] as unknown[],
  todoistProjects: [] as unknown[],
  syncState: [] as unknown[],
}));
const database = vi.hoisted(() => ({ failure: null as Error | null }));

vi.mock("@/lib/db", () => {
  function table(name: keyof typeof rows, columns: string[] = []) {
    return Object.fromEntries([
      ["__name", name],
      ...columns.map((column) => [column, `${name}.${column}`]),
    ]);
  }

  // Hands over every row, whatever is asked for. What the queries themselves
  // leave out is tested on a real database, in `dashboard-queries.test.ts`.
  function queryFor(tableName: keyof typeof rows) {
    const builder = {
      where: () => builder,
      orderBy: () => builder,
      then: <TResult1 = unknown[], TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) =>
        (database.failure
          ? Promise.reject(database.failure)
          : Promise.resolve(rows[tableName])
        ).then(onfulfilled, onrejected),
    };
    return builder;
  }

  return {
    db: {
      select: () => ({
        from: (selectedTable: { __name: keyof typeof rows }) => queryFor(selectedTable.__name),
      }),
    },
    schema: {
      gcalEvents: table("gcalEvents", ["start", "end"]),
      notionPages: table("notionPages", ["archived"]),
      notionCategories: table("notionCategories"),
      todoistTasks: table("todoistTasks"),
      taskLinks: table("taskLinks"),
      todoistProjects: table("todoistProjects"),
      syncState: table("syncState"),
    },
    // Column projections that drop `raw`. The fake `select()` ignores its
    // argument and keys off the `from()` table, so these only need to exist.
    gcalEventColumns: {},
    notionPageColumns: {},
    notionCategoryColumns: {},
    todoistProjectColumns: {},
    todoistTaskColumns: {},
  };
});

vi.mock("@/lib/sync/data-version", () => ({
  getDataVersion: () => Promise.resolve("version-of-the-data"),
}));

import { DEFAULT_CALENDAR_IDS } from "./calendars";
import { loadDashboard, loadDashboardSafe } from "./dashboard-data";

function notionPage(overrides: Record<string, unknown>) {
  return {
    id: "notion-page",
    categoryId: null,
    title: "Notion page",
    status: "Not started",
    dateStart: null,
    dateEnd: null,
    dateIsDatetime: false,
    priority: null,
    focus: null,
    tripStatus: null,
    parentId: null,
    keyNextStep: null,
    nextSteps: null,
    notes: null,
    archived: false,
    ignore: false,
    raw: {},
    updatedAt: new Date("2026-05-01T00:00:00.000Z"),
    lastSyncedAt: new Date("2026-05-01T00:00:00.000Z"),
    ...overrides,
  };
}

function todoistTask(overrides: Record<string, unknown>) {
  return {
    id: "todoist-task",
    projectId: "todoist-project",
    parentId: null,
    content: "Todoist task",
    description: null,
    dueDate: null,
    dueString: null,
    dueIsRecurring: false,
    priority: 1,
    checked: false,
    labels: [],
    raw: {},
    updatedAt: new Date("2026-05-01T00:00:00.000Z"),
    ...overrides,
  };
}

function todoistProject(id: string, name: string, parentId: string | null = null) {
  return {
    id,
    name,
    parentId,
    color: null,
    archived: false,
    raw: {},
    updatedAt: new Date("2026-05-01T00:00:00.000Z"),
  };
}

function category(id: string, title: string, archived = false) {
  return { id, title, kind: null, archived };
}

function link(notionPageId: string, todoistTaskId: string) {
  return {
    id: `link-${notionPageId}`,
    notionPageId,
    todoistTaskId,
    createdAt: new Date("2026-05-01T00:00:00.000Z"),
    lastSyncAt: new Date("2026-05-01T00:00:00.000Z"),
    lastSyncHash: "hash",
    pendingOrigin: null,
  };
}

const [TOMS, SRIYAS] = DEFAULT_CALENDAR_IDS;

function calendarEvent(overrides: Record<string, unknown>) {
  return {
    calendarId: TOMS,
    eventId: "event",
    summary: "Event",
    description: null,
    location: null,
    start: at(7, 9),
    end: at(7, 10),
    allDay: false,
    htmlLink: null,
    raw: {},
    ...overrides,
  };
}

/** A moment in May 2026 on the clock that the dashboard runs on. */
const at = (day: number, hour = 0, minute = 0) => new Date(2026, 4, day, hour, minute);

/** Thursday 7 May 2026, ten in the morning. */
const NOW = at(7, 10);

const titles = (items: { title: string }[]) => items.map((item) => item.title);

beforeEach(() => {
  rows.gcalEvents = [];
  rows.notionPages = [];
  rows.notionCategories = [];
  rows.todoistTasks = [];
  rows.taskLinks = [];
  rows.todoistProjects = [];
  rows.syncState = [];
  database.failure = null;
});

describe("loadDashboard", () => {
  it("reports whichever sync ran most recently, not just the incremental one", async () => {
    // The window sync writes only lastFullSyncAt. Reading
    // `lastIncrementalAt ?? lastFullSyncAt` pinned Calendar at a months-old
    // timestamp while it was in fact syncing fine.
    rows.syncState = [
      {
        source: "gcal:me@example.com",
        lastIncrementalAt: new Date("2026-05-14T09:00:00.000Z"),
        lastFullSyncAt: new Date("2026-05-07T07:55:00.000Z"),
        cursor: null,
      },
      {
        source: "gcal:partner@example.com",
        lastIncrementalAt: null,
        lastFullSyncAt: new Date("2026-05-07T07:50:00.000Z"),
        cursor: null,
      },
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    // Newest across both gcal rows wins, whichever column it came from.
    expect(data.meta.sources.gcal.lastSyncAt).toEqual(new Date("2026-05-14T09:00:00.000Z"));

    rows.syncState = [
      {
        source: "gcal:me@example.com",
        lastIncrementalAt: new Date("2026-05-01T09:00:00.000Z"),
        lastFullSyncAt: new Date("2026-05-07T07:55:00.000Z"),
        cursor: "token",
      },
    ];

    const fresher = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(fresher.meta.sources.gcal.lastSyncAt).toEqual(new Date("2026-05-07T07:55:00.000Z"));
  });

  it("carries the version of the data so open tabs can tell when it changes", async () => {
    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(data.dataVersion).toBe("version-of-the-data");
  });

  it("shows an open linked Todoist task due today when the Notion mirror is stale", async () => {
    rows.todoistProjects = [
      todoistProject("recurring", "Recurring"),
      todoistProject("home", "Home", "recurring"),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-riverford",
        projectId: "home",
        content: "Riverford boxes outside",
        dueDate: new Date("2026-05-07T18:00:00.000Z"),
        dueString: "every Thursday at 7pm",
        dueIsRecurring: true,
        checked: false,
        raw: { due: { datetime: "2026-05-07T18:00:00.000Z" } },
      }),
    ];
    rows.notionPages = [
      notionPage({
        id: "home-project",
        title: "Home",
      }),
      notionPage({
        id: "notion-riverford",
        title: "Riverford boxes outside",
        status: "Done",
        dateStart: new Date("2026-05-06T18:00:00.000Z"),
        parentId: "home-project",
      }),
    ];
    rows.taskLinks = [
      link("notion-riverford", "todoist-riverford"),
    ];

    const data = await loadDashboard(new Date("2026-05-07T16:43:00.000Z"));

    expect(data.todayTasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Riverford boxes outside",
          done: false,
          source: "both",
          notionPageId: "notion-riverford",
          todoistTaskId: "todoist-riverford",
          hasRecurringTag: true,
        }),
      ]),
    );
  });

  it("places tasks by their date alone, ignoring a Todoist deadline", async () => {
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-later",
        projectId: "todoist-project",
        content: "Todoist due later",
        dueDate: new Date("2026-05-09T09:00:00.000Z"),
        raw: { deadline: { date: "2026-05-07" } },
      }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(data.todayTasks).toEqual([]);
    expect(data.overdueTasks).toEqual([]);
    expect(data.next7DaysTasks).toEqual([
      expect.objectContaining({ title: "Todoist due later", todoistTaskId: "todoist-later" }),
    ]);
    expect(data.meta.todayOpenCount).toBe(0);
  });

  it("shows open recurring Todoist tasks due today from the raw due payload", async () => {
    rows.todoistProjects = [
      todoistProject("recurring", "Recurring"),
      todoistProject("daily", "Daily", "recurring"),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-floss",
        projectId: "daily",
        content: "Floss",
        dueDate: null,
        dueString: "every day at 7pm",
        dueIsRecurring: true,
        checked: false,
        raw: {
          due: {
            datetime: "2026-05-07T19:00:00.000Z",
            date: "2026-05-07",
            string: "every day at 7pm",
            isRecurring: true,
          },
        },
      }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T20:08:00.000Z"));

    expect(data.todayTasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Floss",
          done: false,
          source: "todoist",
          todoistTaskId: "todoist-floss",
          hasRecurringTag: true,
          // Todoist's actual repeat rule, distinct from the folder-based tag —
          // the Today row keeps the due time read-only when this is set.
          dueIsRecurring: true,
        }),
      ]),
    );
    expect(data.meta.todayOpenCount).toBe(0);
    expect(data.meta.todayOpenRecurringCount).toBe(1);
  });

  it("flags which today tasks carry a time of day, and which repeat", async () => {
    rows.todoistTasks = [
      // API v1 shape: no `datetime` key, the time rides along in `date`.
      todoistTask({
        id: "todoist-timed-v1",
        content: "Timed v1",
        dueDate: at(7, 14, 30),
        raw: { due: { date: "2026-05-07T14:30:00", string: "May 7 2:30 PM" } },
      }),
      // REST v2 shape, still present in rows cached before the SDK upgrade.
      todoistTask({
        id: "todoist-timed-v2",
        content: "Timed v2",
        dueDate: at(7, 14, 30),
        raw: { due: { date: "2026-05-07", datetime: at(7, 14, 30).toISOString() } },
      }),
      todoistTask({
        id: "todoist-all-day",
        content: "All day",
        dueDate: at(7),
        raw: { due: { date: "2026-05-07" } },
      }),
    ];

    const data = await loadDashboard(at(7, 20));

    expect(data.todayTasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Timed v1",
          dateHasTime: true,
          dueIsRecurring: false,
        }),
        expect.objectContaining({
          title: "Timed v2",
          dateHasTime: true,
          dueIsRecurring: false,
        }),
        expect.objectContaining({
          title: "All day",
          dateHasTime: false,
          dueIsRecurring: false,
        }),
      ]),
    );
  });

  it("surfaces open tasks whose dates are entirely in the past as overdue", async () => {
    rows.notionPages = [
      notionPage({ id: "project", title: "Project" }),
      notionPage({
        id: "notion-overdue",
        title: "Notion overdue",
        dateStart: new Date("2026-05-05T09:00:00.000Z"),
        parentId: "project",
      }),
      notionPage({
        id: "notion-done-past",
        title: "Notion done in the past",
        status: "Done",
        dateStart: new Date("2026-05-05T09:00:00.000Z"),
        parentId: "project",
      }),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-overdue",
        content: "Todoist overdue",
        dueDate: new Date("2026-05-06T09:00:00.000Z"),
      }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(data.overdueTasks).toEqual([
      expect.objectContaining({
        title: "Notion overdue",
        done: false,
        overdueDays: 2,
      }),
      expect.objectContaining({
        title: "Todoist overdue",
        done: false,
        overdueDays: 1,
      }),
    ]);
    expect(data.todayTasks).toEqual([]);
    expect(data.next7DaysTasks).toEqual([]);
    expect(data.meta.overdueOpenCount).toBe(2);
    expect(data.meta.overdueOpenRecurringCount).toBe(0);
  });

  it("does not duplicate a linked Todoist task whose Notion mirror is already overdue", async () => {
    rows.notionPages = [
      notionPage({ id: "project", title: "Project" }),
      notionPage({
        id: "notion-linked-overdue",
        title: "Linked overdue",
        dateStart: new Date("2026-05-04T09:00:00.000Z"),
        parentId: "project",
      }),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-linked-overdue",
        content: "Linked overdue",
        dueDate: new Date("2026-05-04T09:00:00.000Z"),
      }),
    ];
    rows.taskLinks = [
      link("notion-linked-overdue", "todoist-linked-overdue"),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(data.overdueTasks).toHaveLength(1);
    expect(data.overdueTasks[0]).toEqual(
      expect.objectContaining({
        title: "Linked overdue",
        source: "both",
        notionPageId: "notion-linked-overdue",
        todoistTaskId: "todoist-linked-overdue",
        overdueDays: 3,
      }),
    );
  });

  it("moves overdue Personal-project tasks into the overdue list instead of Personal", async () => {
    rows.todoistProjects = [
      todoistProject("personal", "Personal"),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-personal-overdue",
        projectId: "personal",
        content: "Personal overdue",
        dueDate: new Date("2026-05-06T09:00:00.000Z"),
      }),
      todoistTask({
        id: "todoist-personal-dateless",
        projectId: "personal",
        content: "Personal dateless",
      }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(data.overdueTasks).toEqual([
      expect.objectContaining({ title: "Personal overdue", overdueDays: 1 }),
    ]);
    expect(data.personalTasks).toEqual([
      expect.objectContaining({ title: "Personal dateless" }),
    ]);
  });

  it("keeps a task completed today visible after its due date has passed", async () => {
    rows.notionPages = [
      notionPage({ id: "project", title: "Project" }),
      notionPage({
        id: "notion-done-today",
        title: "Notion done today",
        status: "Done",
        dateStart: new Date("2026-05-05T09:00:00.000Z"),
        parentId: "project",
        updatedAt: new Date("2026-05-07T07:30:00.000Z"),
      }),
      notionPage({
        id: "notion-done-last-week",
        title: "Notion done last week",
        status: "Done",
        dateStart: new Date("2026-05-01T09:00:00.000Z"),
        parentId: "project",
        updatedAt: new Date("2026-05-01T10:00:00.000Z"),
      }),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-done-today",
        content: "Todoist done today",
        dueDate: new Date("2026-05-06T09:00:00.000Z"),
        checked: true,
        updatedAt: new Date("2026-05-07T07:45:00.000Z"),
      }),
      todoistTask({
        id: "todoist-done-last-week",
        content: "Todoist done last week",
        dueDate: new Date("2026-05-01T09:00:00.000Z"),
        checked: true,
        updatedAt: new Date("2026-05-01T10:00:00.000Z"),
      }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    const titles = data.todayTasks.map((t) => t.title);
    expect(titles).toContain("Notion done today");
    expect(titles).toContain("Todoist done today");
    expect(titles).not.toContain("Notion done last week");
    expect(titles).not.toContain("Todoist done last week");

    for (const title of ["Notion done today", "Todoist done today"]) {
      expect(data.todayTasks.find((t) => t.title === title)).toEqual(
        expect.objectContaining({ done: true }),
      );
    }
    expect(data.overdueTasks).toEqual([]);
    // Completed work must not inflate the hero's open counters.
    expect(data.meta.todayOpenCount).toBe(0);
    expect(data.meta.overdueOpenCount).toBe(0);
  });

  it("does not duplicate a linked task completed today across both sources", async () => {
    rows.notionPages = [
      notionPage({ id: "project", title: "Project" }),
      notionPage({
        id: "notion-linked-done",
        title: "Linked done today",
        status: "Done",
        dateStart: new Date("2026-05-05T09:00:00.000Z"),
        parentId: "project",
        updatedAt: new Date("2026-05-07T07:30:00.000Z"),
      }),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-linked-done",
        content: "Linked done today",
        dueDate: new Date("2026-05-05T09:00:00.000Z"),
        checked: true,
        updatedAt: new Date("2026-05-07T07:30:00.000Z"),
      }),
    ];
    rows.taskLinks = [
      link("notion-linked-done", "todoist-linked-done"),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    const matches = data.todayTasks.filter((t) => t.title === "Linked done today");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual(
      expect.objectContaining({ done: true, notionPageId: "notion-linked-done" }),
    );
  });

  it("groups projects by Notion category for the Categories view", async () => {
    rows.notionCategories = [
      category("cat-nilan", "Nilan"),
      category("cat-home", "Home"),
      category("cat-travel", "Travel/Events"),
      category("cat-empty", "Finances"),
    ];
    rows.notionPages = [
      notionPage({ id: "oci", title: "OCI", categoryId: "cat-nilan" }),
      notionPage({
        id: "valaikappu",
        title: "Valaikappu",
        categoryId: "cat-nilan",
      }),
      notionPage({ id: "invite", title: "Invite", parentId: "valaikappu" }),
      notionPage({ id: "catering", title: "Food - catering", parentId: "valaikappu" }),
      notionPage({ id: "gutters", title: "Clean gutters", categoryId: "cat-home" }),
      notionPage({ id: "japan", title: "Japan trip", categoryId: "cat-travel" }),
      notionPage({ id: "stray", title: "No category", categoryId: null }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    // Alphabetical, with the synthetic bucket last. Travel/Events is deliberately
    // absent — it lives in the Trips view.
    expect(data.projectsByCategory.map((c) => c.title)).toEqual([
      "Finances",
      "Home",
      "Nilan",
      "Uncategorized",
    ]);

    const nilan = data.projectsByCategory.find((c) => c.title === "Nilan");
    expect(nilan?.projects.map((p) => p.title).sort()).toEqual(["OCI", "Valaikappu"]);
    // Sub-tasks stay attached to their project, and roll up into the header count.
    expect(nilan?.openSubtasks).toBe(2);

    // A category with no open projects still gets a section, so the list is stable.
    expect(data.projectsByCategory.find((c) => c.title === "Finances")?.projects).toEqual([]);
    expect(
      data.projectsByCategory.find((c) => c.title === "Uncategorized")?.projects,
    ).toEqual([expect.objectContaining({ title: "No category" })]);
    expect(
      data.projectsByCategory.flatMap((c) => c.projects).map((p) => p.title),
    ).not.toContain("Japan trip");
  });

  it("keeps projects whose category has been archived out of the picklist visible", async () => {
    rows.notionCategories = [
      category("cat-home", "Home"),
      category("cat-old", "2025 Goals", true),
    ];
    rows.notionPages = [
      notionPage({ id: "gutters", title: "Clean gutters", categoryId: "cat-home" }),
      notionPage({ id: "goal", title: "Old goal", categoryId: "cat-old" }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    // The archived category is gone from the picklist, but its project must not
    // silently disappear from the view.
    expect(
      data.projectsByCategory.flatMap((c) => c.projects).map((p) => p.title),
    ).toContain("Old goal");
  });

  it("flags overdue Recurring-folder tasks so the recurring toggle governs them", async () => {
    rows.todoistProjects = [
      todoistProject("recurring", "Recurring"),
    ];
    rows.todoistTasks = [
      todoistTask({
        id: "todoist-recurring-overdue",
        projectId: "recurring",
        content: "Recurring overdue",
        dueDate: new Date("2026-05-06T09:00:00.000Z"),
      }),
    ];

    const data = await loadDashboard(new Date("2026-05-07T08:00:00.000Z"));

    expect(data.overdueTasks).toEqual([
      expect.objectContaining({
        title: "Recurring overdue",
        hasRecurringTag: true,
        overdueDays: 1,
      }),
    ]);
    expect(data.meta.overdueOpenCount).toBe(0);
    expect(data.meta.overdueOpenRecurringCount).toBe(1);
  });
});

describe("the lists of tasks", () => {
  it("puts today's tasks in the order to do them: by time, then by priority", async () => {
    const task = (content: string, overrides: Record<string, unknown>) =>
      todoistTask({ id: content, content, dueDate: at(7), ...overrides });
    rows.todoistTasks = [
      task("Done already", { priority: 4, checked: true, updatedAt: at(7, 9) }),
      task("At three", { dueDate: at(7, 15) }),
      task("No priority", { priority: 1 }),
      task("Low", { priority: 2 }),
      task("High", { priority: 4 }),
      task("Medium", { priority: 3 }),
    ];

    const { todayTasks } = await loadDashboard(NOW);

    expect(titles(todayTasks)).toEqual([
      "High",
      "Medium",
      "Low",
      "No priority",
      "At three",
      "Done already",
    ]);
  });

  it("lists a linked task whose page is a project of its own", async () => {
    // Nobody's sub-task, so only its Todoist side can bring it up.
    rows.notionPages = [
      notionPage({ id: "page", title: "Renew passport", dateStart: at(10) }),
      notionPage({ id: "page-today", title: "Post the form", dateStart: at(7) }),
    ];
    rows.todoistTasks = [
      todoistTask({ id: "task", content: "Renew passport", dueDate: at(10) }),
      todoistTask({ id: "task-today", content: "Post the form", dueDate: at(7) }),
    ];
    rows.taskLinks = [link("page", "task"), link("page-today", "task-today")];

    const data = await loadDashboard(NOW);

    expect(data.next7DaysTasks).toEqual([
      expect.objectContaining({
        title: "Renew passport",
        source: "both",
        notionPageId: "page",
        projectId: null,
      }),
    ]);
    expect(titles(data.todayTasks)).toEqual(["Post the form"]);
  });

  it("lists a linked task once, by its Notion sub-task", async () => {
    rows.notionPages = [
      notionPage({ id: "project", title: "House" }),
      notionPage({ id: "page", title: "Call the plumber", parentId: "project", dateStart: at(9) }),
    ];
    rows.todoistTasks = [
      todoistTask({ id: "task", content: "Call the plumber", dueDate: at(9) }),
    ];
    rows.taskLinks = [link("page", "task")];

    const { next7DaysTasks } = await loadDashboard(NOW);

    expect(next7DaysTasks).toEqual([
      expect.objectContaining({ title: "Call the plumber", projectId: "project" }),
    ]);
  });

  it("knows the project of a task that Notion has not caught up with", async () => {
    // Its page still says next week, so the row for today comes from Todoist.
    rows.notionPages = [
      notionPage({ id: "project", title: "House" }),
      notionPage({
        id: "page",
        title: "Call the plumber",
        parentId: "project",
        status: "Done",
        dateStart: at(4),
      }),
    ];
    rows.todoistTasks = [
      todoistTask({ id: "task", content: "Call the plumber", dueDate: at(7) }),
    ];
    rows.taskLinks = [link("page", "task")];

    const { todayTasks } = await loadDashboard(NOW);

    expect(todayTasks).toEqual([
      expect.objectContaining({ done: false, projectId: "project", projectTitle: "House" }),
    ]);
  });
});

describe("the calendar", () => {
  it("shows an event on every day it covers", async () => {
    rows.gcalEvents = [
      calendarEvent({ eventId: "party", summary: "Party", start: at(7, 22), end: at(8, 1) }),
      calendarEvent({
        eventId: "offsite",
        summary: "Offsite",
        // The end of an all-day event is the first day after it.
        start: at(6),
        end: at(9),
        allDay: true,
      }),
      calendarEvent({ eventId: "dinner", summary: "Dinner", start: at(8, 21), end: at(9, 0) }),
    ];

    const { next3Days } = await loadDashboard(NOW);

    expect(next3Days.map((day) => day.events.map((e) => e.summary))).toEqual([
      ["Offsite", "Party"],
      ["Offsite", "Party", "Dinner"],
      [],
    ]);
  });

  it("shows an event once when both calendars have it, with the link that one of them has", async () => {
    const theatre = { summary: "Theatre", start: at(7, 19), end: at(7, 22) };
    rows.gcalEvents = [
      calendarEvent({ ...theatre, calendarId: TOMS }),
      calendarEvent({
        ...theatre,
        calendarId: SRIYAS,
        summary: " theatre ",
        htmlLink: "https://calendar.google.com/event?eid=theatre",
        raw: { hangoutLink: "https://meet.google.com/abc-defg-hij" },
      }),
      calendarEvent({ ...theatre, calendarId: SRIYAS, start: at(8, 19), end: at(8, 22) }),
    ];

    const [today, tomorrow] = (await loadDashboard(NOW)).next3Days;

    expect(today.events).toEqual([
      expect.objectContaining({
        summary: "Theatre",
        owners: ["thomas", "sriya"],
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        htmlLink: "https://calendar.google.com/event?eid=theatre",
      }),
    ]);
    expect(tomorrow.events).toEqual([expect.objectContaining({ owners: ["sriya"] })]);
  });

  it("counts what has a time as a meeting, and names the next one", async () => {
    rows.gcalEvents = [
      calendarEvent({ eventId: "birthday", summary: "Birthday", start: at(7), end: at(8), allDay: true }),
      calendarEvent({ eventId: "standup", summary: "Standup", start: at(7, 9), end: at(7, 9, 15) }),
      calendarEvent({ eventId: "review", summary: "Review", start: at(7, 14), end: at(7, 15) }),
      calendarEvent({ eventId: "tomorrow", summary: "Dentist", start: at(8, 9), end: at(8, 10) }),
    ];

    const { meta } = await loadDashboard(NOW);

    expect(meta.todayMeetingCount).toBe(2);
    expect(meta.nextEvent).toEqual({ summary: "Review", start: at(7, 14) });
  });
});

describe("trips, projects and life areas", () => {
  beforeEach(() => {
    rows.notionCategories = [
      category("cat-trips", "Travel/Events"),
      category("cat-admin", "Travel admin"),
    ];
  });

  it("keeps a trip until its last day is over", async () => {
    const trip = (title: string, dateStart: Date | null, dateEnd: Date | null = null) =>
      notionPage({ id: title, title, categoryId: "cat-trips", dateStart, dateEnd });
    rows.notionPages = [
      trip("Next week", at(14), at(18)),
      trip("On the way", at(5), at(9)),
      trip("Last day", at(1), at(7)),
      trip("Today only", at(7)),
      trip("Back since yesterday", at(1), at(6)),
      trip("Yesterday only", at(6)),
      trip("Some day", null),
    ];

    const data = await loadDashboard(NOW);

    expect(titles(data.upcomingTrips)).toEqual([
      "Last day",
      "On the way",
      "Today only",
      "Next week",
    ]);
    expect(titles(data.datelessTrips)).toEqual(["Some day"]);
  });

  it("lists a project whose category only sounds like travel", async () => {
    // It was taken for a trip and left out of Projects, while Trips didn't have it either.
    rows.notionPages = [
      notionPage({ id: "visa", title: "Get the visa", categoryId: "cat-admin" }),
      notionPage({ id: "japan", title: "Japan", categoryId: "cat-trips" }),
    ];

    const data = await loadDashboard(NOW);

    expect(titles(data.projects.all)).toEqual(["Get the visa"]);
    expect(titles(data.datelessTrips)).toEqual(["Japan"]);
  });

  it("hands over every life area", async () => {
    rows.notionPages = Array.from({ length: 11 }, (_, i) =>
      notionPage({ id: `area-${i}`, title: `Area ${i}`, focus: "Life Area" }),
    );

    expect((await loadDashboard(NOW)).lifeAreas).toHaveLength(11);
  });

  it("sorts projects by the step that comes next", async () => {
    const step = (parentId: string, title: string, dateStart: Date | null, rest = {}) =>
      notionPage({ id: `${parentId}-${title}`, title, parentId, dateStart, ...rest });
    rows.notionPages = [
      notionPage({ id: "undated", title: "No dates" }),
      step("undated", "One day", null),
      notionPage({ id: "later", title: "Later", keyNextStep: "Book it" }),
      // The step it names counts, also where another one is due sooner.
      step("later", "Book it", at(20)),
      step("later", "Think about it", at(8)),
      notionPage({ id: "sooner", title: "Sooner" }),
      step("sooner", "Done with this", at(6), { status: "Done" }),
      step("sooner", "Now this", at(12)),
    ];

    expect(titles((await loadDashboard(NOW)).projects.all)).toEqual([
      "Sooner",
      "Later",
      "No dates",
    ]);
  });
});

/**
 * The page has different things to say about a database that isn't there yet and
 * one that doesn't answer: the first needs someone to do something, the second
 * mostly passes by itself.
 */
describe("loadDashboardSafe", () => {
  const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });
  /** The way Drizzle passes on what the database said. */
  const asQueryError = (cause: Error) =>
    new Error("Failed query: select everything from everywhere", { cause });

  it("hands over the data when all is well", async () => {
    const load = await loadDashboardSafe(NOW);

    expect(load.data?.now).toEqual(NOW);
  });

  it.each([
    ["has not been set", new Error("DATABASE_URL missing")],
    ["has no tables yet", withCode('relation "gcal_events" does not exist', "42P01")],
    ["is behind on migrations", withCode('column "due_time" does not exist', "42703")],
  ])("asks for setup when the database %s", async (_label, cause) => {
    database.failure = asQueryError(cause);

    expect(await loadDashboardSafe(NOW)).toEqual({
      data: null,
      error: cause.message,
      needsSetup: true,
    });
  });

  it.each([
    ["can't be reached", new TypeError("fetch failed")],
    ["is out of quota", withCode("Your project has exceeded the data transfer quota", "XX000")],
  ])("calls it a problem for now when the database %s", async (_label, cause) => {
    database.failure = asQueryError(cause);

    expect(await loadDashboardSafe(NOW)).toEqual({
      data: null,
      error: cause.message,
      needsSetup: false,
    });
  });
});
