/**
 * An in-memory Todoist, answering the REST and Sync endpoints this app calls.
 *
 * Three behaviours matter, because the bugs these tests guard against came from
 * getting them wrong:
 *
 * - Any `due_*` field in a REST update replaces the whole due object. The repeat
 *   rule goes with it, so "every day 7pm" becomes a one-off task.
 * - A Sync `item_update` takes a complete due object, repeat rule included.
 * - Closing a repeating task does not complete it. The same task, with the same
 *   id, moves to its next date and stays open.
 */

export type FakeDue = {
  date: string;
  timezone: string | null;
  string: string;
  lang: string;
  is_recurring: boolean;
};

export type FakeTask = {
  id: string;
  user_id: string;
  project_id: string;
  section_id: string | null;
  parent_id: string | null;
  added_by_uid: string | null;
  assigned_by_uid: string | null;
  responsible_uid: string | null;
  labels: string[];
  deadline: null;
  duration: null;
  checked: boolean;
  is_deleted: boolean;
  added_at: string;
  completed_at: string | null;
  updated_at: string;
  due: FakeDue | null;
  priority: number;
  child_order: number;
  content: string;
  description: string;
  day_order: number;
  is_collapsed: boolean;
};

export type TaskSeed = {
  id?: string;
  content: string;
  description?: string;
  project_id?: string;
  priority?: number;
  labels?: string[];
  due?: FakeDue | null;
  /** Days between occurrences of a repeating task. Default 1. */
  repeatEvery?: number;
};

export type ApiRequest = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
};

type SyncCommand = { type: string; uuid: string; args: { id: string; due?: FakeDue } };

const now = () => new Date().toISOString();

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const notFound = () => reply(404, { error: "Task not found", error_code: 478, http_code: 404 });

