import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `auth(handler)` normally wraps the handler with session parsing. Handing the
 * handler straight back lets each case say exactly what Auth.js put on
 * `req.auth`, including the shapes it should never have put there.
 */
vi.mock("@/lib/auth", () => ({ auth: (handler: unknown) => handler }));

import proxy from "./proxy";

type Gate = (req: unknown) => Response | undefined;
const gate = proxy as unknown as Gate;

function visit(path: string, session: unknown, headers: Record<string, string> = {}) {
  return gate({
    nextUrl: new URL(path, "https://dashboard.test"),
    headers: new Headers(headers),
    auth: session,
  });
}

const signedIn = { user: { email: "me@example.com" }, expires: "2099-01-01T00:00:00.000Z" };

/** What Auth.js left on `req.auth` when it had no secret to verify a session with. */
const configurationError = {
  message: "There was a problem with the server configuration. Check the server logs for more information.",
};

function expectSignInRedirect(res: Response | undefined, from: string) {
  expect(res).toBeInstanceOf(Response);
  const location = new URL(res!.headers.get("location")!);
  expect(location.pathname).toBe("/sign-in");
  expect(location.searchParams.get("from")).toBe(from);
}

describe("proxy sign-in gate", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.stubEnv("SYNC_TRIGGER_SECRET", "trigger-secret");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lets a signed-in user through", () => {
    expect(visit("/", signedIn)).toBeUndefined();
    expect(visit("/api/sync/run", signedIn)).toBeUndefined();
  });

  it("sends a visitor with no session to sign in", () => {
    expectSignInRedirect(visit("/", null), "/");
  });

  // The hole this closes: the error object is truthy, so a plain `if (req.auth)`
  // waved everyone in as soon as AUTH_SECRET went missing.
  it("treats an Auth.js error in place of a session as signed out", () => {
    expectSignInRedirect(visit("/", configurationError), "/");
    expectSignInRedirect(visit("/api/sync/run", configurationError), "/api/sync/run");
  });

  it("treats a session without a user as signed out", () => {
    expectSignInRedirect(visit("/", { expires: signedIn.expires }), "/");
  });

  it.each(["/sign-in", "/api/auth/session", "/api/webhooks/todoist"])(
    "leaves %s reachable signed out",
    (path) => {
      expect(visit(path, null)).toBeUndefined();
    },
  );

  it.each(["cron-secret", "trigger-secret"])("lets a scheduler with %s reach the sync routes", (secret) => {
    expect(visit("/api/sync/run", null, { authorization: `Bearer ${secret}` })).toBeUndefined();
  });

  it("turns away a scheduler with the wrong secret", () => {
    expectSignInRedirect(
      visit("/api/sync/run", null, { authorization: "Bearer nope" }),
      "/api/sync/run",
    );
  });

  it("does not accept a scheduler secret anywhere else", () => {
    expectSignInRedirect(visit("/", null, { authorization: "Bearer cron-secret" }), "/");
  });

  it("does not accept an empty bearer when no secret is configured", () => {
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("SYNC_TRIGGER_SECRET", "");
    expectSignInRedirect(visit("/api/sync/run", null, { authorization: "Bearer " }), "/api/sync/run");
  });
});
