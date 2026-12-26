"use client";

import { useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from "react";
import { useDraggable } from "@dnd-kit/core";
import type { Subtask } from "@/lib/dashboard-data";
import { canBeFiled, canEditTime } from "@/lib/task-abilities";
import {
  categoryDot,
  cn,
  formatRelativeDay,
  formatTimeWithSuffix,
  isEditableTarget,
} from "@/lib/utils";
import { ON_DEMAND } from "./controls";
import { useNow } from "./dashboard-clock";
import { useDashboardView } from "./dashboard-view-context";
import { DragHandle } from "./drag-handle";
import { taskFocusTargets, useFocusSuccession } from "./focus-succession";
import { TaskCheck } from "./task-check";
import { TaskDetailExpansion } from "./task-detail-expansion";
import { TaskTimeChip } from "./task-time-chip";
import { daysFrom, RESCHEDULE_PRESETS, useTaskRowActions } from "./use-task-row-actions";

export function TaskRow({
  t,
  showDay = false,
  about = "project",
  className,
}: {
  t: Subtask;
  /** For lists that don't already say which day it is for. */
  showDay?: boolean;
  /** What the second line tells about it. Not the project where the list says so itself. */
  about?: "project" | "description" | "nothing";
  className?: string;
}) {
  const now = useNow();
  const { activeView } = useDashboardView();
  const { done, pending, error, canToggle, canReschedule, toggleDone, reschedule } =
    useTaskRowActions(t);
  const [details, setDetails] = useState<"closed" | "open" | "open-to-type">("closed");
  const [editingTime, setEditingTime] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  useFocusSuccession(titleRef);

  const expanded = details !== "closed";
  const toggleDetails = () => setDetails(expanded ? "closed" : "open");
  const closeDetails = () => {
    setDetails("closed");
    titleRef.current?.focus();
  };

  // Tasks are dropped on projects and trips, which these two views don't show.
  const canDrag = activeView !== "today" && activeView !== "upcoming" && canBeFiled(t);
  const {
    listeners: dragListeners,
    setNodeRef: setDraggableRef,
    isDragging,
    // Not the task's own id: it can be in two lists at once.
  } = useDraggable({ id: useId(), data: { task: t }, disabled: !canDrag });

  const place = t.projectTitle ?? t.categoryTitle;

  return (
    <li
      ref={setDraggableRef}
      data-task-row
      className={cn(
        "group rounded-lg px-5 py-2 transition-colors duration-200 ease-out hover:bg-bg-elevated/50 focus-within:bg-bg-elevated/40 motion-reduce:duration-0",
        // The keys d, e, t, m and w are about the task that has the focus, so all of
        // it is marked, not only its title.
        "-outline-offset-2 outline-accent has-[[data-task-focus-target]:focus-visible]:outline-2",
        className,
        isDragging && "opacity-50",
      )}
      onKeyDown={(e) =>
        handleRowKeyDown(e, {
          toggleDone: canToggle ? toggleDone : null,
          reschedule: canReschedule ? reschedule : null,
          toggleDetails: () => setDetails(expanded ? "closed" : "open-to-type"),
        })
      }
    >
      <div className="relative flex items-start gap-2">
        {canDrag && (
          <DragHandle {...dragListeners} isDragging={isDragging} />
        )}
        <TaskCheck
          t={t}
          done={done}
          busy={pending}
          disabled={!canToggle}
          onToggle={toggleDone}
          className="mt-px"
        />

        <div
          className={cn(
            "min-w-0 flex-1 transition-opacity motion-reduce:transition-none",
            pending && "opacity-60",
          )}
        >
          <div className="flex items-start gap-2">
            <button
              ref={titleRef}
              type="button"
              data-task-focus-target
              onClick={toggleDetails}
              aria-expanded={expanded}
              title={expanded ? "Hide details" : "Show and edit details"}
              className={cn(
                "tap-area min-w-0 flex-1 text-left text-[13.5px] leading-[20px] break-words outline-none transition-colors duration-200 ease-out hover:text-fg-muted motion-reduce:duration-0",
                done && "text-fg-subtle line-through",
              )}
            >
              <span className={expanded ? "block" : "line-clamp-2"}>{t.title}</span>
              {t.priority && <span className="sr-only">, {t.priority} priority</span>}
            </button>
            {!done && t.overdueDays !== null && (
              <span
                className="mt-px inline-flex shrink-0 items-center rounded-full border border-danger/40 bg-danger/10 px-1.5 py-px text-[10px] text-danger tabular-nums"
                title={`Due ${t.overdueDays === 1 ? "1 day" : `${t.overdueDays} days`} ago`}
              >
                {t.overdueDays}d<span className="sr-only"> overdue</span>
              </span>
            )}
            {t.dueIsRecurring && <RepeatMark />}
            {!showDay && <TaskTimeChip t={t} editing={editingTime} setEditing={setEditingTime} />}
          </div>

          <div className="relative flex min-h-[18px] items-center gap-2 text-[11px] text-fg-subtle pointer-coarse:mt-0.5">
            {showDay && (
              <span className={cn("shrink-0 tabular-nums", done && "line-through")}>
                {t.date
                  ? `${formatRelativeDay(t.date, now)}${t.dateHasTime ? ` ${formatTimeWithSuffix(t.date)}` : ""}`
                  : "No date"}
              </span>
            )}
            {about === "project" && place && (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: categoryDot(t.categoryTitle) }}
                />
                <span className="truncate">{place}</span>
              </span>
            )}
            {about === "description" && t.description && !expanded && (
              <span className="truncate">{t.description}</span>
            )}
            {canReschedule && (
              // Always there on a touch screen, which has no other way to call
              // them up. Otherwise they lie over the end of this line, where they
              // cover little and push nothing aside when they come and go.
              <span
                className={cn(
                  "ml-auto flex shrink-0 items-center gap-1.5 text-[10px]",
                  "pointer-fine:absolute pointer-fine:right-0 pointer-fine:bottom-0 pointer-fine:gap-1 pointer-fine:rounded pointer-fine:bg-bg-elevated pointer-fine:pl-1.5",
                  ON_DEMAND,
                )}
              >
                {RESCHEDULE_PRESETS.map((preset) => {
                  const target = daysFrom(now, preset.days);
                  // Not where it is already.
                  if (t.date?.toDateString() === target.toDateString()) return null;
                  return (
                    <RowChip
                      key={preset.key}
                      onClick={() => reschedule(preset)}
                      disabled={pending}
                      title={`Move to ${target.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} (${preset.key})`}
                    >
                      {preset.label}
                    </RowChip>
                  );
                })}
                {!showDay && !t.dateHasTime && canEditTime(t) && (
                  <RowChip
                    onClick={() => setEditingTime(true)}
                    disabled={pending}
                    title="Set a due time"
                    className="pointer-coarse:hidden"
                  >
                    + time
                  </RowChip>
                )}
              </span>
            )}
          </div>

          {error && (
            <p role="alert" className="mt-0.5 text-[11px] text-danger">
              {error}
            </p>
          )}
        </div>
      </div>

      {expanded && (
        <TaskDetailExpansion
          t={t}
          focusTitle={details === "open-to-type"}
          onClose={closeDetails}
        />
      )}
    </li>
  );
}

