/**
 * Reconcile: bring Notion and Todoist to the same state, in five passes.
 *
 * Historically this file was only the drift scan — walk every `task_links` row,
 * compare both sides with what the link recorded when they last agreed, and pass
 * on whatever changed. That pass exists because a webhook can go missing, or be
 * acknowledged but never applied (the work happens after the 200, and Vercel can
 * end the function halfway). The only place to notice is here, on a daily cron or
 * on demand from the button.
 *
 * A link scan structurally cannot see a task that has no link — which is every
 * task typed into one app and never carried to the other. Nor can it see where
 * a pair *lives*: the record says nothing about projects, so a page and its task
 * filed under different ones look in step to it. Four more passes cover all of
 * that, and together they are what makes the button's promise true:
 *
 *   1. `adoptExactTitleMatches` — link the rows that were plainly already
 *      pairs, so the create passes below don't make a second copy of them.
 *   2. the drift scan — repair the pairs that exist, adopted ones included.
 *   3. `createMissingTodoistMirrors` — Notion sub-tasks with no Todoist side.
 *   4. `createMissingNotionMirrors` — Todoist tasks with no Notion side.
 *   5. `refileInboxTasks` — pairs Notion has filed under a project while
 *      Todoist still holds them in its inbox.
 *
 * All five read the cached copies in Postgres, so the run starts by refreshing
 * that cache from both APIs. Without it "everything matches" would only ever
 * mean "everything matched whenever the last webhook landed".
 *
 * If one of the two can't be read, only the drift scan runs. A task without a
 * counterpart may then just be one whose counterpart this run can't see.
 */

import { eq, inArray, isNull, lt, or } from "drizzle-orm";
import { db, notionPageColumns, schema, todoistTaskColumns } from "@/lib/db";
import { logAudit } from "@/lib/sync/audit";
import { mapBoundedConcurrent } from "@/lib/sync/concurrency";
import {
  adoptExactTitleMatches,
  nothingAdopted,
  type LinkAdoptionSummary,
} from "@/lib/sync/link-adoption";
import {
  createMissingTodoistMirrors,
  nothingMirrored,
  type MirrorBackfillSummary,
} from "@/lib/sync/mirror-backfill";
import {
  createMissingNotionMirrors,
  nothingMirroredToNotion,
  type NotionBackfillSummary,
} from "@/lib/sync/notion-backfill";
import { syncNotion } from "@/lib/sync/notion";
import { isInStep, isWholePairHash } from "@/lib/sync/link-record";
import { isRemovedInNotion } from "@/lib/sync/link-sync-rules";
import {
  mirrorNotionFromTodoist,
  mirrorTodoistFromNotion,
  recordInStep,
} from "@/lib/sync/orchestrator";
import {
  nothingRefiled,
  refileInboxTasks,
  type ProjectRefileSummary,
} from "@/lib/sync/project-refile";
import { syncTodoist } from "@/lib/sync/todoist";
import { reconcileTodoistSyncResult } from "@/lib/sync/todoist-reconcile";
import type { NotionPage, TodoistTask } from "@/lib/sync/mappings";

const STALE_PENDING_MS = 10 * 60 * 1000;
const RECONCILE_CONCURRENCY = 5;

export type RefreshSummary = {
  notionError: string | null;
  todoistError: string | null;
  /** Todoist-side changes the pull observed and mirrored into Notion. */
  mirroredFromTodoist: number;
};

const sawBothSides = (refresh: RefreshSummary) => !refresh.notionError && !refresh.todoistError;

export type ReconcileSummary = {
  scanned: number;
  inSync: number;
  mirroredToTodoist: number;
  mirroredToNotion: number;
  closedArchived: number;
  staleCleared: number;
  missingRows: number;
  errors: { linkId: string; error: string }[];
  /** Pull of both sources that the five passes then compare. */
  refresh: RefreshSummary;
  /** Unlinked rows on both sides that were plainly the same task. */
  adopted: LinkAdoptionSummary;
  /** Notion tasks that had no Todoist counterpart to scan. */
  backfill: MirrorBackfillSummary;
  /** Todoist tasks that had no Notion counterpart to scan. */
  notionBackfill: NotionBackfillSummary;
  /** Inbox tasks Notion had already filed under a project. */
  refiled: ProjectRefileSummary;
};

/** As long as a run may take (see `maxDuration` in its route). An older one was cut off. */
const RUN_LIMIT_MS = 5 * 60 * 1000;

