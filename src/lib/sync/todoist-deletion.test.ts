/**
 * Deleting a task in Todoist marks its Notion page Done.
 *
 * The app can hear about a deletion in three ways: the webhook, the poll noticing
 * the task has gone, or the daily replay of missed webhooks. They have to agree.
 */
import {
  auditTrail,
  cachedPage,
  cachedTask,
  day,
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
  todoistWebhook,
  writesTo,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { replayOrphanWebhookEvents } from "@/lib/sync/orphan-replay";
import type { FakeDue } from "@/test/fake-todoist";

installSyncHarness();

const PAINT = "page-buy-paint";

async function seedPaint(due: FakeDue = dueOn(day(3))) {
  await seed({
    tasks: [
      { id: "paint", content: "Buy paint", priority: 4, due },
      // Todoist never answers with an empty list here. The poll ignores one, in
      // case it is a fault rather than an empty account.
      { id: "other", content: "Something else" },
    ],
    pages: [{ id: PAINT, title: "Buy paint", priority: "High", notes: "Two tins", date: { start: day(3) } }],
    links: [[PAINT, "paint"]],
  });
}

const deleteInTodoist = () => todoist.edit("paint", { is_deleted: true });

/** Done, and otherwise untouched. */
const doneButIntact = {
  title: "Buy paint",
  status: "Done",
  priority: "High",
  notes: "Two tins",
  date: { start: day(3), end: null },
};

describe("deleting a linked task in Todoist", () => {
  it("marks the Notion page Done when the webhook arrives first", async () => {
    await seedPaint();
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");

    expect(notion.page(PAINT)).toEqual(doneButIntact);
    expect((await cachedPage(PAINT)).status).toBe("Done");
    expect((await cachedTask("paint")).checked).toBe(true);
  });

  it("marks the Notion page Done when the poll notices first", async () => {
    await seedPaint();
    deleteInTodoist();
    await pollTodoist();

    expect(notion.page(PAINT)).toEqual(doneButIntact);
  });

  it("marks the Notion page Done once, however many ways the news arrives", async () => {
    await seedPaint();
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");
    minutesPass(1);
    await pollTodoist();
    await todoistWebhook("item:deleted", "paint");
    await notionWebhook(PAINT);

    expect(notion.page(PAINT)).toEqual(doneButIntact);
    expect(writesTo("notion")).toHaveLength(1);
    expect(writesTo("todoist")).toEqual([]);
  });

  it("marks the page of a repeating task Done, with no next date", async () => {
    await seedPaint(repeats("every week", day(3)));
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");

    expect(notion.page(PAINT)).toEqual(doneButIntact);
  });

  it("marks the Notion page Done from the replay of a webhook that was cut off", async () => {
    await seedPaint();
    deleteInTodoist();
    await db.insert(schema.auditLog).values({
      id: "missed",
      source: "webhook-todoist",
      op: "event_received",
      payload: { fingerprint: "missed", eventName: "item:deleted", eventData: { id: "paint" } },
    });
    minutesPass(60);
    await replayOrphanWebhookEvents();

    expect(notion.page(PAINT)).toEqual(doneButIntact);
  });

  it("does not reopen the page for an edit that is reported after the deletion", async () => {
    await seedPaint();
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");
    // Todoist can still hand out a task it has deleted, marked as such.
    onNextRequest(/^GET .*\/tasks\/paint$/, () => Response.json(todoist.task("paint")));
    await todoistWebhook("item:updated", "paint");

    expect(notion.page(PAINT)).toEqual(doneButIntact);
  });

  it("leaves a page alone that is already Done", async () => {
    await seedPaint();
    notion.edit(PAINT, { Status: { status: { name: "Done" } } });
    await notionWebhook(PAINT);
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");

    expect(writesTo("notion")).toEqual([]);
  });

  it("copes with a page that has been deleted in Notion too", async () => {
    await seedPaint();
    deleteInTodoist();
    notion.pages.delete(PAINT);
    await todoistWebhook("item:deleted", "paint");

    expect((await cachedPage(PAINT)).archived).toBe(true);
  });

  it("records the deletion so a later replay does not repeat it", async () => {
    await seedPaint();
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");

    expect((await auditTrail()).map((entry) => entry.op)).toContain("item_deleted");
  });

  it("reports a failure instead of losing it, and the poll puts it right", async () => {
    await seedPaint();
    deleteInTodoist();
    onNextRequest(/^PATCH .*page-buy-paint$/, () => new Response("{}", { status: 400 }));
    await todoistWebhook("item:deleted", "paint", { allowErrors: true });
    expect(notion.page(PAINT).status).toBe("Not started");
    expect((await auditTrail()).some((entry) => entry.error)).toBe(true);

    minutesPass(1);
    await pollTodoist();
    expect(notion.page(PAINT)).toEqual(doneButIntact);
  });
});

describe("deleting a task that has no Notion page", () => {
  it("forgets it and writes nothing to Notion", async () => {
    await seedPaint();
    todoist.edit("other", { is_deleted: true });
    await todoistWebhook("item:deleted", "other");

    expect(await cachedTask("other")).toBeUndefined();
    expect(writesTo("notion")).toEqual([]);
  });
});

describe("changing your mind", () => {
  it("reopens the page when the deletion is undone in Todoist", async () => {
    await seedPaint();
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");
    minutesPass(1);
    todoist.edit("paint", { is_deleted: false });
    await pollTodoist();

    expect(notion.page(PAINT)).toMatchObject({ status: "Not started", date: { start: day(3) } });
  });

  it("makes a new Todoist task when the page is reopened in Notion", async () => {
    await seedPaint();
    deleteInTodoist();
    await todoistWebhook("item:deleted", "paint");
    minutesPass(1);
    notion.edit(PAINT, { Status: { status: { name: "Not started" } } });
    await notionWebhook(PAINT);

    const replacement = [...todoist.tasks.values()].find(
      (task) => task.content === "Buy paint" && !task.is_deleted,
    );
    expect(replacement).toMatchObject({ checked: false, priority: 4, due: { date: day(3) } });
    expect(notion.page(PAINT).status).toBe("Not started");
    expect(await db.select().from(schema.taskLinks)).toMatchObject([
      { notionPageId: PAINT, todoistTaskId: replacement!.id },
    ]);
  });
});
