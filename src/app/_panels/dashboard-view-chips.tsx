"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { useDashboardView, VIEWS } from "./dashboard-view-context";

export function DashboardViewChips() {
  const { activeView, setActiveView } = useDashboardView();
  const activeRef = useRef<HTMLButtonElement>(null);

  // On a phone they don't all fit. Keep the one that is on in sight, and the
  // ones beside it. Not with `scrollIntoView`, which moves the page as well.
  useEffect(() => {
    const chip = activeRef.current;
    const strip = chip?.parentElement;
    if (!chip || !strip) return;
    strip.scrollLeft = chip.offsetLeft - (strip.clientWidth - chip.offsetWidth) / 2;
  }, [activeView]);

  return (
    <nav className="border-y border-border sm:px-8" aria-label="Dashboard views">
      {/* Runs to the edge of a phone's screen, so that a cut-off button shows there are more. */}
      <div className="relative flex gap-1 overflow-x-auto px-5 py-2 [scrollbar-width:none] motion-safe:scroll-smooth sm:px-0 pointer-coarse:gap-1.5">
        {VIEWS.map((view) => {
          const isActive = activeView === view.id;
          return (
            <button
              key={view.id}
              ref={isActive ? activeRef : undefined}
              type="button"
              onClick={() => setActiveView(view.id)}
              aria-pressed={isActive}
              className={cn(
                "shrink-0 rounded-full border border-border px-2.5 py-1 text-[11px] text-fg-muted pointer-coarse:px-3 pointer-coarse:py-2 pointer-coarse:text-[12px]",
                "transition-[color,box-shadow,background-color,border-color] duration-200 ease-out motion-reduce:duration-0",
                "hover:bg-bg-elevated/60 hover:text-fg",
                "focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-bg focus-visible:outline-none",
                "motion-safe:active:scale-[0.98]",
                isActive &&
                  "border-border-strong bg-bg-elevated text-fg shadow-sm hover:bg-bg-elevated",
              )}
            >
              {view.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
