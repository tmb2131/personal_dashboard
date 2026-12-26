"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useDroppable } from "@dnd-kit/core";
import type { Project } from "@/lib/dashboard-data";
import { formatDateOnlyLocal } from "@/lib/date-utils";
import { nextSubtask } from "@/lib/subtask-order";
import { tripCountdown, tripDatesLabel, tripDatesProblem } from "@/lib/trips";
import { cn } from "@/lib/utils";
import { BUTTON, FIELD, MAIN_BUTTON, ON_DEMAND } from "./controls";
import { useNow } from "./dashboard-clock";
import { PencilIcon, TrashIcon } from "./icons";
import { NextStepLine } from "./next-step-line";
import { PillSelect } from "./pill-select";
import { ProjectSubtaskPlanner } from "./project-subtask-planner";
import { ExpandChevron } from "./projects";
import {
  deleteTripAction,
  setProjectStatusAction,
  setProjectTitleAction,
  setTripDatesAction,
} from "./server-actions";
import type { DropTarget } from "./task-drag-provider";
import { useSavedChange } from "./use-saved-change";

type Booking = "planning" | "booked";

const BOOKINGS: readonly { value: Booking; label: string }[] = [
  { value: "planning", label: "Planning" },
  { value: "booked", label: "Booked" },
];

