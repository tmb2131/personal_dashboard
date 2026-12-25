"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { formatDateOnlyLocal, msUntilNextLocalMidnight } from "@/lib/date-utils";
import { useReadClock } from "./dashboard-clock";

/**
 * Re-renders the dashboard when its day ends.
 *
 * Today / Overdue / Next 3 Days are bucketed server-side from the `now` of the
 * render that produced this payload, while the header clock ticks on its own.
 * Without this, a tab left open overnight shows the new date above yesterday's
 * task buckets.
 */
export function DayRolloverRefresh({ now }: { now: Date }) {
  const router = useRouter();
  const readClock = useReadClock();
  const renderedDayKey = formatDateOnlyLocal(now);

  useEffect(() => {
    let timer = 0;

    const refreshIfDayChanged = () => {
      if (document.visibilityState !== "visible") return;
      if (formatDateOnlyLocal(readClock()) === renderedDayKey) return;
      router.refresh();
    };
    const armMidnightTimer = () => {
      timer = window.setTimeout(() => {
        refreshIfDayChanged();
        // Re-arm even when the refresh was skipped (hidden tab), so a tab that
        // stays open for several days keeps checking.
        armMidnightTimer();
      }, msUntilNextLocalMidnight(readClock()));
    };

    // Background tabs throttle timers, so a tab woken from overnight sleep gets
    // its rollover from this listener rather than the timer above.
    document.addEventListener("visibilitychange", refreshIfDayChanged);
    refreshIfDayChanged();
    armMidnightTimer();

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshIfDayChanged);
    };
  }, [router, readClock, renderedDayKey]);

  return null;
}
