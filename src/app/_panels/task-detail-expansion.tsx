"use client";

import { useId, useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { Subtask } from "@/lib/dashboard-data";
import { formatDateOnlyLocal } from "@/lib/date-utils";
import { canBeFiled } from "@/lib/task-abilities";
import { cn, formatHHMM } from "@/lib/utils";
import { BUTTON, FIELD, MAIN_BUTTON } from "./controls";
import { useNow } from "./dashboard-clock";
import { useProjectPicklist } from "./project-picklist-context";
import {
  moveTaskToProjectAction,
  setTodoistTaskDueAction,
  updateTaskAction,
} from "./server-actions";
import { TaskElsewhere } from "./task-elsewhere";
import { daysFrom } from "./use-task-row-actions";

const DUE_PRESETS = [
  { label: "Today", days: 0 },
  { label: "Tomorrow", days: 1 },
  { label: "Next week", days: 7 },
] as const;

export function TaskDetailExpansion({
  t,
  focusTitle,
  onClose,
}: {
  t: Subtask;
  /** When opened from the keyboard. After a tap it would bring up the one on screen. */
  focusTitle: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const now = useNow();
  const picklist = useProjectPicklist();
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // As it was on opening. An edit made elsewhere can come in while this is open,
  // and what was left alone here must not be saved over it.
  const [initial] = useState(() => ({
    title: t.title,
    description: t.description ?? "",
    dueDate: t.date ? formatDateOnlyLocal(t.date) : "",
    dueTime: t.date && t.dateHasTime ? formatHHMM(t.date) : "",
    projectId: t.projectId ?? "",
  }));
  const [draft, setDraft] = useState(initial);
  const edit = (change: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...change }));

  const titleChanged = draft.title.trim() !== initial.title.trim();
  const descriptionChanged = draft.description !== initial.description;
  const dueChanged = draft.dueDate !== initial.dueDate || draft.dueTime !== initial.dueTime;
  const projectChanged = draft.projectId !== initial.projectId;
  const hasChanges = titleChanged || descriptionChanged || dueChanged || projectChanged;
  const canSave = hasChanges && draft.title.trim().length > 0;

  // Its own project may be done, or a trip that is booked, and is not on offer then.
  const projects =
    t.projectId && !picklist.some((p) => p.id === t.projectId)
      ? [{ id: t.projectId, title: t.projectTitle ?? "(untitled)" }, ...picklist]
      : picklist;

  const save = () => {
    if (!canSave || pending) return;
    setError(null);
    startTransition(async () => {
      const task = { notionPageId: t.notionPageId, todoistTaskId: t.todoistTaskId };

      const steps: Array<() => Promise<{ ok: true } | { ok: false; error: string }>> = [];
      if (titleChanged || descriptionChanged) {
        steps.push(() =>
          updateTaskAction({
            ...task,
            ...(titleChanged ? { title: draft.title.trim() } : {}),
            ...(descriptionChanged ? { description: draft.description } : {}),
          }),
        );
      }
      // The due date goes separately: only that action takes a time.
      if (dueChanged) {
        steps.push(() =>
          setTodoistTaskDueAction({
            ...task,
            dueDate: draft.dueDate || null,
            dueTime: (draft.dueDate && draft.dueTime) || null,
          }),
        );
      }
      // Last, because a new Notion page is made from what the task is by then.
      if (projectChanged) {
        steps.push(() =>
          moveTaskToProjectAction({
            ...task,
            source: t.source,
            currentParentPageId: t.projectId,
            targetParentPageId: draft.projectId,
          }),
        );
      }

      for (const [index, step] of steps.entries()) {
        const result = await step();
        if (result.ok) continue;
        setError(result.error);
        // What came before it did go through.
        if (index > 0) router.refresh();
        return;
      }
      // Close together with the refresh, or the old task flashes back first.
      startTransition(() => {
        onClose();
        router.refresh();
      });
    });
  };

  const discard = () => {
    setDraft(initial);
    setError(null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      // The first one drops what was typed, the next one closes.
      if (hasChanges) discard();
      else onClose();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    }
  };

  return (
    <div
      onKeyDown={handleKeyDown}
      className="mt-2 space-y-2.5 rounded border border-border bg-bg-elevated/60 p-2.5 text-[11px] text-fg-subtle"
    >
      <div className="space-y-1">
        <label htmlFor={`${id}-title`}>Title</label>
        <input
          id={`${id}-title`}
          autoFocus={focusTitle}
          value={draft.title}
          onChange={(e) => edit({ title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            save();
          }}
          disabled={pending}
          className={cn(FIELD, "w-full px-2 py-1.5 text-[12px]")}
        />
      </div>

      <div className="space-y-1">
        <span id={`${id}-due`}>Due</span>
        <div
          role="group"
          aria-labelledby={`${id}-due`}
          className="flex flex-wrap items-center gap-1.5"
        >
          <input
            type="date"
            value={draft.dueDate}
            onChange={(e) => edit({ dueDate: e.target.value })}
            disabled={pending}
            aria-label="Due date"
            className={cn(FIELD, "px-1.5 py-1")}
          />
          <input
            type="time"
            value={draft.dueTime}
            onChange={(e) => edit({ dueTime: e.target.value })}
            disabled={pending || !draft.dueDate}
            aria-label="Due time, optional"
            title="Due time, optional"
            className={cn(FIELD, "px-1.5 py-1")}
          />
          {DUE_PRESETS.map(({ label, days }) => {
            const day = formatDateOnlyLocal(daysFrom(now, days));
            return (
              <button
                key={label}
                type="button"
                onClick={() => edit({ dueDate: day })}
                disabled={pending}
                aria-pressed={draft.dueDate === day}
                className={cn(BUTTON, draft.dueDate === day && "border-fg-subtle text-fg")}
              >
                {label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => edit({ dueDate: "", dueTime: "" })}
            disabled={pending}
            aria-pressed={!draft.dueDate}
            className={cn(BUTTON, !draft.dueDate && "border-fg-subtle text-fg")}
          >
            No date
          </button>
        </div>
        {t.dueIsRecurring && <p>It repeats. A new date moves only the next time.</p>}
      </div>

      {canBeFiled(t) && projects.length > 0 && (
        <div className="space-y-1">
          <label htmlFor={`${id}-project`}>Project</label>
          <select
            id={`${id}-project`}
            value={draft.projectId}
            onChange={(e) => edit({ projectId: e.target.value })}
            disabled={pending}
            className={cn(FIELD, "block w-full px-1.5 py-1 text-[12px]")}
          >
            {!t.projectId && <option value="">None, only in Todoist</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {!t.notionPageId && projectChanged && <p>This adds it to Notion as well.</p>}
        </div>
      )}

      <div className="space-y-1">
        <label htmlFor={`${id}-description`}>Description</label>
        <textarea
          id={`${id}-description`}
          value={draft.description}
          onChange={(e) => edit({ description: e.target.value })}
          rows={3}
          disabled={pending}
          className={cn(FIELD, "block w-full resize-y px-2 py-1.5 text-[12px]")}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={pending || !canSave}
          title="Save (⌘⏎)"
          className={MAIN_BUTTON}
        >
          {pending ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onClose} disabled={pending} className={BUTTON}>
          {hasChanges ? "Cancel" : "Close"}
        </button>
        <TaskElsewhere t={t} />
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
