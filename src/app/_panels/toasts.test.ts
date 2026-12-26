import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  currentToasts,
  dismissToast,
  offerUndo,
  showToast,
  subscribeToToasts,
  type Toast,
} from "./toasts";

const messages = () => currentToasts().map((toast) => toast.message);
const only = (): Toast => {
  expect(currentToasts()).toHaveLength(1);
  return currentToasts()[0];
};

beforeEach(() => {
  for (const { id } of currentToasts()) dismissToast(id);
});

describe("showToast", () => {
  it("adds one below the others and tells whoever listens", () => {
    const listener = vi.fn();
    const stop = subscribeToToasts(listener);
    showToast({ message: "First" });
    showToast({ message: "Second" });
    stop();
    showToast({ message: "Third" });

    expect(messages()).toEqual(["First", "Second", "Third"]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("replaces one about the same thing where it stands, and starts its time again", () => {
    showToast({ id: "task", message: "Moving…", durationMs: null });
    showToast({ message: "Something else" });
    const before = currentToasts()[0].revision;

    showToast({ id: "task", message: "Moved." });

    expect(messages()).toEqual(["Moved.", "Something else"]);
    expect(currentToasts()[0].revision).toBeGreaterThan(before);
    expect(currentToasts()[0].durationMs).not.toBeNull();
  });

  it("makes room by dropping the oldest passing one, never one that lasts", () => {
    showToast({ id: "signed-out", message: "You're signed out.", durationMs: null });
    for (const n of [1, 2, 3, 4]) showToast({ message: `Toast ${n}` });

    expect(messages()).toEqual(["You're signed out.", "Toast 2", "Toast 3", "Toast 4"]);
  });

  it("leaves a problem up for longer than good news", () => {
    showToast({ id: "good", message: "Added.", tone: "success" });
    showToast({ id: "bad", message: "Couldn't add it.", tone: "error" });
    const [good, bad] = currentToasts();

    expect(bad.durationMs!).toBeGreaterThan(good.durationMs!);
  });
});

describe("offerUndo", () => {
  const settled = () => new Promise((resolve) => setTimeout(resolve));

  it("takes the change back, says so, and then has the page redrawn", async () => {
    const undo = vi.fn(async () => ({ ok: true as const }));
    const onUndone = vi.fn();
    offerUndo({ id: "task", message: "Done.", undo, onUndone });
    expect(only().action).toMatchObject({ label: "Undo", shortcut: "z" });

    only().action!.run();
    // Without its button, or it could be pressed a second time.
    expect(only()).toMatchObject({ message: "Undoing…", durationMs: null });
    expect(only().action).toBeUndefined();
    expect(onUndone).not.toHaveBeenCalled();

    await settled();
    expect(only().message).toBe("Undone.");
    expect(undo).toHaveBeenCalledOnce();
    expect(onUndone).toHaveBeenCalledOnce();
  });

  it("says why when it can't", async () => {
    const onUndone = vi.fn();
    offerUndo({
      id: "task",
      message: "Done.",
      undo: async () => ({ ok: false, error: "You're offline." }),
      onUndone,
    });

    only().action!.run();
    await settled();

    expect(only()).toMatchObject({
      tone: "error",
      message: "Couldn't undo that. You're offline.",
    });
    expect(onUndone).not.toHaveBeenCalled();
  });
});
