/**
 * Adding and editing tasks on the dashboard, which writes to two apps in a row.
 * Either one can refuse. Whatever happens, nothing the user typed may get lost or
 * end up there twice.
 */
import {
  PROJECT_PAGE,
  auditTrail,
  cachedTask,
  day,
  dueOn,
  installSyncHarness,
  notion,
  notionWebhook,
  onNextRequest,
  seed,
  todoist,
  todoistWebhook,
  writesTo,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import {
  createProjectSubtaskAction,
  pushNotionTaskToTodoistAction,
  quickAddAction,
  setTodoistTaskDueAction,
  setTripDatesAction,
  updateTaskAction,
} from "@/app/actions";

installSyncHarness();

const PAINT = "page-buy-paint";
const LAUNCH = { notionProjectPageId: PROJECT_PAGE, notionProjectTitle: "Launch" };

const refuse = () => new Response("{}", { status: 400 });
const notionRefusesTheNewPage = () => onNextRequest(/^POST \/v1\/pages$/, refuse);

const openTasks = (content: string) =>
  [...todoist.tasks.values()].filter((t) => t.content === content && !t.is_deleted && !t.checked);
const pages = (title: string) =>
  [...notion.pages.values()].filter(
    ({ id, properties }) => "Task name" in properties && notion.page(id).title === title,
  );

async function seedPaint(only?: "todoist" | "notion") {
  await seed({
    tasks:
      only === "notion"
        ? []
        : [{ id: "paint", content: "Buy paint", due: dueOn(day(3)), project_id: "todoist-notion" }],
    pages: only === "todoist" ? [] : [{ id: PAINT, title: "Buy paint", date: { start: day(3) } }],
    links: only ? [] : [[PAINT, "paint"]],
  });
}

describe("adding a sub-task to a project", () => {
  const add = () =>
    createProjectSubtaskAction({
      notionParentPageId: PROJECT_PAGE,
      title: "Buy paint",
      description: "Two litres",
      dueDate: day(3),
    });

  it("makes one task in both apps", async () => {
    await seed({});
    expect(await add()).toEqual({ ok: true });

    expect(todoist.taskNamed("Buy paint")).toMatchObject({
      project_id: "todoist-notion",
      description: "Two litres",
      due: { date: day(3) },
    });
    expect(notion.pageTitled("Buy paint")).toMatchObject({
      notes: "Two litres",
      date: { start: day(3) },
    });
  });

  it("leaves nothing behind when Notion refuses, so trying again makes one task", async () => {
    await seed({});
    notionRefusesTheNewPage();
    expect(await add()).toMatchObject({ ok: false });
    expect(openTasks("Buy paint")).toEqual([]);

    expect(await add()).toEqual({ ok: true });
    expect(openTasks("Buy paint")).toHaveLength(1);
    expect(pages("Buy paint")).toHaveLength(1);
  });

  it("does not get a second task when Notion reports the page before the two are linked", async () => {
    await seed({});
    onNextRequest(/^GET \/v1\/pages\/notion-page-/, () =>
      notionWebhook(notion.pageTitled("Buy paint").id),
    );
    expect(await add()).toEqual({ ok: true });

    expect(openTasks("Buy paint")).toHaveLength(1);
    expect(pages("Buy paint")).toHaveLength(1);
  });
});

describe("quick add", () => {
  it("says where the task went and when it is due", async () => {
    await seed({});
    expect(await quickAddAction("Buy paint tomorrow 3pm !1", LAUNCH)).toEqual({
      ok: true,
      summary: "Added to Launch · Tomorrow 3p · p1",
    });
  });

  it("keeps the task when Notion refuses, and does not ask to type it again", async () => {
    await seed({});
    notionRefusesTheNewPage();
    const result = await quickAddAction("Buy paint tomorrow", LAUNCH);

    expect(result).toMatchObject({ ok: true, summary: "Added to Todoist · Tomorrow" });
    expect(result).toHaveProperty("warning", expect.stringContaining("Not in Notion yet"));
    expect(await cachedTask(todoist.taskNamed("Buy paint").id)).toMatchObject({ checked: false });
  });

  it("only takes the same words for a double click when the date is the same too", async () => {
    await seed({});
    await quickAddAction("Call mum today");
    await quickAddAction("Call mum today");
    await quickAddAction("Call mum tomorrow");
    expect(openTasks("Call mum").map((t) => t.due?.date)).toEqual([day(0), day(1)]);
  });

  it("asks for more than a date", async () => {
    await seed({});
    expect(await quickAddAction("tomorrow")).toMatchObject({ ok: false });
    expect(writesTo("todoist")).toEqual([]);
  });

  it("finds a project that Todoist only lists on its second page", async () => {
    await seed({});
    for (let i = 0; i < 230; i++) todoist.addProject(`project-${i}`, `Project ${i}`);
    todoist.addProject("todoist-garden", "Garden");
    await quickAddAction("Buy soil @Garden");
    expect(todoist.taskNamed("Buy soil").project_id).toBe("todoist-garden");
  });

  it("finds a project whose name has a hyphen, typed with a hyphen for each space", async () => {
    await seed({});
    todoist.addProject("todoist-follow-up", "Follow-up calls");
    expect(await quickAddAction("Ring the bank @follow-up-calls")).toEqual({
      ok: true,
      summary: "Added to Follow-up calls",
    });
    expect(todoist.taskNamed("Ring the bank").project_id).toBe("todoist-follow-up");
  });
});

describe("editing a task's text", () => {
  it("reaches both sides of a linked task", async () => {
    await seedPaint();
    await updateTaskAction({ todoistTaskId: "paint", title: "Buy blue paint" });
    await updateTaskAction({ notionPageId: PAINT, description: "Two litres" });

    expect(todoist.task("paint")).toMatchObject({
      content: "Buy blue paint",
      description: "Two litres",
    });
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", notes: "Two litres" });
  });

  it("works for a task that is in one app only", async () => {
    await seedPaint("notion");
    await updateTaskAction({ notionPageId: PAINT, description: "Two litres" });
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy paint", notes: "Two litres" });

    await seedPaint("todoist");
    await updateTaskAction({ todoistTaskId: "paint", title: "Buy blue paint", description: "" });
    expect(todoist.task("paint")).toMatchObject({ content: "Buy blue paint", description: "" });
  });

  it("takes a description that is longer than Notion takes in one piece", async () => {
    await seedPaint();
    const description = "Two litres, please 🎨. ".repeat(250).trim();
    expect(await updateTaskAction({ notionPageId: PAINT, description })).toEqual({ ok: true });
    expect(notion.page(PAINT).notes).toBe(description);
    expect(todoist.task("paint").description).toBe(description);
  });
});

describe("adding a Notion task to Todoist", () => {
  it("keeps it In progress, and files it with the other tasks from Notion", async () => {
    await seed({ pages: [{ id: PAINT, title: "Buy paint", status: "In progress" }] });
    expect(await pushNotionTaskToTodoistAction(PAINT)).toEqual({ ok: true });

    const task = todoist.taskNamed("Buy paint");
    expect(task).toMatchObject({
      project_id: "todoist-notion",
      labels: ["Launch", "in-progress"],
    });
    await todoistWebhook("item:added", task.id);
    expect(notion.page(PAINT).status).toBe("In progress");
  });
});

describe("a new date that only Todoist accepts", () => {
  it("reaches Notion with the next thing Todoist says about the task", async () => {
    await seedPaint();
    onNextRequest(/^PATCH .*page-buy-paint$/, refuse);
    const result = await setTodoistTaskDueAction({ todoistTaskId: "paint", dueDate: day(6) });
    expect(result).toMatchObject({ ok: false });
    expect(todoist.task("paint").due?.date).toBe(day(6));

    await todoistWebhook("item:updated", "paint", { allowErrors: true });
    expect(notion.page(PAINT).date).toEqual({ start: day(6), end: null });
  });
});

describe("new dates for a trip that is in Todoist too", () => {
  it("reach Todoist", async () => {
    await seedPaint();
    await setTripDatesAction({ notionPageId: PAINT, dateStart: day(10), dateEnd: day(14) });
    expect(todoist.task("paint").due?.date).toBe(day(10));
    expect(notion.page(PAINT).date).toEqual({ start: day(10), end: day(14) });
    expect((await auditTrail()).filter((entry) => entry.error)).toEqual([]);
  });
});
