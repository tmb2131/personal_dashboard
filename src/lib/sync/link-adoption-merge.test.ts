/**
 * Linking a Notion page and a Todoist task that already existed separately and
 * share a title.
 *
 * Neither side has seen the other, so a blank field means "never filled in", not
 * "cleared". Treating it as cleared used to erase the fuller side.
 */
import {
  PROJECT_PAGE,
  day,
  dueAt,
  dueOn,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  onNextRequest,
  pollTodoist,
  repeats,
  seed,
  todoist,
  writesTo,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { updateProjectSubtaskAction } from "@/app/actions";
import { db, schema } from "@/lib/db";
import { reconcileAllLinks } from "@/lib/sync/reconcile";
import type { PageSeed } from "@/test/fake-notion";
import type { TaskSeed } from "@/test/fake-todoist";

installSyncHarness();

const PAINT = "page-buy-paint";

/** Priority 4 is Todoist's highest, shown there as "p1". */
const plannedTask: TaskSeed = {
  id: "paint",
  content: "Buy paint",
  priority: 4,
  due: dueOn(day(3)),
};

/** The task is in Todoist first; the page is typed into Notion a while later. */
async function typeIntoNotion(task: TaskSeed, page: Omit<PageSeed, "id" | "title"> = {}) {
  await seed({ tasks: [task] });
  notion.addPage({ id: PAINT, title: "Buy paint", parent: PROJECT_PAGE, ...page });
}

/** The page is in Notion first; the task is typed into Todoist a while later. */
async function typeIntoTodoist(page: Omit<PageSeed, "id" | "title">, task: Omit<TaskSeed, "id" | "content">) {
  await seed({ pages: [{ id: PAINT, title: "Buy paint", ...page }] });
  todoist.addTask({ id: "paint", content: "Buy paint", ...task });
}

const links = () => db.select().from(schema.taskLinks);

describe("typing the title of an existing Todoist task into Notion", () => {
  it("fills in the Notion page and leaves the task as it was", async () => {
    await typeIntoNotion(plannedTask);
    await notionWebhook(PAINT);

    expect(await links()).toHaveLength(1);
    expect(todoist.task("paint")).toMatchObject({ priority: 4, due: dueOn(day(3)) });
    expect(notion.page(PAINT)).toMatchObject({ priority: "High", date: { start: day(3) } });
    expect(writesTo("todoist")).toEqual([]);
  });

  // The first webhook links the pair; it was the second that wiped the task.
  it("still leaves the task alone on the webhooks that follow", async () => {
    await typeIntoNotion(plannedTask);
    await notionWebhook(PAINT);
    minutesPass(1);
    await notionWebhook(PAINT);
    await pollTodoist();

    expect(todoist.task("paint")).toMatchObject({ priority: 4, due: dueOn(day(3)) });
    expect(writesTo("todoist")).toEqual([]);
  });

  it("does the same when Reconcile is what links them", async () => {
    await typeIntoNotion(plannedTask);
    const result = await reconcileAllLinks();

    expect(result.adopted.adopted).toBe(1);
    expect(todoist.task("paint")).toMatchObject({ priority: 4, due: dueOn(day(3)) });
    expect(notion.page(PAINT)).toMatchObject({ priority: "High", date: { start: day(3) } });
  });

  it("keeps the repeat rule and gives the page the next date", async () => {
    await typeIntoNotion({ ...plannedTask, due: repeats("every week", day(3)) }, { date: { start: day(1) } });
    await notionWebhook(PAINT);

    expect(todoist.task("paint").due).toMatchObject({ date: day(3), is_recurring: true });
    expect(notion.page(PAINT).date?.start).toBe(day(3));
  });

  it("keeps a time that only one side has", async () => {
    await typeIntoNotion({ ...plannedTask, due: dueAt(day(3), "15:00") }, { date: { start: day(3) } });
    await notionWebhook(PAINT);

    expect(todoist.task("paint").due).toEqual(dueAt(day(3), "15:00"));
    expect(new Date(notion.page(PAINT).date!.start)).toEqual(new Date(`${day(3)}T15:00:00+01:00`));
  });

  it("takes the newer side where both are filled in and disagree", async () => {
    await typeIntoNotion(plannedTask, { date: { start: day(6) }, priority: "Low" });
    await notionWebhook(PAINT);

    expect(todoist.task("paint").due?.date).toBe(day(6));
    expect(todoist.task("paint").priority).toBeLessThan(4);
    expect(notion.page(PAINT)).toMatchObject({ priority: "Low", date: { start: day(6) } });
  });
});

describe("typing the title of an existing Notion task into Todoist", () => {
  it("fills in the Todoist task and leaves the page as it was", async () => {
    await typeIntoTodoist({ date: { start: day(2), end: day(4) }, priority: "High", status: "In progress" }, {});
    await reconcileAllLinks();

    expect(notion.page(PAINT)).toMatchObject({
      status: "In progress",
      priority: "High",
      date: { start: day(2), end: day(4) },
    });
    expect(todoist.task("paint")).toMatchObject({
      priority: 4,
      labels: ["in-progress"],
      due: { date: day(2) },
    });
    expect(writesTo("notion")).toEqual([]);
  });
});

describe("when filling in fails partway", () => {
  async function linkedButNotFilledIn() {
    await typeIntoNotion(plannedTask);
    onNextRequest(/^PATCH .*page-buy-paint$/, () => new Response("{}", { status: 400 }));
    await notionWebhook(PAINT, { allowErrors: true });
    expect(notion.page(PAINT).date).toBeNull();
    minutesPass(1);
  }

  it("merges on the next pass instead of letting one side win", async () => {
    await linkedButNotFilledIn();
    await notionWebhook(PAINT, { allowErrors: true });

    expect(todoist.task("paint")).toMatchObject({ priority: 4, due: dueOn(day(3)) });
    expect(notion.page(PAINT)).toMatchObject({ priority: "High", date: { start: day(3) } });
  });

  it("still does so after an edit on the dashboard in between", async () => {
    await linkedButNotFilledIn();
    await updateProjectSubtaskAction({ notionPageId: PAINT, title: "Buy white paint" });
    await notionWebhook(PAINT, { allowErrors: true });

    expect(todoist.task("paint")).toMatchObject({
      content: "Buy white paint",
      priority: 4,
      due: dueOn(day(3)),
    });
    expect(notion.page(PAINT)).toMatchObject({
      title: "Buy white paint",
      priority: "High",
      date: { start: day(3) },
    });
  });
});
