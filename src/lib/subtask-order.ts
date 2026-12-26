import type { Subtask } from "@/lib/dashboard-data";

/** A date to sort by. Without one it comes last. */
export function dueSortMs(date: Date | null): number {
  return date?.getTime() ?? Number.MAX_SAFE_INTEGER;
}

export function bySoonest(a: Subtask, b: Subtask): number {
  return dueSortMs(a.date) - dueSortMs(b.date) || a.title.localeCompare(b.title);
}

/** What to do next in a project: what is in progress already, or else what is due first. */
export function nextSubtask(subtasks: Subtask[]): Subtask | null {
  const open = subtasks.filter((s) => !s.done);
  return (
    open.sort((a, b) => Number(b.inProgress) - Number(a.inProgress) || bySoonest(a, b))[0] ?? null
  );
}
