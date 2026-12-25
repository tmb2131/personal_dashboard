"use client";

import { useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { Subtask } from "@/lib/dashboard-data";
import { cn, formatRelativeDay, formatTimeWithSuffix } from "@/lib/utils";
import { setTodoistTaskDueAction, updateTaskAction } from "../actions";

type CrossPostResult = { ok: true } | { ok: false; error: string };

function toDateInputValue(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toTimeInputValue(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatTaskDue(t: Subtask): string {
  if (!t.date) return "No due date";
  const day = formatRelativeDay(t.date);
  return t.dateHasTime ? `${day} ${formatTimeWithSuffix(t.date)}` : day;
}

export function TaskDetailExpansion({
  t,
  extraError,
}: {
  t: Subtask;
  extraError?: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const initialDue = t.date;
  const initialTitle = t.title;
  const initialDescription = t.description ?? "";
  const initialDueDate = initialDue ? toDateInputValue(initialDue) : "";
  const initialDueTime = initialDue && t.dateHasTime ? toTimeInputValue(initialDue) : "";
  const [titleDraft, setTitleDraft] = useState(initialTitle);
  const [descriptionDraft, setDescriptionDraft] = useState(initialDescription);
  const [dueDateDraft, setDueDateDraft] = useState(initialDueDate);
  const [dueTimeDraft, setDueTimeDraft] = useState(initialDueTime);
  const canEdit = Boolean(t.notionPageId || t.todoistTaskId);
  const titleChanged = titleDraft.trim() !== initialTitle.trim();
  const titleValid = titleDraft.trim().length > 0;
  const descriptionChanged = descriptionDraft !== initialDescription;
  const dueChanged = dueDateDraft !== initialDueDate || dueTimeDraft !== initialDueTime;
  const hasChanges = titleChanged || descriptionChanged || dueChanged;
  const canSave = hasChanges && (!titleChanged || titleValid);

  const discard = () => {
    setTitleDraft(initialTitle);
    setDescriptionDraft(initialDescription);
    setDueDateDraft(initialDueDate);
    setDueTimeDraft(initialDueTime);
    setError(null);
  };

  const saveAll = () => {
    if (!canSave) return;
    setError(null);
    startTransition(async () => {
      const task = { notionPageId: t.notionPageId, todoistTaskId: t.todoistTaskId };

      // The due date goes separately: only that action takes a time.
      const steps: Array<() => Promise<CrossPostResult>> = [];
      if (titleChanged || descriptionChanged) {
        steps.push(() =>
          updateTaskAction({
            ...task,
            ...(titleChanged ? { title: titleDraft.trim() } : {}),
            ...(descriptionChanged ? { description: descriptionDraft } : {}),
          }),
        );
      }
      if (dueChanged) {
        steps.push(() =>
          setTodoistTaskDueAction({
            ...task,
            dueDate: dueDateDraft || null,
            dueTime: (dueDateDraft && dueTimeDraft) || null,
          }),
        );
      }

      for (const step of steps) {
        const result = await step();
        if (!result.ok) {
          setError(result.error);
          return;
        }
      }
      router.refresh();
    });
  };

  const handleTitleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveAll();
    } else if (e.key === "Escape") {
      e.preventDefault();
      discard();
    }
  };

  const setRelativeDue = (daysFromNow: number) => {
    const d = new Date();
    d.setDate(d.getDate() + daysFromNow);
    setDueDateDraft(toDateInputValue(d));
  };

  const clearDue = () => {
    setDueDateDraft("");
    setDueTimeDraft("");
  };

  return (
    <div className="mt-2 ml-[30px] space-y-2 rounded border border-border bg-bg-elevated/60 p-2">
      {canEdit && (
        <div className="space-y-1">
          <div className="text-[11px] text-fg-subtle">Title</div>
          <input
            type="text"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onKeyDown={handleTitleKeyDown}
            disabled={pending}
            placeholder="Task title"
            aria-label="Task title"
            className="w-full rounded border border-border bg-bg px-2 py-1.5 text-[12px] text-fg focus:border-fg-muted"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-subtle">
        <span>Due: {formatTaskDue(t)}</span>
        {canEdit && (
          <>
            <button
              type="button"
              onClick={() => setRelativeDue(0)}
              disabled={pending}
              className={cn(
                "rounded border border-border px-1.5 py-0.5 hover:text-fg disabled:opacity-50",
                dueDateDraft === toDateInputValue(new Date()) && "border-fg-muted text-fg",
              )}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setRelativeDue(1)}
              disabled={pending}
              className="rounded border border-border px-1.5 py-0.5 hover:text-fg disabled:opacity-50"
            >
              Tomorrow
            </button>
            <button
              type="button"
              onClick={() => setRelativeDue(7)}
              disabled={pending}
              className="rounded border border-border px-1.5 py-0.5 hover:text-fg disabled:opacity-50"
            >
              Next week
            </button>
            <button
              type="button"
              onClick={clearDue}
              disabled={pending}
              className="rounded border border-border px-1.5 py-0.5 hover:text-fg disabled:opacity-50"
            >
              No date
            </button>
          </>
        )}
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="date"
            value={dueDateDraft}
            onChange={(e) => setDueDateDraft(e.target.value)}
            disabled={pending}
            className="rounded border border-border bg-bg px-1.5 py-0.5 text-[11px] text-fg"
          />
          <input
            type="time"
            value={dueTimeDraft}
            onChange={(e) => setDueTimeDraft(e.target.value)}
            disabled={pending || !dueDateDraft}
            aria-label="Due time"
            title="Optional due time"
            className="rounded border border-border bg-bg px-1.5 py-0.5 text-[11px] text-fg disabled:opacity-50"
          />
        </div>
      )}

      <div className="text-[11px] text-fg-subtle">Description</div>
      {canEdit ? (
        <textarea
          value={descriptionDraft}
          onChange={(e) => setDescriptionDraft(e.target.value)}
          rows={3}
          disabled={pending}
          placeholder="Add task details..."
          className="w-full resize-y rounded border border-border bg-bg px-2 py-1.5 text-[12px] text-fg focus:border-fg-muted"
        />
      ) : (
        <div className="text-[12px] text-fg-subtle">{t.description?.trim() || "No description."}</div>
      )}
      {canEdit && (
        <div className="flex items-center gap-2 pt-1 text-[11px]">
          <button
            type="button"
            onClick={saveAll}
            disabled={pending || !canSave}
            className="rounded border border-border bg-bg px-2 py-0.5 text-fg-muted hover:text-fg disabled:opacity-50"
          >
            {pending ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            onClick={discard}
            disabled={pending || !hasChanges}
            className="rounded border border-border bg-bg px-2 py-0.5 text-fg-muted hover:text-fg disabled:opacity-50"
          >
            Discard
          </button>
        </div>
      )}
      {(error || extraError) && (
        <div className="text-[11px] text-danger">{error ?? extraError}</div>
      )}
    </div>
  );
}
