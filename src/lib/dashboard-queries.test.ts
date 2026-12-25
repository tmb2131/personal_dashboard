/**
 * What the dashboard asks the database for, on a real one. The tests in
 * `dashboard-data.test.ts` are handed every row whatever is asked, so they can't
 * tell when a query leaves out too much.
 */
import { day, dueAt, installSyncHarness, seed } from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { loadDashboard } from "@/lib/dashboard-data";
import { db, schema, todoistTaskColumns } from "@/lib/db";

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
});
