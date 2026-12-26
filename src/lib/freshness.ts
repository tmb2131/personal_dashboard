import type { SourceKey } from "@/lib/dashboard-data";

const HOUR = 60;

/**
 * After how many minutes without a sync something is likely wrong.
 *
 * Every open tab asks Todoist and Calendar at least every ten minutes. Notion
 * announces its changes by itself, and those arrive within seconds. Its own sync
 * only picks up what got lost, so hours without one can be normal; past a day the
 * schedules have stopped. The reconcile runs every night.
 */
const STALE_AFTER_MINUTES: Record<SourceKey | "reconcile", number> = {
  todoist: 30,
  gcal: 30,
  notion: 26 * HOUR,
  reconcile: 26 * HOUR,
};

const minutesSince = (d: Date, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - d.getTime()) / 60_000));

export function isStale(
  source: keyof typeof STALE_AFTER_MINUTES,
  lastSyncAt: Date | null,
  now: Date,
): boolean {
  return !lastSyncAt || minutesSince(lastSyncAt, now) >= STALE_AFTER_MINUTES[source];
}

export function formatAgo(d: Date | null, now: Date): string {
  if (!d) return "never";
  const minutes = minutesSince(d, now);
  if (minutes < 1) return "just now";
  if (minutes < HOUR) return `${minutes}m ago`;
  const hours = Math.floor(minutes / HOUR);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
