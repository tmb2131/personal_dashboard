/**
 * Reading Notion and Todoist into the app's own copy.
 *
 * Everything else trusts that copy: the dashboard draws it, and the mirrors write
 * whatever it says into the other app. A wrong row here becomes a wrong write there.
 */
import {
  auditTrail,
  cachedPage,
  cachedTask,
  day,
  dueOn,
  forgetWrites,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  onNextRequest,
  pollTodoist,
  PROJECT_PAGE,
  repeats,
  seed,
  todoist,
  todoistWebhook,
  writesTo,
} from "@/test/sync-harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { syncNotion } from "@/lib/sync/notion";
import { reconcileNotionSyncResult } from "@/lib/sync/notion-reconcile";
import { reconcileAllLinks } from "@/lib/sync/reconcile";
import { getTodoistProjectIdByName, syncTodoist } from "@/lib/sync/todoist";
import type { FakeDue } from "@/test/fake-todoist";

installSyncHarness();

const PAINT = "page-buy-paint";

async function seedPaint(due: FakeDue = dueOn(day(3))) {
  await seed({
    tasks: [
      { id: "paint", content: "Buy paint", due },
      { id: "other", content: "Something else" },
    ],
    pages: [{ id: PAINT, title: "Buy paint", date: { start: day(3) } }],
    links: [[PAINT, "paint"]],
  });
}

const statusOf = (name: string) => ({ Status: { status: { name } } });

async function cachedCategory(id: string) {
  const [row] = await db
    .select()
    .from(schema.notionCategories)
    .where(eq(schema.notionCategories.id, id));
  return row;
}

describe("a Notion option the app does not know", () => {
  it("does not stop the other pages from syncing", async () => {
    await seedPaint();
    notion.edit(PAINT, { ...statusOf("Blocked"), Priority: { select: { name: "Urgent" } } });
    notion.addPage({ id: "page-sand-floor", title: "Sand the floor" });
    await syncNotion();

    expect((await cachedPage("page-sand-floor")).title).toBe("Sand the floor");
    expect(await cachedPage(PAINT)).toMatchObject({ status: null, priority: null });
  });

  it("is written down once per sync, so it can be found", async () => {
    await seedPaint();
    notion.edit(PAINT, statusOf("Blocked"));
    await syncNotion();

    expect((await auditTrail()).filter((entry) => entry.op === "unknown_options")).toMatchObject([
      { payload: { options: ["Status: Blocked"] } },
    ]);
  });

  it("stays as it is when the task changes in Todoist", async () => {
    await seedPaint();
    notion.edit(PAINT, statusOf("Blocked"));
    await notionWebhook(PAINT);
    minutesPass();
    todoist.edit("paint", { content: "Buy blue paint" });
    await todoistWebhook("item:updated", "paint");

    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", status: "Blocked" });
  });

  it("still turns Done when the task is ticked in Todoist", async () => {
    await seedPaint();
    notion.edit(PAINT, statusOf("Blocked"));
    await notionWebhook(PAINT);
    minutesPass();
    todoist.complete("paint");
    await todoistWebhook("item:completed", "paint");

    expect(notion.page(PAINT).status).toBe("Done");
  });
});

