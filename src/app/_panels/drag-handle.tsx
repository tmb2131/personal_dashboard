import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * For the mouse only. By keyboard a task changes its project in its details, which
 * takes fewer keys than steering a card across the page.
 */
export function DragHandle({
  isDragging,
  ...listeners
}: { isDragging: boolean } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...listeners}
      aria-hidden
      title="Drag onto a project or trip"
      className={cn(
        // In the margin, left of the checkbox and over the edge of what that catches.
        "absolute top-0 right-full z-10 p-[3px]",
        "cursor-grab touch-none text-fg-subtle opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:text-fg-muted active:cursor-grabbing motion-reduce:transition-none",
        // A touch screen can't hover to find it. A phone has no use for it: the
        // projects to drop a task on are far below.
        "pointer-coarse:opacity-50 max-md:hidden",
        isDragging && "cursor-grabbing opacity-100",
      )}
    >
      <svg width="10" height="14" viewBox="0 0 10 14">
        <g fill="currentColor">
          <circle cx="2" cy="2.5" r="1.1" />
          <circle cx="8" cy="2.5" r="1.1" />
          <circle cx="2" cy="7" r="1.1" />
          <circle cx="8" cy="7" r="1.1" />
          <circle cx="2" cy="11.5" r="1.1" />
          <circle cx="8" cy="11.5" r="1.1" />
        </g>
      </svg>
    </span>
  );
}
