/**
 * An open page redraws when the version differs from the one it was drawn with.
 * Too eager, and every page redraws on every poll. Too lazy, and what another
 * device or a webhook brought in never shows.
 */
import {
  cachedPage,
  day,
  dueOn,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  pollTodoist,
  seed,
  todoist,
  todoistWebhook,
} from "@/test/sync-harness";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { loadDashboard } from "@/lib/dashboard-data";
import { db, schema } from "@/lib/db";
import { getDataVersion } from "./data-version";
import { syncNotion } from "./notion";

installSyncHarness();

const PAGE = "page-write-brief";

describe("the data version", () => {
  beforeEach(async () => {
    await seed({
      tasks: [{ id: "brief", content: "Write brief", due: dueOn(day(0)) }],
      pages: [{ id: PAGE, title: "Write brief", date: { start: day(0) } }],
      links: [[PAGE, "brief"]],
    });
    await db.insert(schema.gcalEvents).values(
      ["standup", "lunch"].map((id) => ({
        id,
        calendarId: "me@example.com",
        eventId: id,
        raw: {},
      })),
    );
  });

  it("is the one that the dashboard was drawn with", async () => {
    expect((await loadDashboard()).dataVersion).toBe(await getDataVersion());
  });

  it("stays the same while the syncs find nothing new", async () => {
    const before = await getDataVersion();

    minutesPass();
    await pollTodoist();
    await syncNotion();

    expect(await getDataVersion()).toBe(before);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      "a webhook from Todoist",
      () => {
        todoist.edit("brief", { content: "Write the brief" });
        return todoistWebhook("item:updated", "brief");
      },
    ],
    [
      "a webhook from Notion",
      () => {
        notion.edit(PAGE, { Status: { status: { name: "In progress" } } });
        return notionWebhook(PAGE);
      },
    ],
    [
      "a renamed project in Todoist",
      () => {
        todoist.addProject("todoist-home", "House");
        return pollTodoist();
      },
    ],
    [
      // The one that's left is as old as before, so the dates alone don't tell.
      "a deleted event",
      () => db.delete(schema.gcalEvents).where(eq(schema.gcalEvents.id, "lunch")),
    ],
  ])("changes with %s", async (_label, change) => {
    const before = await getDataVersion();
    minutesPass();

    await change();

    expect(await getDataVersion()).not.toBe(before);
  });

  it("changes when a page is archived, which the dashboard doesn't even read", async () => {
    const before = await getDataVersion();
    minutesPass();

    await db
      .update(schema.notionPages)
      .set({ archived: true, updatedAt: new Date() })
      .where(eq(schema.notionPages.id, PAGE));

    expect((await cachedPage(PAGE)).archived).toBe(true);
    expect((await loadDashboard()).dataVersion).toBe(await getDataVersion());
    expect(await getDataVersion()).not.toBe(before);
  });
});
