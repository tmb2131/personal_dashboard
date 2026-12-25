/**
 * Repeating Todoist tasks that are linked to a Notion page.
 *
 * Notion has no idea a task repeats, so nothing it says may be allowed to turn
 * one into a one-off. And ticking one does not finish it: Todoist moves the same
 * task to its next date, and the Notion page has to follow.
 */
import {
  cachedTask,
  day,
  forgetWrites,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  onNextRequest,
  pollTodoist,
  repeats,
  seed,
  todoist,
  todoistWebhook,
  writesTo,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import {
  setTodoistTaskDueAction,
  toggleTaskDoneAction,
  updateTaskAction,
} from "@/app/actions";
import { syncNotion } from "@/lib/sync/notion";
import { reconcileAllLinks } from "@/lib/sync/reconcile";

installSyncHarness();

const BINS = "page-take-bins-out";
const MEDS = "page-take-meds";

/** "every week", all day, due today, on both sides. */
async function seedWeeklyBins(page: { date?: { start: string } | null; status?: "In progress" } = {}) {
  await seed({
    tasks: [
      {
        id: "bins",
        content: "Take bins out",
        due: repeats("every week", day(0)),
        repeatEvery: 7,
        labels: page.status === "In progress" ? ["in-progress"] : [],
      },
    ],
    pages: [{ id: BINS, title: "Take bins out", date: { start: day(0) }, ...page }],
    links: [[BINS, "bins"]],
  });
}

/** "every day 7pm", due today, on both sides. */
async function seedDailyMeds() {
  await seed({
    tasks: [{ id: "meds", content: "Take meds", due: repeats("every day 7pm", day(0), "19:00") }],
    pages: [{ id: MEDS, title: "Take meds", date: { start: `${day(0)}T19:00:00.000+01:00` } }],
    links: [[MEDS, "meds"]],
  });
}

const markDoneInNotion = (page: string) => notion.edit(page, { Status: { status: { name: "Done" } } });

const notionRefusesTheNextUpdate = () =>
  onNextRequest(/^PATCH .*\/pages\//, () => new Response("{}", { status: 400 }));

/** Every due date the app sent through the REST API, which drops the repeat rule. */
const restDueWrites = () =>
  writesTo("todoist").filter((write) => Object.keys(write.body).some((key) => key.startsWith("due_")));

const statusesWrittenToNotion = () =>
  writesTo("notion").flatMap((write) => {
    const properties = write.body.properties as { Status?: { status: { name: string } } } | undefined;
    return properties?.Status ? [properties.Status.status.name] : [];
  });

describe("marking a repeating task Done in Notion", () => {
  it("moves the task to its next date and the page with it", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    await notionWebhook(BINS);

    expect(todoist.task("bins")).toMatchObject({
      checked: false,
      due: { date: day(7), string: "every week", is_recurring: true },
    });
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("keeps the time of day of a timed one", async () => {
    await seedDailyMeds();
    markDoneInNotion(MEDS);
    await notionWebhook(MEDS);

    expect(todoist.task("meds").due).toMatchObject({
      date: `${day(1)}T19:00:00`,
      string: "every day 7pm",
      is_recurring: true,
    });
    const page = notion.page(MEDS);
    expect(page.status).toBe("Not started");
    expect(new Date(page.date!.start)).toEqual(new Date(`${day(1)}T19:00:00+01:00`));
  });

  it("does not clear the date when the Notion page has none", async () => {
    await seedWeeklyBins({ date: null });
    markDoneInNotion(BINS);
    await notionWebhook(BINS);

    expect(todoist.task("bins").due).toMatchObject({ date: day(7), is_recurring: true });
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("starts the next occurrence afresh when this one was in progress", async () => {
    await seedWeeklyBins({ status: "In progress" });
    markDoneInNotion(BINS);
    await notionWebhook(BINS);

    expect(todoist.task("bins")).toMatchObject({ labels: [], due: { date: day(7) } });
    expect(notion.page(BINS).status).toBe("Not started");
  });

  it("skips no occurrence when Notion reports the same tick twice", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    await notionWebhook(BINS);
    await notionWebhook(BINS);

    expect(todoist.task("bins").due?.date).toBe(day(7));
  });

  it("skips no occurrence when the second report arrives halfway through the first", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    onNextRequest(/POST .*\/tasks\/bins\/close$/, async () => {
      await notionWebhook(BINS);
    });
    await notionWebhook(BINS);

    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("skips no occurrence when the second report was read before the first one finished", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    onNextRequest(/^GET .*\/pages\//, async () => {
      const stillDone = notion.handle({
        method: "GET",
        path: `/v1/pages/${BINS}`,
        query: new URLSearchParams(),
        body: {},
      });
      await notionWebhook(BINS);
      return stillDone;
    });
    await notionWebhook(BINS);

    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("skips no occurrence when Notion refuses the first update", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    notionRefusesTheNextUpdate();
    await notionWebhook(BINS, { allowErrors: true });
    expect(todoist.task("bins").due?.date).toBe(day(7));

    // Todoist's own "completed" webhook follows seconds later.
    await todoistWebhook("item:completed", "bins", { allowErrors: true });
    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("tries again when Todoist could not be reached", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    onNextRequest(/\/close$/, () => new Response("{}", { status: 503 }));
    await notionWebhook(BINS, { allowErrors: true });
    expect(todoist.task("bins").due?.date).toBe(day(0));

    await notionWebhook(BINS, { allowErrors: true });
    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS).status).toBe("Not started");
  });

  it("catches up with the next poll when Todoist takes the tick but not the question after it", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    onNextRequest(/\/tasks\/bins\/close$/, () => {
      onNextRequest(/^GET .*\/tasks\/bins$/, () => new Response("{}", { status: 400 }));
    });
    await notionWebhook(BINS);
    minutesPass(1);
    await pollTodoist();

    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("moves the page on with a later poll when nothing else happens", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    notionRefusesTheNextUpdate();
    await notionWebhook(BINS, { allowErrors: true });
    expect(notion.page(BINS)).toMatchObject({ status: "Done", date: { start: day(0) } });

    minutesPass(3);
    await pollTodoist();
    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  it("skips no occurrence when Reconcile runs before the page has moved on", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    notionRefusesTheNextUpdate();
    await notionWebhook(BINS, { allowErrors: true });

    minutesPass(15);
    onNextRequest(/^GET \/api\/v1\/tasks$/, () => new Response("{}", { status: 400 }));
    expect((await reconcileAllLinks()).refresh.todoistError).toBeTruthy();
    await notionWebhook(BINS, { allowErrors: true });

    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });

  describe("with a new title and priority typed at the same time", () => {
    async function tickAndEdit() {
      await seedWeeklyBins();
      notion.edit(BINS, {
        "Task name": { title: [{ text: { content: "Take all bins out" } }] },
        Priority: { select: { name: "High" } },
        Status: { status: { name: "Done" } },
      });
    }

    const both = { due: { date: day(7), is_recurring: true }, content: "Take all bins out", priority: 4 };
    const page = {
      title: "Take all bins out",
      priority: "High",
      status: "Not started",
      date: { start: day(7) },
    };

    it("carries those over as well", async () => {
      await tickAndEdit();
      await notionWebhook(BINS);

      expect(todoist.task("bins")).toMatchObject(both);
      expect(notion.page(BINS)).toMatchObject(page);
    });

    it("does not lose them to Todoist's own webhook arriving halfway", async () => {
      await tickAndEdit();
      onNextRequest(/^PATCH .*\/pages\//, async () => {
        await todoistWebhook("item:completed", "bins");
      });
      await notionWebhook(BINS);

      expect(todoist.task("bins")).toMatchObject(both);
      expect(notion.page(BINS)).toMatchObject(page);
    });
  });
});

describe("a page that an earlier version left on Done", () => {
  // A tick on the dashboard used to end like this: the task on its next date, the
  // page still on Done, and the pair recorded as in step.
  const seedLeftOnDone = () =>
    seed({
      tasks: [{ id: "bins", content: "Take bins out", due: repeats("every week", day(7)), repeatEvery: 7 }],
      pages: [{ id: BINS, title: "Take bins out", status: "Done", date: { start: day(0) } }],
      links: [[BINS, "bins"]],
    });

  it("follows the task to its next date with the next poll", async () => {
    await seedLeftOnDone();
    await pollTodoist();

    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
    expect(writesTo("todoist")).toEqual([]);
  });

  it("is not taken for a new tick when Notion refuses to let it follow", async () => {
    await seedLeftOnDone();
    todoist.complete("bins");
    notionRefusesTheNextUpdate();
    await todoistWebhook("item:completed", "bins", { allowErrors: true });
    await notionWebhook(BINS, { allowErrors: true });

    expect(todoist.task("bins").due?.date).toBe(day(14));
  });

  it("is not taken for a tick when the task is rescheduled on the dashboard", async () => {
    await seedLeftOnDone();
    await setTodoistTaskDueAction({ todoistTaskId: "bins", notionPageId: BINS, dueDate: day(8) });

    expect(todoist.task("bins").due).toMatchObject({ date: day(8), is_recurring: true });
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(8) } });
  });

  it("is not confused with a tick that has only just come in", async () => {
    await seedWeeklyBins();
    markDoneInNotion(BINS);
    // The full sync reads the page before its webhook has been dealt with.
    await syncNotion();
    await pollTodoist();
    expect(notion.page(BINS).status).toBe("Done");

    await notionWebhook(BINS);
    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });
});