function RowChip({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        "tap-area rounded border border-border bg-bg px-1.5 leading-[16px] text-fg-muted tabular-nums hover:border-fg-muted hover:text-fg disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

function RepeatMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label="Repeats"
      className="mt-1 h-3 w-3 shrink-0 text-fg-subtle"
    >
      <title>Repeats</title>
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a3 3 0 0 1 3-3h15" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v2a3 3 0 0 1-3 3H3" />
    </svg>
  );
}

function handleRowKeyDown(
  e: KeyboardEvent<HTMLLIElement>,
  row: {
    /** Null where the task can't do it. */
    toggleDone: (() => void) | null;
    reschedule: ((preset: (typeof RESCHEDULE_PRESETS)[number]) => void) | null;
    toggleDetails: () => void;
  },
) {
  if (e.defaultPrevented || isEditableTarget(e.target)) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;

  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const targets = taskFocusTargets();
    const here = targets.findIndex((el) => e.currentTarget.contains(el));
    const next = targets[here + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
    return;
  }

  const key = e.key.toLowerCase();
  const preset = RESCHEDULE_PRESETS.find((p) => p.key === key);
  const act =
    key === "d"
      ? row.toggleDone
      : key === "e"
        ? row.toggleDetails
        : preset && row.reschedule && (() => row.reschedule?.(preset));
  if (!act) return;
  e.preventDefault();
  act();
}
