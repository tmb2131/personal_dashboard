/**
 * What runs with nobody watching: the schedules in `vercel.json` and the one on
 * GitHub. When these don't work, nothing shows it. The nightly reconcile never ran
 * for months, because Vercel called with GET and the route only knew POST. So these
 * tests are about being called, about failing out loud, and about the night when
 * two of them meet.
 */
import {
  auditTrail,
  cachedPage,
  cachedTask,
  day,
  dueOn,
  installSyncHarness,
  minutesPass,
  notion,
  notionWebhook,
  onNextRequest,
  seed,
  signOut,
  todoist,
  writesTo,
} from "@/test/sync-harness";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileSyncAction } from "@/app/actions";
import { loadDashboard } from "@/lib/dashboard-data";
import { db, schema } from "@/lib/db";
import * as reconcileRoute from "./reconcile/route";
import * as runRoute from "./run/route";

installSyncHarness();

const PATHS = {
  "/api/sync/run": runRoute,
  "/api/sync/reconcile": reconcileRoute,
} as Record<string, Record<string, unknown>>;

const CRON = "the-secret-that-vercel-sends";
const TRIGGER = "the-secret-that-github-sends";

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", CRON);
  vi.stubEnv("SYNC_TRIGGER_SECRET", TRIGGER);
});

async function call(
  route: { POST: (req: NextRequest) => Promise<Response> },
  secret: string | null = CRON,
) {
  const response = await route.POST(
    new NextRequest("https://dashboard.test/api/sync", {
      method: "POST",
      headers: secret === null ? {} : { authorization: `Bearer ${secret}` },
    }),
  );
  return { status: response.status, body: await response.json() };
}

const titled = (title: string) => ({ "Task name": { title: [{ text: { content: title } }] } });
const tasksCalled = (title: string) => [...todoist.tasks.values()].filter((t) => t.content === title);
const pagesCalled = (title: string) =>
  [...notion.pages.values()].filter((page) => page.properties["Task name"])
    .filter((page) => notion.page(page.id).title === title);
const reconciledAt = async () => (await loadDashboard()).meta.reconciledAt;

const PAINT = "page-buy-paint";
const seedPaint = () =>
  seed({
    tasks: [
      { id: "paint", content: "Buy paint", due: dueOn(day(3)) },
      { id: "other", content: "Something else" },
    ],
    pages: [{ id: PAINT, title: "Buy paint", date: { start: day(3) } }],
    links: [[PAINT, "paint"]],
  });

describe("the schedules", () => {
  type Schedule = { path: string; schedule: string; requestMethod?: string };
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    crons?: unknown;
    schedules: Record<string, Schedule>;
  };

  it("call routes that exist, the way those want to be called", () => {
    const calls = Object.values(vercel.schedules);
    expect(calls.map((c) => c.path).sort()).toEqual(Object.keys(PATHS).sort());
    for (const { path, requestMethod = "POST" } of calls) {
      expect(PATHS[path][requestMethod], `${requestMethod} ${path}`).toBeTypeOf("function");
    }
  });

  it("are not doubled by the cron jobs they replaced", () => {
    expect(vercel.crons).toBeUndefined();
  });

  it("call the same routes from GitHub", () => {
    const workflow = readFileSync(".github/workflows/background-sync.yml", "utf8");
    const paths = [...workflow.matchAll(/\$DASHBOARD(\/[\w/]+)/g)].map((match) => match[1]);
    expect(paths.sort()).toEqual(Object.keys(PATHS).sort());
  });
});

describe.each(Object.entries({ run: runRoute, reconcile: reconcileRoute }))(
  "/api/sync/%s",
  (_name, route) => {
    it("lets in either schedule, and nobody without its secret", async () => {
      await seedPaint();
      signOut();
      todoist.edit("paint", { content: "Buy blue paint" });

      for (const secret of [null, "", "a guess"]) {
        expect((await call(route, secret)).status).toBe(401);
      }
      expect((await cachedTask("paint")).content).toBe("Buy paint");

      expect((await call(route, CRON)).status).toBe(200);
      expect((await call(route, TRIGGER)).status).toBe(200);
      expect(notion.page(PAINT).title).toBe("Buy blue paint");
    });

    it.each([
      ["Notion", /^POST \/v1\/data_sources\/ds-todos\/query$/],
      ["Todoist", /^GET \/api\/v1\/projects$/],
    ])("says so when %s can't be read, and does the rest", async (source, request) => {
      await seedPaint();
      todoist.edit("other", { content: "Something new" });
      notion.addPage({ id: "page-new", title: "A new page" });
      onNextRequest(request, () => new Response("{}", { status: 401 }));

      const { status, body } = await call(route);

      expect(status).toBe(500);
      expect(body.ok).toBe(false);
      expect(body.error).toBeTruthy();
      if (source === "Notion") expect((await cachedTask("other")).content).toBe("Something new");
      else expect((await cachedPage("page-new")).title).toBe("A new page");
    });
  },
);

