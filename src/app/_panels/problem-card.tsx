import type { ReactNode } from "react";

/** What stands in place of the dashboard when it can't be shown. */
export function ProblemCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-bg-elevated p-6 text-sm text-fg-muted">
        <h1 className="text-base font-medium text-fg">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export const PROBLEM_BUTTON =
  "inline-flex h-9 items-center justify-center rounded-md border border-border-strong bg-bg px-4 text-sm text-fg transition-colors hover:bg-bg-elevated disabled:opacity-50";
