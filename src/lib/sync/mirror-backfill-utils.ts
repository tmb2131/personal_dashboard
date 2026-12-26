/**
 * Pure candidate selection for the missing-mirror backfill. Split out so it can
 * be unit-tested without a database or the Todoist client — same reason as
 * `orphan-replay-utils.ts`.
 */

import { normalizeTitleForMatch, type NotionPage } from "@/lib/sync/mappings";

export type MirrorSelection<T> = {
  /** To create now, in creation order. */
  create: T[];
  /** Held back: an unlinked Todoist task already carries this title. */
  titleMatched: T[];
  /** Left for the next run once `limit` is spent. */
  remaining: T[];
};

/**
 * Of the sub-tasks that never got a mirror (`unlinkedNotionTasks`), the ones to
 * make it for: not those a Todoist task may already cover.
 *
 * `unlinkedTodoistTitles` is the duplicate guard. A title collision means one of
 * two things — a mirror whose `task_links` row was lost, or a task typed into
 * both apps by hand — and creating a second Todoist task is the wrong answer to
 * either. `adoptExactTitleMatches` runs earlier in the same reconcile and links
 * the collisions that are one-for-one, so what still reaches here is a title
 * more than one row on a side claims: too weak to link on, and so reported and
 * skipped instead. The guard doubles as crash safety: a run cut off between
 * `addTask` and the link insert leaves an unlinked Todoist task behind, and the
 * next run sees its title rather than making a duplicate.
 */
export function selectMirrorCandidates(args: {
  pages: NotionPage[];
  /** Normalized titles of open Todoist tasks that no `task_links` row claims. */
  unlinkedTodoistTitles: Set<string>;
  limit: number;
}): MirrorSelection<NotionPage> {
  const titleMatched: NotionPage[] = [];
  const creatable: NotionPage[] = [];
  for (const p of args.pages) {
    if (args.unlinkedTodoistTitles.has(normalizeTitleForMatch(p.title))) titleMatched.push(p);
    else creatable.push(p);
  }

  creatable.sort(bySoonestThenRecent);

  return {
    create: creatable.slice(0, Math.max(args.limit, 0)),
    titleMatched,
    remaining: creatable.slice(Math.max(args.limit, 0)),
  };
}

/** When the run is capped, the tasks that are actually due should be the ones that make it. */
function bySoonestThenRecent(a: NotionPage, b: NotionPage): number {
  const da = scheduledAtMs(a);
  const dbb = scheduledAtMs(b);
  if (da != null && dbb != null) return da - dbb;
  if (da != null) return -1;
  if (dbb != null) return 1;
  // Undated rows last, freshest first — a sub-task added minutes ago is the one
  // being waited on.
  return b.updatedAt.getTime() - a.updatedAt.getTime();
}

function scheduledAtMs(p: NotionPage): number | null {
  return p.dateStart ? p.dateStart.getTime() : null;
}
