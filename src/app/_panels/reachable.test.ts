import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNED_OUT } from "@/lib/signed-out";
import { askServer } from "./ask-server";
import { reachable } from "./reachable";
import { currentToasts, dismissToast } from "./toasts";

vi.mock("next/navigation", () => ({
  unstable_isUnrecognizedActionError: (error: unknown) =>
    error instanceof Error && error.name === "UnrecognizedActionError",
}));

const notices = () => currentToasts().map((toast) => toast.id);
const failing = (error: unknown) =>
  reachable(async (): Promise<{ ok: true }> => {
    throw error;
  });
const onLine = (value: boolean) => vi.stubGlobal("navigator", { onLine: value });

beforeEach(() => {
  for (const { id } of currentToasts()) dismissToast(id);
  onLine(true);
});
afterEach(() => vi.unstubAllGlobals());

/**
 * A server action that throws takes the whole dashboard off the screen, so
 * nothing that can go wrong on the way may reach React.
 */
describe("reachable", () => {
  it("passes on what the action was given and what it answers", async () => {
    const action = reachable(async (a: number, b: number) => ({ ok: true as const, sum: a + b }));

    expect(await action(2, 3)).toEqual({ ok: true, sum: 5 });
  });

  it("says that there is no connection", async () => {
    onLine(false);
    expect(await failing(new TypeError("Failed to fetch"))()).toEqual({
      ok: false,
      error: "You're offline. Try again once you have a connection.",
    });

    onLine(true);
    expect(await failing(new TypeError("Failed to fetch"))()).toEqual({
      ok: false,
      error: "Couldn't reach the dashboard. Try again.",
    });
  });

  it("puts up a notice when the session has ended, until something works again", async () => {
    expect(await failing(new Error(SIGNED_OUT))()).toEqual({ ok: false, error: SIGNED_OUT });
    expect(notices()).toEqual(["signed-out"]);

    await reachable(async () => ({ ok: true }))();
    expect(notices()).toEqual([]);
  });

  it("does the same when the action itself finds the session gone", async () => {
    await reachable(async () => ({ ok: false, error: SIGNED_OUT }))();

    expect(notices()).toEqual(["signed-out"]);
  });

  it("asks for a reload when the dashboard was updated since the page was opened", async () => {
    const gone = Object.assign(new Error("Server Action was not found"), {
      name: "UnrecognizedActionError",
    });

    expect(await failing(gone)()).toMatchObject({ ok: false });
    expect(notices()).toEqual(["outdated"]);
  });

  it("doesn't blame the connection for an error on the server", async () => {
    const onServer = Object.assign(new Error("An error occurred"), { digest: "123" });

    expect(await failing(onServer)()).toEqual({
      ok: false,
      error: "Something went wrong. Try again.",
    });
  });
});

describe("askServer", () => {
  const answering = (reply: () => Response | Promise<Response>) =>
    vi.stubGlobal("fetch", vi.fn(async () => reply()));

  it("hands over what the server says", async () => {
    answering(() => Response.json({ ok: true, changed: true }));

    expect(await askServer<{ changed: boolean }>("/api/sync/todoist")).toEqual({
      ok: true,
      error: null,
      signedOut: false,
      body: { ok: true, changed: true },
    });
  });

  it("keeps the reason, and what did work, when a sync half fails", async () => {
    answering(() =>
      Response.json({ ok: false, error: "Sriya: no access", changed: true }, { status: 500 }),
    );

    expect(await askServer<{ changed: boolean }>("/api/sync/gcal")).toMatchObject({
      ok: false,
      error: "Sriya: no access",
      body: { changed: true },
    });
  });

  it("has something to say when the server doesn't", async () => {
    answering(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    expect((await askServer("/api/sync/gcal")).error).toBe("The server answered with 502");

    answering(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await askServer("/api/sync/gcal")).toMatchObject({ ok: false, error: "No connection" });
  });

  it("keeps the notice about being signed out true", async () => {
    answering(() => Response.json({ error: "unauth" }, { status: 401 }));
    expect(await askServer("/api/sync/gcal")).toMatchObject({ ok: false, signedOut: true });
    expect(notices()).toEqual(["signed-out"]);

    // No connection says nothing about the session.
    answering(() => Promise.reject(new TypeError("Failed to fetch")));
    await askServer("/api/sync/gcal");
    expect(notices()).toEqual(["signed-out"]);

    answering(() => Response.json({ ok: true }));
    await askServer("/api/sync/gcal");
    expect(notices()).toEqual([]);
  });
});
