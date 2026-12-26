/**
 * Runs the real sync code (webhook routes, server actions, mirrors, SQL)
 * against in-memory stand-ins for Todoist and Notion and a throwaway Postgres.
 *
 * The bugs worth catching here live between the pieces: a write that is right
 * on its own and undone by the next step. Mocking the pieces would hide exactly
 * that, so only the edges are replaced: the two APIs, the database connection,
 * and the few Next.js calls that need a running server.
 *
 * Import this first in a test file, ahead of any app module.
 */
import "./env";
import crypto from "node:crypto";
import { eq, getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { db, schema } from "@/lib/db";
import { hashForPair } from "@/lib/sync/link-record";
import { insertTaskLinkForPair, recordInStep } from "@/lib/sync/orchestrator";
import { syncNotion } from "@/lib/sync/notion";
import { syncTodoist } from "@/lib/sync/todoist";
import { reconcileTodoistSyncResult } from "@/lib/sync/todoist-reconcile";
import { POST as notionWebhookRoute } from "@/app/api/webhooks/notion/route";
import { POST as todoistWebhookRoute } from "@/app/api/webhooks/todoist/route";
import { FakeNotion, type PageSeed } from "./fake-notion";
import { FakeTodoist, type FakeDue, type TaskSeed } from "./fake-todoist";

const deferred = vi.hoisted(() => ({ work: [] as Promise<unknown>[] }));
const database = vi.hoisted(() => ({ rowsRead: 0 }));

// The app talks to Neon over HTTP. Same Drizzle queries, same Postgres SQL, run
// in-process instead.
vi.mock("drizzle-orm/neon-http", async () => {
  const [{ drizzle }, { PGlite }] = await Promise.all([
    import("drizzle-orm/pglite"),
    import("@electric-sql/pglite"),
  ]);
  class CountingPGlite extends PGlite {
    override async query<T>(...args: Parameters<InstanceType<typeof PGlite>["query"]>) {
      const result = await super.query<T>(...args);
      database.rowsRead += result.rows.length;
      return result;
    }
  }
  return {
    drizzle: (_connection: unknown, config: { schema: Record<string, unknown> }) =>
      drizzle({ client: new CountingPGlite(), schema: config.schema }),
  };
});

/** How many rows the database sends back while `run` runs. */
export async function rowsReadBy(run: () => Promise<unknown>) {
  const before = database.rowsRead;
  await run();
  return database.rowsRead - before;
}

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

// `after()` runs work once the response has gone out. Collect it so a test can
// wait for the work to finish.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => unknown) => {
    deferred.work.push(Promise.resolve().then(work));
  },
}));

const visitor = vi.hoisted(() => ({ signedIn: true }));

vi.mock("@/lib/auth", () => ({
  auth: async () => (visitor.signedIn ? { user: { email: "me@example.com" } } : null),
  getGoogleAccessToken: async () => undefined,
}));

/** For the rest of the test, requests come from somebody without a session. */
export function signOut() {
  visitor.signedIn = false;
}

// ---------- The two APIs ----------

export const todoist = new FakeTodoist();
export const notion = new FakeNotion();

type LoggedRequest = { api: "todoist" | "notion"; method: string; path: string; body: Record<string, unknown> };
const requests: LoggedRequest[] = [];

type Interceptor = {
  match: RegExp;
  run: () => Promise<Response | void> | Response | void;
};
const interceptors: Interceptor[] = [];

/**
 * Run something just before the next request matching `match` (tested against
 * `"METHOD /path"`) is answered: another webhook arriving halfway through, or a
 * failure, by returning a `Response` to send instead.
 */
export function onNextRequest(match: RegExp, run: Interceptor["run"]) {
  interceptors.push({ match, run });
}

function parseBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (!body) return {};
  if (body instanceof URLSearchParams) return Object.fromEntries(body);
  if (typeof body !== "string") throw new Error("The fake APIs only read text bodies");
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    return Object.fromEntries(new URLSearchParams(body));
  }
}

const APIS = {
  "api.todoist.com": { name: "todoist", server: todoist },
  "api.notion.com": { name: "notion", server: notion },
} as const;

vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const api = APIS[url.hostname as keyof typeof APIS];
  if (!api) throw new Error(`A sync test tried to reach ${url.hostname}`);

  const method = (init?.method ?? "GET").toUpperCase();
  const request = { method, path: url.pathname, query: url.searchParams, body: parseBody(init?.body) };
  requests.push({ api: api.name, method, path: url.pathname, body: request.body });

  const at = interceptors.findIndex(({ match }) => match.test(`${method} ${url.pathname}`));
  if (at !== -1) {
    const [interceptor] = interceptors.splice(at, 1);
    const response = await interceptor.run();
    if (response) return response;
  }
  return api.server.handle(request);
});

/** Everything the app changed in one of the apps since the last `seed` or `forgetWrites`. */
export function writesTo(api: "todoist" | "notion") {
  return requests.filter(
    (r) => r.api === api && r.method !== "GET" && !(api === "notion" && r.path.endsWith("/query")),
  );
}

export function forgetWrites() {
  requests.length = 0;
}

// ---------- Clock ----------

/** Wednesday 5 August 2026, 10:00 in London, which is 09:00 UTC. */
const START = new Date("2026-08-05T09:00:00.000Z");

/** Move the clock on, so that whichever side is edited next is the newer one. */
export function minutesPass(minutes = 5) {
  vi.setSystemTime(Date.now() + minutes * 60_000);
}

