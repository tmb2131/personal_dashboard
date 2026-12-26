/**
 * What the dashboard asks the database for, on a real one. The tests in
 * `dashboard-data.test.ts` are handed every row whatever is asked, so they can't
 * tell when a query leaves out too much.
 */
import {
  day,
  dueAt,
  dueOn,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  pollTodoist,
  rowsReadBy,
  seed,
  todoistWebhook,
} from "@/test/sync-harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { loadDashboard } from "@/lib/dashboard-data";
import { db, schema, todoistTaskColumns } from "@/lib/db";
import { syncNotion } from "@/lib/sync/notion";

installSyncHarness();

/** A moment on the clock that the dashboard runs on. */
const at = (offset: number, time = "00:00") => new Date(`${day(offset)}T${time}:00+01:00`);

async function putInCalendar(...events: [summary: string, start: Date, end: Date][]) {
  await db.insert(schema.gcalEvents).values(
    events.map(([summary, start, end]) => ({
      id: summary,
      calendarId: "me@example.com",
      eventId: summary,
      summary,
      start,
      end,
      raw: {},
    })),
  );
}

describe("the calendar", () => {
  it("finds what touches the next three days, however long ago it began", async () => {
    await putInCalendar(
      ["Over since yesterday", at(-1, "18:00"), at(-1, "20:00")],
      ["Until midnight", at(-1, "20:00"), at(0)],
      ["Late show", at(-1, "22:00"), at(0, "01:00")],
      ["Long retreat", at(-9), at(3)],
      ["Breakfast", at(0, "08:00"), at(0, "09:00")],
      ["Last evening", at(2, "23:30"), at(3, "00:30")],
      ["A day too late", at(3, "09:00"), at(3, "10:00")],
    );

    const { next3Days } = await loadDashboard();

    expect(next3Days.map((d) => d.events.map((e) => e.summary))).toEqual([
      ["Long retreat", "Late show", "Breakfast"],
      ["Long retreat"],
      ["Long retreat", "Last evening"],
    ]);
  });

  it("finds the link to the call, wherever Google put it", async () => {
    await putInCalendar(
      ["By hangout", at(0, "11:00"), at(0, "12:00")],
      ["By conference", at(0, "12:00"), at(0, "13:00")],
      ["By description", at(0, "13:00"), at(0, "14:00")],
      ["In person", at(0, "14:00"), at(0, "15:00")],
    );
    const google: Record<string, object> = {
      "By hangout": { hangoutLink: "https://meet.google.com/abc" },
      "By conference": {
        conferenceData: {
          entryPoints: [{ entryPointType: "video", uri: "https://example.zoom.us/j/1" }],
        },
      },
      "By description": { description: "Join: https://example.zoom.us/j/2" },
    };
    for (const [id, raw] of Object.entries(google)) {
      await db.update(schema.gcalEvents).set({ raw }).where(eq(schema.gcalEvents.id, id));
    }

    const [today] = (await loadDashboard()).next3Days;
    expect(today.events.map((event) => event.meetingUrl)).toEqual([
      "https://meet.google.com/abc",
      "https://example.zoom.us/j/1",
      "https://example.zoom.us/j/2",
      null,
    ]);
  });
});

describe("Todoist tasks", () => {
  it("come with their due date and without the rest of what Todoist sent", async () => {
    await seed({
      tasks: [{ id: "call", content: "Call the bank", due: dueAt(day(0), "15:00") }],
    });

    const [row] = await db.select(todoistTaskColumns).from(schema.todoistTasks);
    expect(row.raw).toEqual({ due: expect.objectContaining({ date: `${day(0)}T15:00:00` }) });

    const [task] = (await loadDashboard()).todayTasks;
    expect(task).toMatchObject({
      title: "Call the bank",
      date: at(0, "15:00"),
      dateHasTime: true,
    });
  });

  it("come without a due date when they have none", async () => {
    await seed({ tasks: [{ id: "someday", content: "Learn to sail" }] });

    const [row] = await db.select(todoistTaskColumns).from(schema.todoistTasks);
    expect(row.raw).toEqual({ due: null });
    expect((await loadDashboard()).todayTasks).toEqual([]);
  });

  it("are personal in the inbox, whatever that is called", async () => {
    await seed({ tasks: [{ id: "someday", content: "Learn to sail" }] });
    await db
      .update(schema.todoistProjects)
      .set({ name: "Eingang" })
      .where(eq(schema.todoistProjects.id, "inbox"));

    expect((await loadDashboard()).personalTasks.map((task) => task.title)).toEqual([
      "Learn to sail",
    ]);
  });
});