describe("an option that is renamed in Notion", () => {
  // The pages are what they were. But the app goes by the names, and a finished task
  // whose status it can't read looks like one that was opened again.
  async function seedOneOpenOneDone() {
    await seed({
      tasks: [
        { id: "paint", content: "Buy paint", priority: 4 },
        { id: "sand", content: "Sand the floor", priority: 4 },
        { id: "other", content: "Something else" },
      ],
      pages: [
        { id: PAINT, title: "Buy paint", priority: "High" },
        { id: "page-sand-floor", title: "Sand the floor", priority: "High" },
      ],
      links: [
        [PAINT, "paint"],
        ["page-sand-floor", "sand"],
      ],
    });
    todoist.complete("sand");
    await pollTodoist();
    minutesPass();
    forgetWrites();
  }

  async function syncAnHourLater() {
    minutesPass(60);
    await reconcileNotionSyncResult(await syncNotion(), "test");
    expect(writesTo("todoist")).toEqual([]);
    await reconcileAllLinks();
  }

  it("does not open finished tasks again", async () => {
    await seedOneOpenOneDone();
    notion.renameOption("Status", "Done", "Complete");
    await syncAnHourLater();

    expect(todoist.task("sand").checked).toBe(true);
    expect((await cachedPage("page-sand-floor")).status).toBe("Done");
  });

  it("does not take the priority away in Todoist", async () => {
    await seedOneOpenOneDone();
    notion.renameOption("Priority", "High", "Urgent");
    await syncAnHourLater();

    expect(todoist.task("paint").priority).toBe(4);
    expect((await cachedPage(PAINT)).priority).toBe("High");
  });

  it("makes no difference to a webhook about something else either", async () => {
    await seedOneOpenOneDone();
    notion.renameOption("Status", "Done", "Complete");
    notion.edit("page-sand-floor", { "Task name": { title: [{ text: { content: "Sand it" } }] } });
    await notionWebhook("page-sand-floor");

    expect(todoist.task("sand").checked).toBe(true);
    expect(await cachedPage("page-sand-floor")).toMatchObject({ title: "Sand it", status: "Done" });
  });

  it("is not what happened when one finished page gets a status of its own", async () => {
    await seedOneOpenOneDone();
    notion.edit("page-sand-floor", statusOf("Blocked"));
    await notionWebhook("page-sand-floor");

    expect(todoist.task("sand").checked).toBe(false);
    expect((await cachedPage("page-sand-floor")).status).toBeNull();
  });
});

describe("a column that is renamed in Notion", () => {
  it.each(["Status", "Date", "Priority", "Parent task"])(
    "stops the sync when it is %s, so that nothing is cleared in Todoist",
    async (column) => {
      await seedPaint();
      const before = await cachedPage(PAINT);
      notion.renameColumn(column, `${column} (old)`);
      minutesPass(60);

      await expect(syncNotion()).rejects.toThrow(`"${column}"`);
      await notionWebhook(PAINT, { allowErrors: true });
      await reconcileAllLinks();

      expect(writesTo("todoist")).toEqual([]);
      expect(await cachedPage(PAINT)).toEqual(before);
    },
  );
});

describe("pages that are not in the two databases", () => {
  const moveElsewhere = (id: string) => {
    notion.pages.get(id)!.parent.data_source_id = "ds-recipes";
  };

  it("are ignored, whether or not they look like a task", async () => {
    await seedPaint();
    notion.addPage({ id: "page-pancakes", title: "Pancakes" });
    moveElsewhere("page-pancakes");
    notion.addCategory("page-shopping-list", "Shopping list");
    moveElsewhere("page-shopping-list");
    await notionWebhook("page-pancakes");
    await notionWebhook("page-shopping-list");

    expect(await cachedPage("page-pancakes")).toBeUndefined();
    expect(await cachedCategory("page-pancakes")).toBeUndefined();
    expect(await cachedCategory("page-shopping-list")).toBeUndefined();
  });

  it("leave the task list when they are moved out of it", async () => {
    await seedPaint();
    moveElsewhere(PAINT);
    minutesPass(60);
    await syncNotion();

    expect((await cachedPage(PAINT)).archived).toBe(true);
  });

  it("does not list a category that was deleted in Notion", async () => {
    await seedPaint();
    notion.addCategory("category-garden", "Garden");
    await syncNotion();
    expect((await cachedCategory("category-garden")).archived).toBe(false);

    notion.pages.delete("category-garden");
    minutesPass(60);
    await syncNotion();
    expect((await cachedCategory("category-garden")).archived).toBe(true);
    expect((await cachedCategory("category-work")).archived).toBe(false);
  });
});