describe("ticking a repeating task on the dashboard", () => {
  it("moves the linked Notion page to the next date without calling it Done", async () => {
    await seedWeeklyBins();
    const result = await toggleTaskDoneAction({
      notionPageId: BINS,
      todoistTaskId: "bins",
      done: true,
    });

    expect(result).toEqual({ ok: true, rolledForward: true });
    expect(todoist.task("bins").due).toMatchObject({ date: day(7), is_recurring: true });
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
    // A page that reads "Done" even briefly sends a webhook saying so, which
    // would complete the next occurrence as well.
    expect(statusesWrittenToNotion()).not.toContain("Done");
  });

  it("shows the next occurrence straight away for a task with no Notion page", async () => {
    await seed({
      tasks: [{ id: "bins", content: "Take bins out", due: repeats("every week", day(0)), repeatEvery: 7 }],
    });
    const result = await toggleTaskDoneAction({ notionPageId: null, todoistTaskId: "bins", done: true });

    expect(result).toEqual({ ok: true, rolledForward: true });
    expect(await cachedTask("bins")).toMatchObject({
      checked: false,
      dueIsRecurring: true,
      dueDate: new Date(`${day(7)}T00:00:00`),
    });
  });

  it("skips no occurrence when it is ticked again because the page had not followed", async () => {
    await seedWeeklyBins();
    const tick = () =>
      toggleTaskDoneAction({ notionPageId: BINS, todoistTaskId: "bins", done: true });

    notionRefusesTheNextUpdate();
    expect(await tick()).toEqual({ ok: true, rolledForward: true });
    expect(notion.page(BINS).date?.start).toBe(day(0));

    await tick();
    expect(todoist.task("bins").due?.date).toBe(day(7));

    minutesPass(3);
    await tick();
    expect(todoist.task("bins").due?.date).toBe(day(7));
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });
});

