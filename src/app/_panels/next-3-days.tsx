"use client";

import { useState } from "react";
import type { DayEvent, DayGroupedEvents } from "@/lib/calendar-days";
import type { CalendarOwner } from "@/lib/calendars";
import { eventSpan, eventTimeOn, isOver } from "@/lib/event-times";
import { googleCalendarDayUrl } from "@/lib/links";
import { cn } from "@/lib/utils";
import { LINK } from "./controls";
import { useNow } from "./dashboard-clock";
import { SectionCollapseControls } from "./section-collapse-controls";
import { SectionHeader } from "./section-header";
import { useSectionVisibility } from "./section-visibility-context";
import { flagCodec, usePersistedState } from "./use-persisted-state";

/** Named here and not taken from `calendars.ts`, which has the addresses with them. */
const OWNERS: Record<CalendarOwner, { name: string; colour: string }> = {
  thomas: { name: "Tom", colour: "#D98783" },
  sriya: { name: "Sriya", colour: "#DCC35A" },
};

/** How far a finger has to go for it to be a swipe, in px. */
const SWIPE_DISTANCE = 40;

export function Next3Days({ groups }: { groups: DayGroupedEvents[] }) {
  const { collapsed, hidden } = useSectionVisibility("next-3-days");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const [swipeHintDismissed, setSwipeHintDismissed] = usePersistedState(
    "next3days-swipe-hint-dismissed",
    false,
    flagCodec,
  );

  if (hidden) return null;

  const total = groups.reduce((n, g) => n + g.events.length, 0);
  const select = (index: number) => {
    setSelectedIndex(Math.max(0, Math.min(index, groups.length - 1)));
    if (!swipeHintDismissed) setSwipeHintDismissed(true);
  };

  return (
    <section className="sm:px-3">
      <SectionHeader title="Next 3 Days" count={total} sourceKey="gcal">
        <SectionCollapseControls
          sectionId="next-3-days"
          bodyId="next-3-days-body"
          label="Next 3 Days"
        />
      </SectionHeader>

      {!collapsed && (
        <div id="next-3-days-body" className="px-5 pb-4">
          <div className="md:hidden">
            <div className="mb-2.5 flex gap-1.5">
              {groups.map((g, index) => (
                <button
                  key={g.bucket.key}
                  type="button"
                  onClick={() => select(index)}
                  aria-pressed={index === selectedIndex}
                  className={cn(
                    "tap-area rounded-full border px-2.5 py-1 text-[11px] whitespace-nowrap transition",
                    index === selectedIndex
                      ? "border-border-strong bg-bg-elevated text-fg"
                      : "border-border bg-bg text-fg-muted",
                  )}
                >
                  {g.bucket.label} · {g.events.length}
                </button>
              ))}
            </div>
            <div
              className="touch-pan-y"
              onTouchStart={(e) => setTouchStartX(e.touches[0]?.clientX ?? null)}
              onTouchEnd={(e) => {
                const endX = e.changedTouches[0]?.clientX;
                setTouchStartX(null);
                if (touchStartX === null || endX === undefined) return;
                const distance = endX - touchStartX;
                if (Math.abs(distance) < SWIPE_DISTANCE) return;
                select(selectedIndex + (distance < 0 ? 1 : -1));
              }}
            >
              {!swipeHintDismissed && (
                <p className="mb-1 text-[10px] text-fg-subtle">Swipe left or right for another day</p>
              )}
              <DayCard {...(groups[selectedIndex] ?? groups[0])} />
            </div>
          </div>

          <div className="hidden gap-3 pb-1 md:grid md:grid-cols-3">
            {groups.map((g) => (
              <DayCard key={g.bucket.key} {...g} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function DayCard({ bucket, events }: DayGroupedEvents) {
  const dayUrl = googleCalendarDayUrl(bucket.date);
  return (
    <div className="rounded-md border border-border bg-bg-elevated px-2.5 py-2 transition-[box-shadow,border-color] duration-200 ease-out hover:border-border-strong hover:shadow-sm motion-reduce:duration-0 sm:px-3 sm:py-2.5">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-[13px] font-medium">
          <a
            href={dayUrl}
            target="_blank"
            rel="noreferrer"
            title="Open this day in Google Calendar"
            className="tap-area underline-offset-2 hover:underline"
          >
            {bucket.label}
          </a>
        </h3>
        <span className="font-serif text-[11px] text-fg-muted italic">{bucket.monthLabel}</span>
        <span className="ml-auto text-[10px] text-fg-subtle tabular-nums">{events.length}</span>
      </div>

      {events.length === 0 ? (
        <p className="flex items-baseline gap-2 text-[11px]">
          <span className="font-serif text-fg-muted italic">Clear day.</span>
          <a href={dayUrl} target="_blank" rel="noreferrer" className={cn(LINK, "text-fg-subtle")}>
            Open Google Calendar →
          </a>
        </p>
      ) : (
        <ul className="space-y-1 pointer-coarse:space-y-2.5">
          {events.map((event) => (
            <EventRow key={event.id} event={event} dayStart={bucket.date} />
          ))}
        </ul>
      )}
    </div>
  );
}

function EventRow({ event, dayStart }: { event: DayEvent; dayStart: Date }) {
  const now = useNow();
  const summary = event.summary ?? "(no title)";
  const href = event.meetingUrl ?? event.htmlLink;
  const about = [
    summary,
    eventSpan(event),
    event.location,
    event.meetingUrl ? "Click to join the call" : event.htmlLink && "Click to open it in Google Calendar",
  ];

  return (
    <li
      title={about.filter(Boolean).join("\n")}
      className={cn(
        "flex items-baseline gap-1.5 text-[12px]",
        isOver(event, now) && "text-fg-subtle",
      )}
    >
      <span
        className={cn(
          "min-w-11 shrink-0 tabular-nums",
          isOver(event, now) ? "text-fg-subtle" : "text-fg-muted",
        )}
      >
        {eventTimeOn(dayStart, event)}
      </span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="tap-area min-w-0 flex-1 break-words underline-offset-2 hover:underline"
        >
          {summary}
          {event.meetingUrl && (
            <span className="ml-1 text-[10px] text-accent-fg">
              ↗<span className="sr-only"> (join the call)</span>
            </span>
          )}
        </a>
      ) : (
        <span className="min-w-0 flex-1 break-words">{summary}</span>
      )}
      {event.location && (
        <span className="hidden max-w-[8rem] shrink-0 truncate text-[10px] text-fg-subtle xl:inline">
          {event.location}
        </span>
      )}
      {event.owners.length > 0 && (
        <span className="flex shrink-0 items-center gap-1.5">
          {event.owners.map((owner) => (
            <span
              key={owner}
              role="img"
              aria-label={OWNERS[owner].name}
              title={OWNERS[owner].name}
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: OWNERS[owner].colour }}
            />
          ))}
        </span>
      )}
    </li>
  );
}
