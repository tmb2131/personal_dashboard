/**
 * What the 30-second poll reports. The open dashboard redraws, and Notion hears,
 * about exactly these tasks, so reporting too much is as wrong as too little.
 */
import {
  cachedTask,
  day,
  dueOn,
  installSyncHarness,
  minutesPass,
  onNextRequest,
  seed,
  todoist,
} from "@/test/sync-harness";
import { describe, expect, it } from "vitest";
import { syncTodoist } from "./todoist";

installSyncHarness();

const nothing = () => Response.json({ results: [], next_cursor: null });
const todoistListsNoTasks = () => onNextRequest(/^GET \/api\/v1\/tasks$/, nothing);

const seedThreeTasks = () =>
  seed({
    tasks: [
      { id: "1", content: "Buy paint", due: dueOn(day(1)) },
      { id: "2", content: "Call mum" },
      { id: "3", content: "Book flights", labels: ["travel"] },
    ],
  });

describe("syncTodoist change detection", () => {
  it("reports only the tasks that differ from what is stored", async () => {
    await seedThreeTasks();
    todoist.edit("2", { content: "Call dad" });
    todoist.addTask({ id: "4", content: "Water the plants" });

    const result = await syncTodoist();
    expect(result.changedTaskIds.sort()).toEqual(["2", "4"]);
    expect(result.tasks).toBe(4);
    expect((await cachedTask("2")).content).toBe("Call dad");
  });

  it("reports nothing when nothing changed, and leaves the rows alone", async () => {
    await seedThreeTasks();
    const before = await cachedTask("1");
    minutesPass(1);

    const result = await syncTodoist();
    expect(result.changedTaskIds).toEqual([]);
    expect(result.completedTaskIds).toEqual([]);
    expect((await cachedTask("1")).updatedAt).toEqual(before.updatedAt);
  });
});

describe("syncTodoist completion sweep", () => {
  it("reports the tasks that are no longer listed as completed, once", async () => {
    await seedThreeTasks();
    todoist.complete("1");
    todoist.edit("3", { is_deleted: true });
    minutesPass(1);

    expect((await syncTodoist()).completedTaskIds.sort()).toEqual(["1", "3"]);
    expect(await cachedTask("1")).toMatchObject({ checked: true });
    expect((await syncTodoist()).completedTaskIds).toEqual([]);
  });

  it("does not sweep when the API returns zero tasks", async () => {
    // An API hiccup returning an empty list must not mark the whole table
    // complete and mirror that to Notion.
    await seedThreeTasks();
    todoistListsNoTasks();
    minutesPass(1);

    const result = await syncTodoist();
    expect(result).toMatchObject({ tasks: 0, changedTaskIds: [], completedTaskIds: [] });
    expect(await cachedTask("1")).toMatchObject({ checked: false });
  });
});
