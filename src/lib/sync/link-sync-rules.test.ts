import { describe, expect, it } from "vitest";
import { parseTodoistDue } from "@/lib/todoist-due";
import { aPage, aTask } from "@/test/pairs";
import { NEW_LINK_HASH, recordOf, type Side } from "./link-record";
import {
  isNewTick,
  isNotionObjectNotFound,
  isRemovedInNotion,
  resolvePair,
  selectVanishedPageIds,
  shouldCloseTodoistForRemovedPage,
  todoistDueChange,
} from "./link-sync-rules";
import { pairFieldsFromNotion, pairFieldsFromTodoist, type NotionPage, type TodoistTask } from "./mappings";

const record = (page: NotionPage, task: TodoistTask) =>
  recordOf(pairFieldsFromNotion(page), pairFieldsFromTodoist(task));

describe("resolvePair", () => {
  const inStep = record(aPage(), aTask());
  const either: Side[] = ["notion", "todoist"];

  it("takes each edit from the side that made it, whoever leads", () => {
    const page = aPage({ title: "Buy blue paint" });
    const task = aTask({ priority: 4 });
    for (const leader of either) {
      expect(resolvePair(inStep, page, task, leader)).toMatchObject({
        title: "Buy blue paint",
        priority: "High",
      });
    }
  });

  it("lets the leader win where both sides changed the same thing", () => {
    const page = aPage({ title: "Buy blue paint", priority: "Low" });
    const task = aTask({ content: "Buy red paint" });
    expect(resolvePair(inStep, page, task, "notion")).toMatchObject({
      title: "Buy blue paint",
      priority: "Low",
    });
    expect(resolvePair(inStep, page, task, "todoist")).toMatchObject({
      title: "Buy red paint",
      priority: "Low",
    });
  });

  it("clears what was cleared", () => {
    const dated = record(
      aPage({ dateStart: new Date("2026-08-06T00:00:00") }),
      aTask({ due: "2026-08-06" }),
    );
    for (const leader of either) {
      expect(resolvePair(dated, aPage(), aTask({ due: "2026-08-06" }), leader).date).toBeNull();
    }
  });

  it("follows the leader in everything when the link doesn't say what changed", () => {
    const page = aPage({ title: "Buy blue paint" });
    const task = aTask({ priority: 4 });
    expect(resolvePair(NEW_LINK_HASH, page, task, "notion")).toMatchObject({
      title: "Buy blue paint",
      priority: null,
    });
    expect(resolvePair(NEW_LINK_HASH, page, task, "todoist")).toMatchObject({
      title: "Buy paint",
      priority: "High",
    });
  });

  it("keeps a status it has no name for until Todoist has news about the status", () => {
    const blocked = aPage({ status: null });
    const recorded = record(blocked, aTask());
    expect(resolvePair(recorded, blocked, aTask({ priority: 4 }), "todoist").status).toBeNull();
    expect(resolvePair(recorded, blocked, aTask({ checked: true }), "todoist").status).toBe("Done");
  });

  it("knows that a page is ahead of a task that took no edits while it was done", () => {
    const page = aPage({ title: "Buy blue paint", status: "Done" });
    const recorded = record(page, aTask({ checked: true }));
    expect(resolvePair(recorded, page, aTask(), "todoist")).toMatchObject({
      title: "Buy blue paint",
      status: "Not started",
    });
  });
});

describe("isNewTick", () => {
  const open = aPage({ dateStart: new Date("2026-08-05T00:00:00") });
  const ticked = { ...open, status: "Done" as const };
  const daily = aTask({ due: "2026-08-05", dueIsRecurring: true });
  const tomorrow = aTask({ due: "2026-08-06", dueIsRecurring: true });

  it("is one when the page was open before", () => {
    expect(isNewTick(record(open, daily), ticked, daily, "notion")).toBe(true);
    expect(isNewTick(record(open, daily), ticked, daily, "todoist")).toBe(true);
  });

  it("is not when the page said Done all along", () => {
    expect(isNewTick(record(ticked, daily), ticked, daily, "notion")).toBe(false);
  });

  it("is not when the task has gone to its next date since", () => {
    expect(isNewTick(record(open, daily), ticked, tomorrow, "notion")).toBe(false);
  });

  it("only believes Notion when the link doesn't say", () => {
    expect(isNewTick(NEW_LINK_HASH, ticked, daily, "notion")).toBe(true);
    expect(isNewTick(NEW_LINK_HASH, ticked, daily, "todoist")).toBe(false);
  });

  it("is never one for a task that doesn't repeat", () => {
    const once = aTask({ due: "2026-08-05" });
    expect(isNewTick(record(open, once), ticked, once, "notion")).toBe(false);
  });
});

describe("isRemovedInNotion", () => {
  it("treats archived and ignored pages as removed", () => {
    expect(isRemovedInNotion({ archived: true, ignore: false })).toBe(true);
    expect(isRemovedInNotion({ archived: false, ignore: true })).toBe(true);
  });

  it("keeps a live page", () => {
    expect(isRemovedInNotion({ archived: false, ignore: false })).toBe(false);
  });
});

