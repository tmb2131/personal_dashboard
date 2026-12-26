/**
 * Moving a repeating Todoist task without losing its repeat rule.
 */

import { todoistRecurrenceDateArg } from "@/lib/todoist-due";
import type { TodoistTask } from "@/lib/sync/mappings";

/**
 * The parts of a Todoist due that describe its repeat rule, read from the cache
 * so a date move can put them back untouched.
 */
export type RecurrenceSnapshot = {
  isRecurring: boolean;
  /** The natural-language rule, e.g. "every day 7pm". */
  ruleString: string | null;
  lang: string | null;
  timezone: string | null;
};

export function readRecurrence(
  task: Pick<TodoistTask, "raw" | "dueString" | "dueIsRecurring"> | undefined,
): RecurrenceSnapshot {
  const rawDue = asRecord(asRecord(task?.raw).due);
  const asString = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

  return {
    isRecurring: Boolean(task?.dueIsRecurring || rawDue.isRecurring || rawDue.is_recurring),
    ruleString: task?.dueString ?? asString(rawDue.string),
    lang: asString(rawDue.lang),
    timezone: asString(rawDue.timezone),
  };
}

/**
 * Move a recurring task's next occurrence without disturbing its repeat rule.
 *
 * The REST endpoint can only take `due_date`/`due_datetime`/`due_string`, and any
 * of them replaces the whole due — which drops the recurrence. The Sync API's
 * `item_update` accepts a full `due` object instead, so we hand back the original
 * `string` and `is_recurring` alongside the new date, which is what Todoist's own
 * clients do when you reschedule a repeating task.
 */
export async function moveTodoistOccurrence(args: {
  token: string;
  taskId: string;
  /** Local day and time of day. `dueAt` is the same moment as an instant. */
  to: { dueDate: string; dueTime: string | null; dueAt: Date | null };
  recurrence: RecurrenceSnapshot;
}) {
  const body = new URLSearchParams({
    commands: JSON.stringify([
      {
        type: "item_update",
        uuid: crypto.randomUUID(),
        args: {
          id: args.taskId,
          due: {
            date: todoistRecurrenceDateArg({ ...args.to, timezone: args.recurrence.timezone }),
            string: args.recurrence.ruleString,
            is_recurring: true,
            lang: args.recurrence.lang ?? "en",
            timezone: args.recurrence.timezone,
          },
        },
      },
    ]),
  });

  const res = await fetch("https://api.todoist.com/api/v1/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${args.token}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    cache: "no-store",
  });

  const text = await res.text().catch(() => "");
  if (!res.ok) throw new Error(text || `HTTP ${res.status}: ${res.statusText}`);

  // The Sync API answers 200 even when an individual command fails; the verdict
  // per command lives in sync_status.
  const status = asRecord(asRecord(safeJson(text)).sync_status);
  for (const value of Object.values(status)) {
    if (value === "ok") continue;
    const err = asRecord(value);
    throw new Error(
      typeof err.error === "string" ? err.error : `Todoist rejected the reschedule: ${text.slice(0, 200)}`,
    );
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A shallow copy of a JSON object, or an empty one for anything else. */
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}