describe("a change that arrives while a full sync is reading", () => {
  /** The list is read at one moment and stored at a later one. This happens in between. */
  const whileReading = (list: RegExp, happen: () => Promise<void>) =>
    onNextRequest(list, async () => {
      // The answer is what the list held when it was asked for.
      const answer = list.test("GET /api/v1/tasks")
        ? { results: [...todoist.tasks.values()].filter((t) => !t.checked), next_cursor: null }
        : {
            results: [...notion.pages.values()].filter(
              (page) => page.parent.data_source_id === "ds-todos",
            ),
            has_more: false,
            next_cursor: null,
          };
      const body = JSON.stringify(answer);
      minutesPass(1);
      await happen();
      return new Response(body, { headers: { "content-type": "application/json" } });
    });

  it("is not undone by the older copy of a Todoist task", async () => {
    await seedPaint();
    whileReading(/^GET \/api\/v1\/tasks$/, async () => {
      todoist.edit("paint", { content: "Buy blue paint" });
      await todoistWebhook("item:updated", "paint");
    });
    await pollTodoist();

    expect((await cachedTask("paint")).content).toBe("Buy blue paint");
    expect(notion.page(PAINT).title).toBe("Buy blue paint");
  });

  it("does not make a task that was just added look finished", async () => {
    await seedPaint();
    whileReading(/^GET \/api\/v1\/tasks$/, async () => {
      todoist.addTask({ id: "new", content: "Buy brushes" });
      await todoistWebhook("item:added", "new");
    });
    await pollTodoist();

    expect((await cachedTask("new")).checked).toBe(false);
  });

  it("is not undone by the older copy of a Notion page", async () => {
    await seedPaint();
    whileReading(/^POST \/v1\/data_sources\/ds-todos\/query$/, async () => {
      notion.edit(PAINT, statusOf("Done"));
      await notionWebhook(PAINT);
    });
    await syncNotion();

    expect((await cachedPage(PAINT)).status).toBe("Done");
    expect(todoist.task("paint").checked).toBe(true);
  });

  it("is not undone when it puts a Notion page back to what is stored", async () => {
    await seedPaint();
    notion.edit(PAINT, statusOf("Done"));
    whileReading(/^POST \/v1\/data_sources\/ds-todos\/query$/, async () => {
      notion.edit(PAINT, statusOf("Not started"));
      await notionWebhook(PAINT);
    });
    await syncNotion();

    expect((await cachedPage(PAINT)).status).toBe("Not started");
  });
});

describe("a task list that has grown for years", () => {
  it("still syncs, and only names what changed", async () => {
    await seedPaint();
    // More than Postgres takes in one statement here.
    for (let i = 1; i <= 1_800; i++) {
      notion.addPage({ id: `old-${i}`, title: `Task ${i}`, status: "Done", parent: PROJECT_PAGE });
    }
    expect((await syncNotion()).changedPageIds).toHaveLength(1_800);
    expect((await cachedPage("old-1800")).title).toBe("Task 1800");

    minutesPass();
    notion.edit("old-1700", statusOf("Not started"));
    expect(await syncNotion()).toMatchObject({
      todos: 1_802,
      gone: 0,
      changedPageIds: ["old-1700"],
    });
  });
});

describe("a webhook about nothing the app keeps", () => {
  it("does not make the Todoist task look newer than it is", async () => {
    await seedPaint();
    const before = (await cachedTask("paint")).updatedAt;
    await todoistWebhook("item:updated", "paint");

    expect((await cachedTask("paint")).updatedAt).toEqual(before);
  });

  it("does not make the Notion page look newer than it is", async () => {
    await seedPaint();
    const before = (await cachedPage(PAINT)).updatedAt;
    await notionWebhook(PAINT);

    expect((await cachedPage(PAINT)).updatedAt).toEqual(before);
  });

  it("only asks Notion about the page itself, not about what it sits in", async () => {
    await seedPaint();
    await notionWebhook(PAINT, { data: { parent: { id: "the-to-dos-database", type: "database" } } });

    const [entry] = (await auditTrail()).filter(
      (e) => e.source === "webhook-notion" && e.op === "incremental",
    );
    expect(entry.payload).toMatchObject({ pageIds: [PAINT], perPageErrors: [] });
  });
});

