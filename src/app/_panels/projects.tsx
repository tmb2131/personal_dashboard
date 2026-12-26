"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useDroppable } from "@dnd-kit/core";
import type { Project, ProjectGroups } from "@/lib/dashboard-data";
import { categoryDot, cn, quote, shortCategoryLabel } from "@/lib/utils";
import { BUTTON, FIELD, LIST_BUTTON, MAIN_BUTTON } from "./controls";
import { EmptyState } from "./empty-state";
import { Chevron, StarIcon } from "./icons";
import { NextStepLine } from "./next-step-line";
import { PillSelect } from "./pill-select";
import { ProjectSubtaskPlanner } from "./project-subtask-planner";
import { SectionHeader } from "./section-header";
import {
  createProjectAction,
  setProjectFocusAction,
  setProjectStatusAction,
} from "./server-actions";
import type { DropTarget } from "./task-drag-provider";
import { showToast } from "./toasts";
import { useSavedChange } from "./use-saved-change";

type ProjectStatus = NonNullable<Project["status"]>;

const STATUSES: readonly { value: ProjectStatus; label: string }[] = [
  { value: "Not started", label: "Not started" },
  { value: "In progress", label: "In progress" },
  { value: "Done", label: "Done" },
];

/** Shared by the Projects and Categories views — both render the same row. */
export function ProjectRow({
  p,
  showCategory = true,
}: {
  p: Project;
  showCategory?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = () => setExpanded((v) => !v);
  const { setNodeRef, isOver, active } = useDroppable({
    id: useId(),
    data: { pageId: p.id, title: p.title } satisfies DropTarget,
  });

  const focus = useSavedChange(p.focus === "Yes", (on) =>
    setProjectFocusAction({ notionPageId: p.id, focus: on ? "Yes" : "No" }),
  );
  const status = useSavedChange<ProjectStatus>(p.status ?? "Not started", (next) =>
    setProjectStatusAction({ notionPageId: p.id, status: next }),
  );
  const error = focus.error ?? status.error;
  const category = showCategory ? shortCategoryLabel(p.categoryTitle) : "";

  return (
    <li
      ref={setNodeRef}
      className={cn(
        "rounded-lg px-5 py-2.5 transition-colors duration-200 ease-out hover:bg-bg-elevated/50 motion-reduce:duration-0",
        active && "ring-1 ring-border-strong/40",
        isOver && "bg-accent-soft ring-1 ring-accent",
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={() =>
            focus.change(!focus.value, {
              id: `change:${p.id}`,
              message: focus.value
                ? `Took ${quote(p.title)} out of Focus.`
                : `Put ${quote(p.title)} in Focus.`,
            })
          }
          aria-label={`Focus: ${p.title}`}
          aria-pressed={focus.value}
          title={focus.value ? "Take it out of Focus" : "Put it in Focus"}
          disabled={focus.pending}
          className={cn(
            "tap-area mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded transition",
            focus.value ? "text-fg" : "text-fg-subtle hover:text-fg-muted",
            focus.pending && "opacity-60",
          )}
        >
          <StarIcon filled={focus.value} />
        </button>
        <span
          aria-hidden
          className="mt-[7px] h-2 w-2 shrink-0 rounded-full"
          style={{ background: categoryDot(p.categoryTitle) }}
        />

        <div className="@container min-w-0 flex-1">
          {/* In a narrow column the details go below the name: for every project, or
              those with little to say would look different from the others. */}
          <div className="flex flex-col items-start gap-x-3 @[23rem]:flex-row">
            <button
              type="button"
              onClick={toggle}
              aria-expanded={expanded}
              title={expanded ? "Hide sub-tasks" : "Show sub-tasks"}
              className="tap-area max-w-full min-w-0 text-left text-[13.5px] leading-[22px] font-medium break-words transition-colors duration-200 ease-out hover:text-fg-muted motion-reduce:duration-0"
            >
              <span className="line-clamp-2">{p.title}</span>
            </button>
            <span className="flex h-[22px] shrink-0 items-center gap-2.5 text-[11px] text-fg-muted @[23rem]:ml-auto">
              {category && (
                <span className="text-[10px] tracking-[0.14em] text-fg-subtle">{category}</span>
              )}
              {p.openSubtasks > 0 && <span className="tabular-nums">{p.openSubtasks} open</span>}
              <PillSelect
                value={status.value}
                options={STATUSES}
                label={`Status of ${p.title}`}
                disabled={status.pending}
                onChange={(next) =>
                  status.change(
                    next,
                    // Done takes it off the dashboard.
                    next === "Done"
                      ? { id: `change:${p.id}`, message: `${quote(p.title)} is done.` }
                      : undefined,
                  )
                }
                className={cn(
                  status.value === "In progress" && "bg-accent-soft text-accent-fg",
                  status.value === "Done" && "text-fg-muted line-through",
                )}
              />
            </span>
          </div>
          <div className="mt-1">
            <NextStepLine project={p} />
          </div>
          {error && (
            <p role="alert" className="mt-1 text-[11px] text-danger">
              {error}
            </p>
          )}
        </div>

        <ExpandChevron expanded={expanded} onClick={toggle} />
      </div>
      {expanded && <ProjectSubtaskPlanner project={p} />}
    </li>
  );
}

/** For the mouse. Everyone else has the name of the project, which does the same. */
export function ExpandChevron({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-hidden
      tabIndex={-1}
      onClick={onClick}
      className="tap-area mt-[5px] shrink-0 text-fg-subtle transition-colors hover:text-fg"
    >
      <Chevron open={expanded} />
    </button>
  );
}

function NewProjectRow({ categories }: { categories: { id: string; title: string }[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [focus, setFocus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const close = () => {
    setOpen(false);
    setTitle("");
    setCategoryId("");
    setFocus(false);
    setError(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = title.trim();
    if (!name || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await createProjectAction({
        title: name,
        categoryId: categoryId || null,
        focus: focus ? "Yes" : "No",
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      // It may well be under another tab than the one that is open.
      showToast({
        tone: "success",
        message: `Added ${quote(name)} to ${focus ? "Focus" : "Non-Focus"}.`,
      });
      router.refresh();
    });
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={LIST_BUTTON}>
        <span aria-hidden className="w-4 text-center text-[14px] leading-none">
          +
        </span>
        New project
      </button>
    );
  }

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        close();
      }}
      className="space-y-1.5 px-5 py-2.5"
    >
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Project name"
        aria-label="Project name"
        disabled={pending}
        className={cn(FIELD, "h-8 w-full px-2 text-[13px]")}
      />
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          aria-label="Category"
          disabled={pending}
          className={cn(FIELD, "h-7 max-w-[14rem] px-1.5 text-[11px]")}
        >
          <option value="">No category</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <label className="tap-area inline-flex items-center gap-1.5 text-[11px] text-fg-muted">
          <input
            type="checkbox"
            checked={focus}
            onChange={(e) => setFocus(e.target.checked)}
            disabled={pending}
            className="h-3.5 w-3.5 accent-accent"
          />
          Focus
        </label>
        <button type="submit" disabled={pending || !title.trim()} className={MAIN_BUTTON}>
          {pending ? "Adding…" : "Add"}
        </button>
        <button type="button" onClick={close} disabled={pending} className={BUTTON}>
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

const TABS = [
  { id: "focus", label: "Focus", empty: "No focused projects." },
  { id: "nonFocus", label: "Non-Focus", empty: "Every project is in Focus." },
  { id: "all", label: "All", empty: "No projects yet." },
] as const;

export function Projects({
  groups,
  categories,
}: {
  groups: ProjectGroups;
  categories: { id: string; title: string }[];
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("focus");
  const list = groups[tab];
  const isEmpty = groups.all.length === 0;

  return (
    <section className="border-t border-border">
      <SectionHeader title="Projects" count={groups.all.length} sourceKey="notion" />

      <div className="flex flex-wrap items-center gap-1 px-5 pb-2">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-pressed={tab === id}
            className={cn(
              "tap-area inline-flex items-baseline gap-1.5 rounded-md px-2 py-1 text-[12px] text-fg-muted transition-colors hover:text-fg",
              tab === id && "bg-pill-bg text-fg",
            )}
          >
            {label}
            <span className="text-fg-subtle tabular-nums">{groups[id].length}</span>
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <EmptyState
          message={isEmpty ? "No projects yet." : TABS.find((t) => t.id === tab)!.empty}
          cta={isEmpty ? null : { label: "Show all projects", onClick: () => setTab("all") }}
        />
      ) : (
        <ul>
          {list.map((p) => (
            <ProjectRow key={p.id} p={p} />
          ))}
        </ul>
      )}

      <NewProjectRow categories={categories} />
    </section>
  );
}
