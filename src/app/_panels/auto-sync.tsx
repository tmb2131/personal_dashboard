"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { askServer } from "./ask-server";
import { useSyncStatus } from "./sync-status-context";
import {
  FASTEST_RUNG,
  SLOWEST_RUNG,
  delayForRung,
  isIdle,
  resumeDelayMs,
  slower,
} from "./sync-pace";

/**
 * Keeps an open page up to date. It asks Todoist and Google Calendar for news, and
 * looks whether anything has arrived without it (see `getDataVersion`). That is
 * also how changes in Notion get here: those come by webhook, never from here.
 */
export function AutoSync({
  dataVersion,
}: {
  /** The version of what this page is showing. */
  dataVersion: string;
}) {
  const router = useRouter();
  const { beginSync, endSync } = useSyncStatus();
  const inFlight = useRef(false);
  /** Current position on the backoff ladder; see `./sync-pace`. */
  const rung = useRef(FASTEST_RUNG);
  const lastRunAt = useRef(0);

  const run = useCallback(async () => {
    if (inFlight.current || document.visibilityState !== "visible") return;
    inFlight.current = true;
    beginSync();
    const [todoist, gcal, stored] = await Promise.all([
      askServer<{ changed: boolean }>("/api/sync/todoist"),
      askServer<{ changed: boolean }>("/api/sync/gcal"),
      askServer<{ version: string }>("/api/sync/version", "GET"),
    ]);
    lastRunAt.current = Date.now();
    inFlight.current = false;

    if (todoist.signedOut || gcal.signedOut || stored.signedOut) {
      // Nothing can change until the session comes back, and asking every 30s
      // only keeps the compute awake to be told so again.
      rung.current = SLOWEST_RUNG;
      endSync();
      return;
    }
    // Every failure is recorded. Leaving one out once made a hard outage look
    // merely stale: amber and ageing, with no reason and nothing to retry.
    endSync({
      todoist: { error: todoist.error, synced: todoist.ok },
      gcal: { error: gcal.error, synced: gcal.ok },
      // This is all that is ever asked about Notion from here, and it only looks at
      // our own copy: it can fail, but it brings nothing up to date.
      notion: { error: stored.error, synced: false },
    });
    // The page that comes back carries the new version, so this happens once.
    const { version } = stored.body;
    const arrivedWithoutUs = version !== undefined && version !== dataVersion;
    // A calendar can fail while the other one has news, so `changed` counts
    // even when the request as a whole did not work.
    const changed = Boolean(todoist.body.changed || gcal.body.changed || arrivedWithoutUs);
    // Something moved, so more is probably coming — an edit on the phone
    // usually arrives as a burst. A quiet round backs off instead, and so does
    // a failed one: a struggling server is the last thing to ask more often.
    rung.current = changed ? FASTEST_RUNG : slower(rung.current);
    if (changed) router.refresh();
  }, [router, beginSync, endSync, dataVersion]);

  // The loop reads `run` through a ref so it can mount once. Keying the effect
  // on `run` itself would tear the chain down and poll again on every
  // `router.refresh()`, which is exactly when a fresh poll is least useful.
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  }, [run]);

  useEffect(() => {
    let timer = 0;
    let generation = 0;
    let stopped = false;
    let lastActivityAt = Date.now();
    /** Set once the loop has stopped itself for idleness; only activity restarts it. */
    let parked = false;

    /**
     * Every reschedule takes a new generation, so a tick still awaiting its
     * fetches when the user reappears finds itself stale and declines to queue
     * a second chain.
     */
    const schedule = (delayMs: number) => {
      const gen = (generation += 1);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void tick(gen), delayMs);
    };

    const tick = async (gen: number) => {
      await runRef.current();
      // A hidden tab stops rescheduling entirely rather than ticking through
      // no-op runs; `visibilitychange` starts it up again.
      if (stopped || gen !== generation || document.visibilityState !== "visible") {
        return;
      }
      // Nobody has touched the page for a while: stop rather than keep waking
      // the database for a tab that is merely open. Activity starts it again.
      if (isIdle(lastActivityAt, Date.now())) {
        parked = true;
        return;
      }
      schedule(delayForRung(rung.current));
    };

    const start = () => {
      const gen = (generation += 1);
      window.clearTimeout(timer);
      void tick(gen);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      lastActivityAt = Date.now();
      parked = false;
      // Coming back to the tab is the strongest "the user is here" signal there
      // is, and the data may well have moved while it was hidden.
      rung.current = FASTEST_RUNG;
      start();
    };

    /**
     * Touching the page resets the pace without firing a request of its own.
     * The guard means the reschedule happens once, on the first sign of life
     * after backing off; every later event is free. A loop parked for idleness
     * restarts with a poll instead, since the user is back and data may be stale.
     */
    const onActivity = () => {
      lastActivityAt = Date.now();
      if (parked) {
        // Data may have moved while the loop slept, so catch up right away.
        parked = false;
        rung.current = FASTEST_RUNG;
        start();
        return;
      }
      if (rung.current === FASTEST_RUNG) return;
      rung.current = FASTEST_RUNG;
      schedule(resumeDelayMs(lastRunAt.current, Date.now()));
    };

    /** Back on a network: whatever was missed has been waiting since it dropped. */
    const onOnline = () => {
      rung.current = FASTEST_RUNG;
      if (!parked) start();
    };

    start();

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onActivity);
    document.addEventListener("pointerdown", onActivity);
    document.addEventListener("keydown", onActivity);

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onActivity);
      document.removeEventListener("pointerdown", onActivity);
      document.removeEventListener("keydown", onActivity);
    };
  }, []);

  return null;
}
