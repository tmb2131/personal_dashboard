import { NextResponse, type NextRequest } from "next/server";
import { auth, getGoogleAccessToken } from "@/lib/auth";
import { isFromScheduler } from "@/lib/secrets";
import { describeGcalError, ensureGcalWatchesHealthy, syncGcal } from "@/lib/sync/gcal";
import { syncNotion } from "@/lib/sync/notion";
import { reconcileNotionSyncResult } from "@/lib/sync/notion-reconcile";
import { syncTodoist } from "@/lib/sync/todoist";
import { reconcileTodoistSyncResult } from "@/lib/sync/todoist-reconcile";

export const dynamic = "force-dynamic";
/** The most that Vercel's Hobby plan allows. The first run in a while has a lot to do. */
export const maxDuration = 300;

/**
 * Pull everything from all three sources, and pass on between Notion and Todoist what
 * had changed there. For "Sync now", and for the schedules in `vercel.json` and on
 * GitHub, which catch what the webhooks missed.
 */
export async function POST(req: NextRequest) {
  let accessToken: string | undefined;
  if (!isFromScheduler(req.headers)) {
    const session = await auth();
    if (!session) return NextResponse.json({ error: "unauth" }, { status: 401 });
    // The Google token is read server-side from the encrypted session JWT; it
    // is never exposed on the client session object (see lib/auth.ts).
    accessToken = await getGoogleAccessToken(req);
  }

  // Before the calendar is read, so that nothing falls in between. Without a push
  // channel the calendar still syncs, only not at once, so this is no failure.
  const gcalWatches = process.env.GOOGLE_REFRESH_TOKEN
    ? await outcomeOf(ensureGcalWatchesHealthy())
    : { ok: true, skipped: "no-refresh-token" };

  // syncGcal prefers the server refresh token and only falls back to the
  // session token, so gate on either being present — a desktop-app session
  // carries no Google token at all and would otherwise skip Calendar silently.
  const canSyncGcal = Boolean(process.env.GOOGLE_REFRESH_TOKEN) || Boolean(accessToken);

  const [notion, todoist, gcal] = await Promise.all([
    outcomeOf(syncNotion()),
    outcomeOf(syncTodoist()),
    canSyncGcal
      ? syncGcal(async () => accessToken).catch((e) => ({ ok: false, error: describeGcalError(e) }))
      : { ok: true, events: 0, calendars: 0, skipped: "no-token" },
  ]);

  // Each names a change only once, so it has to be passed on now.
  const mirrored = {
    toNotion: todoist.ok ? (await reconcileTodoistSyncResult(todoist, "full-sync")).mirrored : 0,
    toTodoist: notion.ok ? (await reconcileNotionSyncResult(notion, "full-sync")).mirrored : 0,
  };

  // A schedule sees no more than the status. One source that stays away is as much a
  // reason to raise the alarm as all three: it used to go unnoticed.
  const failed = Object.entries({ Notion: notion, Todoist: todoist, Calendar: gcal })
    .filter(([, result]) => !result.ok)
    .map(([name]) => name);
  return NextResponse.json(
    {
      ok: failed.length === 0,
      error: failed.length ? `${failed.join(", ")} did not sync` : undefined,
      notion,
      todoist,
      gcal,
      mirrored,
      gcalWatches,
    },
    { status: failed.length ? 500 : 200 },
  );
}

async function outcomeOf<T extends object>(work: Promise<T>) {
  try {
    return { ok: true as const, ...(await work) };
  } catch (e) {
    return { ok: false as const, error: String((e as Error)?.message ?? e) };
  }
}
