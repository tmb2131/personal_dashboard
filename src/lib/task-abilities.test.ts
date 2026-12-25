import { describe, expect, it } from "vitest";
import { canBeFiled, canEditTime } from "./task-abilities";

describe("canBeFiled", () => {
  const task = { notionPageId: null, todoistTaskId: null, projectId: null, hasRecurringTag: false };

  it("takes a task that is under a project already", () => {
    expect(canBeFiled({ ...task, notionPageId: "page", projectId: "launch" })).toBe(true);
    expect(
      canBeFiled({ ...task, notionPageId: "page", todoistTaskId: "t1", projectId: "launch" }),
    ).toBe(true);
  });

  it("takes a task that only Todoist has", () => {
    expect(canBeFiled({ ...task, todoistTaskId: "t1" })).toBe(true);
  });

  it("leaves what is in the Recurring folder there", () => {
    expect(canBeFiled({ ...task, todoistTaskId: "t1", hasRecurringTag: true })).toBe(false);
  });

  it("does not put a project or trip under another one", () => {
    // They show up as tasks too, when they have a date.
    expect(canBeFiled({ ...task, notionPageId: "trip" })).toBe(false);
  });
});

describe("canEditTime", () => {
  const task = {
    notionPageId: null,
    todoistTaskId: "t1",
    done: false,
    dueIsRecurring: false,
    date: new Date(2026, 9, 5),
  };

  it("needs a day for the time to be on", () => {
    expect(canEditTime(task)).toBe(true);
    expect(canEditTime({ ...task, date: null })).toBe(false);
  });

  it("leaves a repeating task and a finished one alone", () => {
    expect(canEditTime({ ...task, dueIsRecurring: true })).toBe(false);
    expect(canEditTime({ ...task, done: true })).toBe(false);
  });
});
