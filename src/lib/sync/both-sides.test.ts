/**
 * A task that was changed in both apps before the sync got to it.
 *
 * Webhooks keep that window to a few seconds, but one that goes missing stretches
 * it to hours. Whatever was changed on one side only has to survive. Where both
 * sides changed the same thing, the side the app hears from last wins.
 */
import {
  cachedPage,
  cachedTask,
  day,
  dueOn,
  installSyncHarness,
  linkRecord,
  minutesPass,
  notion,
  notionWebhook,
  onNextRequest,
  pollTodoist,
  recordTheOldWay,
  repeats,
  seed,
  todoist,
  todoistWebhook,
  writesTo,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { applyDashboardToggle } from "@/lib/sync/orchestrator";
import { reconcileAllLinks } from "@/lib/sync/reconcile";
import { syncNotion } from "@/lib/sync/notion";
import type { FakeDue } from "@/test/fake-todoist";

installSyncHarness();

const PAINT = "page-buy-paint";

async function seedPaint(due: FakeDue = dueOn(day(3))) {
  await seed({
    tasks: [
      { id: "paint", content: "Buy paint", due, project_id: "todoist-notion" },
      // Todoist never answers with an empty list here; see `syncTodoist`.
      { id: "other", content: "Something else" },
    ],
    pages: [{ id: PAINT, title: "Buy paint", date: { start: day(3) } }],
    links: [[PAINT, "paint"]],
  });
}

const titled = (content: string) => ({ "Task name": { title: [{ text: { content } }] } });
const status = (name: string) => ({ Status: { status: { name } } });
const dated = (start: string) => ({ Date: { date: { start } } });

/** What was sent to either app about this pair. The other task leads its own life. */
const writesToPaint = () =>
  [...writesTo("notion"), ...writesTo("todoist")].filter(({ path }) =>
    path.endsWith(`/${PAINT}`) || path.includes("/tasks/paint"),
  );

const notionHears = () => notionWebhook(PAINT);
const todoistHears = (event = "item:updated") => todoistWebhook(event, "paint");

/** Both orders in which the two webhooks can arrive. */
const eitherWayRound = (then: (deliver: () => Promise<void>) => Promise<void>) => {
  it("when Notion's news comes first", () =>
    then(async () => {
      await notionHears();
      await todoistHears();
    }));
  it("when Todoist's news comes first", () =>
    then(async () => {
      await todoistHears();
      await notionHears();
    }));
};

describe("a new title in Notion and a new date in Todoist both arrive", () => {
  eitherWayRound(async (deliver) => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint"));
    todoist.edit("paint", { due: dueOn(day(6)) });
    await deliver();

    const both = { title: "Buy blue paint", date: { start: day(6) } };
    expect(notion.page(PAINT)).toMatchObject(both);
    expect(todoist.task("paint")).toMatchObject({ content: both.title, due: { date: day(6) } });
  });
});

describe("a priority in Notion and a new title in Todoist both arrive", () => {
  eitherWayRound(async (deliver) => {
    await seedPaint();
    notion.edit(PAINT, { Priority: { select: { name: "High" } } });
    todoist.edit("paint", { content: "Buy blue paint" });
    await deliver();

    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", priority: "High" });
    expect(todoist.task("paint")).toMatchObject({ content: "Buy blue paint", priority: 4 });
  });
});

describe("In progress in Notion survives a new date in Todoist", () => {
  eitherWayRound(async (deliver) => {
    await seedPaint();
    notion.edit(PAINT, status("In progress"));
    todoist.edit("paint", { due: dueOn(day(6)) });
    await deliver();

    expect(notion.page(PAINT)).toMatchObject({ status: "In progress", date: { start: day(6) } });
    expect(todoist.task("paint")).toMatchObject({
      labels: ["in-progress"],
      due: { date: day(6) },
    });
  });
});

describe("Done in Notion is not undone by an edit in Todoist", () => {
  eitherWayRound(async (deliver) => {
    await seedPaint();
    notion.edit(PAINT, status("Done"));
    todoist.edit("paint", { content: "Buy blue paint" });
    await deliver();

    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", status: "Done" });
    expect(todoist.task("paint")).toMatchObject({ content: "Buy blue paint", checked: true });
  });
});

