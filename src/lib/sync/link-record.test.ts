/**
 * What a link remembers of its two sides, which is how the sync tells an edit from
 * a difference.
 */
import { describe, expect, it } from "vitest";
import { aPage, aTask } from "@/test/pairs";
import {
  changedSince,
  hashForPair,
  isInStep,
  isWholePairHash,
  NEW_LINK_HASH,
  recordOf,
  UNMERGED_LINK_HASH,
} from "./link-record";
import { pairFieldsFromNotion, pairFieldsFromTodoist, type NotionPage, type TodoistTask } from "./mappings";

const record = (page: NotionPage, task: TodoistTask) =>
  recordOf(pairFieldsFromNotion(page), pairFieldsFromTodoist(task));

function changes(then: [NotionPage, TodoistTask], now: [NotionPage, TodoistTask]) {
  const found = changedSince(record(...then), ...now);
  return found && { notion: [...found.notion], todoist: [...found.todoist] };
}

describe("changedSince", () => {
  it("finds nothing in a pair that is still the way it was", () => {
    const pair: [NotionPage, TodoistTask] = [aPage(), aTask()];
    expect(changes(pair, pair)).toEqual({ notion: [], todoist: [] });
    expect(isInStep(record(...pair), ...pair)).toBe(true);
  });

  it("says which side changed, and what", () => {
    expect(
      changes(
        [aPage(), aTask({ due: "2026-08-06" })],
        [aPage({ title: "Buy blue paint" }), aTask({ due: "2026-08-07", priority: 4 })],
      ),
    ).toEqual({ notion: ["title"], todoist: ["date", "priority"] });
  });

  it("does not take a difference for an edit", () => {
    // Todoist has the time of day and Notion doesn't. That was so all along.
    const pair: [NotionPage, TodoistTask] = [
      aPage({ dateStart: new Date("2026-08-06T00:00:00") }),
      aTask({ due: "2026-08-06T15:00:00" }),
    ];
    expect(isInStep(record(...pair), ...pair)).toBe(true);
  });

  it("notices a time that is added to the same moment", () => {
    const midnight = new Date("2026-08-06T00:00:00");
    expect(
      changes(
        [aPage({ dateStart: midnight }), aTask()],
        [aPage({ dateStart: midnight, dateIsDatetime: true }), aTask()],
      ),
    ).toEqual({ notion: ["date"], todoist: [] });
  });

  it("sees In progress in Todoist's label", () => {
    expect(changes([aPage(), aTask()], [aPage(), aTask({ labels: ["in-progress"] })])).toEqual({
      notion: [],
      todoist: ["status"],
    });
  });

  it("can't tell from a link that holds no such record", () => {
    for (const other of [UNMERGED_LINK_HASH, NEW_LINK_HASH, hashForPair(aPage(), aTask())]) {
      expect(changedSince(other, aPage(), aTask())).toBeNull();
    }
    expect(isInStep(UNMERGED_LINK_HASH, aPage(), aTask())).toBe(false);
    expect(isInStep(NEW_LINK_HASH, aPage(), aTask())).toBe(false);
  });
});

describe("the hash that older links hold", () => {
  const elevenPm = new Date("2026-08-04T23:00:00.000Z");
  const page = aPage({
    title: "Buy Paint ",
    status: "In progress",
    dateStart: elevenPm,
    priority: "High",
    categoryId: "category-home",
  });
  const task = { ...aTask({ priority: 4 }), dueDate: elevenPm };

  it("still comes out the way it was stored", () => {
    // Taken from the version that wrote them. If these change, every such link
    // counts as edited on both sides.
    expect(hashForPair(page, task)).toBe("ba591233");
    expect(hashForPair(aPage({ status: null }), { ...aTask({ checked: true }), projectId: null })).toBe(
      "7fcc5a47",
    );
  });

  it("still tells whether the pair is in step", () => {
    expect(isInStep("ba591233", page, task)).toBe(true);
    expect(isInStep("ba591233", page, { ...task, dueDate: new Date("2026-08-05T23:00:00.000Z") })).toBe(false);
  });

  it("can be told from the other things a link can hold", () => {
    expect(isWholePairHash("ba591233")).toBe(true);
    for (const other of [UNMERGED_LINK_HASH, NEW_LINK_HASH, record(page, task)]) {
      expect(isWholePairHash(other)).toBe(false);
    }
  });
});
