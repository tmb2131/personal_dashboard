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
vi.mock("./_panels/auto-todoist-sync", () => ({ AutoTodoistSync: () => null }));
vi.mock("./_panels/dashboard-client", () => ({ DashboardClient: () => null }));
vi.mock("./_panels/hero-header", () => ({ HeroHeader: () => null }));
vi.mock("./_panels/manual-sync-button", () => ({ ManualSyncButton: () => null }));
vi.mock("./_panels/sync-status-context", () => ({ SyncStatusProvider: () => null }));
vi.mock("./_panels/today-recurring-tasks-context", () => ({
  TodayRecurringTasksProvider: () => null,
}));

import DashboardPage from "./page";

/**
 * The page checks the session itself rather than trusting `src/proxy.ts` to have
 * done it. That gate has been bypassable in past Next.js versions, and it is the
 * only thing standing between a visitor and every task and calendar entry here.
 */
describe("DashboardPage sign-in check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadDashboardSafe.mockResolvedValue({ data: { isEmpty: false }, error: null });
  });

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
    mocks.auth.mockResolvedValue({ user: { email: "me@example.com" } });

    const page = await DashboardPage();

    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.loadDashboardSafe).toHaveBeenCalledOnce();
    expect(page?.props.data).toEqual({ isEmpty: false });
  });
});
