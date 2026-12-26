"use client";

import { useMemo, type ReactNode } from "react";
import type { DashboardData } from "@/lib/dashboard-data";
import { cn } from "@/lib/utils";
import { withWallClock } from "@/lib/wall-clock";
import { AddTaskRow } from "./add-task-row";
import { AutoSync } from "./auto-sync";
import { Categories } from "./categories";
import { DashboardClockProvider } from "./dashboard-clock";
import { DashboardMetaProvider } from "./dashboard-meta-context";
import { DashboardViewChips } from "./dashboard-view-chips";
import { DashboardViewProvider, useDashboardView, type ViewId } from "./dashboard-view-context";
import { DayRolloverRefresh } from "./day-rollover-refresh";
import { FooterStrip } from "./footer-strip";
import { HeroHeader } from "./hero-header";
import { LifeAreas } from "./life-areas";
import { ManualSyncButton } from "./manual-sync-button";
import { Next3Days } from "./next-3-days";
import { PersonalTaskList } from "./personal-task-list";
import { ProjectPicklistProvider } from "./project-picklist-context";
import { Projects } from "./projects";
import { SectionVisibilityProvider } from "./section-visibility-context";
import { ShortcutHelpOverlay } from "./shortcut-help-overlay";
import { SyncStatusProvider } from "./sync-status-context";
import { TaskDragProvider } from "./task-drag-provider";
import { TaskList } from "./task-list";
import { TaskSectionShortcut } from "./task-section-shortcut";
import { ToastStack } from "./toast-stack";
import {
  TodayRecurringTasksProvider,
  useTodayRecurringTasksVisibility,
} from "./today-recurring-tasks-context";
import { UpcomingTrips } from "./upcoming-trips";
import { SavedStateContext } from "./use-persisted-state";

export function DashboardClient({
  data: received,
  savedState,
}: {
  data: DashboardData;
  /** How the dashboard was left last time; see `use-persisted-state.ts`. */
  savedState: Record<string, string>;
}) {
  const data = useMemo(() => withWallClock(received, received.timeZone), [received]);

  return (
    <SavedStateContext value={savedState}>
      <DashboardClockProvider initialNow={data.now} timeZone={data.timeZone}>
        <SyncStatusProvider sources={data.meta.sources} reconciledAt={data.meta.reconciledAt}>
          <DashboardMetaProvider meta={data.meta}>
            <ProjectPicklistProvider value={data.notionProjectPicklist}>
              <TodayRecurringTasksProvider>
                <SectionVisibilityProvider>
                  <DashboardViewProvider>
                    <AutoSync dataVersion={data.dataVersion} />
                    <DayRolloverRefresh now={data.now} />
                    <DashboardBody data={data} />
                    <ToastStack />
                  </DashboardViewProvider>
                </SectionVisibilityProvider>
              </TodayRecurringTasksProvider>
            </ProjectPicklistProvider>
          </DashboardMetaProvider>
        </SyncStatusProvider>
      </DashboardClockProvider>
    </SavedStateContext>
  );
}

function DashboardBody({ data }: { data: DashboardData }) {
  const { activeView } = useDashboardView();

  return (
    <main data-active-view={activeView} className="flex min-h-dvh flex-col overflow-x-clip">
      <HeroHeader meta={data.meta} />
      {data.isEmpty ? <NothingYet /> : <Views data={data} />}
      <FooterStrip />
      <ShortcutHelpOverlay />
    </main>
  );
}

function NothingYet() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-md space-y-3 rounded-lg border border-border bg-bg-elevated p-6 text-center">
        <h2 className="text-base font-medium">Nothing here yet</h2>
        <p className="text-sm text-fg-muted">
          A first sync brings in your Notion, Todoist and Google Calendar.
        </p>
        <ManualSyncButton size="md" />
      </div>
    </div>
  );
}

function View({
  show,
  when = true,
  className,
  children,
}: {
  show: ViewId[];
  when?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { activeView } = useDashboardView();
  if (!show.includes(activeView) || !when) return null;
  return <div className={className}>{children}</div>;
}

function Views({ data }: { data: DashboardData }) {
  const { activeView } = useDashboardView();
  const { showTodayRecurringSection } = useTodayRecurringTasksVisibility();

  const wide =
    activeView === "trips" ||
    activeView === "upcoming" ||
    (activeView === "today" && showTodayRecurringSection);

  // Three columns only from lg. The outer ones are a share of the page there, up to
  // the width they need: with `minmax` they kept all of that in a smaller window,
  // and left the projects between them 252px at lg.
  const gridLayoutClass =
    activeView === "dashboard"
      ? "lg:grid-cols-[clamp(280px,26%,340px)_minmax(0,1fr)_clamp(280px,27%,360px)]"
      : wide
        ? "mx-auto w-full max-w-5xl md:grid-cols-2"
        : "mx-auto w-full max-w-2xl";

  return (
    <>
      <DashboardViewChips />

      <View show={["dashboard"]}>
        <Next3Days groups={data.next3Days} />
      </View>

      <TaskDragProvider>
        <div
          className={cn(
            // The rows reach 20px beyond their text on either side. With that, the text
            // starts and ends where the header's does. Up by a pixel, for the line over
            // the first sections to lie on the one under the view buttons.
            "-mt-px grid min-h-0 flex-1 grid-cols-1 gap-x-6 sm:px-3",
            gridLayoutClass,
          )}
        >
          <View show={["dashboard", "today", "upcoming"]} className="min-w-0">
            <TaskList
              tasks={data.todayTasks}
              overdueTasks={data.overdueTasks}
              splitMode={activeView === "today" ? "non-recurring" : undefined}
            />
            <View show={["dashboard"]}>
              <PersonalTaskList tasks={data.personalTasks} next7DaysTasks={data.next7DaysTasks} />
            </View>
          </View>

          <View show={["today"]} when={showTodayRecurringSection} className="min-w-0">
            <TaskList
              tasks={data.todayTasks}
              overdueTasks={data.overdueTasks}
              splitMode="recurring"
            />
          </View>

          <View show={["upcoming"]} className="min-w-0">
            <PersonalTaskList tasks={data.personalTasks} next7DaysTasks={data.next7DaysTasks} />
          </View>

          <View show={["dashboard", "projects"]} className="min-w-0">
            <Projects groups={data.projects} categories={data.notionCategoryPicklist} />
          </View>

          <View show={["categories"]} className="min-w-0">
            <Categories groups={data.projectsByCategory} />
          </View>

          <View show={["dashboard", "trips"]} className="min-w-0">
            <UpcomingTrips trips={data.upcomingTrips} showAdd />
            <View show={["dashboard"]}>
              <LifeAreas areas={data.lifeAreas} />
            </View>
          </View>

          <View show={["trips"]} className="min-w-0">
            <UpcomingTrips
              trips={data.datelessTrips}
              title="No date"
              emptyMessage="No trip ideas without a date."
              collapsedLimit={8}
            />
          </View>
        </div>
      </TaskDragProvider>

      {/* These have no task list with a line to add one, but ⇧N works everywhere. */}
      <View show={["projects", "categories", "trips"]}>
        <AddTaskRow floating />
      </View>
      <TaskSectionShortcut />
    </>
  );
}