describe("todoistDueChange", () => {
  const MONDAY = "2026-08-03";
  const FRIDAY = "2026-08-07";
  const NONE = null;

  /** A date as Todoist writes it: `2026-08-03`, or `2026-08-03T19:00:00` with a time. */
  const wanted = (date: string | null) =>
    date ? { value: parseTodoistDue({ date })!, isDatetime: date.includes("T") } : null;

  function change(to: string | null, from: string | null, { repeats = false } = {}) {
    const result = todoistDueChange(wanted(to), {
      dueDate: parseTodoistDue({ date: from }),
      dueIsRecurring: repeats,
      raw: { due: from ? { date: from } : null },
    });
    if (!result) return "leave alone";
    if (result.kind === "set") return `set ${result.isDatetime ? "a time" : "a day"}`;
    if (result.kind === "move") return `move to ${result.dueDate} ${result.dueTime ?? "all day"}`;
    return result.kind;
  }

  it("does nothing when the two already agree", () => {
    expect(change(NONE, NONE)).toBe("leave alone");
    expect(change(MONDAY, MONDAY)).toBe("leave alone");
    expect(change(`${MONDAY}T19:00:00`, `${MONDAY}T19:00:00`)).toBe("leave alone");
  });

  it("keeps a time that Notion does not mention while the day is the same", () => {
    expect(change(MONDAY, `${MONDAY}T19:00:00`)).toBe("leave alone");
    expect(change(MONDAY, `${MONDAY}T19:00:00`, { repeats: true })).toBe("leave alone");
  });

  it("replaces the date of a one-off task", () => {
    expect(change(FRIDAY, MONDAY)).toBe("set a day");
    expect(change(`${MONDAY}T19:00:00`, MONDAY)).toBe("set a time");
    expect(change(`${MONDAY}T20:00:00`, `${MONDAY}T19:00:00`)).toBe("set a time");
    expect(change(NONE, MONDAY)).toBe("clear");
  });

  it("only ever moves a repeating task, since replacing its date ends the repeat", () => {
    expect(change(FRIDAY, MONDAY, { repeats: true })).toBe(`move to ${FRIDAY} all day`);
    expect(change(FRIDAY, `${MONDAY}T19:00:00`, { repeats: true })).toBe(`move to ${FRIDAY} 19:00`);
    expect(change(`${FRIDAY}T08:30:00`, MONDAY, { repeats: true })).toBe(`move to ${FRIDAY} 08:30`);
    expect(change(NONE, MONDAY, { repeats: true })).toBe("leave alone");
  });
});

describe("shouldCloseTodoistForRemovedPage", () => {
  it("closes an open one-off task", () => {
    expect(shouldCloseTodoistForRemovedPage({ checked: false, dueIsRecurring: false })).toBe(true);
  });

  it("leaves a task that is already closed", () => {
    expect(shouldCloseTodoistForRemovedPage({ checked: true, dueIsRecurring: false })).toBe(false);
  });

  it("leaves a recurring task, since closing it only moves it to the next date", () => {
    expect(shouldCloseTodoistForRemovedPage({ checked: false, dueIsRecurring: true })).toBe(false);
  });
});

describe("isNotionObjectNotFound", () => {
  it("recognises Notion's not-found error code", () => {
    const error = Object.assign(new Error("Could not find page with ID: abc"), {
      code: "object_not_found",
    });
    expect(isNotionObjectNotFound(error)).toBe(true);
  });

  it("ignores other failures", () => {
    expect(isNotionObjectNotFound(Object.assign(new Error("slow down"), { code: "rate_limited" }))).toBe(
      false,
    );
    expect(isNotionObjectNotFound(new Error("network down"))).toBe(false);
    expect(isNotionObjectNotFound(null)).toBe(false);
    expect(isNotionObjectNotFound("object_not_found")).toBe(false);
  });
});

describe("selectVanishedPageIds", () => {
  const syncedBefore = new Date("2026-11-11T16:00:00.000Z");
  const at = (iso: string) => new Date(iso);

  function select(
    cached: { id: string; archived?: boolean; lastSyncedAt: Date }[],
    seen: string[] = [],
    limit = 10,
  ) {
    return selectVanishedPageIds({
      cached: cached.map((p) => ({ archived: false, ...p })),
      seenIds: new Set(seen),
      syncedBefore,
      limit,
    });
  }

  it("picks a live row the sync did not see", () => {
    expect(select([{ id: "gone", lastSyncedAt: at("2026-11-10T09:00:00.000Z") }])).toEqual(["gone"]);
  });

  it("skips rows the sync saw", () => {
    expect(select([{ id: "seen", lastSyncedAt: at("2026-11-10T09:00:00.000Z") }], ["seen"])).toEqual(
      [],
    );
  });

  it("skips rows already archived", () => {
    expect(
      select([{ id: "old", archived: true, lastSyncedAt: at("2026-11-10T09:00:00.000Z") }]),
    ).toEqual([]);
  });

  it("skips rows synced recently, which the query may not list yet", () => {
    expect(select([{ id: "new", lastSyncedAt: at("2026-11-11T16:00:00.000Z") }])).toEqual([]);
    expect(select([{ id: "newer", lastSyncedAt: at("2026-11-11T16:03:00.000Z") }])).toEqual([]);
  });

  it("checks the longest-missing rows first and stops at the limit", () => {
    const result = select(
      [
        { id: "recent", lastSyncedAt: at("2026-11-11T12:00:00.000Z") },
        { id: "oldest", lastSyncedAt: at("2026-10-01T12:00:00.000Z") },
        { id: "middle", lastSyncedAt: at("2026-11-01T12:00:00.000Z") },
      ],
      [],
      2,
    );
    expect(result).toEqual(["oldest", "middle"]);
  });
});
