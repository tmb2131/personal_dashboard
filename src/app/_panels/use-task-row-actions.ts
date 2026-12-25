"use client";

import { startTransition as startDetachedTransition, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Subtask } from "@/lib/dashboard-data";
import { formatDateOnlyLocal } from "@/lib/date-utils";
import { formatHHMM, quote } from "@/lib/utils";
import { useReadClock } from "./dashboard-clock";
import { setTodoistTaskDueAction, toggleTaskDoneAction } from "./server-actions";
import { offerUndo, showToast } from "./toasts";

export type ReschedulePreset = {
  /** The key that does it, while the row has focus. */
  key: string;
  label: string;
  days: number;
  /** The day in a sentence: "Moved … to tomorrow". */
  when: string;
};

export const RESCHEDULE_PRESETS: readonly ReschedulePreset[] = [
  { key: "t", label: "Today", days: 0, when: "today" },
  { key: "m", label: "Tomorrow", days: 1, when: "tomorrow" },
  { key: "w", label: "+1w", days: 7, when: "next week" },
];

/** Names the toast about a task, so that a second change takes the place of the first. */
export const changeIdOf = (t: Subtask) => `change:${t.todoistTaskId ?? t.notionPageId}`;

export function daysFrom(now: Date, days: number): Date {
  const day = new Date(now);
  day.setDate(day.getDate() + days);
  return day;
}

/**
 * Ticking and moving one task.
 *
 * Either usually takes the task out of the list it was in, and its row with it.
 * So the way back is a toast, which outlives the row and must not lean on
 * anything that goes with it.
 */
export function useTaskRowActions(t: Subtask) {
  const router = useRouter();
  const readClock = useReadClock();
  const [done, setDone] = useState(t.done);
  const [lastSyncedDone, setLastSyncedDone] = useState(t.done);
  if (t.done !== lastSyncedDone) {
    setDone(t.done);
    setLastSyncedDone(t.done);
  }
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const ids = { notionPageId: t.notionPageId, todoistTaskId: t.todoistTaskId };
  const canToggle = Boolean(t.notionPageId || t.todoistTaskId);
  const canReschedule = canToggle && !t.done;

  const offerWayBack = (message: string, undo: Parameters<typeof offerUndo>[0]["undo"]) =>
    offerUndo({
      id: changeIdOf(t),
      message,
      undo,
      onUndone: () => startDetachedTransition(() => router.refresh()),
    });

  const putDateBack = () =>
    setTodoistTaskDueAction({
      ...ids,
      dueDate: t.date ? formatDateOnlyLocal(t.date) : null,
      dueTime: t.date && t.dateHasTime ? formatHHMM(t.date) : null,
    });

  const toggleDone = () => {
    // `pending` too: the keyboard shortcut doesn't go through the disabled
    // checkbox, and a second tick on a repeating task would skip an occurrence.
    if (!canToggle || pending) return;
    const next = !done;
    setDone(next);
    setError(null);
    startTransition(async () => {
      const result = await toggleTaskDoneAction({ ...ids, done: next });
      if (!result.ok) {
        setDone(!next);
        setError(result.error);
        return;
      }
      if (result.rolledForward) {
        // A tick doesn't finish a repeating task, it moves it on.
        offerWayBack(`${quote(t.title)} is done for now. It's back on its next date.`, putDateBack);
      } else if (next) {
        offerWayBack(`${quote(t.title)} is done.`, () =>
          toggleTaskDoneAction({ ...ids, done: false }),
        );
      }
      startTransition(() => {
        // Open again, on its next date. Untick it together with the refresh, or
        // the old date flashes back first.
        if (result.rolledForward) setDone(false);
        router.refresh();
      });
    });
  };

  const reschedule = ({ days, when }: ReschedulePreset) => {
    if (!canReschedule || pending) return;
    const dueDate = formatDateOnlyLocal(daysFrom(readClock(), days));
    if (t.date && formatDateOnlyLocal(t.date) === dueDate) {
      showToast({ id: "already-due", message: `${quote(t.title)} is already due ${when}.` });
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await setTodoistTaskDueAction({
        ...ids,
        dueDate,
        // A preset moves the day, not the time — carrying the existing
        // time-of-day over keeps "2:30p today" from becoming an all-day task.
        dueTime: t.dateHasTime && t.date ? formatHHMM(t.date) : null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      offerWayBack(`Moved ${quote(t.title)} to ${when}.`, putDateBack);
      startTransition(() => router.refresh());
    });
  };

  return { done, pending, error, canToggle, canReschedule, toggleDone, reschedule };
}
