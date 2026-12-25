import { redirect } from "next/navigation";
import { AutoTodoistSync } from "./_panels/auto-todoist-sync";
import { DashboardClient } from "./_panels/dashboard-client";
import { HeroHeader } from "./_panels/hero-header";
import { ManualSyncButton } from "./_panels/manual-sync-button";
import { SyncStatusProvider } from "./_panels/sync-status-context";
import { TodayRecurringTasksProvider } from "./_panels/today-recurring-tasks-context";
import { auth } from "@/lib/auth";
import { loadDashboardSafe } from "@/lib/dashboard-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DashboardPage() {
  // `src/proxy.ts` already turns signed-out visitors away. The page checks again
  // so that one missed or bypassed gate doesn't hand over everything below.
  const session = await auth();
  if (!session?.user) redirect("/sign-in");

  const { data, error } = await loadDashboardSafe();

  if (error) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-8">
        <div className="max-w-md space-y-3 rounded-lg border border-border bg-bg-elevated p-6 shadow-sm transition-shadow duration-200 ease-out motion-reduce:duration-0 hover:shadow-sm">
          <h1 className="text-base font-medium">Setup needed</h1>
          <p className="text-sm text-fg-muted">
            The dashboard couldn&apos;t reach the database. Make sure{" "}
            <code className="rounded bg-bg px-1 font-mono text-[12px]">DATABASE_URL</code> is set
            and migrations have been run.
          </p>
          <pre className="overflow-x-auto rounded bg-bg p-3 font-mono text-[11px] text-fg-subtle">
{`# 1. Copy env template
cp .env.example .env.local

# 2. Fill in DATABASE_URL, GOOGLE_*, NOTION_TOKEN, TODOIST_TOKEN
# 3. Run migrations
npx drizzle-kit push

# 4. Start dev server
npm run dev`}
          </pre>
          <p className="text-[11px] text-fg-subtle">{error}</p>
        </div>
      </main>
    );
  }

  if (!data) return null;

  if (data.isEmpty) {
    return (
      <SyncStatusProvider>
        <TodayRecurringTasksProvider>
          <AutoTodoistSync notionDataVersion={data.notionDataVersion} />
          <main className="flex min-h-dvh flex-col overflow-x-clip">
            <HeroHeader meta={data.meta} initialNow={data.now} />
            <div className="flex flex-1 items-center justify-center p-8">
              <div className="max-w-md space-y-3 rounded-lg border border-border bg-bg-elevated p-6 text-center shadow-sm transition-shadow duration-200 ease-out motion-reduce:duration-0 hover:shadow-sm">
                <h2 className="text-base font-medium">No data yet</h2>
                <p className="text-sm text-fg-muted">
                  Run an initial sync to pull your Notion, Todoist and Google Calendar data.
                </p>
                <div className="flex flex-col items-center gap-2">
                  <ManualSyncButton size="md" />
                </div>
                <p className="text-[11px] text-fg-subtle">
                  (Or trigger from the terminal:{" "}
                  <code className="font-mono">curl -X POST localhost:3000/api/sync/run</code>)
                </p>
              </div>
            </div>
          </main>
        </TodayRecurringTasksProvider>
      </SyncStatusProvider>
    );
  }

  return <DashboardClient data={data} />;
}
