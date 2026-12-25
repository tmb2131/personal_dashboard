"use client";

import { useState, type ReactNode } from "react";
import { LIST_BUTTON } from "./controls";

/** This many over the limit simply show too. A button for one or two isn't worth its place. */
const SLACK = 2;

/** The first few of a long list, and the button that shows the others. */
export function useShowMore<T>(items: T[], limit: number): { visible: T[]; button: ReactNode } {
  const [showAll, setShowAll] = useState(false);
  const more = items.length - limit;
  if (more <= SLACK) return { visible: items, button: null };

  return {
    visible: showAll ? items : items.slice(0, limit),
    button: (
      <button
        type="button"
        onClick={() => setShowAll((v) => !v)}
        aria-expanded={showAll}
        className={LIST_BUTTON}
      >
        {showAll ? "Show less" : `Show ${more} more`}
      </button>
    ),
  };
}
