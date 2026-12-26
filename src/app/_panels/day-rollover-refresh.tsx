"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { formatDateOnlyLocal } from "@/lib/date-utils";
import { askServer } from "./ask-server";
import { useNow } from "./dashboard-clock";

/** Time for a server whose clock is a little behind to reach the new day as well. */
const MARGIN_MS = 60_000;

/**
 * Re-renders the dashboard when its day ends.
 *
 * Today / Overdue / Next 3 Days are bucketed server-side from the `now` of the
 * render that produced this payload, while the header clock ticks on its own.
 * Without this, a tab left open overnight shows the new date above yesterday's
 * task buckets.
 *
 * It goes by that same clock. A timer set for midnight stands still while a laptop
 * sleeps, and then goes off hours into the next day.
 */
export function DayRolloverRefresh({ now }: { now: Date }) {
  const router = useRouter();
  const clock = useNow();
  const refreshedFor = useRef("");
  const drawnFor = formatDateOnlyLocal(now);
  const today = formatDateOnlyLocal(new Date(clock.getTime() - MARGIN_MS));

  // Runs with every tick, so what fails now is tried again half a minute later.
  useEffect(() => {
    // Once a day is enough: a computer with the wrong date never gets there.
    if (today <= drawnFor || refreshedFor.current === today) return;
    // The clock also ticks when someone comes back to the tab.
    if (document.visibilityState !== "visible") return;
    let current = true;
    // Ask first. A refresh that gets no answer loads the page anew, and a laptop
    // that has just woken up has no network yet: the dashboard would be gone.
    void askServer("/api/sync/version", "GET").then(({ ok }) => {
      if (!ok || !current) return;
      refreshedFor.current = today;
      router.refresh();
    });
    return () => {
      current = false;
    };
  }, [router, clock, today, drawnFor]);

  return null;
}
