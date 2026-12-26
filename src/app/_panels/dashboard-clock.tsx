"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { toWallClock } from "@/lib/wall-clock";

const TICK_MS = 30_000;

type Clock = { now: Date; readClock: () => Date };

const ClockContext = createContext<Clock | null>(null);

/**
 * The one clock of the page, set to the dashboard's own time zone. Panels ask it
 * for the time instead of the browser, which may be on a trip (see
 * `@/lib/wall-clock`).
 */
export function DashboardClockProvider({
  initialNow,
  timeZone,
  children,
}: {
  /** When the server drew the page, already on the dashboard's clock. */
  initialNow: Date;
  timeZone: string;
  children: ReactNode;
}) {
  const [now, setNow] = useState(initialNow);
  const readClock = useCallback(() => toWallClock(new Date(), timeZone), [timeZone]);

  useEffect(() => {
    const tick = () => setNow(readClock());
    const timer = window.setInterval(tick, TICK_MS);
    // A tab in the background hardly ticks, so set the clock on the way back.
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [readClock]);

  const clock = useMemo(() => ({ now, readClock }), [now, readClock]);
  return <ClockContext.Provider value={clock}>{children}</ClockContext.Provider>;
}

function useClock(): Clock {
  const clock = useContext(ClockContext);
  if (!clock) throw new Error("The clock must be used within a DashboardClockProvider");
  return clock;
}

/** The time on the dashboard's clock, kept up to date to within half a minute. */
export function useNow(): Date {
  return useClock().now;
}

/** Reads the dashboard's clock at the moment something happens. */
export function useReadClock(): () => Date {
  return useClock().readClock;
}
