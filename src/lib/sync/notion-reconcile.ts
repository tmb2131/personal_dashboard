import { logAudit } from "@/lib/sync/audit";
import type { SyncNotionResult } from "@/lib/sync/notion";
import { mirrorTodoistFromNotion } from "@/lib/sync/orchestrator";

/**
 * Pass on what a full pull of Notion found changed: edits whose webhook got lost.
 * Without this they reached the dashboard, but not Todoist, until the next
 * reconcile. So does a new page, which only that and its own webhook make a task of.
 */
export async function reconcileNotionSyncResult(
  result: Pick<SyncNotionResult, "changedPageIds">,
  source: string,
) {
  let mirrored = 0;
  for (const id of result.changedPageIds) {
    try {
      if (await mirrorTodoistFromNotion(id)) mirrored++;
    } catch (e) {
      await logAudit({
        source,
        op: "mirror_error",
        payload: { id },
        error: (e as Error).message,
      });
    }
  }
  return { mirrored };
}