describe("a tick whose task cannot be read back", () => {
  const todoistIsDown = () =>
    onNextRequest(/^GET \/api\/v1\/tasks\/paint$/, () => new Response("{}", { status: 400 }));

  it("completes a one-off task all the same", async () => {
    await seedPaint();
    todoist.complete("paint");
    todoistIsDown();
    await todoistWebhook("item:completed", "paint");

    expect(notion.page(PAINT).status).toBe("Done");
  });

  it("does not retire a repeating task, which only moved to its next date", async () => {
    await seedPaint(repeats("every day", day(3)));
    todoist.complete("paint");
    todoistIsDown();
    await todoistWebhook("item:completed", "paint");

    expect((await cachedTask("paint")).checked).toBe(false);
    expect(writesTo("notion")).toEqual([]);

    await pollTodoist();
    expect(notion.page(PAINT)).toMatchObject({ status: "Not started", date: { start: day(4) } });
  });
});

describe("a database that is no longer connected to the app", () => {
  // Notion says "not found" about each of its pages, as it does about a deleted one.
  // Taken at its word, it had the app complete every task that was touched in Todoist.
  async function disconnected() {
    await seedPaint();
    notion.connected = false;
  }

  async function connectedAgain() {
    notion.connected = true;
    minutesPass(1);
    await syncNotion();
    await pollTodoist();
    await reconcileAllLinks();
  }

  it("does not cost a task that is edited in Todoist", async () => {
    await disconnected();
    todoist.edit("paint", { content: "Buy white paint" });
    await todoistWebhook("item:updated", "paint", { allowErrors: true });
    await reconcileAllLinks();

    expect(todoist.task("paint")).toMatchObject({ checked: false, content: "Buy white paint" });
    expect((await cachedPage(PAINT)).archived).toBe(false);

    await connectedAgain();
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy white paint", status: "Not started" });
  });

  it("does not hide a page that a webhook is about", async () => {
    await disconnected();
    await notionWebhook(PAINT, { allowErrors: true });

    expect((await cachedPage(PAINT)).archived).toBe(false);
    expect(todoist.task("paint").checked).toBe(false);
  });

  it("still gets to hear about a task that was deleted in Todoist", async () => {
    await disconnected();
    todoist.edit("paint", { is_deleted: true });
    await todoistWebhook("item:deleted", "paint", { allowErrors: true });

    await connectedAgain();
    expect(notion.page(PAINT).status).toBe("Done");
    expect([...todoist.tasks.values()].filter((task) => task.content === "Buy paint")).toHaveLength(1);
  });
});

describe("an account with more projects than Todoist lists at once", () => {
  it("reads them all", async () => {
    await seedPaint();
    for (let n = 1; n <= 230; n++) todoist.addProject(`project-${n}`, `Project ${n}`);
    todoist.addTask({ id: "last", content: "Filed at the end", project_id: "project-230" });
    await syncTodoist();

    const projects = await db.select().from(schema.todoistProjects);
    expect(projects.map((project) => project.id)).toContain("project-230");
    expect(await getTodoistProjectIdByName("project 230")).toBe("project-230");
  });
});

describe("the daily reconcile", () => {
  it("leaves a pair alone when a page only has an option it does not know", async () => {
    await seedPaint();
    notion.edit(PAINT, statusOf("Blocked"));
    await reconcileAllLinks();

    expect(notion.page(PAINT).status).toBe("Blocked");
    expect(todoist.task("paint").checked).toBe(false);
  });
});