describe("a full sync", () => {
  it("passes on an edit in Notion whose webhook got lost", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint"));

    const { body } = await call(runRoute);

    expect(todoist.task("paint").content).toBe("Buy blue paint");
    expect(body.mirrored).toEqual({ toNotion: 0, toTodoist: 1 });
  });

  it("closes the task of a page that was deleted without the app hearing of it", async () => {
    await seedPaint();
    notion.pages.delete(PAINT);
    minutesPass(60);
    await call(runRoute);

    expect(todoist.task("paint").checked).toBe(true);
  });

  it("writes nothing when nothing has changed", async () => {
    await seedPaint();
    const { body } = await call(runRoute);

    expect(body.notion.changedPageIds).toEqual([]);
    expect(body.mirrored).toEqual({ toNotion: 0, toTodoist: 0 });
    expect([...writesTo("todoist"), ...writesTo("notion")]).toEqual([]);
  });

  it("keeps both edits when each app has one", async () => {
    await seedPaint();
    notion.edit(PAINT, titled("Buy blue paint"));
    todoist.edit("paint", { priority: 4 });
    await call(runRoute);

    expect(todoist.task("paint")).toMatchObject({ content: "Buy blue paint", priority: 4 });
    expect(notion.page(PAINT)).toMatchObject({ title: "Buy blue paint", priority: "High" });
  });
});

describe("the nightly reconcile", () => {
  it("carries across what was only typed into one app", async () => {
    await seed({
      tasks: [{ id: "flights", content: "Book flights" }],
      pages: [{ id: "page-visa", title: "Get a visa" }],
    });
    await call(reconcileRoute);

    expect(tasksCalled("Get a visa")).toHaveLength(1);
    expect(pagesCalled("Book flights")).toHaveLength(1);
  });

  it("is on the dashboard with the time it last finished", async () => {
    await seedPaint();
    expect(await reconciledAt()).toBeNull();

    await call(reconcileRoute);
    expect(await reconciledAt()).toEqual(new Date());
  });

  it("does not count when it could not read both apps", async () => {
    await seedPaint();
    onNextRequest(/^GET \/api\/v1\/projects$/, () => new Response("{}", { status: 401 }));
    await call(reconcileRoute);

    expect(await reconciledAt()).toBeNull();
  });

  it("clears out the audit log, but only what is over a month old", async () => {
    await seedPaint();
    await db.insert(schema.auditLog).values([
      { id: "old", source: "test", op: "old", ts: sql`now() - interval '31 days'` },
      { id: "recent", source: "test", op: "recent", ts: sql`now() - interval '29 days'` },
    ]);
    await call(reconcileRoute);

    const kept = (await auditTrail()).map((entry) => entry.id);
    expect(kept).toContain("recent");
    expect(kept).not.toContain("old");
  });
});

describe("two reconciles at once", () => {
  const seedUnlinked = () =>
    seed({
      tasks: [{ id: "flights", content: "Book flights" }],
      pages: [{ id: "page-visa", title: "Get a visa" }],
    });

  it("make each missing task only once", async () => {
    await seedUnlinked();
    // The nightly run, and the button in two tabs.
    const [night, ...pressed] = await Promise.all([
      call(reconcileRoute),
      reconcileSyncAction(),
      reconcileSyncAction(),
    ]);

    expect(night.status).toBe(200);
    // One of the three did it. The other two say why they didn't.
    const ran = [night.body.scanned !== undefined, ...pressed.map((result) => result.ok)];
    expect(ran.filter(Boolean)).toHaveLength(1);
    for (const result of pressed) if (!result.ok) expect(result.error).toBeNull();

    expect(tasksCalled("Get a visa")).toHaveLength(1);
    expect(pagesCalled("Book flights")).toHaveLength(1);
  });

  it("are possible again as soon as the first has finished, also if it failed", async () => {
    await seedUnlinked();
    expect(await reconcileSyncAction()).toMatchObject({ ok: true });
    expect(await reconcileSyncAction()).toMatchObject({ ok: true });

    // Trouble with Notion or Todoist ends up in the summary. This does throw.
    const broken = vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("The database is away");
    });
    expect(await reconcileSyncAction()).toEqual({ ok: false, error: "The database is away" });
    broken.mockRestore();
    expect(await reconcileSyncAction()).toMatchObject({ ok: true });
  });

  it("don't wait forever for one that was cut off", async () => {
    await seedUnlinked();
    await db.insert(schema.syncState).values({ source: "reconcile", lastIncrementalAt: new Date() });

    minutesPass(4);
    expect(await reconcileSyncAction()).toEqual({ ok: false, error: null });
    minutesPass(2);
    expect(await reconcileSyncAction()).toMatchObject({ ok: true });
  });
});

describe("a reconcile while Notion announces the same new page", () => {
  const viaReconcile = async () => void (await call(reconcileRoute));
  // The reconcile leaves a note here that there is no calendar, which is no matter.
  const viaWebhook = () => notionWebhook("page-visa", { allowErrors: true });

  it.each([
    ["the reconcile", viaReconcile, viaWebhook],
    ["the webhook", viaWebhook, viaReconcile],
  ])("makes one task of it when %s is first", async (_first, first, second) => {
    await seed({ pages: [{ id: "page-visa", title: "Get a visa" }] });
    onNextRequest(/^POST \/api\/v1\/tasks$/, () => {
      minutesPass(1);
      return second();
    });
    await first();

    expect(tasksCalled("Get a visa")).toHaveLength(1);
  });

  it("can try again right away when it did not work", async () => {
    await seed({ pages: [{ id: "page-visa", title: "Get a visa" }] });
    onNextRequest(/^POST \/api\/v1\/tasks$/, () => new Response("{}", { status: 400 }));
    expect(await reconcileSyncAction()).toMatchObject({ backfill: { created: 0 } });
    expect(await reconcileSyncAction()).toMatchObject({ backfill: { created: 1 } });
  });
});
