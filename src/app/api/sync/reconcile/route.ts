import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { isFromScheduler } from "@/lib/secrets";
import { forgetOldAudit, logAudit } from "@/lib/sync/audit";
import { ensureGcalWatchesHealthy } from "@/lib/sync/gcal";
import { replayOrphanWebhookEvents } from "@/lib/sync/orphan-replay";
import { runReconcile } from "@/lib/sync/reconcile";

export const dynamic = "force-dynamic";
/** The most that Vercel's Hobby plan allows. The first run in a while has a lot to do. */
export const maxDuration = 300;

/**
 * The nightly round, started by the schedules in `vercel.json` and on GitHub:
 *   1. Renew the calendar's push channels, which end after a while.
 *   2. Redo webhooks that were acknowledged but never finished, by a deploy say.
 *   3. Reconcile Notion and Todoist.
 *   4. Clear out the audit log.
 */
export async function POST(req: NextRequest) {
  if (!isFromScheduler(req.headers) && !(await auth())) {
    return NextResponse.json({ error: "unauth" }, { status: 401 });
  }

  let watchError: string | null = null;
  try {
    await ensureGcalWatchesHealthy();
  } catch (e) {
    watchError = (e as Error).message;
    await logAudit({ source: "reconcile", op: "watch_health_error", error: watchError });
  }

  const replay = await replayOrphanWebhookEvents();
  const summary = await runReconcile();
  await forgetOldAudit();

  if (!summary) {
    return NextResponse.json({ ok: true, skipped: "already running", watchError, replay });
  }
  // A schedule sees no more than the status, so that has to say when a whole step failed.
  const error =
    summary.refresh.notionError ??
    summary.refresh.todoistError ??
    summary.backfill.error ??
    summary.notionBackfill.error ??
    summary.refiled.error;
  return NextResponse.json(
    { ok: !error, error, watchError, replay, ...summary },
    { status: error ? 500 : 200 },
  );
}
