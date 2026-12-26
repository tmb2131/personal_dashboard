/**
 * What counts as work that only one of the two apps knows about.
 *
 * Whatever is listed here gets a copy in the other app. One task too many is a
 * duplicate that somebody has to clean up by hand; one too few never arrives.
 */
import {
  auditTrail,
  day,
  installSyncHarness,
  notion,
  notionWebhook,
  pollTodoist,
  PROJECT_PAGE,
  seed,
  todoist,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { unlinkedNotionTasks, unlinkedTodoistTasks } from "@/lib/sync/unlinked";

installSyncHarness();

const titles = async (pageIds?: string[]) =>
  (await unlinkedNotionTasks(pageIds)).map((page) => page.title).sort();

describe("a Notion page without a Todoist task", () => {
  const checkbox = (name: string) => ({ [name]: { checkbox: true } });

  async function seedAllKinds() {
    await seed({
      tasks: [{ id: "paint", content: "Buy paint" }],
      pages: [
        { id: "page-paint", title: "Buy paint" },
        { id: "page-open", title: "Open" },
        { id: "page-dated", title: "With a date", date: { start: day(1) } },
        { id: "page-no-status", title: "Without a status", status: null },
        { id: "page-done", title: "Done", status: "Done" },
        { id: "page-project", title: "A project", parent: undefined },
        { id: "page-ignored", title: "Ignored" },
        { id: "page-archived", title: "Archived" },
      ],
      links: [["page-paint", "paint"]],
    });
    notion.edit("page-ignored", checkbox("Ignore"));
    notion.edit("page-archived", checkbox("Archived"));
    await notionWebhook("page-ignored");
    await notionWebhook("page-archived");
  }

  it("is one that is open, in a project, and neither archived nor ignored", async () => {
    await seedAllKinds();
    expect(await titles()).toEqual(["Open", "With a date", "Without a status"]);
  });

  it("is looked for among some pages only, when a webhook names them", async () => {
    await seedAllKinds();
    expect(await titles(["page-open", "page-paint", "page-done"])).toEqual(["Open"]);
    expect(await titles(["page-paint"])).toEqual([]);
    expect(await titles([])).toEqual([]);
  });
});

describe("a Todoist task without a Notion page", () => {
  it("is any open one that no link names", async () => {
    await seed({
      tasks: [
        { id: "paint", content: "Buy paint" },
        { id: "call", content: "Call the bank" },
        { id: "ticked", content: "Ticked" },
      ],
      pages: [{ id: "page-paint", title: "Buy paint" }],
      links: [["page-paint", "paint"]],
    });
    todoist.complete("ticked");
    await pollTodoist();

    expect((await unlinkedTodoistTasks()).map((task) => task.id)).toEqual(["call"]);
  });
});

describe("a webhook about a Notion page", () => {
  const ranThePasses = async () =>
    (await auditTrail()).some(({ op }) => op === "link_adoption" || op === "mirror_backfill");

  it("looks for a counterpart when the page has none", async () => {
    await seed({ pages: [{ id: "page-paint", title: "Buy paint" }] });
    await notionWebhook("page-paint");

    expect(await ranThePasses()).toBe(true);
    expect([...todoist.tasks.values()].map((task) => task.content)).toEqual(["Buy paint"]);
  });

  it("leaves it at that when the page has one, or is a project", async () => {
    await seed({
      tasks: [{ id: "paint", content: "Buy paint" }],
      pages: [{ id: "page-paint", title: "Buy paint" }],
      links: [["page-paint", "paint"]],
    });
    await notionWebhook("page-paint");
    await notionWebhook(PROJECT_PAGE);

    expect(await ranThePasses()).toBe(false);
  });
});
