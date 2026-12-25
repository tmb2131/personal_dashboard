"use client";

import { useLayoutEffect, type RefObject } from "react";

/** The titles of all tasks on screen, top to bottom: the places ↑ and ↓ move between. */
export function taskFocusTargets(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-task-focus-target]")].filter(isOnScreen);
}

const isOnScreen = (el: HTMLElement) => el.isConnected && el.offsetParent !== null;

/**
 * Ticking or moving a task takes it out of its list, and the keyboard focus went
 * with it: the next key did nothing until you had tabbed all the way back. This
 * hands the focus on to the task below, or else the one above.
 */
export function useFocusSuccession(title: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const row = title.current?.closest("[data-task-row]");
    return () => {
      // Only for the keyboard: after a click nobody is waiting for the focus.
      if (!row?.querySelector(":focus-visible")) return;
      const targets = taskFocusTargets();
      const here = targets.findIndex((el) => row.contains(el));
      const successors = [...targets.slice(here + 1), ...targets.slice(0, here).reverse()];
      // The rows around it may be leaving in the same go, so look again afterwards.
      requestAnimationFrame(() => successors.find(isOnScreen)?.focus());
    };
  }, [title]);
}