/**
 * Reconcile, unless another run is at it already. Then this one resolves `null`.
 *
 * Two at once would each find the same task without a counterpart, and each make it
 * one. The nightly run and the button can meet that way, and so can the button in
 * two tabs.
 *
 * It also keeps the time of the last complete run, which the dashboard shows. This
 * is easily broken without anyone noticing: for months the schedule called a route
 * that refused it.
 */
export async function runReconcile(): Promise<ReconcileSummary | null> {
  const { syncState } = schema;
  const startedAt = new Date();
  const [claimed] = await db
    .insert(syncState)
    .values({ source: "reconcile", lastIncrementalAt: startedAt })
    .onConflictDoUpdate({
      target: syncState.source,
      set: { lastIncrementalAt: startedAt },
      setWhere: or(
        isNull(syncState.lastIncrementalAt),
        lt(syncState.lastIncrementalAt, new Date(startedAt.getTime() - RUN_LIMIT_MS)),
      ),
    })
    .returning({ source: syncState.source });
  if (!claimed) return null;

  let complete = false;
  try {
    const summary = await reconcileAllLinks();
    complete = sawBothSides(summary.refresh);
    return summary;
  } finally {
    await db
      .update(syncState)
      .set({ lastIncrementalAt: null, ...(complete && { lastFullSyncAt: new Date() }) })
      .where(eq(syncState.source, "reconcile"));
  }
}

/** The five passes. Go through `runReconcile` to start them. */
export async function reconcileAllLinks(): Promise<ReconcileSummary> {
  const refresh = await refreshBothSources();
  const sawBoth = sawBothSides(refresh);

  // Adoption first: it links and merges pairs that already exist in both apps,
  // so that neither create pass duplicates them. A merge that failed is tried
  // once more by the drift scan.
  const adopted = sawBoth ? await adoptExactTitleMatches() : nothingAdopted();

  // Then drift: repairing pairs that already exist shouldn't have to share the
  // function's time budget with task creation.
  const drift = await scanTaskLinks();

  const summary: ReconcileSummary = {
    ...drift,
    refresh,
    adopted,
    backfill: sawBoth ? await createMissingTodoistMirrors() : nothingMirrored(),
    notionBackfill: sawBoth ? await createMissingNotionMirrors() : nothingMirroredToNotion(),
    // Last, and the order is the point: it reads `task_links`, so it should see
    // the links adoption and both create passes have just written.
    refiled: sawBoth ? await refileInboxTasks() : nothingRefiled(),
  };

  await logAudit({
    source: "reconcile",
    op: "reconcile_run",
    payload: summary as unknown as Record<string, unknown>,
  });

  return summary;
}

/**
 * Pull both sources into the cache before comparing them.
 *
 * A failure on one side is reported, not thrown: comparing linked pairs against
 * a cache that is a few minutes stale still repairs plenty, and refusing to run
 * at all because Notion returned a 502 would make the button useless exactly when
 * something is already wrong. Mirroring hits the live APIs anyway, so a write
 * against a stale row still fails loudly rather than silently landing.
 *
 * The Todoist result has to be handed to `reconcileTodoistSyncResult`, the same
 * way `/api/sync/run` does, and it is not optional here. `syncTodoist` reports
 * a change exactly once — the upsert's `RETURNING` is what names the changed
 * rows, so the next pull sees nothing to report. Dropping the result would
 * leave those changes to the drift scan, which goes by timestamps where both
 * sides changed the same thing.
 */
async function refreshBothSources(): Promise<RefreshSummary> {
  const [notion, todoist] = await Promise.allSettled([syncNotion(), syncTodoist()]);

  const refresh: RefreshSummary = {
    notionError: notion.status === "rejected" ? errorMessage(notion.reason) : null,
    todoistError: todoist.status === "rejected" ? errorMessage(todoist.reason) : null,
    mirroredFromTodoist: 0,
  };

  if (todoist.status === "fulfilled") {
    const applied = await reconcileTodoistSyncResult(todoist.value, "reconcile-refresh");
    refresh.mirroredFromTodoist = applied.mirrored;
  }

  if (refresh.notionError || refresh.todoistError) {
    await logAudit({
      source: "reconcile",
      op: "reconcile_refresh_error",
      payload: refresh as unknown as Record<string, unknown>,
      error: refresh.notionError ?? refresh.todoistError,
    });
  }

  return refresh;
}

function errorMessage(reason: unknown): string {
  return String((reason as Error)?.message ?? reason);
}

