"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { Project } from "@/lib/dashboard-data";
import { tripDatesProblem } from "@/lib/trips";
import { cn, quote } from "@/lib/utils";
import { BUTTON, FIELD, LIST_BUTTON, MAIN_BUTTON } from "./controls";
import { EmptyState } from "./empty-state";
import { SectionHeader } from "./section-header";
import { createTripAction } from "./server-actions";
import { showToast } from "./toasts";
import { TripRow } from "./trip-row";
import { useShowMore } from "./use-show-more";

export function UpcomingTrips({
  trips,
  title = "Upcoming Trips",
  emptyMessage = "Nothing on the horizon.",
  showAdd = false,
  collapsedLimit = 6,
}: {
  trips: Project[];
  title?: string;
  emptyMessage?: string;
  showAdd?: boolean;
  /** How many show before "Show more" takes over. */
  collapsedLimit?: number;
}) {
  const { visible, button } = useShowMore(trips, collapsedLimit);

  return (
    <section className="border-t border-border">
      <SectionHeader title={title} count={trips.length} sourceKey="notion" />

      {trips.length === 0 ? (
        <EmptyState message={emptyMessage} />
      ) : (
        <ul>
          {visible.map((trip) => (
            <TripRow key={trip.id} trip={trip} />
          ))}
        </ul>
      )}

      {button}
      {showAdd && <AddTripRow />}
    </section>
  );
}

function AddTripRow() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [dateStart, setDateStart] = useState("");
  const [dateEnd, setDateEnd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const problem = tripDatesProblem(dateStart, dateEnd);

  const close = () => {
    setOpen(false);
    setTitle("");
    setDateStart("");
    setDateEnd("");
    setError(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = title.trim();
    if (!name || problem || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await createTripAction({
        title: name,
        dateStart: dateStart || null,
        dateEnd: dateEnd || null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      showToast({
        tone: "success",
        message: dateStart
          ? `Added ${quote(name)}.`
          : // Only one of the views lists those.
            `Added ${quote(name)}. Until it has dates it is in the Trips view, under "No date".`,
      });
      router.refresh();
    });
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={LIST_BUTTON}>
        <span aria-hidden className="text-[14px] leading-none">
          +
        </span>
        Add trip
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
        placeholder="Trip name"
        aria-label="Trip name"
        disabled={pending}
        className={cn(FIELD, "h-8 w-full px-2 text-[13px]")}
      />
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
        <label className="flex items-center gap-1.5">
          <span className="pointer-coarse:w-7">From</span>
          <input
            type="date"
            value={dateStart}
            onChange={(e) => setDateStart(e.target.value)}
            disabled={pending}
            className={cn(FIELD, "h-7 px-1.5")}
          />
        </label>
        <label className="flex items-center gap-1.5">
          <span className="pointer-coarse:w-7">to</span>
          <input
            type="date"
            value={dateEnd}
            min={dateStart || undefined}
            onChange={(e) => setDateEnd(e.target.value)}
            disabled={pending}
            className={cn(FIELD, "h-7 px-1.5")}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={pending || !title.trim() || problem !== null}
          className={MAIN_BUTTON}
        >
          {pending ? "Adding…" : "Add"}
        </button>
        <button type="button" onClick={close} disabled={pending} className={BUTTON}>
          Cancel
        </button>
      </div>
      {(error ?? problem) && (
        <p role="alert" className="text-[11px] text-danger">
          {error ?? problem}
        </p>
      )}
    </form>
  );
}
