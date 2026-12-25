import { describe, expect, it } from "vitest";
import {
  IN_PROGRESS_LABEL,
  notionStatusFromTodoist,
  todoistCheckedFromNotion,
} from "./mappings";

describe("sync mappings", () => {
  it("maps todoist states to notion statuses", () => {
    expect(notionStatusFromTodoist({ checked: true, labels: [] } as never)).toBe("Done");
    expect(notionStatusFromTodoist({ checked: false, labels: [IN_PROGRESS_LABEL] } as never)).toBe(
      "In progress",
    );
    expect(notionStatusFromTodoist({ checked: false, labels: [] } as never)).toBe("Not started");
  });

  it("maps notion done state to todoist checked", () => {
    expect(todoistCheckedFromNotion({ status: "Done" } as never)).toBe(true);
    expect(todoistCheckedFromNotion({ status: "Not started" } as never)).toBe(false);
  });
});
