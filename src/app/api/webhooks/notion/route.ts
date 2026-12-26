import { NextResponse, type NextRequest } from "next/server";
import { after } from "next/server";
import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { secretsMatch } from "@/lib/secrets";
import { logAudit } from "@/lib/sync/audit";
import { adoptExactTitleMatches } from "@/lib/sync/link-adoption";
import { createMissingTodoistMirrors } from "@/lib/sync/mirror-backfill";
import { mirrorTodoistFromNotion } from "@/lib/sync/orchestrator";
import { syncNotion, syncNotionEntitiesByIds } from "@/lib/sync/notion";
import { reconcileNotionSyncResult } from "@/lib/sync/notion-reconcile";
import { unlinkedNotionTasks } from "@/lib/sync/unlinked";
import {
  MAX_WEBHOOK_BODY_BYTES,
  collectNotionEventIdsFromPayload,
  collectNotionPageIdsFromPayload,
  isProductionRuntime,
  webhookFingerprint,
} from "@/lib/sync/webhook-utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Anyone can call this address, so nothing goes to the database until the signature
 * has been checked. What is refused before that only reaches the server log.
 */
export async function POST(req: NextRequest) {
  const body = await req.text();
  if (body.length > MAX_WEBHOOK_BODY_BYTES) {
    return NextResponse.json({ error: "payload too large" }, { status: 413 });
  }

  let json: Record<string, unknown>;
  try {
    json = JSON.parse(body) as Record<string, unknown>;
  } catch {
    console.warn("[notion-webhook] refused: not JSON");
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  // Verification handshake runs before signature enforcement: at setup time
  // the signing secret doesn't exist yet, and the handshake request has no
  // signature header to verify.
  if (json.verification_token && typeof json.verification_token === "string") {
    console.log("[notion-webhook] verification_token:", json.verification_token);
    return NextResponse.json({ verification_token: json.verification_token });
  }

  const secret = process.env.NOTION_WEBHOOK_SECRET;
  if (!secret && isProductionRuntime()) {
    console.error("[notion-webhook] refused: NOTION_WEBHOOK_SECRET is not set");
    return NextResponse.json({ error: "webhook secret is required in production" }, { status: 503 });
  }
  if (secret) {
    const sig = req.headers.get("x-notion-signature") ?? "";
    const expected = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
    if (!secretsMatch(sig, expected)) {
      console.warn("[notion-webhook] refused: wrong signature");
      return NextResponse.json({ error: "invalid signature" }, { status: 401 });
    }
  }

  const pageIds = collectNotionPageIdsFromPayload(json);
  const eventIds = collectNotionEventIdsFromPayload(json);
  const fingerprint = webhookFingerprint(body);
  const [existing] = await db
    .select({ id: schema.auditLog.id })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.source, "webhook-notion"),
        eq(schema.auditLog.op, "event_received"),
        sql`payload->>'fingerprint' = ${fingerprint}`,
        sql`coalesce(payload->>'eventId', '') = ${eventIds[0] ?? ""}`,
        sql`${schema.auditLog.ts} > now() - interval '30 minutes'`,
      ),
    )
    .limit(1);
  if (existing) {
    await logAudit({
      source: "webhook-notion",
      op: "duplicate_ignored",
      payload: { fingerprint, eventIds, pageIds },
    });
    return NextResponse.json({ ok: true });
  }

  await logAudit({
    source: "webhook-notion",
    op: "event_received",
    payload: { fingerprint, eventId: eventIds[0] ?? null, eventIds, pageIds },
  });

  // `after()` runs the callback after the response ships but keeps the function
  // alive via Vercel's `waitUntil` — replaces the old fire-and-forget pattern that
  // could be cut off mid-flight.
  after(() => runNotionWebhookWork({ pageIds, eventIds, fingerprint }));

  return NextResponse.json({ ok: true });
}