describe("a tick in Todoist is not undone by an edit in Notion", () => {
  eitherWayRound(async (deliver) => {
    await seedPaint();
    todoist.complete("paint");
    notion.edit(PAINT, titled("Buy blue paint"));
    await deliver();

    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", status: "Done" });
    expect(todoist.task("paint").checked).toBe(true);
  });
});

describe("the same field changed on both sides", () => {
  it("goes by the side the app hears from last", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint"));
    await notionHears();
    minutesPass();
    todoist.edit("paint", { content: "Buy green paint" });
    await todoistHears();

    expect(notion.page(PAINT).title).toBe("Buy green paint");
    expect(todoist.task("paint").content).toBe("Buy green paint");
  });

  it("ends up the same in both apps when neither has been heard yet", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint"));
    todoist.edit("paint", { content: "Buy green paint" });
    await notionHears();
    await todoistHears();

    expect(notion.page(PAINT).title).toBe(todoist.task("paint").content);
  });
});

describe("an edit whose webhook went missing", () => {
  it("turns up while the other side is being written, and is passed on right away", async () => {
    await seedPaint();
    todoist.edit("paint", { due: dueOn(day(6)) }); // Nobody tells the app.
    notion.edit(PAINT, titled("Buy blue paint"));
    await notionHears();

    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", date: { start: day(6) } });
  });

  it("is still an edit when it is found hours later", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint")); // Nobody tells the app.
    minutesPass(30);
    todoist.edit("paint", { due: dueOn(day(6)) });
    await todoistHears();
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", date: { start: day(6) } });

    minutesPass(180);
    await reconcileAllLinks();
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", date: { start: day(6) } });
    expect(todoist.task("paint")).toMatchObject({
      content: "Buy blue paint",
      due: { date: day(6) },
    });
  });

  it("still goes across if the task was ticked on the dashboard before it could", async () => {
    await seedPaint();
    const tick = (done: boolean) =>
      applyDashboardToggle({ notionPageId: PAINT, todoistTaskId: "paint", done });
    notion.edit(PAINT, titled("Buy blue paint"));
    await syncNotion(); // The app has it now, but has passed nothing on.
    await tick(true);
    // A done task takes no edits.
    expect(todoist.task("paint")).toMatchObject({ content: "Buy paint", checked: true });
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", status: "Done" });

    await tick(false);
    expect(todoist.task("paint")).toMatchObject({ content: "Buy blue paint", checked: false });
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", status: "Not started" });
  });
});

describe("a title that only changes case", () => {
  it("goes across like any other", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy PAINT"));
    await notionHears();

    expect(todoist.task("paint").content).toBe("Buy PAINT");
  });
});

describe("a repeating task", () => {
  const everyDay = () => seedPaint(repeats("every day", day(3)));
  const nextDate = () => {
    expect(todoist.task("paint")).toMatchObject({
      checked: false,
      due: { date: day(4), is_recurring: true },
    });
    expect(notion.page(PAINT)).toMatchObject({ status: "Not started", date: { start: day(4) } });
  };

  describe("ticked in both apps, has one occurrence completed", () => {
    eitherWayRound(async (deliver) => {
      await everyDay();
      notion.edit(PAINT, status("Done"));
      todoist.complete("paint");
      await deliver();
      nextDate();
    });
  });

  describe("ticked in Notion and renamed in Todoist, does both", () => {
    eitherWayRound(async (deliver) => {
      await everyDay();
      notion.edit(PAINT, status("Done"));
      todoist.edit("paint", { content: "Buy blue paint" });
      await deliver();

      nextDate();
      expect(notion.page(PAINT).title).toBe("Buy blue paint");
      expect(todoist.task("paint").content).toBe("Buy blue paint");
    });
  });

  describe("ticked in Todoist and renamed in Notion, does both", () => {
    eitherWayRound(async (deliver) => {
      await everyDay();
      todoist.complete("paint");
      notion.edit(PAINT, titled("Buy blue paint"));
      await deliver();

      nextDate();
      expect(notion.page(PAINT).title).toBe("Buy blue paint");
      expect(todoist.task("paint").content).toBe("Buy blue paint");
    });
  });

  it("is not completed twice when the dashboard has yet to hear about the first tick", async () => {
    await everyDay();
    todoist.complete("paint");
    await applyDashboardToggle({ notionPageId: PAINT, todoistTaskId: "paint", done: true });
    nextDate();
  });

  it("whose page was left on Done, is not ticked by a new title", async () => {
    await everyDay();
    // Before the sync knew about repeating tasks, it recorded this as in step.
    notion.edit(PAINT, status("Done"));
    await syncNotion();
    await linkRecord(PAINT, "now");
    minutesPass();
    notion.edit(PAINT, titled("Buy blue paint"));
    await notionHears();

    expect(todoist.task("paint")).toMatchObject({ content: "Buy blue paint", due: { date: day(3) } });
    expect(notion.page(PAINT)).toMatchObject({ status: "Not started", date: { start: day(3) } });
  });
});

