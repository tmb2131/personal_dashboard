"use client";

import { formatAgo, isStale } from "@/lib/freshness";
import { cn } from "@/lib/utils";
import { useNow } from "./dashboard-clock";
import { newest, useSyncStatus, type SourceStatus } from "./sync-status-context";
import { usePopover } from "./use-popover";

const names = (sources: SourceStatus[]) => sources.map((s) => s.label).join(", ");

/** How the sync is doing, in a few words, with each source behind a click. */
export function SyncStatusMenu() {
  const { sources, inFlight, retrySource } = useSyncStatus();
  const now = useNow();
  const { open, setOpen, ref } = usePopover();

  const failed = sources.filter((s) => s.error);
  const stale = sources.filter((s) => isStale(s.key, s.lastSyncAt, now));
  const summary =
    failed.length > 0
      ? `${failed.length === sources.length ? "Sync" : names(failed)} failed`
      : stale.length > 0
        ? `${stale[0].label} ${formatAgo(stale[0].lastSyncAt, now)}`
        : formatAgo(newest(sources.map((s) => s.lastSyncAt)), now);
  const dot = failed.length > 0 ? "bg-danger" : stale.length > 0 ? "bg-warning" : "bg-done";

  return (
    <div ref={ref} className="relative border-l border-border pl-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={
          failed.length > 0 || stale.length > 0
            ? `Sync status: ${summary}`
            : `Sync status: all fine, last synced ${summary}`
        }
        className={cn(
          "tap-area inline-flex items-center gap-1.5 rounded-sm text-[11px] whitespace-nowrap tabular-nums text-fg-muted transition-colors duration-200 ease-out hover:text-fg motion-reduce:duration-0",
          failed.length > 0 && "text-danger",
        )}
      >
        <span
          className={cn("h-1.5 w-1.5 rounded-full", dot, inFlight && "motion-safe:animate-pulse")}
        />
        {summary}
      </button>
      {open && (
        <ul
          aria-label="Sync status by source"
          className="absolute right-0 z-20 mt-2 w-64 space-y-1 rounded-md border border-border-strong bg-bg-elevated p-2.5 text-[11px] shadow-md"
        >
          {sources.map((source) => (
            <li key={source.key}>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    source.error
                      ? "bg-danger"
                      : isStale(source.key, source.lastSyncAt, now)
                        ? "bg-warning"
                        : "bg-done",
                  )}
                />
                <span className="text-fg">{source.label}</span>
                <span className="ml-auto tabular-nums text-fg-subtle">
                  {formatAgo(source.lastSyncAt, now)}
                </span>
              </div>
              {source.error && (
                <div className="mt-0.5 pl-3.5 break-words text-danger">
                  {source.error}{" "}
                  <button
                    type="button"
                    onClick={() => void retrySource(source.key)}
                    disabled={source.retrying}
                    className="tap-area text-fg-muted underline underline-offset-2 hover:text-fg disabled:opacity-50"
                  >
                    {source.retrying ? "Retrying…" : "Retry"}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