async function runNotionWebhookWork({
  pageIds,
  eventIds,
  fingerprint,
}: {
  pageIds: string[];
  eventIds: string[];
  fingerprint: string;
}) {
  const limitedPageIds = pageIds.slice(0, 40);
  await logAudit({
    source: "webhook-notion",
    op: "processing_started",
    payload: {
      fingerprint,
      eventId: eventIds[0] ?? null,
      eventIds,
      pageIds: limitedPageIds,
      droppedPageIds: Math.max(pageIds.length - limitedPageIds.length, 0),
    },
  });

  // No token → nothing meaningful we can do. Skip the full-sync fallback.
  if (!process.env.NOTION_TOKEN) {
    await logAudit({
      source: "webhook-notion",
      op: "skipped_no_token",
      payload: { fingerprint, eventId: eventIds[0] ?? null, pageIds: limitedPageIds },
    });
    return;
  }

  try {
    if (limitedPageIds.length) {
      const result = await syncNotionEntitiesByIds(limitedPageIds);
      for (const id of limitedPageIds) {
        try {
          await mirrorTodoistFromNotion(id);
        } catch (e) {
          await logAudit({
            source: "webhook-notion",
            op: "mirror_error",
            payload: { id, fingerprint, eventId: eventIds[0] ?? null },
            error: (e as Error).message,
          });
        }
      }
      // `mirrorTodoistFromNotion` is a no-op for a page with no `task_links` row,
      // which is every task newly typed into Notion. Run the reconcile's
      // create path for just these pages so Todoist hears about them now.
      try {
        const unlinked = await unlinkedNotionTasks(limitedPageIds);
        if (unlinked.length) {
          await adoptExactTitleMatches();
          const created = await createMissingTodoistMirrors({
            onlyPageIds: unlinked.map((page) => page.id),
          });
          if (created.created || created.errors.length || created.error) {
            await logAudit({
              source: "webhook-notion",
              op: "mirror_created",
              payload: { fingerprint, eventId: eventIds[0] ?? null, ...created },
              error: created.error,
            });
          }
        }
      } catch (e) {
        await logAudit({
          source: "webhook-notion",
          op: "mirror_create_error",
          payload: { fingerprint, eventId: eventIds[0] ?? null, pageIds: limitedPageIds },
          error: (e as Error).message,
        });
      }
      await logAudit({
        source: "webhook-notion",
        op: "incremental",
        payload: {
          pageIds: limitedPageIds,
          fingerprint,
          eventId: eventIds[0] ?? null,
          todos: result.todos,
          categories: result.categories,
          perPageErrors: result.errors,
        },
      });
    } else {
      // Structural event with no page IDs — fall back to a full sync to pick up the change.
      await reconcileNotionSyncResult(await syncNotion(), "webhook-notion");
      await logAudit({
        source: "webhook-notion",
        op: "full_sync_fallback",
        payload: { fingerprint, eventId: eventIds[0] ?? null },
      });
    }
  } catch (e) {
    // syncNotionEntitiesByIds swallows per-page errors, so reaching here means a
    // catastrophic failure (DB, auth, etc.). Only then do we try a full re-pull.
    const err = (e as Error).message;
    await logAudit({
      source: "webhook-notion",
      op: "incremental_error",
      payload: { fingerprint, eventId: eventIds[0] ?? null, pageIds: limitedPageIds },
      error: err,
    });
    if (limitedPageIds.length === 0) {
      try {
        await reconcileNotionSyncResult(await syncNotion(), "webhook-notion");
        await logAudit({
          source: "webhook-notion",
          op: "full_sync_recover",
          payload: { fingerprint, eventId: eventIds[0] ?? null },
        });
      } catch (e2) {
        await logAudit({
          source: "webhook-notion",
          op: "full_sync_failed",
          payload: { fingerprint, eventId: eventIds[0] ?? null },
          error: (e2 as Error).message,
        });
      }
    }
  }
}