describe("ticking a one-off task on the dashboard", () => {
  // The dashboard may have been drawn before the two sides were linked, and then
  // knows only one of them.
  it.each([
    ["both sides", { notionPageId: "page-call-bank", todoistTaskId: "call" }],
    ["only the Todoist task", { notionPageId: null, todoistTaskId: "call" }],
    ["only the Notion page", { notionPageId: "page-call-bank", todoistTaskId: null }],
  ])("completes it for good in both apps, knowing %s", async (_, ids) => {
    await seed({
      tasks: [{ id: "call", content: "Call the bank" }],
      pages: [{ id: "page-call-bank", title: "Call the bank" }],
      links: [["page-call-bank", "call"]],
    });
    const result = await toggleTaskDoneAction({ ...ids, done: true });

    expect(result).toEqual({ ok: true, rolledForward: false });
    expect(todoist.task("call").checked).toBe(true);
    expect(notion.page("page-call-bank").status).toBe("Done");
  });
});

describe("ticking a repeating task in Todoist", () => {
  it("moves the Notion page to the next date", async () => {
    await seedWeeklyBins();
    todoist.complete("bins");
    await todoistWebhook("item:completed", "bins");

    expect(todoist.task("bins").due).toMatchObject({ date: day(7), is_recurring: true });
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: { start: day(7) } });
  });
});

