import { google, type calendar_v3 } from "googleapis";
import { and, eq, gt, lt, notInArray, sql } from "drizzle-orm";
import crypto from "node:crypto";
import { db, schema } from "@/lib/db";
import { incoming, incomingDiffers, takeIncoming } from "@/lib/db/upsert";
import { DEFAULT_CALENDAR_IDS, knownCalendar } from "@/lib/calendars";
import { parseDateOnlyLocal } from "@/lib/date-utils";
import { logAudit } from "@/lib/sync/audit";

export type AccessTokenSource = () => Promise<string | undefined>;
const WATCH_RENEW_MARGIN_MS = 48 * 60 * 60 * 1000;
const WATCH_ENSURE_LEASE_MS = 30 * 1000;
let watchEnsureLeaseUntil = 0;

export function calendarIds(): string[] {
  const configured = (process.env.GCAL_CALENDAR_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : [...DEFAULT_CALENDAR_IDS];
}

/**
 * Nothing to sync means something is misconfigured, never success. Throwing
 * turns the source indicator red with a retry link instead of letting a no-op
 * masquerade as a healthy sync.
 */
function assertCalendarsConfigured(calendars: string[]): void {
  if (calendars.length === 0) {
    throw new Error(
      "No Google calendars resolved — set GCAL_CALENDAR_IDS to a comma-separated list of calendar IDs",
    );
  }
}

export function gcalSyncSourceKey(calendarId: string) {
  return `gcal:${calendarId}`;
}

/** OAuth2 client using long-lived refresh token (cron + watch without user session). */
export function getOAuth2WithRefreshToken() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) return null;
  const auth = new google.auth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });
  return auth;
}

export async function getCalendarClientFromRefresh(): Promise<calendar_v3.Calendar | null> {
  const auth = getOAuth2WithRefreshToken();
  if (!auth) return null;
  return google.calendar({ version: "v3", auth });
}

/**
 * The server's own refresh token first. The access token in the session is
 * stored once, at sign-in, and never renewed, so it is dead for most of the
 * 30-day session. It only helps where no refresh token is configured.
 */
async function getCalendarClient(getAccessToken: AccessTokenSource): Promise<calendar_v3.Calendar> {
  const own = await getCalendarClientFromRefresh();
  if (own) return own;
  const accessToken = await getAccessToken();
  if (!accessToken) throw new Error("No Google Calendar credentials configured");
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.calendar({ version: "v3", auth });
}

/**
 * Google's wording for a revoked or expired token is just "invalid_grant", which
 * tells the reader nothing about what to do. Reconnecting is a manual step, and a
 * different one depending on whose token the server uses, so say which.
 */
export function describeGcalError(err: unknown): string {
  const message = (err as Error)?.message ?? String(err);
  const reconnect = process.env.GOOGLE_REFRESH_TOKEN
    ? "the server needs a new GOOGLE_REFRESH_TOKEN (see the README)"
    : "sign out and back in to reconnect Calendar";
  if (isRefreshCredentialError(err)) {
    return `Google access was revoked (${message}) — ${reconnect}`;
  }
  // Google also answers 403 when it is asked too often, which passes by itself.
  if ((err as { code?: number }).code === 403 && !/rate ?limit|quota/i.test(message)) {
    return `Calendar permission missing (${message}) — ${reconnect}`;
  }
  return message;
}

export function isRefreshCredentialError(err: unknown) {
  const e = err as {
    code?: number;
    message?: string;
    response?: { data?: { error?: string; error_description?: string } };
  };
  const apiErr = e.response?.data?.error;
  return (
    e.code === 401 ||
    apiErr === "invalid_grant" ||
    apiErr === "invalid_client" ||
    e.message?.toLowerCase().includes("invalid_grant") === true
  );
}

function windowRange(now: Date) {
  const timeMin = new Date(now);
  timeMin.setHours(0, 0, 0, 0);
  const timeMax = new Date(now);
  timeMax.setDate(timeMax.getDate() + 14);
  timeMax.setHours(23, 59, 59, 999);
  return { timeMin, timeMax };
}

