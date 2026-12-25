"use client";

import { useState, type ReactNode } from "react";
import type { Subtask } from "@/lib/dashboard-data";
import { cn } from "@/lib/utils";
import { AddTaskRow } from "./add-task-row";
import { useDashboardMeta } from "./dashboard-meta-context";
import { dispatchShortcut, EmptyState } from "./empty-state";
import { Chevron } from "./icons";
import { SectionHeader } from "./section-header";
import { TaskRow } from "./task-row";
import { useTodayRecurringTasksVisibility } from "./today-recurring-tasks-context";

type SplitMode = "non-recurring" | "recurring";

/** What is due today, and what is overdue. */
export function TaskList({
  tasks,
  overdueTasks,
  splitMode,
}: {
  tasks: Subtask[];
  overdueTasks: Subtask[];
  /** The Today view gives the Recurring folder a list of its own beside this one. */
  splitMode?: SplitMode;
}) {
  const {
    showRecurringTodayTasks,
    setShowRecurringTodayTasks,
    showTodayRecurringSection,
    setShowTodayRecurringSection,
  } = useTodayRecurringTasksVisibility();
  const meta = useDashboardMeta();
  const [showDone, setShowDone] = useState(false);

  const isRecurringList = splitMode === "recurring";
  const [recurringShown, setRecurringShown] =
    splitMode === "non-recurring"
      ? [showTodayRecurringSection, setShowTodayRecurringSection]
      : [showRecurringTodayTasks, setShowRecurringTodayTasks];

  const belongsHere = (t: Subtask) =>
    splitMode
      ? t.hasRecurringTag === isRecurringList
      : showRecurringTodayTasks || !t.hasRecurringTag;
  const allOpen = [...overdueTasks, ...tasks].filter((t) => !t.done);
  const recurringCount = allOpen.filter((t) => t.hasRecurringTag).length;
  const overdue = overdueTasks.filter((t) => !t.done && belongsHere(t));
  const open = tasks.filter((t) => !t.done && belongsHere(t));
  const done = tasks.filter((t) => t.done && belongsHere(t));
  const isEmpty = overdue.length + open.length === 0;

  const rows = (list: Subtask[]) => (
    <ul>
      {list.map((t) => (
        <TaskRow key={t.key} t={t} />
      ))}
    </ul>
  );

  return (
    <section data-task-section className="scroll-mt-6 border-t border-border">
      <SectionHeader
        title="Today"
        detail={isRecurringList ? "Recurring" : "Tasks"}
        count={overdue.length + open.length}
        sourceKey="todoist"
      >
        {!isRecurringList && (recurringCount > 0 || recurringShown) && (
          <RecurringSwitch
            count={recurringCount}
            on={recurringShown}
            onChange={setRecurringShown}
          />
        )}
      </SectionHeader>

      {overdue.length > 0 && (
        <>
          <GroupHeading className="text-danger">Overdue</GroupHeading>
          {rows(overdue)}
          {open.length > 0 && <GroupHeading>Today</GroupHeading>}
        </>
      )}
      {open.length > 0 && rows(open)}

      {isEmpty &&
        (isRecurringList ? (
          <EmptyState message="No recurring tasks for today." />
        ) : allOpen.length > 0 && !recurringShown ? (
          <EmptyState
            message="Only recurring tasks are left."
            cta={{ label: "Show them", onClick: () => setRecurringShown(true) }}
          />
        ) : done.length > 0 ? (
          <EmptyState message="All done for today." tone="positive" />
        ) : (
          <EmptyState
            message={meta?.todayMeetingCount ? "Nothing due today." : "All clear for today."}
            tone={meta?.todayMeetingCount ? "muted" : "positive"}
            cta={{ label: "Add a task", onClick: () => dispatchShortcut("new-task") }}
          />
        ))}

      {done.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowDone((v) => !v)}
            aria-expanded={showDone}
            className="tap-area mx-5 my-1 inline-flex items-center gap-1.5 text-[10px] font-medium tracking-[0.14em] text-fg-subtle uppercase transition-colors duration-200 ease-out hover:text-fg-muted motion-reduce:duration-0"
          >
            <Chevron open={showDone} className="h-2.5 w-2.5" />
            Done today · {done.length}
          </button>
          {showDone && rows(done)}
        </>
      )}

      {!isRecurringList && <AddTaskRow />}
    </section>
  );
}

/** The name of a group of tasks within a list. */
export function GroupHeading({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <h3
      className={cn(
        "px-5 pt-1 text-[10px] font-medium tracking-[0.14em] text-fg-subtle uppercase",
        className,
      )}
    >
      {children}
    </h3>
  );
}

function RecurringSwitch({
  count,
  on,
  onChange,
}: {
  count: number;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      title="Tasks from the Recurring folder in Todoist"
      onClick={() => onChange(!on)}
      className="tap-area inline-flex items-center gap-2 text-fg-muted transition-colors duration-200 ease-out hover:text-fg motion-reduce:duration-0"
    >
      <span>
        Recurring <span className="tabular-nums">{count}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          "relative h-4 w-7 rounded-full border transition-colors",
          on ? "border-fg-muted bg-fg-muted" : "border-border-strong bg-bg",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 h-2.5 w-2.5 rounded-full transition-transform motion-reduce:transition-none",
            on ? "translate-x-3 bg-bg" : "bg-fg-subtle",
          )}
        />
      </span>
    </button>
  );
}
