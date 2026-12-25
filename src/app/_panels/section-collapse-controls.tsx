"use client";

import { Chevron } from "./icons";
import { useSectionVisibility, type CollapsibleSectionId } from "./section-visibility-context";

const BUTTON =
  "tap-area inline-flex h-5 w-5 items-center justify-center rounded text-fg-subtle transition-colors duration-200 ease-out hover:text-fg motion-reduce:duration-0";

export function SectionCollapseControls({
  sectionId,
  bodyId,
  label,
}: {
  sectionId: CollapsibleSectionId;
  bodyId: string;
  label: string;
}) {
  const { collapsed, toggleCollapsed, hide } = useSectionVisibility(sectionId);

  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
        aria-controls={bodyId}
        aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
        title={collapsed ? "Expand" : "Collapse"}
        className={BUTTON}
      >
        <Chevron open={!collapsed} />
      </button>
      <button
        type="button"
        onClick={hide}
        aria-label={`Hide ${label}`}
        title="Hide section"
        className={BUTTON}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true" className="h-3 w-3">
          <path
            d="M3 3 L9 9 M9 3 L3 9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </span>
  );
}