function eventToRow(
  calendarId: string,
  e: calendar_v3.Schema$Event,
  now: Date,
):
  | {
      id: string;
      calendarId: string;
      eventId: string;
      summary: string | null;
      location: string | null;
      start: Date | null;
      end: Date | null;
      allDay: boolean;
      attendees: unknown[];
      status: string | null;
      htmlLink: string | null;
      raw: unknown;
      updatedAt: Date;
    }
  | null {
  if (!e.id || (!e.start?.dateTime && !e.start?.date)) return null;
  const allDay = !e.start?.dateTime;
  const start = e.start?.dateTime
    ? new Date(e.start.dateTime)
    : e.start?.date
      ? parseDateOnlyLocal(e.start.date)
      : null;
  const end = e.end?.dateTime
    ? new Date(e.end.dateTime)
    : e.end?.date
      ? parseDateOnlyLocal(e.end.date)
      : null;
  return {
    id: `${calendarId}::${e.id}`,
    calendarId,
    eventId: e.id,
    summary: e.summary ?? null,
    location: e.location ?? null,
    start,
    end,
    allDay,
    attendees: (e.attendees ?? []) as unknown[],
    status: e.status ?? null,
    htmlLink: e.htmlLink ?? null,
    raw: e as unknown,
    updatedAt: now,
  };
}

const events = schema.gcalEvents;

const EVENT_COLUMNS = {
  summary: events.summary,
  location: events.location,
  start: events.start,
  end: events.end,
  allDay: events.allDay,
  attendees: events.attendees,
  status: events.status,
  htmlLink: events.htmlLink,
};

/** Store events, and say how many of them are new or different. */
async function upsertEvents(rows: NonNullable<ReturnType<typeof eventToRow>>[]): Promise<number> {
  if (!rows.length) return 0;
  const written = await db
    .insert(events)
    .values(rows)
    .onConflictDoUpdate({
      target: events.id,
      set: takeIncoming({ ...EVENT_COLUMNS, raw: events.raw, updatedAt: events.updatedAt }),
      // An event gets a new etag with every change, also to what has no column
      // here, such as the link to the call.
      setWhere: sql`(${incomingDiffers(EVENT_COLUMNS)}
        OR ${events.raw}->>'etag' IS DISTINCT FROM ${incoming(events.raw)}->>'etag')`,
    })
    .returning({ id: events.id });
  return written.length;
}

export type CalendarSync = {
  events: number;
  changed: number;
  removed: number;
};

/**
 * Bring the stored events of one calendar in line with Google, from today to two
 * weeks ahead.
 *
 * Google can also answer with only what changed since last time. It doesn't do so
 * for a range of dates, though, and without one the range would never move along.
 * Asking for all of it costs one request, and only what differs is written.
 */
export async function syncCalendar(
  cal: calendar_v3.Calendar,
  calendarId: string,
  now = new Date(),
): Promise<CalendarSync> {
  try {
    return await syncWindow(cal, calendarId, now);
  } catch (e) {
    // Without this, a revoked token failed here every 30s for 78 days and left
    // nothing in audit_log to find.
    await logAudit({
      source: "gcal",
      op: isRefreshCredentialError(e) ? "window_auth_error" : "window_sync_error",
      payload: { calendarId },
      error: (e as Error).message,
    });
    throw e;
  }
}

async function syncWindow(
  cal: calendar_v3.Calendar,
  calendarId: string,
  now: Date,
): Promise<CalendarSync> {
  const { timeMin, timeMax } = windowRange(now);
  const listed: string[] = [];
  let changed = 0;
  let pageToken: string | undefined;

  do {
    const { data } = await cal.events.list({
      calendarId,
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 250,
      pageToken,
    });
    const rows = (data.items ?? [])
      .map((e) => eventToRow(calendarId, e, now))
      .filter((row) => row !== null);
    changed += await upsertEvents(rows);
    listed.push(...rows.map((row) => row.id));
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);

  // Google lists whatever overlaps the window, so anything else that is stored
  // for it was deleted or moved away.
  const removed = await db
    .delete(events)
    .where(
      and(
        eq(events.calendarId, calendarId),
        lt(events.start, timeMax),
        gt(sql`coalesce(${events.end}, ${events.start})`, timeMin),
        notInArray(events.id, listed),
      ),
    )
    .returning({ id: events.id });

  await db
    .insert(schema.syncState)
    .values({ source: gcalSyncSourceKey(calendarId), lastFullSyncAt: now })
    .onConflictDoUpdate({ target: schema.syncState.source, set: { lastFullSyncAt: now } });

  return { events: listed.length, changed, removed: removed.length };
}

export type GcalSyncResult = {
  ok: boolean;
  error?: string;
  calendars: number;
  events: number;
  /** Whether anything on the dashboard may look different now. */
  changed: boolean;
};

