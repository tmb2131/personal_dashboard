"use client";

import { startTransition as startDetachedTransition, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { offerUndo } from "./toasts";

type Result = { ok: true } | { ok: false; error: string };

/**
 * A value from Notion that shows a change at once, while it is being saved, and
 * goes back to what it was when that fails.
 */
export function useSavedChange<T>(stored: T, save: (next: T) => Promise<Result>) {
  const router = useRouter();
  const [override, setOverride] = useState<{ value: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const value = override ? override.value : stored;

  const change = (
    next: T,
    /** For a change that can take the row out of the list. */
    undo?: { id: string; message: string },
  ) => {
    if (pending || next === value) return;
    const previous = value;
    setOverride({ value: next });
    setError(null);
    startTransition(async () => {
      const result = await save(next);
      if (result.ok && undo) {
        offerUndo({
          ...undo,
          undo: () => save(previous),
          onUndone: () => startDetachedTransition(() => router.refresh()),
        });
      }
      // After the await we're outside the transition. Settle in a nested one,
      // together with the refresh, or the old value flashes back first.
      startTransition(() => {
        setOverride(null);
        if (result.ok) router.refresh();
        else setError(result.error);
      });
    });
  };

  return { value, pending, error, change };
}
