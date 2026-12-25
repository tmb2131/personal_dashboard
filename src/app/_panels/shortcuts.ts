import { isEditableTarget } from "@/lib/utils";

/** Whether a key is meant for the page: not for a field, and not for a dialog over it. */
export function isForPage(e: KeyboardEvent): boolean {
  return (
    !e.defaultPrevented &&
    !isEditableTarget(e.target) &&
    document.querySelector("dialog[open]") === null
  );
}

/** Whether it is this letter with Shift and nothing else. In either case, for Caps Lock. */
export function isShiftKey(e: KeyboardEvent, letter: string): boolean {
  return (
    e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === letter
  );
}
