"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { isEditableTarget } from "@/lib/utils";

/** The list of keys. A real dialog: it keeps the focus inside and gives it back on closing. */
export function ShortcutHelpOverlay() {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const toggle = () => {
      if (ref.current?.open) ref.current.close();
      else ref.current?.showModal();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== "?" || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggle();
    };
    const onShortcut = (e: Event) => {
      if ((e as CustomEvent<{ type?: string }>).detail?.type === "help") toggle();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("dashboard-shortcut", onShortcut);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("dashboard-shortcut", onShortcut);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label="Keyboard shortcuts"
      onClick={(e) => {
        // The box fills the dialog, so only a press beside it lands on the dialog itself.
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      className="mx-auto mt-[max(2rem,10dvh)] max-h-[80dvh] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border-strong bg-bg-elevated text-fg backdrop:bg-bg/70 backdrop:backdrop-blur-sm"
    >
      <div className="p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-[11px] font-medium tracking-[0.14em] uppercase">Keyboard shortcuts</h2>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close"
            className="tap-area px-1 text-[15px] leading-none text-fg-subtle transition-colors duration-200 ease-out hover:text-fg motion-reduce:duration-0"
          >
            ×
          </button>
        </div>
        <div className="space-y-4 text-[12px]">
          <ShortcutGroup title="Anywhere">
            <ShortcutRow k="⇧N" label="Add a task" />
            <ShortcutRow k="⇧T" label="Go to the tasks, then to the next list" />
            <ShortcutRow k="z" label="Undo, while a message offers it" />
            <ShortcutRow k="⇧D" label="Switch between dark and light" />
            <ShortcutRow k="?" label="Show or hide this list" />
            <ShortcutRow k="Esc" label="Close what is open" />
          </ShortcutGroup>
          <ShortcutGroup title="On a task (⇧T gets you to one)">
            <ShortcutRow k="↑ ↓" label="Previous or next task" />
            <ShortcutRow k="d" label="Done, or not done" />
            <ShortcutRow k="t" label="Move to today" />
            <ShortcutRow k="m" label="Move to tomorrow" />
            <ShortcutRow k="w" label="Move to a week from today" />
            <ShortcutRow k="e" label="Edit it, or close the details" />
          </ShortcutGroup>
          <ShortcutGroup title="In a new task">
            <ShortcutRow k="tomorrow 9am" label="Dates are read from the text" />
            <ShortcutRow k="p1 … p4" label="Priority, p1 is the highest" />
            <ShortcutRow k="@project" label="Files it under a project" />
            <ShortcutRow k="⇥" label="Takes the first suggestion, ↑ ↓ another" />
          </ShortcutGroup>
        </div>
      </div>
    </dialog>
  );
}

function ShortcutGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <h3 className="text-[10px] tracking-[0.14em] text-fg-subtle uppercase">{title}</h3>
      <dl className="space-y-1.5">{children}</dl>
    </div>
  );
}

function ShortcutRow({ k, label }: { k: string; label: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-24 shrink-0">
        <kbd className="rounded border border-border bg-bg px-1.5 py-px font-mono text-[11px] text-fg-muted">
          {k}
        </kbd>
      </dt>
      <dd className="text-fg-muted">{label}</dd>
    </div>
  );
}
