"use client";

import { useRef, useState } from "react";
import type { Project } from "@/lib/dashboard-data";
import { nextSubtask } from "@/lib/subtask-order";
import { cn } from "@/lib/utils";
import { FIELD } from "./controls";
import { setProjectKeyNextStepAction } from "./server-actions";
import { useSavedChange } from "./use-saved-change";

/**
 * The line under a project that says what is next: its own `Key Next Step` from
 * Notion or, in italics, the sub-task that comes first.
 *
 * A click edits it. The editor only ever starts from the stored text, so that a
 * guess is not written to Notion by someone who just looked.
 */
export function NextStepLine({ project }: { project: Project }) {
  const {
    value: step,
    pending,
    error,
    change,
  } = useSavedChange(project.keyNextStep, (next) =>
    setProjectKeyNextStepAction({ notionPageId: project.id, keyNextStep: next ?? "" }),
  );
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // Enter and Escape close the editor themselves, and the input can fire blur on
  // its way out. Without this, blur would save again, or save what Escape dropped.
  const closed = useRef(false);

  const guess = nextSubtask(project.subtasks)?.title ?? null;

  const open = () => {
    setDraft(step ?? "");
    closed.current = false;
    setEditing(true);
  };

  const save = () => {
    closed.current = true;
    setEditing(false);
    change(draft.trim() || null);
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (!closed.current) save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            closed.current = true;
            setEditing(false);
          }
        }}
        placeholder={guess ?? "What's the next step?"}
        aria-label={`Next step of ${project.title}`}
        className={cn(FIELD, "h-7 w-full px-2 text-[12px]")}
      />
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={open}
        disabled={pending}
        title={step || !guess ? "Edit the next step" : "The next sub-task. Click to say it in your own words."}
        className={cn(
          "tap-area block max-w-full text-left text-[12px] text-fg-muted transition-colors duration-200 ease-out hover:text-fg motion-reduce:duration-0",
          !step && "text-fg-subtle",
          pending && "opacity-60",
        )}
      >
        {step || guess ? (
          <span className={cn("line-clamp-2 break-words", !step && "italic")}>
            <span aria-hidden className="text-fg-subtle not-italic">
              →
            </span>{" "}
            {step || guess}
          </span>
        ) : (
          "+ Next step"
        )}
      </button>
      {error && (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      )}
    </>
  );
}
