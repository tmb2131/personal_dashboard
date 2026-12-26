"use client";

import { useEffect } from "react";
import { PROBLEM_BUTTON, ProblemCard } from "./_panels/problem-card";

/** Shown when drawing the page fails, in place of the browser-like page that Next has for it. */
export default function DashboardError({ error }: { error: unknown }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <ProblemCard title="Something went wrong">
      <p>The dashboard couldn&apos;t be drawn. Your tasks are safe in Todoist and Notion.</p>
      {/* A full reload and not Next's `retry`: after an update of the dashboard,
          the page has to be fetched anew with all that belongs to it. */}
      <button type="button" onClick={() => window.location.reload()} className={PROBLEM_BUTTON}>
        Reload
      </button>
    </ProblemCard>
  );
}
