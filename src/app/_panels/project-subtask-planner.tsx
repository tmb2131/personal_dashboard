"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { Project } from "@/lib/dashboard-data";
import { notionPageUrl } from "@/lib/links";
import { bySoonest } from "@/lib/subtask-order";
import { cn, quote } from "@/lib/utils";
import { FIELD, LINK, MAIN_BUTTON } from "./controls";
import { createProjectSubtaskAction } from "./server-actions";
import { TaskRow } from "./task-row";
import { showToast } from "./toasts";

const EMPTY = { title: "", description: "", dueDate: "" };

/** The open sub-tasks of a project or trip, and a line to add one. */
export function ProjectSubtaskPlanner({ project }: { project: Project }) {
  const router = useRouter();
  const [draft, setDraft] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const titleRef = useRef<HTMLInputElement>(null);
  const edit = (change: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...change }));

  const open = project.subtasks.filter((s) => !s.done).sort(bySoonest);

  const add = (sent: typeof EMPTY) => {
    setError(null);
    startTransition(async () => {
      const result = await createProjectSubtaskAction({
        notionParentPageId: project.id,
        title: sent.title.trim(),
        description: sent.description,
        dueDate: sent.dueDate || null,
      });
      if (result.ok) {
        router.refresh();
      } else if (titleRef.current?.value === "") {
        setDraft(sent);
        setError(result.error);
      } else {
        // The next one is in the field by now, or the project has been closed.
        showToast({
          tone: "error",
          message: `Couldn't add ${quote(sent.title.trim())}. ${result.error}`,
          action: { label: "Try again", run: () => add(sent) },
        });
      }
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim()) return;
    // Empty at once: the next one can be typed while this one is being saved.
    setDraft(EMPTY);
    titleRef.current?.focus();
    add(draft);
  };

  return (
    <div className="mt-2 border-l border-border pl-4">
      {open.length > 0 && (
        <ul className="-mx-3">
          {open.map((t) => (
            <TaskRow
              key={t.key}
              t={t}
              showDay
              about="description"
              className="px-3 py-1.5 pointer-coarse:py-2"
            />
          ))}
        </ul>
      )}
      <form
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          setDraft(EMPTY);
          setError(null);
        }}
        className="mt-1 flex flex-wrap items-center gap-1.5"
      >
        <input
          ref={titleRef}
          value={draft.title}
          onChange={(e) => edit({ title: e.target.value })}
          placeholder={open.length > 0 ? "Add a sub-task" : "No sub-tasks yet. Add one"}
          aria-label={`New sub-task of ${project.title}`}
          className={cn(FIELD, "h-8 min-w-[10rem] flex-1 px-2 text-[12px]")}
        />
        {draft.title.trim() && (
          <>
            <input
              type="date"
              value={draft.dueDate}
              onChange={(e) => edit({ dueDate: e.target.value })}
              aria-label="Due date"
              className={cn(FIELD, "h-8 px-2 text-[11px]")}
            />
            <span className="flex basis-full items-center gap-1.5">
              <input
                value={draft.description}
                onChange={(e) => edit({ description: e.target.value })}
                placeholder="Description"
                aria-label="Description"
                className={cn(FIELD, "h-8 min-w-0 flex-1 px-2 text-[12px]")}
              />
              <button type="submit" className={MAIN_BUTTON}>
                Add
              </button>
            </span>
          </>
        )}
      </form>
      {pending && <p className="mt-1 text-[11px] text-fg-muted">Adding…</p>}
      {error && (
        <p role="alert" className="mt-1 text-[11px] text-danger">
          {error}
        </p>
      )}
      <p className="mt-1.5 text-[11px] text-fg-subtle">
        <a href={notionPageUrl(project.id)} target="_blank" rel="noreferrer" className={LINK}>
          Open in Notion
        </a>
      </p>
    </div>
  );
}