export function TripRow({ trip }: { trip: Project }) {
  const now = useNow();
  const [expanded, setExpanded] = useState(false);
  const toggle = () => setExpanded((v) => !v);
  const { setNodeRef, isOver, active } = useDroppable({
    id: useId(),
    data: { pageId: trip.id, title: trip.title } satisfies DropTarget,
  });
  // A booked trip is one whose page in Notion is done.
  const booking = useSavedChange<Booking>(trip.status === "Done" ? "booked" : "planning", (next) =>
    setProjectStatusAction({
      notionPageId: trip.id,
      status: next === "booked" ? "Done" : "Not started",
    }),
  );
  const countdown = tripCountdown(trip, now);
  const hasNextStep = Boolean(trip.keyNextStep || nextSubtask(trip.subtasks));

  return (
    <li
      ref={setNodeRef}
      className={cn(
        "rounded-lg px-5 py-3 transition-colors duration-200 ease-out hover:bg-bg-elevated/50 motion-reduce:duration-0",
        active && "ring-1 ring-border-strong/40",
        isOver && "bg-accent-soft ring-1 ring-accent",
      )}
    >
      <div className="group flex items-start gap-3">
        {countdown && (
          <div className="w-14 shrink-0 text-right">
            <div className="text-[26px] leading-none font-medium tabular-nums">
              {countdown.figure}
            </div>
            <div className="mt-1 text-[10px] tracking-[0.14em] whitespace-nowrap text-fg-subtle uppercase">
              {countdown.unit}
            </div>
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-1">
          <TripTitle trip={trip} expanded={expanded} onToggle={toggle} />
          <TripDatesEditor trip={trip} />
          {/* A long next step goes below the pill, a short one has room beside it. */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <PillSelect
              value={booking.value}
              options={BOOKINGS}
              label={`Status of ${trip.title}`}
              disabled={booking.pending}
              onChange={(next) => booking.change(next)}
            />
            {(hasNextStep || booking.value !== "booked") && <NextStepLine project={trip} />}
          </div>
          {booking.error && (
            <p role="alert" className="text-[11px] text-danger">
              {booking.error}
            </p>
          )}
        </div>

        <ExpandChevron expanded={expanded} onClick={toggle} />
      </div>

      {expanded && <ProjectSubtaskPlanner project={trip} />}
    </li>
  );
}

/**
 * The trip's name, renamed in place. The pencil swaps the name for an input:
 * Enter or blur saves, Escape backs out — the same contract as a project's
 * next-step line. Clicking the name itself still expands the row.
 */
function TripTitle({
  trip,
  expanded,
  onToggle,
}: {
  trip: Project;
  expanded: boolean;
  onToggle: () => void;
}) {
  const {
    value: title,
    pending,
    error,
    change,
  } = useSavedChange(trip.title, (next) =>
    setProjectTitleAction({ notionPageId: trip.id, title: next }),
  );
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState(false);
  // Enter and Escape close the editor themselves, and the input can fire blur
  // on its way out — without this, blur would save a second time, or save the
  // very name Escape just abandoned.
  const closed = useRef(false);

  const open = () => {
    setDraft(title);
    closed.current = false;
    setEditing(true);
  };

  const save = () => {
    closed.current = true;
    setEditing(false);
    const next = draft.trim();
    // Emptying the field backs out rather than erroring: a trip keeps its name.
    if (next) change(next);
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => {
          if (!closed.current) save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            closed.current = true;
            setEditing(false);
          }
        }}
        placeholder="Trip name"
        aria-label="Trip name"
        className={cn(FIELD, "h-7 w-full px-2 text-[14px] font-medium")}
      />
    );
  }

  return (
    <div>
      <div className="relative flex items-start gap-2.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          title={expanded ? "Hide sub-tasks" : "Show sub-tasks"}
          className={cn(
            "tap-area min-w-0 flex-1 text-left text-[14px] leading-[21px] font-medium break-words transition-colors duration-200 ease-out hover:text-fg-muted motion-reduce:duration-0",
            pending && "opacity-60",
          )}
        >
          <span className="line-clamp-2">{title}</span>
        </button>
        <span
          className={cn(
            "flex h-[21px] shrink-0 items-center gap-2.5",
            // With a mouse they lie over the end of the name, which has more use for
            // the room the rest of the time.
            "pointer-fine:absolute pointer-fine:top-0 pointer-fine:right-0 pointer-fine:rounded pointer-fine:bg-bg-elevated pointer-fine:pl-2",
            !deleting && ON_DEMAND,
            // A touch screen can't point at a row, so there they come with its details.
            !expanded && "pointer-coarse:hidden",
          )}
        >
          {!deleting && (
            <button
              type="button"
              onClick={open}
              disabled={pending}
              aria-label={`Rename ${title}`}
              title="Rename"
              className="tap-area text-fg-subtle hover:text-fg"
            >
              <PencilIcon />
            </button>
          )}
          <TripDeleteButton trip={trip} confirming={deleting} setConfirming={setDeleting} />
        </span>
      </div>
      {error && (
        <p role="alert" className="mt-0.5 text-[11px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A bin that asks before it does anything. The page goes to Notion's trash, so
 * it can be restored there; the question just stops a stray click.
 */
function TripDeleteButton({
  trip,
  confirming,
  setConfirming,
}: {
  trip: Project;
  confirming: boolean;
  setConfirming: (confirming: boolean) => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const remove = () => {
    setError(null);
    startTransition(async () => {
      const result = await deleteTripAction({ notionPageId: trip.id });
      // Stay in the transition through the refresh so the row doesn't flash
      // back to normal before it disappears.
      startTransition(() => {
        if (result.ok) {
          router.refresh();
        } else {
          setError(result.error);
          setConfirming(false);
        }
      });
    });
  };

  if (confirming) {
    return (
      <span
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          setConfirming(false);
        }}
        className="flex items-center gap-2 text-[11px] text-fg-muted"
      >
        Delete?
        <button
          type="button"
          autoFocus
          onClick={remove}
          disabled={pending}
          className={cn(BUTTON, "py-0 text-danger")}
        >
          {pending ? "Deleting…" : "Yes"}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={pending}
          className={cn(BUTTON, "py-0")}
        >
          No
        </button>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        aria-label={`Delete ${trip.title}`}
        title="Delete"
        className="tap-area text-fg-subtle hover:text-danger"
      >
        <TrashIcon />
      </button>
      {error && (
        <span role="alert" className="text-[11px] text-danger">
          {error}
        </span>
      )}
    </>
  );
}

function TripDatesEditor({ trip }: { trip: Project }) {
  const router = useRouter();
  const now = useNow();
  const [editing, setEditing] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const problem = tripDatesProblem(start, end);

  const open = () => {
    setStart(trip.dateStart ? formatDateOnlyLocal(trip.dateStart) : "");
    setEnd(trip.dateEnd ? formatDateOnlyLocal(trip.dateEnd) : "");
    setError(null);
    setEditing(true);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (problem || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await setTripDatesAction({
        notionPageId: trip.id,
        dateStart: start || null,
        dateEnd: end || null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // After the await we're outside the transition: close the editor in a
      // nested one with the refresh, or the old dates flash back first.
      startTransition(() => {
        setEditing(false);
        router.refresh();
      });
    });
  };

  if (!editing) {
    return (
      <button
        type="button"
        onClick={open}
        title="Change the dates"
        // The name and the pill are close. For a finger it takes half of both gaps.
        className="tap-area block text-left text-[12px] text-fg-muted tabular-nums pointer-coarse:-mt-0.5 pointer-coarse:mb-0.5 pointer-coarse:py-0.5 transition-colors duration-200 ease-out hover:text-fg motion-reduce:duration-0"
      >
        {tripDatesLabel(trip, now) ?? <span className="text-fg-subtle">+ Add dates</span>}
      </button>
    );
  }

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        setEditing(false);
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input
        type="date"
        autoFocus
        value={start}
        onChange={(e) => setStart(e.target.value)}
        aria-label="First day"
        disabled={pending}
        className={cn(FIELD, "h-7 px-1.5 text-[11px]")}
      />
      <input
        type="date"
        value={end}
        min={start || undefined}
        onChange={(e) => setEnd(e.target.value)}
        aria-label="Last day"
        disabled={pending}
        className={cn(FIELD, "h-7 px-1.5 text-[11px]")}
      />
      <span className="flex items-center gap-2">
        <button type="submit" disabled={pending || problem !== null} className={MAIN_BUTTON}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          disabled={pending}
          className={BUTTON}
        >
          Cancel
        </button>
      </span>
      {(error ?? problem) && (
        <p role="alert" className="basis-full text-[11px] text-danger">
          {error ?? problem}
        </p>
      )}
    </form>
  );
}
