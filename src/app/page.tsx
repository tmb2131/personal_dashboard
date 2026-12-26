import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DashboardClient } from "./_panels/dashboard-client";
import { DatabaseUnreachable, SetupNeeded } from "./_panels/database-problem";
import { auth } from "@/lib/auth";
import { loadDashboardSafe } from "@/lib/dashboard-data";
import { savedStateFrom } from "@/lib/saved-state";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DashboardPage() {
  // `src/proxy.ts` already turns signed-out visitors away. The page checks again
  // so that one missed or bypassed gate doesn't hand over everything below.
  const session = await auth();
  if (!session?.user) redirect("/sign-in");

  const load = await loadDashboardSafe();
  if (!load.data) {
    return load.needsSetup ? (
      <SetupNeeded error={load.error} />
    ) : (
      <DatabaseUnreachable error={load.error} />
    );
  }

  const savedState = savedStateFrom((await cookies()).getAll());
  return <DashboardClient data={load.data} savedState={savedState} />;
}
