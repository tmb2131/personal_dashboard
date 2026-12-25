import { logAudit } from "@/lib/sync/audit";
import { catchUpPagesLeftOnDone, mirrorNotionFromTodoist } from "@/lib/sync/orchestrator";
import type { SyncTodoistResult } from "@/lib/sync/todoist";

export async function reconcileTodoistSyncResult(
  result: Pick<SyncTodoistResult, "changedTaskIds" | "completedTaskIds">,
  source: string,
) {
  let mirrored = 0;

  // Completions first, then field edits (due date, title, priority) observed by the
  // poll. Without the second group, Todoist-side edits reach the local cache but
  // never Notion.
  const completed = new Set(result.completedTaskIds);
  const toMirror = [
    ...result.completedTaskIds,
    ...result.changedTaskIds.filter((id) => !completed.has(id)),
  ];

  for (const id of toMirror) {
    try {
      // Only count real writes: most observed changes are unlinked tasks or
      // already match Notion, and counting those made "fixed" totals meaningless.
      if (await mirrorNotionFromTodoist(id)) mirrored++;
    } catch (e) {
      await logAudit({
        source,
        op: "mirror_error",
        payload: { id },
        error: (e as Error).message,
      });
    }
  }

  // Last, so that a task that has just changed in Todoist was mirrored as such.
  mirrored += await catchUpPagesLeftOnDone();

  return { mirrored };
}