describe("a task that is done", () => {
  async function finished() {
    await seedPaint();
    todoist.complete("paint");
    await todoistHears("item:completed");
    minutesPass();
  }

  it("takes a new title from Notion when it is reopened there", async () => {
    await finished();
    notion.edit(PAINT, titled("Buy blue paint"));
    await notionHears();
    minutesPass();
    notion.edit(PAINT, status("In progress"));
    await notionHears();

    expect(todoist.task("paint")).toMatchObject({
      content: "Buy blue paint",
      checked: false,
      labels: ["in-progress"],
    });
  });

  it("takes a new title from Notion when it is reopened in Todoist", async () => {
    await finished();
    notion.edit(PAINT, titled("Buy blue paint"));
    await notionHears();
    minutesPass();
    todoist.edit("paint", { checked: false, completed_at: null });
    await todoistHears("item:uncompleted");

    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", status: "Not started" });
    expect(todoist.task("paint").content).toBe("Buy blue paint");
  });
});

describe("a page that comes back from the archive", () => {
  it("brings its Todoist task back", async () => {
    await seedPaint();
    notion.edit(PAINT, { Archived: { checkbox: true } });
    await notionHears();
    expect(todoist.task("paint").checked).toBe(true);

    minutesPass();
    notion.edit(PAINT, { Archived: { checkbox: false } });
    await notionHears();
    expect(todoist.task("paint").checked).toBe(false);
    expect(notion.page(PAINT).status).toBe("Not started");
  });
});

describe("a task that is typed in Notion while its Todoist task is being made", () => {
  it("gets the whole title", async () => {
    await seedPaint();
    notion.addPage({ id: "page-sand", title: "Sand", parent: "project-launch" });
    onNextRequest(/^POST \/api\/v1\/tasks$/, async () => {
      minutesPass(1);
      notion.edit("page-sand", titled("Sand the floor"));
      await syncNotion();
    });
    await notionWebhook("page-sand");

    expect(todoist.taskNamed("Sand the floor").checked).toBe(false);
  });
});

describe("links from before the app kept track of single fields", () => {
  it("are brought up to date by the reconcile, without touching either app", async () => {
    await seedPaint();
    await recordTheOldWay(PAINT);
    await reconcileAllLinks();
    expect(writesToPaint()).toEqual([]);

    minutesPass();
    notion.edit(PAINT, titled("Buy blue paint"));
    todoist.edit("paint", { due: dueOn(day(6)) });
    await todoistHears();
    await notionHears();
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", date: { start: day(6) } });
  });

  it("let the side that changed lead until then", async () => {
    await seedPaint();
    await recordTheOldWay(PAINT);
    notion.edit(PAINT, { ...titled("Buy blue paint"), ...dated(day(5)) });
    await notionHears();

    expect(todoist.task("paint")).toMatchObject({
      content: "Buy blue paint",
      due: { date: day(5) },
    });
  });
});

describe("once both sides agree", () => {
  it("nothing more is written, whatever arrives", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint"));
    todoist.edit("paint", { due: dueOn(day(6)), priority: 4 });
    await notionHears();
    await todoistHears();
    const sent = writesToPaint();
    expect(sent).toHaveLength(2);

    await notionHears();
    await todoistHears();
    await pollTodoist();
    minutesPass();
    await reconcileAllLinks();
    expect(writesToPaint()).toEqual(sent);
    expect((await cachedPage(PAINT)).title).toBe("Buy blue paint");
    expect((await cachedTask("paint")).priority).toBe(4);
  });
});