/** `YYYY-MM-DD`, counted from the Wednesday the tests start on. */
export function day(offset = 0): string {
  const date = new Date(START);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export const dueOn = (date: string): FakeDue => ({
  date,
  timezone: null,
  string: date,
  lang: "en",
  is_recurring: false,
});

/** A "floating" time, which is what typing "tomorrow 3pm" into Todoist creates. */
export const dueAt = (date: string, time: string): FakeDue => ({
  ...dueOn(`${date}T${time}:00`),
  string: `${date} ${time}`,
});

export const repeats = (rule: string, date: string, time?: string): FakeDue => ({
  ...(time ? dueAt(date, time) : dueOn(date)),
  string: rule,
  is_recurring: true,
});

// ---------- Setting up and driving a scenario ----------

/** The Notion project that seeded tasks sit under unless they say otherwise. */
export const PROJECT_PAGE = "project-launch";

export async function seed({
  tasks = [],
  pages = [],
  links = [],
}: {
  tasks?: TaskSeed[];
  pages?: PageSeed[];
  /** `[notionPageId, todoistTaskId]` pairs that are already linked and in sync. */
  links?: [string, string][];
}) {
  todoist.addProject("inbox", "Inbox", true);
  todoist.addProject("todoist-notion", "Notion");
  todoist.addProject("todoist-home", "Home");
  notion.addCategory("category-work", "Work");
  notion.addPage({ id: PROJECT_PAGE, title: "Launch", category: "category-work" });
  for (const task of tasks) todoist.addTask(task);
  for (const page of pages) notion.addPage({ parent: PROJECT_PAGE, ...page });

  await syncTodoist();
  await syncNotion();
  for (const [pageId, taskId] of links) {
    await insertTaskLinkForPair(pageId, taskId);
    await linkRecord(pageId, "now");
  }

  minutesPass();
  forgetWrites();
}

/** The app's own copy of a task, which is what the dashboard draws. */
export async function cachedTask(id: string) {
  const [row] = await db.select().from(schema.todoistTasks).where(eq(schema.todoistTasks.id, id));
  return row;
}

export async function cachedPage(id: string) {
  const [row] = await db.select().from(schema.notionPages).where(eq(schema.notionPages.id, id));
  return row;
}

/** The link of a page, and optionally record its two sides as in step the way they are now. */
export async function linkRecord(notionPageId: string, record?: "now") {
  const where = eq(schema.taskLinks.notionPageId, notionPageId);
  const [link] = await db.select().from(schema.taskLinks).where(where);
  if (record) {
    const [page, task] = [await cachedPage(link.notionPageId), await cachedTask(link.todoistTaskId)];
    await recordInStep(link.id, { page, task });
  }
  return link;
}

/** Give a link the single hash that links had before each field was recorded. */
export async function recordTheOldWay(notionPageId: string) {
  const link = await linkRecord(notionPageId);
  const page = await cachedPage(link.notionPageId);
  const task = await cachedTask(link.todoistTaskId);
  await db
    .update(schema.taskLinks)
    .set({ lastSyncHash: hashForPair(page, task) })
    .where(eq(schema.taskLinks.id, link.id));
}

/** What the open dashboard does every 30 seconds. */
export async function pollTodoist() {
  return reconcileTodoistSyncResult(await syncTodoist(), "test-poll");
}

let deliveries = 0;

async function finishDeferredWork() {
  while (deferred.work.length) await Promise.all(deferred.work.splice(0));
}

export async function auditTrail() {
  return db.select().from(schema.auditLog).orderBy(schema.auditLog.ts);
}

/**
 * The webhook routes answer 200 and record any failure in the audit log, so a
 * scenario that quietly errored would otherwise look like one that did nothing.
 */
async function failOnAuditedErrors() {
  const failed = (await auditTrail()).filter((entry) => entry.error);
  if (failed.length) {
    throw new Error(
      `Webhook work failed: ${failed.map((entry) => `${entry.op}: ${entry.error}`).join("; ")}`,
    );
  }
}

type DeliveryOptions = {
  /** For scenarios where one step is meant to fail. */
  allowErrors?: boolean;
  /** What the event says besides which page or task it is about. */
  data?: Record<string, unknown>;
};

async function deliver(
  route: (req: NextRequest) => Promise<Response>,
  headers: (body: string) => Record<string, string>,
  payload: Record<string, unknown>,
  { allowErrors = false }: DeliveryOptions = {},
) {
  const body = JSON.stringify(payload);
  const response = await route(
    new NextRequest("https://dashboard.test/api/webhooks/test", {
      method: "POST",
      body,
      headers: headers(body),
    }),
  );
  if (response.status !== 200) throw new Error(`Webhook refused: ${response.status}`);
  await finishDeferredWork();
  if (!allowErrors) await failOnAuditedErrors();
}

/** Todoist telling the app about a change, signed the way Todoist signs it. */
export async function todoistWebhook(event: string, taskId: string, options?: DeliveryOptions) {
  await deliver(
    todoistWebhookRoute,
    (body) => ({
      "x-todoist-hmac-sha256": crypto
        .createHmac("sha256", process.env.TODOIST_WEBHOOK_SECRET!)
        .update(body)
        .digest("base64"),
    }),
    { event_name: event, delivery: ++deliveries, event_data: { id: taskId, ...options?.data } },
    options,
  );
}

/** Notion telling the app that a page changed, signed the way Notion signs it. */
export async function notionWebhook(pageId: string, options?: DeliveryOptions) {
  await deliver(
    notionWebhookRoute,
    (body) => ({
      "x-notion-signature": `sha256=${crypto
        .createHmac("sha256", process.env.NOTION_WEBHOOK_SECRET!)
        .update(body)
        .digest("hex")}`,
    }),
    {
      id: `notion-event-${++deliveries}`,
      type: "page.properties_updated",
      entity: { id: pageId, type: "page" },
      data: options?.data ?? {},
    },
    options,
  );
}

const tableNames = Object.values(schema as Record<string, unknown>).flatMap((value) =>
  is(value, PgTable) ? [getTableName(value)] : [],
);

/** Call once at the top of a test file. */
export function installSyncHarness() {
  beforeAll(async () => {
    if (new Date("2026-08-05T19:00:00").getUTCHours() !== 18) {
      throw new Error("These tests need the process to run on London time");
    }
    const { generateDrizzleJson, generateMigration } = await import("drizzle-kit/api");
    const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
    for (const statement of statements) await db.execute(sql.raw(statement));
  }, 60_000);

  beforeEach(async () => {
    // Only the date is faked. Real timers keep the API clients' timeouts honest.
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    todoist.reset();
    notion.reset();
    visitor.signedIn = true;
    interceptors.length = 0;
    forgetWrites();
    await db.execute(sql.raw(`truncate ${tableNames.map((name) => `"${name}"`).join(", ")}`));
  });

  afterAll(() => {
    vi.useRealTimers();
  });
}