/** Sync every calendar. One that fails doesn't keep the others from arriving. */
export async function syncGcal(getAccessToken: AccessTokenSource): Promise<GcalSyncResult> {
  const calendars = calendarIds();
  assertCalendarsConfigured(calendars);
  const cal = await getCalendarClient(getAccessToken);

  const now = new Date();
  const results = await Promise.allSettled(calendars.map((id) => syncCalendar(cal, id, now)));
  const synced = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const failures = results.flatMap((r, i) =>
    r.status === "rejected" ? [{ calendarId: calendars[i], error: describeGcalError(r.reason) }] : [],
  );

  // When all of them fail, the cause is not in any one calendar.
  const describe = ({ calendarId, error }: (typeof failures)[number]) =>
    synced.length ? `${knownCalendar(calendarId)?.name ?? calendarId}: ${error}` : error;

  return {
    ok: failures.length === 0,
    ...(failures.length ? { error: describe(failures[0]) } : {}),
    calendars: calendars.length,
    events: synced.reduce((sum, r) => sum + r.events, 0),
    changed: synced.some((r) => r.changed > 0 || r.removed > 0),
  };
}

/** Register push notifications for one calendar (watch channel). */
export async function registerGcalWatch(cal: calendar_v3.Calendar, calendarId: string) {
  const baseUrl = process.env.APP_URL ?? process.env.VERCEL_URL;
  if (!baseUrl) throw new Error("APP_URL or VERCEL_URL required for calendar watch");
  const address = baseUrl.startsWith("http") ? baseUrl : `https://${baseUrl}`;
  const channelId = crypto.randomUUID();
  const resp = await cal.events.watch({
    calendarId,
    requestBody: {
      id: channelId,
      type: "web_hook",
      address: `${address.replace(/\/$/u, "")}/api/webhooks/gcal`,
    },
  });

  const d = resp.data;
  const expMs = d.expiration ? Number(d.expiration) : 0;
  const sourceKey = gcalSyncSourceKey(calendarId);
  const expires = expMs ? new Date(expMs) : null;

  await db
    .insert(schema.syncState)
    .values({
      source: sourceKey,
      channelId: d.id ?? channelId,
      resourceId: d.resourceId ?? null,
      channelExpiresAt: expires,
    })
    .onConflictDoUpdate({
      target: schema.syncState.source,
      set: {
        channelId: d.id ?? channelId,
        resourceId: d.resourceId ?? null,
        channelExpiresAt: expires,
      },
    });

  await logAudit({
    source: "gcal",
    op: "watch_registered",
    payload: { calendarId, channelId: d.id, expires: expires?.toISOString() },
  });

  return { channelId: d.id, resourceId: d.resourceId, expiration: expires };
}

/** Stop an existing watch channel before replacing it. */
export async function stopGcalWatch(cal: calendar_v3.Calendar, channelId: string, resourceId: string) {
  await cal.channels.stop({
    requestBody: { id: channelId, resourceId },
  });
}

export async function ensureGcalWatchesHealthy() {
  const nowMs = Date.now();
  if (watchEnsureLeaseUntil > nowMs) {
    return { renewed: 0, skipped: calendarIds().length, skippedByLease: true };
  }
  watchEnsureLeaseUntil = nowMs + WATCH_ENSURE_LEASE_MS;
  try {
    const cal = await getCalendarClientFromRefresh();
    if (!cal) {
      await logAudit({ source: "gcal", op: "watch_health_skip", error: "no oauth refresh" });
      return { renewed: 0, skipped: calendarIds().length, skippedByLease: false };
    }

    const soon = Date.now() + WATCH_RENEW_MARGIN_MS;
    let renewed = 0;

    for (const calendarId of calendarIds()) {
      const sourceKey = gcalSyncSourceKey(calendarId);
      const [row] = await db
        .select()
        .from(schema.syncState)
        .where(eq(schema.syncState.source, sourceKey));
      const exp = row?.channelExpiresAt?.getTime() ?? 0;
      if (exp > soon && row?.channelId && row?.resourceId) {
        continue;
      }

      if (row?.channelId && row?.resourceId) {
        try {
          await stopGcalWatch(cal, row.channelId, row.resourceId);
        } catch {
          /* channel may already be gone */
        }
      }

      await registerGcalWatch(cal, calendarId);
      renewed++;
    }

    return { renewed, skipped: calendarIds().length - renewed, skippedByLease: false };
  } catch (e) {
    // Clear the lease only on failure, so the next caller retries immediately.
    // Clearing it in `finally` defeated the lease entirely — it never held.
    watchEnsureLeaseUntil = 0;
    if (isRefreshCredentialError(e)) {
      await logAudit({
        source: "gcal",
        op: "watch_health_auth_error",
        error: (e as Error).message,
      });
    }
    throw e;
  }
}
