"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { isForPage } from "./shortcuts";
import {
  currentToasts,
  dismissToast,
  noToasts,
  subscribeToToasts,
  type Toast,
  type ToastTone,
} from "./toasts";

const TONE_DOT: Record<ToastTone, string> = {
  neutral: "bg-fg-subtle",
  success: "bg-done",
  warning: "bg-warning",
  error: "bg-danger",
};

/** The corner of the page where toasts appear. Rendered once, for all of them. */
export function ToastStack() {
  const toasts = useSyncExternalStore(subscribeToToasts, currentToasts, noToasts);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘Z will do too, which is what the hand is used to.
      if (!isForPage(e) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      const latest = currentToasts().findLast((t) => t.action?.shortcut === key);
      if (!latest) return;
      e.preventDefault();
      latest.action?.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-end gap-2"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastCard({ toast }: { toast: Toast }) {
  // Not while someone is on their way to its button.
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (toast.durationMs === null || held) return;
    const timer = window.setTimeout(() => dismissToast(toast.id), toast.durationMs);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.revision, toast.durationMs, held]);

  return (
    <div
      data-toast={toast.id}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="pointer-events-auto flex w-full max-w-[26rem] items-start gap-2.5 rounded-lg border border-border-strong bg-bg-elevated py-2.5 pr-2 pl-3.5 text-[13px] text-fg shadow-lg motion-safe:animate-[toast-in_160ms_ease-out] sm:w-auto"
    >
      <span
        aria-hidden
        className={cn("mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[toast.tone])}
      />
      <span className="min-w-0 flex-1 break-words">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          onClick={toast.action.run}
          className="tap-area shrink-0 font-medium underline decoration-fg-subtle underline-offset-2 hover:decoration-fg"
        >
          {toast.action.label}
          {toast.action.shortcut && (
            <kbd className="ml-1.5 hidden rounded border border-border bg-bg px-1 font-mono text-[10px] text-fg-muted uppercase pointer-fine:inline">
              {toast.action.shortcut}
            </kbd>
          )}
        </button>
      )}
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        aria-label="Dismiss"
        className="tap-area flex h-5 w-5 shrink-0 items-center justify-center text-[15px] leading-none text-fg-subtle hover:text-fg"
      >
        ×
      </button>
    </div>
  );
}