/** `2026-08-05T19:00:00` + 7 days, leaving the time of day alone. */
function addDays(date: string, days: number): string {
  const [day, time] = date.split("T");
  const moved = new Date(`${day}T12:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10) + (time ? `T${time}` : "");
}

export class FakeTodoist {
  tasks = new Map<string, FakeTask>();
  projects = new Map<string, Record<string, unknown> & { id: string; name: string }>();
  private repeatEvery = new Map<string, number>();
  private sequence = 0;

  reset() {
    this.tasks.clear();
    this.projects.clear();
    this.repeatEvery.clear();
    this.sequence = 0;
  }

  addProject(id: string, name: string, inbox = false) {
    this.projects.set(id, {
      id,
      name,
      can_assign_tasks: false,
      child_order: 1,
      color: "grey",
      created_at: now(),
      updated_at: now(),
      is_archived: false,
      is_deleted: false,
      is_favorite: false,
      is_frozen: false,
      view_style: "list",
      default_order: 0,
      description: "",
      is_collapsed: false,
      is_shared: false,
      parent_id: null,
      inbox_project: inbox,
    });
  }

  addTask(seed: TaskSeed): FakeTask {
    const id = seed.id ?? `task-${++this.sequence}`;
    const task: FakeTask = {
      id,
      user_id: "user",
      project_id: seed.project_id ?? "inbox",
      section_id: null,
      parent_id: null,
      added_by_uid: "user",
      assigned_by_uid: null,
      responsible_uid: null,
      labels: seed.labels ?? [],
      deadline: null,
      duration: null,
      checked: false,
      is_deleted: false,
      added_at: now(),
      completed_at: null,
      updated_at: now(),
      due: seed.due ?? null,
      priority: seed.priority ?? 1,
      child_order: 1,
      content: seed.content,
      description: seed.description ?? "",
      day_order: -1,
      is_collapsed: false,
    };
    this.tasks.set(id, task);
    this.repeatEvery.set(id, seed.repeatEvery ?? 1);
    return task;
  }

  /** A task that must exist, for assertions and for edits made "in the app". */
  task(id: string): FakeTask {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`No fake Todoist task ${id}`);
    return task;
  }

  taskNamed(content: string): FakeTask {
    const matches = [...this.tasks.values()].filter((t) => t.content === content);
    if (matches.length !== 1) {
      throw new Error(`Expected one fake Todoist task "${content}", found ${matches.length}`);
    }
    return matches[0];
  }

  /** An edit the user makes in the Todoist app. */
  edit(id: string, changes: Partial<FakeTask>) {
    Object.assign(this.task(id), changes, { updated_at: now() });
  }

  /** What the tick box does, in the app and through the API alike. */
  complete(id: string) {
    const task = this.task(id);
    task.updated_at = now();
    if (!task.due?.is_recurring) {
      task.checked = true;
      task.completed_at = now();
      return;
    }
    const today = now().slice(0, 10);
    do {
      task.due.date = addDays(task.due.date, this.repeatEvery.get(id) ?? 1);
    } while (task.due.date.slice(0, 10) <= today);
  }

  handle({ method, path, query, body }: ApiRequest): Response {
    const [resource, id, action] = path.replace(/^\/api\/v1\//, "").split("/");
    if (resource === "sync") return this.sync(body);
    if (resource === "projects") {
      if (!id) return this.list([...this.projects.values()], query);
      const project = this.projects.get(id);
      return project ? reply(200, project) : reply(404, { error: "Project not found" });
    }
    if (resource !== "tasks") return reply(404, { error: `Fake Todoist has no ${method} ${path}` });

    if (!id) {
      if (method === "GET") {
        return this.list(
          [...this.tasks.values()].filter((t) => !t.checked && !t.is_deleted),
          query,
        );
      }
      const created = this.addTask({
        content: String(body.content),
        description: body.description as string | undefined,
        project_id: body.project_id as string | undefined,
        priority: body.priority as number | undefined,
        labels: body.labels as string[] | undefined,
      });
      this.applyRestDue(created, body);
      return reply(200, created);
    }

    const task = this.tasks.get(id);
    if (!task || task.is_deleted) return notFound();
    if (method === "GET") return reply(200, task);
    if (method === "DELETE") {
      task.is_deleted = true;
      return reply(204);
    }
    if (action === "close") {
      this.complete(id);
      return reply(204);
    }
    task.updated_at = now();
    if (action === "reopen") {
      task.checked = false;
      task.completed_at = null;
      return reply(204);
    }
    if (action === "move") {
      if (typeof body.project_id === "string") task.project_id = body.project_id;
      return reply(200, task);
    }
    for (const key of ["content", "description", "labels", "priority"] as const) {
      if (key in body) Object.assign(task, { [key]: body[key] });
    }
    this.applyRestDue(task, body);
    return reply(200, task);
  }

  private list(items: unknown[], query: URLSearchParams): Response {
    const limit = Number(query.get("limit") ?? 50);
    const from = Number(query.get("cursor") ?? 0);
    return reply(200, {
      results: items.slice(from, from + limit),
      next_cursor: from + limit < items.length ? String(from + limit) : null,
    });
  }

  private sync(body: Record<string, unknown>): Response {
    const commands = JSON.parse(String(body.commands ?? "[]")) as SyncCommand[];
    const status: Record<string, unknown> = {};
    for (const command of commands) {
      const task = this.tasks.get(command.args.id);
      if (!task || task.is_deleted) {
        status[command.uuid] = { error: "Item not found", error_code: 22 };
        continue;
      }
      if (command.type !== "item_update") {
        throw new Error(`Fake Todoist has no ${command.type} command`);
      }
      if (command.args.due) {
        const { date, timezone, string, lang, is_recurring } = command.args.due;
        task.due = { date, timezone: timezone ?? null, string, lang, is_recurring };
      }
      task.updated_at = now();
      status[command.uuid] = "ok";
    }
    return reply(200, { sync_status: status });
  }

  private applyRestDue(task: FakeTask, body: Record<string, unknown>) {
    const oneOff = (date: string, timezone: string | null = null): FakeDue => ({
      date,
      timezone,
      string: date,
      lang: "en",
      is_recurring: false,
    });
    if (body.due_string === "no date" || body.due_string === "no due date") {
      task.due = null;
    } else if (typeof body.due_datetime === "string") {
      const utc = new Date(body.due_datetime).toISOString().replace(".000Z", "Z");
      task.due = oneOff(utc, "Europe/London");
    } else if (typeof body.due_date === "string") {
      task.due = oneOff(body.due_date);
    } else if (typeof body.due_string === "string") {
      throw new Error(`Fake Todoist does not parse due_string "${body.due_string}"`);
    }
  }
}
