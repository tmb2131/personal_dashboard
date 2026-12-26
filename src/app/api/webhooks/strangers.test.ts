/**
 * The webhook addresses are open to the whole internet. What comes in without a
 * valid signature must not set anything in motion, nor leave a row behind: each one
 * would wake the database and fill it.
 */
import {
  auditTrail,
  cachedTask,
  installSyncHarness,
  notion,
  seed,
  todoist,
  writesTo,
} from "@/test/sync-harness";
import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as gcal } from "./gcal/route";
import { POST as notionRoute } from "./notion/route";
import { POST as todoistRoute } from "./todoist/route";

installSyncHarness();

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await seed({
    tasks: [{ id: "paint", content: "Buy paint" }],
    pages: [{ id: "page-paint", title: "Buy paint" }],
    links: [["page-paint", "paint"]],
  });
  todoist.edit("paint", { content: "Buy blue paint" });
  notion.edit("page-paint", { Status: { status: { name: "Done" } } });
});

const post = (
  route: (req: NextRequest) => Promise<Response>,
  body: string,
  headers: Record<string, string> = {},
) => route(new NextRequest("https://dashboard.test/webhook", { method: "POST", body, headers }));

async function expectNothingHappened() {
  expect(await auditTrail()).toEqual([]);
  expect([...writesTo("todoist"), ...writesTo("notion")]).toEqual([]);
  expect((await cachedTask("paint")).content).toBe("Buy paint");
}

const EVENTS = {
  Notion: {
    route: notionRoute,
    header: "x-notion-signature",
    secret: "NOTION_WEBHOOK_SECRET",
    body: JSON.stringify({ id: "event", entity: { id: "page-paint", type: "page" } }),
    sign: (body: string, key: string) =>
      `sha256=${crypto.createHmac("sha256", key).update(body).digest("hex")}`,
  },
  Todoist: {
    route: todoistRoute,
    header: "x-todoist-hmac-sha256",
    secret: "TODOIST_WEBHOOK_SECRET",
    body: JSON.stringify({ event_name: "item:deleted", event_data: { id: "paint" } }),
    sign: (body: string, key: string) =>
      crypto.createHmac("sha256", key).update(body).digest("base64"),
  },
};

describe.each(Object.entries(EVENTS))("a request that is not from %s", (_app, event) => {
  it.each([
    ["has no signature", {}],
    ["has an empty signature", { [event.header]: "" }],
    ["is signed with another secret", { [event.header]: event.sign(event.body, "a guess") }],
    [
      "has the signature of another request",
      { [event.header]: event.sign(`${event.body} `, process.env[event.secret]!) },
    ],
  ])("is refused when it %s", async (_reason, headers) => {
    expect((await post(event.route, event.body, headers)).status).toBe(401);
    await expectNothingHappened();
  });

  it("is refused when it is not even JSON", async () => {
    expect((await post(event.route, "<html>")).status).toBeGreaterThanOrEqual(400);
    await expectNothingHappened();
  });

  it("is refused in production when there is no secret to check it with", async () => {
    vi.stubEnv(event.secret, "");
    vi.stubEnv("NODE_ENV", "production");
    expect((await post(event.route, event.body)).status).toBe(503);
    await expectNothingHappened();
  });
});

describe("a calendar notice for a channel that is not ours", () => {
  it("is ignored", async () => {
    const headers = { "x-goog-channel-id": "a guess", "x-goog-resource-state": "exists" };
    expect((await post(gcal, "", headers)).status).toBe(200);
    await expectNothingHappened();
  });
});