describe("finished work", () => {
  const nextDay = () => minutesPass(24 * 60);
  const inNotion = (id: string, changes: Partial<typeof schema.notionPages.$inferInsert>) =>
    db.update(schema.notionPages).set(changes).where(eq(schema.notionPages.id, id));
  const inTodoist = (id: string, changes: Partial<typeof schema.todoistTasks.$inferInsert>) =>
    db.update(schema.todoistTasks).set(changes).where(eq(schema.todoistTasks.id, id));
  const titles = (rows: { title: string; done: boolean }[]) =>
    rows.map((row) => `${row.title}${row.done ? " ✓" : ""}`);

  it("is only there when it was finished or due today", async () => {
    await seed({
      tasks: [
        { id: "ticked-today", content: "Overdue in Todoist, ticked today", due: dueOn(day(-1)) },
        { id: "ticked-early", content: "Due today in Todoist, ticked before", due: dueOn(day(1)) },
        { id: "ticked-before", content: "Ticked before in Todoist", due: dueOn(day(0)) },
      ],
      pages: [
        { id: "open", title: "Open" },
        { id: "no-status", title: "Open, without a status", status: null },
        { id: "today", title: "Overdue, finished today", date: { start: day(-1) } },
        { id: "early", title: "Due today, finished before", date: { start: day(1) } },
        { id: "before", title: "Finished before", date: { start: day(0) } },
      ],
    });
    for (const id of ["early", "before"]) await inNotion(id, { status: "Done" });
    for (const id of ["ticked-early", "ticked-before"]) await inTodoist(id, { checked: true });
    nextDay();
    await inNotion("today", { status: "Done", updatedAt: new Date() });
    await inTodoist("ticked-today", { checked: true, updatedAt: new Date() });

    const { todayTasks, projects } = await loadDashboard();
    expect(titles(todayTasks).sort()).toEqual([
      "Due today in Todoist, ticked before ✓",
      "Due today, finished before ✓",
      "Overdue in Todoist, ticked today ✓",
      "Overdue, finished today ✓",
    ]);
    // What the browser gets of a project.
    expect(titles(projects.all[0].subtasks).sort()).toEqual([
      "Due today, finished before ✓",
      "Open",
      "Open, without a status",
      "Overdue, finished today ✓",
    ]);
  });

  it("finishes the other half of a pair, however long ago it was ticked", async () => {
    await seed({
      tasks: [{ id: "paint", content: "Buy paint", due: dueOn(day(2)) }],
      pages: [{ id: "page-paint", title: "Buy paint", date: { start: day(2) } }],
      links: [["page-paint", "paint"]],
    });
    await inTodoist("paint", { checked: true });
    nextDay();

    const { next7DaysTasks, projects } = await loadDashboard();
    expect(next7DaysTasks).toEqual([]);
    expect(projects.all[0]).toMatchObject({ openSubtasks: 0, subtasks: [{ done: true }] });
  });

  it("still says which project an open task belongs to", async () => {
    await seed({
      tasks: [
        { id: "paint", content: "Buy paint", due: dueOn(day(1)) },
        { id: "brushes", content: "Buy brushes", due: dueOn(day(1)) },
      ],
      pages: [
        { id: "page-paint", title: "Buy paint" },
        { id: "page-decorate", title: "Decorate" },
        { id: "page-brushes", title: "Buy brushes", parent: "page-decorate" },
      ],
      links: [
        ["page-paint", "paint"],
        ["page-brushes", "brushes"],
      ],
    });
    // Reopened in Todoist only, and one of them a level further down than a project.
    for (const id of ["page-paint", "page-decorate", "page-brushes"]) {
      await inNotion(id, { status: "Done" });
    }
    nextDay();

    const open = (await loadDashboard()).todayTasks.filter((task) => !task.done);
    expect(open.map((task) => [task.title, task.projectTitle])).toEqual([
      ["Buy brushes", "Decorate"],
      ["Buy paint", "Launch"],
    ]);
  });

  it("does not bring back an archived page through its task", async () => {
    await seed({
      tasks: [{ id: "paint", content: "Buy paint", due: dueOn(day(0)) }],
      pages: [{ id: "page-paint", title: "Buy paint" }],
      links: [["page-paint", "paint"]],
    });
    await inNotion("page-paint", { archived: true });

    const { todayTasks, projects } = await loadDashboard();
    expect(todayTasks.map((task) => task.key)).toEqual(["t:paint"]);
    expect(projects.all[0].subtasks).toEqual([]);
  });

  it("does not hide a finished trip that is not over", async () => {
    await seed({});
    notion.addCategory("travel", "Travel/Events");
    notion.addPage({
      id: "rome",
      title: "Rome",
      category: "travel",
      status: "Done",
      date: { start: day(-3), end: day(4) },
    });
    await syncNotion();
    nextDay();

    expect((await loadDashboard()).upcomingTrips.map((trip) => trip.title)).toEqual(["Rome"]);
  });
});

