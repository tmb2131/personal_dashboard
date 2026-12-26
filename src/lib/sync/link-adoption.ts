/**
 * Adopt the pairs that were obviously the same task all along.
 *
 * Runs before either create pass, in a reconcile and in the Notion webhook,
 * because a link written here turns a would-be duplicate into a pair. Each new
 * pair is merged on the spot: whatever only one side knew is filled in on the
 * other (see `mergePairFields`).
 */

import { db, schema } from "@/lib/db";
import { logAudit } from "@/lib/sync/audit";
import { mapBoundedConcurrent } from "@/lib/sync/concurrency";
import { pairExactTitleMatches } from "@/lib/sync/link-adoption-utils";
import { UNMERGED_LINK_HASH } from "@/lib/sync/link-record";
import { mirrorTodoistFromNotion } from "@/lib/sync/orchestrator";
import { collectRecurringProjectIds } from "@/lib/sync/todoist-projects";
import { unlinkedNotionTasks, unlinkedTodoistTasks } from "@/lib/sync/unlinked";

/** Cap on how many rows an audit payload names, so one run can't write a novel. */
const AUDIT_SAMPLE = 40;

/** The first run on an old workspace can find dozens of pairs, a few requests each. */
const ADOPT_CONCURRENCY = 5;

export type LinkAdoptionSummary = {
  /** Titles carried by unlinked rows on both sides. */
  candidates: number;
  adopted: number;
  /** Titles with more than one row on a side — left for a human to resolve. */
  ambiguous: number;
  errors: { notionPageId: string; todoistTaskId: string; error: string }[];
};

export function nothingAdopted(): LinkAdoptionSummary {
  return { candidates: 0, adopted: 0, ambiguous: 0, errors: [] };
}

export async function adoptExactTitleMatches(): Promise<LinkAdoptionSummary> {
  const summary = nothingAdopted();

  const [pages, tasks, projects] = await Promise.all([
    unlinkedNotionTasks(),
    unlinkedTodoistTasks(),
    db
      .select({
        id: schema.todoistProjects.id,
        name: schema.todoistProjects.name,
        parentId: schema.todoistProjects.parentId,
      })
      .from(schema.todoistProjects),
  ]);

  // Habits are out of the sync entirely, so a habit that happens to share a
  // title with a Notion task must not be adopted into one.
  const recurringProjectIds = collectRecurringProjectIds(projects);

  const pairing = pairExactTitleMatches({
    notionPages: pages,
    todoistTasks: tasks
      .filter((t) => !(t.projectId != null && recurringProjectIds.has(t.projectId)))
      .map((t) => ({ id: t.id, title: t.content })),
  });

  summary.candidates = pairing.adopt.length + pairing.ambiguous.length;
  summary.ambiguous = pairing.ambiguous.length;

  if (pairing.ambiguous.length) {
    await logAudit({
      source: "reconcile",
      op: "link_adoption_ambiguous",
      payload: {
        count: pairing.ambiguous.length,
        titles: pairing.ambiguous.slice(0, AUDIT_SAMPLE),
      },
    });
  }

  await mapBoundedConcurrent(pairing.adopt, ADOPT_CONCURRENCY, async (pair) => {
    try {
      // One row at a time, and `onConflictDoNothing` on top: both sides carry a
      // unique index, so a concurrent run that got there first should be a
      // no-op rather than an aborted batch.
      const written = await db
        .insert(schema.taskLinks)
        .values({
          id: crypto.randomUUID(),
          notionPageId: pair.notionPageId,
          todoistTaskId: pair.todoistTaskId,
          lastSyncHash: UNMERGED_LINK_HASH,
          lastSyncAt: new Date(),
          pendingOrigin: null,
        })
        .onConflictDoNothing()
        .returning({ id: schema.taskLinks.id });
      // Nothing returned means the conflict clause swallowed it; counting it
      // would tell the user a link was made when one already existed.
      if (!written.length) return;
      summary.adopted++;
    } catch (e) {
      const msg = (e as Error).message;
      summary.errors.push({
        notionPageId: pair.notionPageId,
        todoistTaskId: pair.todoistTaskId,
        error: msg,
      });
      await logAudit({
        source: "reconcile",
        op: "link_adoption_error",
        payload: { ...pair },
        error: msg,
      });
      return;
    }

    // The mirror logs a failure itself, and the link stays marked as unmerged, so
    // the next thing to happen to either side finishes the job.
    await mirrorTodoistFromNotion(pair.notionPageId).catch(() => {});
  });

  if (pairing.adopt.length) {
    await logAudit({
      source: "reconcile",
      op: "link_adoption_adopted",
      payload: {
        count: summary.adopted,
        pairs: pairing.adopt.slice(0, AUDIT_SAMPLE),
      },
    });
  }

  await logAudit({
    source: "reconcile",
    op: "link_adoption",
    payload: summary as unknown as Record<string, unknown>,
  });

  return summary;
}
