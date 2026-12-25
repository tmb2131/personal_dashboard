"use client";

import type { ReactNode } from "react";
import type { SourceKey } from "@/lib/dashboard-data";
import { formatAgo, isStale } from "@/lib/freshness";
import { cn } from "@/lib/utils";
import { useNow } from "./dashboard-clock";
import { useSyncStatus } from "./sync-status-context";

export function SectionHeader({
  title,
  detail,
  count,
  sourceKey,
  children,
}: {
  title: string;
  /** What the section holds, where the title only says for when. */
  detail?: string;
  count: number;
  /** Where its data comes from. Mentioned only when that is behind. */
  sourceKey: SourceKey;
  children?: ReactNode;
}) {
  return (
    // As high as its tallest control in every section, or the headings of two
    // sections side by side are not on one line.
    <div className="flex min-h-[50px] flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 pt-4 pb-2 text-[11px] text-fg-subtle">
      <h2 className="flex min-w-0 items-baseline gap-2 tracking-[0.14em] uppercase">
        <span className={cn(!detail && "text-fg")}>{title}</span>
        {detail && (
          <>
            <span aria-hidden>·</span>
            <span className="text-fg">{detail}</span>
          </>
        )}
        <span className="ml-1.5 tracking-normal text-fg-muted tabular-nums">{count}</span>
      </h2>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-3">
        <SourceTrouble sourceKey={sourceKey} />
        {children}
      </div>
    </div>
  );
}

/**
 * Says so when what a section shows may be out of date, next to the data it is
 * about. The header at the top of the page has the state of everything.
 */
function SourceTrouble({ sourceKey }: { sourceKey: SourceKey }) {
  const { sources, retrySource } = useSyncStatus();
  const now = useNow();
  const source = sources.find((s) => s.key === sourceKey);
  if (!source || (!source.error && !isStale(sourceKey, source.lastSyncAt, now))) return null;

  return (
    <span
      title={source.error ?? undefined}
      className={cn("inline-flex items-center gap-1.5", source.error ? "text-danger" : "text-warning")}
    >
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {source.label} {source.error ? "failed" : formatAgo(source.lastSyncAt, now)}
      <button
        type="button"
        onClick={() => void retrySource(sourceKey)}
        disabled={source.retrying}
        className="tap-area underline decoration-dotted underline-offset-2 hover:text-fg disabled:opacity-50"
      >
        {source.retrying ? "retrying…" : "retry"}
      </button>
    </span>
  );
}
