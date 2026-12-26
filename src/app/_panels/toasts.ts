/**
 * What the dashboard has to say for a moment: what just changed, with a way
 * back, or what went wrong.
 *
 * Kept outside React on purpose. A ticked or moved task usually leaves its list
 * as soon as the change is saved, and used to take its own "undo" with it.
 */
export type ToastTone = "neutral" | "success" | "warning" | "error";

export type ToastAction = {
  label: string;
  run: () => void;
  /** A key that does the same while the toast is up. */
  shortcut?: string;
};

export type Toast = {
  id: string;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
  /** How long it stays, or null for as long as it is true. */
  durationMs: number | null;
  /** Goes up when a toast is replaced, so that its time starts again. */
  revision: number;
};

const SHORT_MS = 4_000;
/** Problems stay up long enough to read what they name. */
const LONG_MS = 10_000;
/** More than this at once is a wall of text; the oldest passing one goes first. */
const MOST_AT_ONCE = 4;

const NONE: readonly Toast[] = [];
let toasts: readonly Toast[] = NONE;
let revision = 0;
const listeners = new Set<() => void>();

function publish(next: readonly Toast[]) {
  toasts = next;
  for (const listener of listeners) listener();
}

/** Shows a toast. One with the same id is replaced where it stands. */
export function showToast({
  id = `toast-${revision + 1}`,
  tone = "neutral",
  durationMs = tone === "error" || tone === "warning" ? LONG_MS : SHORT_MS,
  ...rest
}: {
  id?: string;
  message: string;
  tone?: ToastTone;
  action?: ToastAction;
  durationMs?: number | null;
}): string {
  revision += 1;
  const toast: Toast = { id, tone, durationMs, revision, ...rest };
  if (toasts.some((t) => t.id === id)) {
    publish(toasts.map((t) => (t.id === id ? toast : t)));
    return id;
  }
  const next = [...toasts, toast];
  const oldestPassing = next.find((t) => t.durationMs !== null && t.id !== id);
  publish(
    next.length > MOST_AT_ONCE && oldestPassing ? next.filter((t) => t !== oldestPassing) : next,
  );
  return id;
}

export function dismissToast(id: string): void {
  if (toasts.some((t) => t.id === id)) publish(toasts.filter((t) => t.id !== id));
}

export function subscribeToToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const currentToasts = (): readonly Toast[] => toasts;
export const noToasts = (): readonly Toast[] => NONE;

const UNDO_MS = 8_000;

/** Says what just happened, with a way back for a few seconds. */
export function offerUndo({
  id,
  message,
  undo,
  onUndone,
}: {
  /** Of what was changed: a second change to it takes the place of the first. */
  id: string;
  message: string;
  undo: () => Promise<{ ok: true } | { ok: false; error: string }>;
  onUndone: () => void;
}): void {
  showToast({
    id,
    message,
    durationMs: UNDO_MS,
    action: {
      label: "Undo",
      shortcut: "z",
      run: () => {
        showToast({ id, message: "Undoing…", durationMs: null });
        void undo().then((result) => {
          if (!result.ok) {
            showToast({ id, tone: "error", message: `Couldn't undo that. ${result.error}` });
            return;
          }
          showToast({ id, message: "Undone.", durationMs: 2_000 });
          onUndone();
        });
      },
    },
  });
}

/** The session has ended: say so once, for as long as it lasts. */
export function reportSignedOut(): void {
  showToast({
    id: "signed-out",
    tone: "error",
    message: "You're signed out. Nothing new arrives, and changes aren't saved.",
    durationMs: null,
    // Loading the dashboard again leads to the sign-in page. In the Mac app, which
    // signs itself in, it leads straight back here.
    action: { label: "Sign in", run: () => window.location.reload() },
  });
}

export function clearSignedOut(): void {
  dismissToast("signed-out");
}

/** This page is from before the last update, and the server no longer knows its buttons. */
export function reportOutdated(): void {
  showToast({
    id: "outdated",
    tone: "warning",
    message: "The dashboard has been updated since you opened it.",
    durationMs: null,
    action: { label: "Reload", run: () => window.location.reload() },
  });
}
