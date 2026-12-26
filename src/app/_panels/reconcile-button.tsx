"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ReconcileResult } from "../actions";
import { cn } from "@/lib/utils";
import { reconcileSyncAction } from "./server-actions";
import { showToast, type ToastTone } from "./toasts";

type ReconcileOk = Extract<ReconcileResult, { ok: true }>;

/**
 * The first per-item failure, with the task it hit when there is one. Without
 * it the toast can only say "1 error", and the reason sits in the server logs.
 */
function firstItemError(r: ReconcileOk): string | null {
  const first =
    r.errors[0] ??
    r.adopted.errors[0] ??
    r.backfill.errors[0] ??
    r.notionBackfill.errors[0] ??
    r.refiled.errors[0];
  if (!first) return null;
  const title = "title" in first ? first.title : null;
  const text = `${title ? `"${title}": ` : ""}${first.error}`;
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function summarize(r: ReconcileOk): { tone: ToastTone; message: string } {
  // The refresh mirrors Todoist-side edits into Notion before the drift scan
  // runs, so its count belongs in the same "→ Notion" total the scan reports —
  // otherwise a run whose only work happened there reads as "in sync".
  const toNotion = r.mirroredToNotion + r.refresh.mirroredFromTodoist;
  const wrote =
    r.mirroredToTodoist +
    toNotion +
    r.closedArchived +
    r.backfill.created +
    r.notionBackfill.created +
    r.adopted.adopted +
    r.refiled.moved;
  const { notionError, todoistError } = r.refresh;
  const unreadable = [
    ...(notionError ? [`Notion (${notionError})`] : []),
    ...(todoistError ? [`Todoist (${todoistError})`] : []),
  ];
  const errorCount =
    unreadable.length +
    r.errors.length +
    r.adopted.errors.length +
    r.backfill.errors.length +
    (r.backfill.error ? 1 : 0) +
    r.notionBackfill.errors.length +
    (r.notionBackfill.error ? 1 : 0) +
    r.refiled.errors.length +
    (r.refiled.error ? 1 : 0);

  // Each backfill works through a capped batch per run and holds back anything
  // the other side looks to cover already. All of it has to be said out loud:
  // otherwise "in sync" reads as "every task reached the other app" when a
  // couple of dozen are still queued behind the cap.
  const notes: string[] = [];
  const remaining = r.backfill.remaining + r.notionBackfill.remaining + r.refiled.remaining;
  const heldBack = r.backfill.skippedTitleMatch + r.notionBackfill.skippedTitleMatch;
  if (remaining) notes.push(`${remaining} left — run again.`);
  if (heldBack) notes.push(`${heldBack} skipped: same title on both sides.`);
  // Both of these mean a task stayed in the inbox that Notion says shouldn't
  // be there, and neither is something the next run fixes on its own.
  if (r.refiled.unresolved) {
    notes.push(`${r.refiled.unresolved} unfiled: no matching Todoist project.`);
  }
  if (r.refiled.skippedSubtasks) {
    notes.push(`${r.refiled.skippedSubtasks} left in inbox: Todoist sub-tasks.`);
  }
  if (unreadable.length) {
    notes.push(`Couldn't read ${unreadable.join(" or ")}, so only linked tasks were compared.`);
  }
  if (r.backfill.error) notes.push(`Todoist backfill: ${r.backfill.error}.`);
  if (r.notionBackfill.error) notes.push(`Notion backfill: ${r.notionBackfill.error}.`);
  if (r.refiled.error) notes.push(`Inbox filing: ${r.refiled.error}.`);
  const itemError = firstItemError(r);
  if (itemError) notes.push(`First error: ${itemError}`);
  const suffix = notes.length ? ` ${notes.join(" ")}` : "";

  if (errorCount) {
    return {
      tone: "warning",
      message: `Reconcile: ${wrote} fixed, ${errorCount} error${errorCount === 1 ? "" : "s"}.${suffix}`,
    };
  }
  if (wrote === 0) {
    return {
      tone: "success",
      message: `Reconcile: ${r.scanned} pair${r.scanned === 1 ? "" : "s"} in sync.${suffix}`,
    };
  }
  const parts: string[] = [];
  if (r.backfill.created) parts.push(`${r.backfill.created} added to Todoist`);
  if (r.notionBackfill.created) parts.push(`${r.notionBackfill.created} added to Notion`);
  if (r.adopted.adopted) parts.push(`${r.adopted.adopted} relinked`);
  if (r.refiled.moved) parts.push(`${r.refiled.moved} filed out of inbox`);
  if (r.mirroredToTodoist) parts.push(`${r.mirroredToTodoist} → Todoist`);
  if (toNotion) parts.push(`${toNotion} → Notion`);
  if (r.closedArchived) parts.push(`${r.closedArchived} closed`);
  return { tone: "success", message: `Reconcile: ${parts.join(", ")}.${suffix}` };
}

export function ReconcileButton({ className }: { className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    const result = await reconcileSyncAction();
    setBusy(false);
    if (!result.ok) {
      showToast({
        id: "reconcile",
        ...(result.error
          ? { tone: "error", message: `Reconcile failed: ${result.error}` }
          : { message: "A reconcile is already running. Give it a minute." }),
      });
      return;
    }
    showToast({ id: "reconcile", ...summarize(result) });
    router.refresh();
  };

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      title="Compare Notion and Todoist, and repair what differs"
      className={cn(
        "tap-area inline-flex h-7 items-center justify-center rounded-md border border-border bg-bg px-2.5 text-[11px] hover:bg-bg-elevated disabled:opacity-50",
        className,
      )}
    >
      {busy ? "Reconciling…" : "Reconcile"}
    </button>
  );
}
