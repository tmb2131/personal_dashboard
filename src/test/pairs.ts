/** Cached rows for tests that need a page and a task, but no database. */
import type { NotionPage, TodoistTask } from "@/lib/sync/mappings";

export const aPage = (changes: Partial<NotionPage> = {}): NotionPage => ({
  id: "page",
  title: "Buy paint",
  status: "Not started",
  dateStart: null,
  dateEnd: null,
  dateIsDatetime: false,
  priority: null,
  focus: null,
  tripStatus: null,
  categoryId: null,
  parentId: "project",
  keyNextStep: null,
  nextSteps: null,
  notes: null,
  archived: false,
  ignore: false,
  raw: {},
  updatedAt: new Date("2026-08-05T09:00:00.000Z"),
  lastSyncedAt: new Date("2026-08-05T09:00:00.000Z"),
  ...changes,
});

/** `due` is a date as Todoist writes it: `2026-08-03`, or with a time of day. */
export const aTask = ({
  due = null,
  ...changes
}: Partial<TodoistTask> & { due?: string | null } = {}): TodoistTask => ({
  id: "task",
  projectId: "inbox",
  parentId: null,
  content: "Buy paint",
  description: null,
  dueDate: due ? new Date(due.includes("T") ? due : `${due}T00:00:00`) : null,
  dueString: due,
  dueIsRecurring: false,
  priority: 1,
  checked: false,
  labels: [],
  raw: { due: due ? { date: due } : null },
  updatedAt: new Date("2026-08-05T09:00:00.000Z"),
  ...changes,
});
