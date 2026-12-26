"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Subtask } from "@/lib/dashboard-data";
import { notionPageUrl, todoistTaskUrl } from "@/lib/links";
import { quote } from "@/lib/utils";
import { BUTTON, LINK } from "./controls";
import { pushNotionTaskToTodoistAction } from "./server-actions";
import { showToast } from "./toasts";

/** A task in the apps it comes from, and a way to get it into Todoist if it isn't there. */
export function TaskElsewhere({ t }: { t: Subtask }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { notionPageId, todoistTaskId } = t;

  const addToTodoist = (pageId: string) => {
    setError(null);
    startTransition(async () => {
      const result = await pushNotionTaskToTodoistAction(pageId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      showToast({ tone: "success", message: `Added ${quote(t.title)} to Todoist.` });
      startTransition(() => router.refresh());
    });
  };

  return (
    <>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:ml-auto">
        {todoistTaskId && (
          <a
            href={todoistTaskUrl(todoistTaskId)}
            target="_blank"
            rel="noreferrer"
            className={LINK}
          >
            Open in Todoist
          </a>
        )}
        {notionPageId && (
          <a href={notionPageUrl(notionPageId)} target="_blank" rel="noreferrer" className={LINK}>
            Open in Notion
          </a>
        )}
        {notionPageId && !todoistTaskId && !t.done && (
          <button
            type="button"
            disabled={pending}
            onClick={() => addToTodoist(notionPageId)}
            className={BUTTON}
          >
            {pending ? "Adding…" : "Add to Todoist"}
          </button>
        )}
      </span>
      {error && (
        <span role="alert" className="basis-full text-danger">
          {error}
        </span>
      )}
    </>
  );
}
