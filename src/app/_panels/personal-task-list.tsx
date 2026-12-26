"use client";

import { useState } from "react";
import type { Subtask } from "@/lib/dashboard-data";
import { cn, formatRelativeDay } from "@/lib/utils";
import { useNow } from "./dashboard-clock";
import { dispatchShortcut, EmptyState } from "./empty-state";
import { SectionHeader } from "./section-header";
import { GroupHeading } from "./task-list";
import { TaskRow } from "./task-row";

const TABS = [
  { id: "personal", label: "Personal" },
  { id: "next7Days", label: "Next 7 Days" },
] as const;

/** What comes after today: everything for the next week, or the personal tasks. */
export function PersonalTaskList({
  tasks,
  next7DaysTasks,
}: {
  tasks: Subtask[];
  next7DaysTasks: Subtask[];
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("next7Days");
  const isPersonal = tab === "personal";
  const visible = isPersonal ? tasks : next7DaysTasks;

  return (
    <section data-task-section className="scroll-mt-6 border-t border-border">
      <SectionHeader
        title={isPersonal ? "Personal" : "Next 7 Days"}
        count={visible.length}
        sourceKey="todoist"
      >
        <div className="inline-flex rounded-full border border-border bg-bg p-0.5">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              aria-pressed={tab === id}
              className={cn(
                "tap-area rounded-full px-2 py-0.5 text-fg-muted transition hover:text-fg",
                tab === id && "bg-bg-elevated text-fg shadow-sm",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </SectionHeader>

      {visible.length === 0 ? (
        <EmptyState
          message={isPersonal ? "No open personal tasks." : "Nothing due in the next 7 days."}
          cta={{ label: "Add a task", onClick: () => dispatchShortcut("new-task") }}
        />
      ) : isPersonal ? (
        <ul>
          {tasks.map((t) => (
            <TaskRow
              key={t.key}
              t={t}
              showDay
              about={!t.projectTitle && isPersonalFolder(t.categoryTitle) ? "nothing" : "project"}
            />
          ))}
        </ul>
      ) : (
        <TasksByDay tasks={next7DaysTasks} />
      )}
    </section>
  );
}

const isPersonalFolder = (name: string | null) => name?.trim().toLowerCase() === "personal";

function TasksByDay({ tasks }: { tasks: Subtask[] }) {
  const now = useNow();
  const dayOf = (t: Subtask) => t.date?.toDateString() ?? "";
  // They come sorted by date, and so do the days. Not with `Map.groupBy`: iPhones
  // only have that since iOS 17.4, and on an older one the whole page would fail.
  const days = [...new Set(tasks.map(dayOf))];

  return days.map((day) => {
    const list = tasks.filter((t) => dayOf(t) === day);
    const { date } = list[0];
    return (
      <div key={day}>
        {date && (
          <GroupHeading>
            {formatRelativeDay(date, now)}{" "}
            <span className="font-normal">
              {date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
            </span>
          </GroupHeading>
        )}
        <ul>
          {list.map((t) => (
            <TaskRow key={t.key} t={t} />
          ))}
        </ul>
      </div>
    );
  });
}
