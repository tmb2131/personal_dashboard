/**
 * Times of day and date ranges have to survive edits that are not about them.
 */
import {
  PROJECT_PAGE,
  cachedPage,
  cachedTask,
  day,
  dueAt,
  dueOn,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  seed,
  todoist,
  todoistWebhook,
  writesTo,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { quickAddAction, setTodoistTaskDueAction, updateProjectSubtaskAction } from "@/app/actions";
import { loadDashboard } from "@/lib/dashboard-data";

installSyncHarness();

const CALL = "page-call-the-bank";
const OFFSITE = "page-team-offsite";

/** "Cal the bank" tomorrow at 3pm, on both sides. */
async function seedTimedCall() {
  await seed({
    tasks: [
      {
        id: "call",
        content: "Cal the bank",
        description: "Ask about fees",
        due: dueAt(day(1), "15:00"),
      },
    ],
    pages: [
      {
        id: CALL,
        title: "Cal the bank",
        notes: "Ask about fees",
        date: { start: `${day(1)}T15:00:00.000+01:00` },
      },
    ],
    links: [[CALL, "call"]],
  });
}

const threePmTomorrow = new Date(`${day(1)}T15:00:00+01:00`);

async function dashboardRow(todoistTaskId: string) {
  const data = await loadDashboard();
  const rows = [
    ...data.overdueTasks,
    ...data.todayTasks,
    ...data.next7DaysTasks,
    ...data.personalTasks,
  ];
  return rows.find((row) => row.todoistTaskId === todoistTaskId);
}

const datesWrittenToNotion = () =>
  writesTo("notion").filter((write) => {
    const properties = write.body.properties as Record<string, unknown> | undefined;
    return properties && "Date" in properties;
  });

describe("editing a timed sub-task on the dashboard", () => {
  it("keeps the time when only the title changes", async () => {
    await seedTimedCall();
    await updateProjectSubtaskAction({ notionPageId: CALL, title: "Call the bank" });

    expect(todoist.task("call")).toMatchObject({
      content: "Call the bank",
      due: { date: `${day(1)}T15:00:00` },
    });
    expect(notion.page(CALL).title).toBe("Call the bank");
    expect(datesWrittenToNotion()).toEqual([]);
  });

  // The two edit forms know the day but not the time, and an open tab may still
  // be running the version that always sends the day.
  it("keeps the time when the form sends the unchanged day as well", async () => {
    await seedTimedCall();
    await updateProjectSubtaskAction({ notionPageId: CALL, title: "Call the bank", dueDate: day(1) });

    expect(todoist.task("call").due?.date).toBe(`${day(1)}T15:00:00`);
    expect(datesWrittenToNotion()).toEqual([]);
  });

  it("leaves the notes alone unless they are part of the edit", async () => {
    await seedTimedCall();
    await updateProjectSubtaskAction({ notionPageId: CALL, title: "Call the bank" });
    expect(notion.page(CALL).notes).toBe("Ask about fees");
    expect(todoist.task("call").description).toBe("Ask about fees");

    await updateProjectSubtaskAction({
      notionPageId: CALL,
      title: "Call the bank",
      description: "Ask about overdraft",
    });
    expect(notion.page(CALL).notes).toBe("Ask about overdraft");
    expect(todoist.task("call").description).toBe("Ask about overdraft");
  });

  it("keeps the time of day when it moves to another day", async () => {
    await seedTimedCall();
    await updateProjectSubtaskAction({ notionPageId: CALL, title: "Cal the bank", dueDate: day(3) });

    const threePm = new Date(`${day(3)}T15:00:00+01:00`);
    expect(new Date(notion.page(CALL).date!.start)).toEqual(threePm);
    expect((await cachedTask("call")).dueDate).toEqual(threePm);
    expect((await cachedPage(CALL)).dateIsDatetime).toBe(true);
  });

  it("clears the date on both sides when asked to", async () => {
    await seedTimedCall();
    await updateProjectSubtaskAction({ notionPageId: CALL, title: "Cal the bank", dueDate: null });

    expect(todoist.task("call").due).toBeNull();
    expect(notion.page(CALL).date).toBeNull();
  });

  it("edits a sub-task that only exists in Notion", async () => {
    await seed({ pages: [{ id: CALL, title: "Cal the bank" }] });
    await updateProjectSubtaskAction({ notionPageId: CALL, title: "Call the bank", dueDate: day(2) });

    expect(notion.page(CALL)).toMatchObject({ title: "Call the bank", date: { start: day(2) } });
    expect(writesTo("todoist")).toEqual([]);
  });
});

describe("changing something else about a timed task in Notion", () => {
  it("does not touch its due date in Todoist", async () => {
    await seedTimedCall();
    notion.edit(CALL, { Priority: { select: { name: "High" } } });
    await notionWebhook(CALL);

    expect(todoist.task("call").due).toEqual(dueAt(day(1), "15:00"));
  });
});

describe("Notion date ranges", () => {
  async function seedOffsite() {
    await seed({
      tasks: [{ id: "offsite", content: "Offsite", due: dueOn(day(3)) }],
      pages: [{ id: OFFSITE, title: "Offsite", date: { start: day(3), end: day(5) } }],
      links: [[OFFSITE, "offsite"]],
    });
  }

  it("survive a title edit", async () => {
    await seedOffsite();
    await updateProjectSubtaskAction({ notionPageId: OFFSITE, title: "Team offsite", dueDate: day(3) });

    expect(notion.page(OFFSITE)).toMatchObject({
      title: "Team offsite",
      date: { start: day(3), end: day(5) },
    });
  });

  it("keep their length when the start moves on the dashboard", async () => {
    await seedOffsite();
    await setTodoistTaskDueAction({ todoistTaskId: "offsite", notionPageId: OFFSITE, dueDate: day(10) });

    expect(notion.page(OFFSITE).date).toEqual({ start: day(10), end: day(12) });
    expect((await cachedPage(OFFSITE)).dateEnd).toEqual(new Date(`${day(12)}T00:00:00`));
  });

  it("keep their length when the task moves in Todoist", async () => {
    await seedOffsite();
    todoist.edit("offsite", { due: dueOn(day(4)) });
    await todoistWebhook("item:updated", "offsite");

    expect(notion.page(OFFSITE).date).toEqual({ start: day(4), end: day(6) });
    expect((await cachedPage(OFFSITE)).dateEnd).toEqual(new Date(`${day(6)}T00:00:00`));
  });

  it("keep their length when they have times", async () => {
    await seed({
      tasks: [{ id: "call", content: "Call", due: dueAt(day(1), "15:00") }],
      pages: [
        {
          id: CALL,
          title: "Call",
          date: { start: `${day(1)}T15:00:00.000+01:00`, end: `${day(1)}T16:30:00.000+01:00` },
        },
      ],
      links: [[CALL, "call"]],
    });
    todoist.edit("call", { due: dueAt(day(2), "09:00") });
    await todoistWebhook("item:updated", "call");

    const { start, end } = notion.page(CALL).date!;
    expect(new Date(start)).toEqual(new Date(`${day(2)}T09:00:00+01:00`));
    expect(new Date(end!)).toEqual(new Date(`${day(2)}T10:30:00+01:00`));
  });

  it("go when the date goes", async () => {
    await seedOffsite();
    todoist.edit("offsite", { due: null });
    await todoistWebhook("item:updated", "offsite");

    expect(notion.page(OFFSITE).date).toBeNull();
    expect(await cachedPage(OFFSITE)).toMatchObject({ dateStart: null, dateEnd: null });
  });
});

describe("adding a timed task to a project", () => {
  it("saves the time on both sides and shows it", async () => {
    await seed({});
    const result = await quickAddAction("Call the bank tomorrow 3pm", {
      notionProjectPageId: PROJECT_PAGE,
      notionProjectTitle: "Launch",
    });

    expect(result).toMatchObject({ ok: true });
    const task = todoist.taskNamed("Call the bank");
    expect(new Date(notion.pageTitled("Call the bank").date!.start)).toEqual(threePmTomorrow);
    expect((await cachedTask(task.id)).dueDate).toEqual(threePmTomorrow);
    expect(await dashboardRow(task.id)).toMatchObject({ date: threePmTomorrow, dateHasTime: true });
  });

  it("gives both sides the same whole minute for a time counted from now", async () => {
    await seed({});
    minutesPass(0.7);
    await quickAddAction("Call the bank in 2 hours", {
      notionProjectPageId: PROJECT_PAGE,
      notionProjectTitle: "Launch",
    });

    const inTodoist = (await cachedTask(todoist.taskNamed("Call the bank").id)).dueDate!;
    const inNotion = new Date(notion.pageTitled("Call the bank").date!.start);
    expect(inTodoist).toEqual(inNotion);
    expect(inNotion.getTime() % 60_000).toBe(0);
  });

  it("still saves a task without a time as all-day", async () => {
    await seed({});
    await quickAddAction("Call the bank tomorrow", {
      notionProjectPageId: PROJECT_PAGE,
      notionProjectTitle: "Launch",
    });

    const task = todoist.taskNamed("Call the bank");
    expect(task.due?.date).toBe(day(1));
    expect(notion.pageTitled("Call the bank").date).toEqual({ start: day(1), end: null });
    expect(await dashboardRow(task.id)).toMatchObject({ dateHasTime: false });
  });
});

describe("a task whose time only Todoist has", () => {
  // What quick-add left behind before it saved the time to Notion as well. The
  // dashboard showed these as midnight ("12a").
  it("shows Todoist's time while both sides agree on the day", async () => {
    await seed({
      tasks: [{ id: "call", content: "Call the bank", due: dueAt(day(1), "15:00") }],
      pages: [{ id: CALL, title: "Call the bank", date: { start: day(1) } }],
      links: [[CALL, "call"]],
    });

    expect(await dashboardRow("call")).toMatchObject({ date: threePmTomorrow, dateHasTime: true });
  });

  it("shows Notion's day, with no made-up time, when the days differ", async () => {
    await seed({
      tasks: [{ id: "call", content: "Call the bank", due: dueAt(day(1), "15:00") }],
      pages: [{ id: CALL, title: "Call the bank", date: { start: day(3) } }],
      links: [[CALL, "call"]],
    });
    minutesPass();

    expect(await dashboardRow("call")).toMatchObject({
      date: new Date(`${day(3)}T00:00:00`),
      dateHasTime: false,
    });
  });
});
