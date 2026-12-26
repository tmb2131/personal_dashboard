"use client";

import { useRef, useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { Subtask } from "@/lib/dashboard-data";
import { formatDateOnlyLocal, parseDateTimeLocal } from "@/lib/date-utils";
import { canEditTime } from "@/lib/task-abilities";
import { cn, formatHHMM, formatTimeWithSuffix } from "@/lib/utils";
import { ON_DEMAND } from "./controls";
import { setTodoistTaskDueAction } from "./server-actions";

function timeLabel(day: Date, hhmm: string): string {
  const at = parseDateTimeLocal(formatDateOnlyLocal(day), hhmm);
  return at ? formatTimeWithSuffix(at) : hhmm;
}

/**
 * The due time of a task, editable in place. Writes through
 * `setTodoistTaskDueAction`, which keeps the day and swaps only the time, so an
 * overdue task stays overdue.
 */
export function TaskTimeChip({
  t,
  editing,
  setEditing,
}: {
  t: Subtask;
  /** Kept by the row, which has the button that adds a time. */
  editing: boolean;
  setEditing: (editing: boolean) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const skipBlurRef = useRef(false);

  const serverTime = t.date && t.dateHasTime ? formatHHMM(t.date) : null;
  const [time, setTime] = useState(serverTime);
  const [lastSyncedTime, setLastSyncedTime] = useState(serverTime);
  if (serverTime !== lastSyncedTime) {
    setTime(serverTime);
    setLastSyncedTime(serverTime);
  }

  const label = time && t.date ? timeLabel(t.date, time) : null;

  if (!canEditTime(t)) {
    return label ? (
      <span
        title={t.dueIsRecurring ? "Repeats: change its time in Todoist" : undefined}
        className="shrink-0 text-[11px] leading-[20px] text-fg-subtle tabular-nums"
      >
        {label}
      </span>
    ) : null;
  }

  const commit = (next: string | null) => {
    setEditing(false);
    if (next === time) return;
    const previous = time;
    setTime(next);
    setError(null);
    startTransition(async () => {
      const result = await setTodoistTaskDueAction({
        todoistTaskId: t.todoistTaskId,
        notionPageId: t.notionPageId,
        dueDate: formatDateOnlyLocal(t.date!),
        dueTime: next,
      });
      if (!result.ok) {
        setTime(previous);
        setError(result.error);
        return;
      }
      startTransition(() => router.refresh());
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      skipBlurRef.current = true;
      commit(e.currentTarget.value || null);
    } else if (e.key === "Escape") {
      e.preventDefault();
      skipBlurRef.current = true;
      setEditing(false);
    }
  };

  if (editing) {
    return (
      <input
        type="time"
        autoFocus
        defaultValue={time ?? ""}
        aria-label="Due time"
        onFocus={() => {
          skipBlurRef.current = false;
        }}
        onKeyDown={handleKeyDown}
        onBlur={(e) => {
          if (!skipBlurRef.current) commit(e.target.value || null);
        }}
        className="shrink-0 rounded border border-border bg-bg px-1 text-[11px] text-fg tabular-nums"
      />
    );
  }

  if (!label && !error) return null;

  return (
    <span className="relative flex shrink-0 items-center gap-1 text-[11px] leading-[20px] text-fg-subtle">
      <button
        type="button"
        onClick={() => setEditing(true)}
        disabled={pending}
        title="Change due time"
        className="tap-area text-right tabular-nums hover:text-fg disabled:opacity-50 pointer-coarse:min-w-6"
      >
        {label}
      </button>
      {time && (
        <button
          type="button"
          onClick={() => commit(null)}
          disabled={pending}
          aria-label="Clear due time"
          title="Clear due time (keeps the date)"
          // Beside the time rather than after it, so that nothing moves when it
          // shows. On a touch screen the details have this.
          className={cn("absolute left-full pl-1 hover:text-fg pointer-coarse:hidden", ON_DEMAND)}
        >
          ×
        </button>
      )}
      {error && (
        <span role="alert" title={error} className="max-w-[8rem] truncate text-[10px] text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
