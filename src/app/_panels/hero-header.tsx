"use client";

import { useEffect, useState } from "react";
import type { DashboardMeta } from "@/lib/dashboard-data";
import { formatTimeWithSuffix } from "@/lib/utils";
import { useNow } from "./dashboard-clock";
import { ManualSyncButton } from "./manual-sync-button";
import { SyncStatusMenu } from "./sync-status-menu";
import { ThemeToggleButton } from "./theme-toggle-button";
import { useTodayRecurringTasksVisibility } from "./today-recurring-tasks-context";

export function HeroHeader({ meta }: { meta: DashboardMeta }) {
  const now = useNow();
  const { showRecurringTodayTasks } = useTodayRecurringTasksVisibility();

  const open = meta.todayOpenCount + (showRecurringTodayTasks ? meta.todayOpenRecurringCount : 0);
  const overdue =
    meta.overdueOpenCount + (showRecurringTodayTasks ? meta.overdueOpenRecurringCount : 0);
  const meetings = meta.todayMeetingCount;
  const flash = useUpdateFlash({ open, meetings });

  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-3 px-5 pt-5 pb-4 sm:gap-x-6 sm:px-8 sm:pt-6 sm:pb-5">
      <h1 className="flex flex-1 flex-wrap items-baseline gap-x-2 gap-y-1 leading-none font-medium lg:flex-none">
        <span className="text-[28px] tracking-tight">
          {now.toLocaleDateString("en-GB", { weekday: "long" })},
        </span>{" "}
        <span className="font-serif text-[26px] font-normal whitespace-nowrap text-fg-muted italic">
          {now.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}
        </span>
      </h1>

      {/* Each dot sits in the space before its item. At the start of a line that
          space is outside the box, so a line that wraps never begins with one. */}
      <div className="order-last min-w-0 basis-full overflow-x-clip lg:order-none lg:mt-2 lg:flex-1 lg:basis-0">
        <ul className="-ml-4 flex flex-wrap gap-y-1 text-[13px] text-fg-muted tabular-nums [&>li]:relative [&>li]:min-w-0 [&>li]:pl-4 [&>li]:before:absolute [&>li]:before:left-[5px] [&>li]:before:text-fg-subtle [&>li]:before:content-['·']">
          <li>{open} open</li>
          {overdue > 0 && <li className="text-danger">{overdue} overdue</li>}
          <li>
            {meetings} {meetings === 1 ? "meeting" : "meetings"}
          </li>
          {meta.nextEvent && (
            <li className="break-words">
              next <span className="text-fg">{meta.nextEvent.summary}</span> at{" "}
              <span className="text-fg">{formatTimeWithSuffix(meta.nextEvent.start)}</span>
            </li>
          )}
          {flash && (
            <li aria-live="polite">
              <span className="inline-flex items-center rounded-full border border-accent/40 bg-accent/10 px-2 py-px text-[11px] text-fg motion-safe:animate-[fade-in_200ms_ease-out]">
                {flash}
              </span>
            </li>
          )}
        </ul>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-2 text-[13px]">
        <ThemeToggleButton />
        <ManualSyncButton variant="icon" />
        {/* A phone already shows the time, at the top of its screen. */}
        <span className="ml-1 hidden text-fg-muted tabular-nums sm:inline">
          {now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}
        </span>
        <SyncStatusMenu />
      </div>
    </header>
  );
}

function useUpdateFlash(counts: { open: number; meetings: number }) {
  // Detect prop deltas during render and stage the flash text — see
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [message, setMessage] = useState<string | null>(null);
  const [seen, setSeen] = useState(counts);
  if (counts.open !== seen.open || counts.meetings !== seen.meetings) {
    const parts: string[] = [];
    if (counts.open > seen.open) {
      const delta = counts.open - seen.open;
      parts.push(`+${delta} task${delta === 1 ? "" : "s"}`);
    }
    if (counts.meetings > seen.meetings) {
      const delta = counts.meetings - seen.meetings;
      parts.push(`+${delta} event${delta === 1 ? "" : "s"}`);
    }
    setSeen(counts);
    setMessage(parts.length > 0 ? parts.join(", ") : null);
  }

  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(() => setMessage(null), 3000);
    return () => window.clearTimeout(t);
  }, [message]);

  return message;
}