/**
 * The free database may send so much in a month and no more. The app used that up in
 * three days once, and was down for the rest of the month.
 */
describe("years of finished tasks", () => {
  it("cost nothing to have, whether the page is loaded or something is synced", async () => {
    await seed({
      tasks: [{ id: "paint", content: "Buy paint", due: dueOn(day(1)) }],
      pages: [{ id: "page-paint", title: "Buy paint", date: { start: day(1) } }],
      links: [["page-paint", "paint"]],
    });
    // Otherwise the harness reads the audit log after each webhook.
    const quietly = { allowErrors: true };
    const everything = {
      dashboard: loadDashboard,
      notion: syncNotion,
      todoist: pollTodoist,
      notionWebhook: () => notionWebhook("page-paint", quietly),
      todoistWebhook: () => todoistWebhook("item:updated", "paint", quietly),
    };
    const rows = async () => {
      const counted: Record<string, number> = {};
      for (const [name, run] of Object.entries(everything)) counted[name] = await rowsReadBy(run);
      return counted;
    };
    const before = await rows();

    const old = Array.from({ length: 50 }, (_, i) => ({ page: `old-${i}`, task: `old-task-${i}` }));
    for (const { page } of old) {
      notion.addPage({ id: page, title: page, status: "Done", parent: "project-launch" });
    }
    await syncNotion();
    const [task] = await db.select().from(schema.todoistTasks);
    await db
      .insert(schema.todoistTasks)
      .values(old.map(({ task: id }) => ({ ...task, id, dueDate: at(-90), checked: true })));
    await db.insert(schema.taskLinks).values(
      old.map((pair) => ({
        id: pair.page,
        notionPageId: pair.page,
        todoistTaskId: pair.task,
        lastSyncHash: "",
      })),
    );
    minutesPass(24 * 60);

    expect(await rows()).toEqual(before);
  });
});

describe("tasks with the same date and priority", () => {
  it("stay where they are when one of them is edited", async () => {
    const names = ["Ask", "Book", "Call", "Draw", "Eat"];
    await seed({
      tasks: [{ id: "loose", content: "A task without a project", due: dueOn(day(0)) }],
      pages: names.map((title) => ({ id: title, title, date: { start: day(0) } })),
    });
    const order = async () => (await loadDashboard()).todayTasks.map((task) => task.title);
    expect(await order()).toEqual([...names, "A task without a project"]);

    notion.edit("Book", { Notes: { rich_text: [{ text: { content: "Window seat" } }] } });
    await syncNotion();
    expect(await order()).toEqual([...names, "A task without a project"]);
  });
});
