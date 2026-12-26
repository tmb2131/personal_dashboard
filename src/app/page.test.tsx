import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  loadDashboardSafe: vi.fn(),
  redirect: vi.fn((url: string): never => {
    // Next's own redirect works by throwing, which is what stops the render.
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/dashboard-data", () => ({ loadDashboardSafe: mocks.loadDashboardSafe }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [
      { name: "__Secure-authjs.session-token", value: "secret" },
      { name: "dashboard-active-view", value: "today" },
    ],
  }),
}));
vi.mock("./_panels/dashboard-client", () => ({ DashboardClient: () => null }));
vi.mock("./_panels/database-problem", () => ({
  DatabaseUnreachable: () => null,
  SetupNeeded: () => null,
}));

import { DashboardClient } from "./_panels/dashboard-client";
import { DatabaseUnreachable, SetupNeeded } from "./_panels/database-problem";
import DashboardPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ user: { email: "me@example.com" } });
  mocks.loadDashboardSafe.mockResolvedValue({ data: { isEmpty: false } });
});

/**
 * The page checks the session itself rather than trusting `src/proxy.ts` to have
 * done it. That gate has been bypassable in past Next.js versions, and it is the
 * only thing standing between a visitor and every task and calendar entry here.
 */
describe("DashboardPage sign-in check", () => {
  it.each([
    ["no session", null],
    ["an Auth.js error in place of a session", { message: "There was a problem" }],
    ["a session without a user", { expires: "2099-01-01T00:00:00.000Z" }],
  ])("redirects to sign-in and loads nothing with %s", async (_label, session) => {
    mocks.auth.mockResolvedValue(session);

    await expect(DashboardPage()).rejects.toThrow("redirect:/sign-in");
    expect(mocks.loadDashboardSafe).not.toHaveBeenCalled();
  });

  it("loads the dashboard for a signed-in user", async () => {
    const page = await DashboardPage();

    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.loadDashboardSafe).toHaveBeenCalledOnce();
    expect(page.type).toBe(DashboardClient);
    expect(page.props).toMatchObject({ data: { isEmpty: false } });
  });
});

describe("DashboardPage", () => {
  it("hands over how the dashboard was left, and no other cookie", async () => {
    const page = await DashboardPage();

    expect(page.props).toMatchObject({ savedState: { "dashboard-active-view": "today" } });
    expect(JSON.stringify(page.props)).not.toContain("secret");
  });

  it("asks for setup when the database isn't there, and is patient when it doesn't answer", async () => {
    mocks.loadDashboardSafe.mockResolvedValue({
      data: null,
      error: "DATABASE_URL missing",
      needsSetup: true,
    });
    expect((await DashboardPage()).type).toBe(SetupNeeded);

    mocks.loadDashboardSafe.mockResolvedValue({
      data: null,
      error: "fetch failed",
      needsSetup: false,
    });
    expect((await DashboardPage()).type).toBe(DatabaseUnreachable);
  });
});