describe("rescheduling a linked repeating task from the dashboard", () => {
  it("moves a timed one and keeps its rule", async () => {
    await seedDailyMeds();
    const result = await setTodoistTaskDueAction({
      todoistTaskId: "meds",
      notionPageId: MEDS,
      dueDate: day(1),
      dueTime: "19:00",
    });

    expect(result).toMatchObject({ ok: true });
    expect(todoist.task("meds").due).toMatchObject({
      date: `${day(1)}T19:00:00`,
      string: "every day 7pm",
      is_recurring: true,
    });
    expect(restDueWrites()).toEqual([]);
  });

  it("moves an all-day one and keeps its rule", async () => {
    await seedWeeklyBins();
    await setTodoistTaskDueAction({ todoistTaskId: "bins", notionPageId: BINS, dueDate: day(1) });

    expect(todoist.task("bins").due).toMatchObject({
      date: day(1),
      string: "every week",
      is_recurring: true,
    });
    expect(notion.page(BINS).date?.start).toBe(day(1));
    expect(restDueWrites()).toEqual([]);
  });
});

describe("clearing the date of a linked repeating task on the dashboard", () => {
  it("ends the repeat and leaves the task open", async () => {
    await seedWeeklyBins();
    await setTodoistTaskDueAction({ todoistTaskId: "bins", notionPageId: BINS, dueDate: null });

    expect(todoist.task("bins")).toMatchObject({ checked: false, due: null });
    expect(notion.page(BINS)).toMatchObject({ status: "Not started", date: null });
  });
});

describe("editing a linked repeating task", () => {
  it("keeps the rule when only its priority changes in Notion", async () => {
    await seedDailyMeds();
    notion.edit(MEDS, { Priority: { select: { name: "High" } } });
    await notionWebhook(MEDS);

    const task = todoist.task("meds");
    expect(task.priority).toBeGreaterThan(1);
    expect(task.due).toMatchObject({ date: `${day(0)}T19:00:00`, is_recurring: true });
    expect(restDueWrites()).toEqual([]);
  });

  it("keeps the rule when its title is fixed on the dashboard", async () => {
    await seedWeeklyBins();
    await updateTaskAction({ notionPageId: BINS, title: "Take all bins out" });

    expect(todoist.task("bins")).toMatchObject({
      content: "Take all bins out",
      due: { date: day(0), string: "every week", is_recurring: true },
    });
    expect(notion.page(BINS)).toMatchObject({ title: "Take all bins out", date: { start: day(0) } });
    expect(restDueWrites()).toEqual([]);
  });

  it("keeps the rule when a form sends the unchanged date along with a new title", async () => {
    await seedDailyMeds();
    await updateTaskAction({ notionPageId: MEDS, title: "Take both meds", dueDate: day(0) });

    expect(todoist.task("meds")).toMatchObject({
      content: "Take both meds",
      due: { date: `${day(0)}T19:00:00`, string: "every day 7pm", is_recurring: true },
    });
    expect(notion.page(MEDS).date?.start).toContain("T");
    expect(restDueWrites()).toEqual([]);
  });

  it("moves this occurrence, at the same time of day, when Notion gives it a new day", async () => {
    await seedDailyMeds();
    notion.edit(MEDS, { Date: { date: { start: day(2) } } });
    await notionWebhook(MEDS);

    expect(todoist.task("meds").due).toMatchObject({
      date: `${day(2)}T19:00:00`,
      string: "every day 7pm",
      is_recurring: true,
    });
  });

  it("moves this occurrence when Notion gives it a new time", async () => {
    await seedDailyMeds();
    notion.edit(MEDS, { Date: { date: { start: `${day(1)}T08:30:00.000+01:00` } } });
    await notionWebhook(MEDS);

    expect(todoist.task("meds").due).toMatchObject({
      date: `${day(1)}T08:30:00`,
      string: "every day 7pm",
      is_recurring: true,
    });
  });

  it("keeps the rule when the date is removed in Notion", async () => {
    await seedWeeklyBins();
    notion.edit(BINS, { Date: { date: null } });
    await notionWebhook(BINS);

    expect(todoist.task("bins").due).toMatchObject({ date: day(0), is_recurring: true });
  });

  it("writes nothing to Todoist once both sides agree", async () => {
    await seedDailyMeds();
    markDoneInNotion(MEDS);
    await notionWebhook(MEDS);
    forgetWrites();

    // The webhooks our own writes set off, then an ordinary poll.
    minutesPass(1);
    await todoistWebhook("item:completed", "meds");
    await notionWebhook(MEDS);
    await pollTodoist();

    expect(writesTo("todoist")).toEqual([]);
    expect(writesTo("notion")).toEqual([]);
  });
});
