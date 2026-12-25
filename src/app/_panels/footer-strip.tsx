"use client";

import { useEffect } from "react";
import { formatAgo } from "@/lib/freshness";
import { loadStoredTheme, toggleTheme } from "@/lib/theme";
import { useNow } from "./dashboard-clock";
import { dispatchShortcut } from "./empty-state";
import { HiddenSectionsMenu } from "./hidden-sections-menu";
import { ManualSyncButton } from "./manual-sync-button";
import { ReconcileButton } from "./reconcile-button";
import { isForPage, isShiftKey } from "./shortcuts";
import { SignOutButton } from "./sign-out-button";
import { newest, useSyncStatus } from "./sync-status-context";

const TEXT_BUTTON =
  "tap-area inline-flex items-center gap-1.5 rounded-sm transition-colors duration-200 ease-out hover:text-fg disabled:opacity-50 motion-reduce:duration-0";

export function FooterStrip() {
  const now = useNow();
  const { inFlight, sources } = useSyncStatus();

  useEffect(() => {
    loadStoredTheme();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isForPage(e) || !isShiftKey(e, "d")) return;
      e.preventDefault();
      toggleTheme();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <footer className="relative mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] text-[11px] text-fg-subtle sm:px-8">
      <span className="inline-flex items-center gap-2">
        <span className="min-w-[5.5rem] tabular-nums">
          {inFlight
            ? "Syncing…"
            : `Synced ${formatAgo(newest(sources.map((s) => s.lastSyncAt)), now)}`}
        </span>
        <ManualSyncButton />
        <ReconcileButton />
      </span>
      <button
        type="button"
        onClick={() => dispatchShortcut("help")}
        // There is little to do with these without a keyboard.
        className={`${TEXT_BUTTON} pointer-coarse:hidden`}
      >
        <kbd className="rounded border border-border bg-bg-elevated px-1.5 py-px font-mono text-[10px] text-fg-muted">
          ?
        </kbd>
        shortcuts
      </button>
      <HiddenSectionsMenu className={TEXT_BUTTON} />
      <SignOutButton className={`${TEXT_BUTTON} ml-auto`} />
      <span className="hidden font-serif text-fg-muted italic sm:inline">
        {now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}
      </span>
    </footer>
  );
}