type DriftSummary = Omit<
  ReconcileSummary,
  "refresh" | "adopted" | "backfill" | "notionBackfill" | "refiled"
>;

async function scanTaskLinks(): Promise<DriftSummary> {
  const summary: DriftSummary = {
    scanned: 0,
    inSync: 0,
    mirroredToTodoist: 0,
    mirroredToNotion: 0,
    closedArchived: 0,
    staleCleared: 0,
    missingRows: 0,
    errors: [],
  };

  const links = await db.select().from(schema.taskLinks);
  const now = Date.now();
  if (!links.length) return summary;

  // Batch-load both sides into Maps to avoid N+1 SELECTs in the loop.
  const notionPageIds = [...new Set(links.map((l) => l.notionPageId))];
  const todoistTaskIds = [...new Set(links.map((l) => l.todoistTaskId))];
  const [pages, tasks] = await Promise.all([
    db.select(notionPageColumns).from(schema.notionPages).where(inArray(schema.notionPages.id, notionPageIds)),
    db.select(todoistTaskColumns).from(schema.todoistTasks).where(inArray(schema.todoistTasks.id, todoistTaskIds)),
  ]);
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));

  await mapBoundedConcurrent(links, RECONCILE_CONCURRENCY, async (link) => {
    summary.scanned++;
    try {
      const page = pageById.get(link.notionPageId);
      const task = taskById.get(link.todoistTaskId);

      if (!page || !task) {
        summary.missingRows++;
        await logAudit({
          source: "reconcile",
          op: "reconcile_missing_row",
          payload: {
            linkId: link.id,
            notionPageId: link.notionPageId,
            todoistTaskId: link.todoistTaskId,
            hasPage: !!page,
            hasTask: !!task,
          },
        });
        return;
      }

      // A mark that was never cleared: the function ended halfway. Clear it and proceed.
      //
      // Not when it says "todoist". Then a tick on a repeating task has reached
      // Todoist but its page hasn't moved on yet, and without the marker the page's
      // old Done would complete the next occurrence too. The refresh has just
      // retried those (`catchUpPagesLeftOnDone`).
      if (
        link.pendingOrigin != null &&
        link.pendingOrigin !== "todoist" &&
        link.lastSyncAt.getTime() < now - STALE_PENDING_MS
      ) {
        await db
          .update(schema.taskLinks)
          .set({ pendingOrigin: null })
          .where(eq(schema.taskLinks.id, link.id));
        summary.staleCleared++;
        await logAudit({
          source: "reconcile",
          op: "reconcile_cleared_stale_pending",
          payload: {
            linkId: link.id,
            staleFor: now - link.lastSyncAt.getTime(),
            pendingOrigin: link.pendingOrigin,
          },
        });
      } else if (link.pendingOrigin != null) {
        // A tick in hand, or a page that is being moved to another project just now.
        return;
      }

      const p = page as NotionPage;
      const t = task as TodoistTask;

      // Archived, ignored or deleted in Notion: the only thing left to do is
      // close the Todoist mirror, and `mirrorTodoistFromNotion` decides that
      // regardless of timestamps. Once closed, the pair is settled — it used to
      // be counted as a repair on every run without anything changing.
      if (isRemovedInNotion(p)) {
        if (await mirrorTodoistFromNotion(link.notionPageId)) summary.closedArchived++;
        else summary.inSync++;
        return;
      }

      if (isInStep(link.lastSyncHash, p, t)) {
        if (isWholePairHash(link.lastSyncHash)) await recordInStep(link.id, { page: p, task: t });
        summary.inSync++;
        return;
      }

      // The link says which side changed what. Where both changed the same thing, the
      // side that was touched last wins. A run that finds nothing to write only updates
      // the link, which is not a repair worth reporting.
      const pageMs = page.updatedAt.getTime();
      const taskMs = task.updatedAt.getTime();
      if (pageMs >= taskMs) {
        if (await mirrorTodoistFromNotion(link.notionPageId)) summary.mirroredToTodoist++;
        else summary.inSync++;
      } else {
        if (await mirrorNotionFromTodoist(link.todoistTaskId)) summary.mirroredToNotion++;
        else summary.inSync++;
      }
    } catch (e) {
      const msg = (e as Error).message;
      summary.errors.push({ linkId: link.id, error: msg });
      await logAudit({
        source: "reconcile",
        op: "reconcile_error",
        payload: { linkId: link.id, notionPageId: link.notionPageId, todoistTaskId: link.todoistTaskId },
        error: msg,
      });
    }
  });

  return summary;
}
