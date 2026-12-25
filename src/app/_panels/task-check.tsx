"use client";

import type { Subtask } from "@/lib/dashboard-data";
import { cn } from "@/lib/utils";

const PRIORITY_RING: Record<NonNullable<Subtask["priority"]>, string> = {
  High: "border-danger",
  Medium: "border-warning",
  Low: "border-accent",
};

/** The round checkbox of a task. Its ring has the colour of the priority. */
export function TaskCheck({
  t,
  done,
  busy,
  disabled = false,
  onToggle,
  className,
}: {
  t: Subtask;
  done: boolean;
  busy: boolean;
  disabled?: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const priority = done ? null : t.priority;
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled || busy}
      aria-label={`Mark ${done ? "not done" : "done"}: ${t.title}`}
      title={priority ? `${priority} priority` : undefined}
      className={cn(
        "relative flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition",
        // Keep the dense visual size but expand the tap area to ~42px.
        "before:absolute before:-inset-3 before:content-['']",
        done
          ? "border-fg bg-fg text-bg"
          : priority
            ? cn("border-[1.5px]", PRIORITY_RING[priority])
            : "border-border-strong hover:border-fg-muted",
        busy && "opacity-60",
        disabled && "cursor-default",
        className,
      )}
    >
      {done ? (
        <svg width="10" height="10" viewBox="0 0 9 9" fill="none" aria-hidden>
          <path
            d="M1 4.5l2.5 2.5L8 1"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        t.inProgress && <span aria-hidden className="h-[6px] w-[6px] rounded-full bg-accent" />
      )}
    </button>
  );
}
