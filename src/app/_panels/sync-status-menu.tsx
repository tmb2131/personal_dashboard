"use client";

import { formatAgo, isStale } from "@/lib/freshness";
import { cn } from "@/lib/utils";
import { useNow } from "./dashboard-clock";
import { newest, useSyncStatus, type SourceStatus } from "./sync-status-context";
import { usePopover } from "./use-popover";

const names = (sources: SourceStatus[]) => sources.map((s) => s.label).join(", ");

function Row({ label, dot, at }: { label: string; dot: string; at: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
      <span className="text-fg">{label}</span>
      <span className="ml-auto tabular-nums text-fg-subtle">{at}</span>
    </div>
  );
}

/** How the sync is doing, in a few words, with each source behind a click. */
export function SyncStatusMenu() {
  const { sources, reconciledAt, inFlight, retrySource } = useSyncStatus();
  const now = useNow();
  const { open, setOpen, ref } = usePopover();

  const failed = sources.filter((s) => s.error);
  const reconcileIsLate = isStale("reconcile", reconciledAt, now);
  const stale = [
    ...sources.filter((s) => isStale(s.key, s.lastSyncAt, now)),
    ...(reconcileIsLate ? [{ label: "Reconcile", lastSyncAt: reconciledAt }] : []),
  ];
  const summary =
    failed.length > 0
      ? `${failed.length === sources.length ? "Sync" : names(failed)} failed`
      : stale.length > 0
        ? `${stale[0].label} ${formatAgo(stale[0].lastSyncAt, now)}`
        : formatAgo(newest(sources.map((s) => s.lastSyncAt)), now);
  // All that fits next to the date on a phone. The menu says which one it is.
  const short = failed.length > 0 ? "Sync failed" : stale.length > 0 ? "Sync late" : summary;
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
        <span className="sm:hidden">{short}</span>
        <span className="hidden sm:inline">{summary}</span>
      </button>
      {open && (
        <ul
          aria-label="Sync status by source"
          className="absolute right-0 z-20 mt-2 w-64 space-y-1 rounded-md border border-border-strong bg-bg-elevated p-2.5 text-[11px] shadow-md"
        >
          {sources.map((source) => (
            <li key={source.key}>
              <Row
                label={source.label}
                dot={
                  source.error
                    ? "bg-danger"
                    : isStale(source.key, source.lastSyncAt, now)
                      ? "bg-warning"
                      : "bg-done"
                }
                at={formatAgo(source.lastSyncAt, now)}
              />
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
          <li className="border-t border-border pt-1">
            <Row
              label="Reconcile"
              dot={reconcileIsLate ? "bg-warning" : "bg-done"}
              at={formatAgo(reconciledAt, now)}
            />
            {reconcileIsLate && (
              <p className="mt-0.5 pl-3.5 text-fg-muted">
                It should run every night. The README says what to check.
              </p>
            )}
          </li>
        </ul>
      )}
    </div>
  );
}
