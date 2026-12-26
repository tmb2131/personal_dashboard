"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PROBLEM_BUTTON, ProblemCard } from "./problem-card";

/** How long to wait before trying again. The last one goes for all that follow. */
const RETRY_AFTER_MS = [5_000, 10_000, 30_000];

export function SetupNeeded({ error }: { error: string }) {
  return (
    <ProblemCard title="Setup needed">
      <p>
        The dashboard needs a database. Make sure{" "}
        <code className="rounded bg-bg px-1 font-mono text-[12px]">DATABASE_URL</code> is set and
        the migrations have been run.
      </p>
      <pre className="overflow-x-auto rounded bg-bg p-3 font-mono text-[11px]">
        {`# 1. Copy env template
cp .env.example .env.local

# 2. Fill in DATABASE_URL, GOOGLE_*, NOTION_TOKEN, TODOIST_TOKEN
# 3. Run migrations
npx drizzle-kit push

# 4. Start dev server
npm run dev`}
      </pre>
      <p className="text-[11px] break-words text-fg-subtle">{error}</p>
    </ProblemCard>
  );
}

/**
 * The database is there but doesn't answer, which passes by itself most of the
 * time: it was asleep, or the network was. So this keeps trying, and the
 * dashboard comes back without anyone having to do anything.
 */
export function DatabaseUnreachable({ error }: { error: string }) {
  const router = useRouter();
  const [attempts, setAttempts] = useState(0);
  const [pending, startTransition] = useTransition();

  const retry = useCallback(() => {
    startTransition(() => {
      setAttempts((n) => n + 1);
      router.refresh();
    });
  }, [router]);

  useEffect(() => {
    if (pending) return;
    // Not for a tab that nobody looks at. It tries as soon as someone does.
    const retryIfVisible = () => {
      if (document.visibilityState === "visible") retry();
    };
    const delay = RETRY_AFTER_MS[Math.min(attempts, RETRY_AFTER_MS.length - 1)];
    const timer = window.setTimeout(retryIfVisible, delay);
    document.addEventListener("visibilitychange", retryIfVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", retryIfVisible);
    };
  }, [pending, attempts, retry]);

  return (
    <ProblemCard title="Can't reach the database right now">
      <p>
        Your tasks are safe in Todoist and Notion. This page tries again by itself every few
        seconds.
      </p>
      <button type="button" onClick={retry} disabled={pending} className={PROBLEM_BUTTON}>
        {pending ? "Trying…" : "Try now"}
      </button>
      <p className="text-[11px] break-words text-fg-subtle">{error}</p>
    </ProblemCard>
  );
}
