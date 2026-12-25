import { describe, expect, it } from "vitest";
import type { Subtask } from "./dashboard-data";
import { bySoonest, nextSubtask } from "./subtask-order";

const subtask = (title: string, date: Date | null, rest: Partial<Subtask> = {}) =>
  ({ title, date, done: false, inProgress: false, ...rest }) as Subtask;

const june = (day: number) => new Date(2027, 5, day);

describe("bySoonest", () => {
  it("puts what has no date last, and goes by name within a day", () => {
    const tasks = [
      subtask("Some day", null),
      subtask("Buy tape", june(4)),
      subtask("Ask Anna", june(4)),
      subtask("Pack", june(3)),
    ];

    expect(tasks.sort(bySoonest).map((t) => t.title)).toEqual([
      "Pack",
      "Ask Anna",
      "Buy tape",
      "Some day",
    ]);
  });
});

describe("nextSubtask", () => {
  it("is what is in progress, or else what is due first", () => {
    const pack = subtask("Pack", june(3));
    const tape = subtask("Buy tape", june(4));

    expect(nextSubtask([tape, pack])).toBe(pack);
    expect(nextSubtask([pack, { ...tape, inProgress: true }])?.title).toBe("Buy tape");
  });

  it("is never something that is done", () => {
    const done = subtask("Pack", june(3), { done: true, inProgress: true });

    expect(nextSubtask([done])).toBeNull();
    expect(nextSubtask([done, subtask("Some day", null)])?.title).toBe("Some day");
  });

  it("leaves the list it was given in its order", () => {
    const list = [subtask("Later", june(9)), subtask("Sooner", june(1))];
    nextSubtask(list);

    expect(list.map((t) => t.title)).toEqual(["Later", "Sooner"]);
  });
});
