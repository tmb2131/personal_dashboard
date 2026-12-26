"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { useSyncStatus, type SyncOutcome } from "./sync-status-context";
import { showToast } from "./toasts";

type ManualSyncButtonProps = {
  size?: "sm" | "md";
  variant?: "label" | "icon";
  className?: string;
};

const inWords = new Intl.ListFormat("en-GB");
const withStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function describeOutcome({ worked, failed }: SyncOutcome): string {
  if (failed.length === 0) return "Everything is up to date.";
  const reasons = new Set(failed.map((f) => f.error));
  if (worked.length === 0 && reasons.size === 1) {
    return withStop(`Couldn't sync: ${[...reasons][0]}`);
  }
  const problems = failed.map((f) => withStop(`${f.label} didn't sync: ${f.error}`)).join(" ");
  return worked.length === 0 ? problems : `${problems} ${inWords.format(worked)} did.`;
}

export function ManualSyncButton({
  size = "sm",
  variant = "label",
  className,
}: ManualSyncButtonProps) {
  const { syncAll } = useSyncStatus();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    const outcome = await syncAll();
    setBusy(false);
    if (!outcome) return;
    showToast({
      id: "sync",
      tone:
        outcome.failed.length === 0 ? "success" : outcome.worked.length > 0 ? "warning" : "error",
      message: describeOutcome(outcome),
    });
  };

  const compact = size === "sm";
  const iconOnly = variant === "icon";

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      aria-label={busy ? "Syncing" : "Sync now"}
      title={busy ? "Syncing" : "Sync now"}
      className={cn(
        "tap-area inline-flex items-center justify-center rounded-md border border-border bg-bg",
        "transition-colors duration-200 ease-out motion-reduce:duration-0",
        "hover:bg-bg-elevated motion-safe:active:scale-[0.98] disabled:opacity-50 disabled:motion-safe:active:scale-100",
        iconOnly
          ? compact
            ? "h-7 w-7"
            : "h-9 w-9"
          : compact
            ? "h-7 px-2.5 text-[11px]"
            : "h-9 px-4 text-sm",
        className,
      )}
    >
      {iconOnly ? (
        <SyncGlyph
          className={cn(compact ? "h-3.5 w-3.5" : "h-4 w-4", busy && "motion-safe:animate-spin")}
        />
      ) : busy ? (
        "Syncing…"
      ) : (
        "Sync now"
      )}
    </button>
  );
}

function SyncGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className={className}
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 0 0-15.3-6.3L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 15.3 6.3L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}
