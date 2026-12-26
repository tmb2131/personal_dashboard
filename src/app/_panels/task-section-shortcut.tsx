"use client";

import { useEffect } from "react";
import { isForPage, isShiftKey } from "./shortcuts";

const isVisible = (el: HTMLElement) => el.offsetParent !== null;

/** ⇧T goes to the first task of a list, and from there to the next list. */
export function TaskSectionShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isForPage(e) || !isShiftKey(e, "t")) return;
      const sections = [...document.querySelectorAll<HTMLElement>("[data-task-section]")].filter(
        isVisible,
      );
      if (sections.length === 0) return;
      e.preventDefault();

      const here = document.activeElement?.closest<HTMLElement>("[data-task-section]");
      const next = sections[((here ? sections.indexOf(here) : -1) + 1) % sections.length];
      const task = next.querySelector<HTMLElement>("[data-task-focus-target]");
      (task && isVisible(task) ? task : next.querySelector("button"))?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return null;
}
