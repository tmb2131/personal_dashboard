# Personal Dashboard

One calm page that brings together Notion (projects, tasks, travel, life areas), Todoist (recurring/one-off doing), and Google Calendar (Tom + Sriya). Two-way syncs Notion tasks ↔ Todoist tasks so they stay in lockstep.

## Stack

- **Next.js 16** App Router · TypeScript · Tailwind v4 · Geist
- **Neon Postgres** + **Drizzle ORM** (synced cache of all three sources)
- **Auth.js v5** with Google + email allowlist
- **Signed webhook routes** for fan-in
- `@notionhq/client` · `@doist/todoist-sdk` · `googleapis`

## What's done (M0–M6)

- Project scaffold, Drizzle schema, Auth.js with Google + email allowlist.
- Notion sync (To-Dos + Categories) → Postgres (full + incremental page upserts for webhooks).
- Google Calendar sync (Tom + Sriya, today and the next 14 days) → Postgres; **push watches** + `/api/webhooks/gcal`, renewed by every full sync before they end.
- Todoist sync (tasks + projects) → Postgres (full + targeted task upserts for webhooks).
- Linking model: `task_links`, one row per pair of a Notion page and a Todoist task.
- **Reconcile** (every night, or the dashboard button) is the "make both apps agree" button. It refreshes the Notion and Todoist caches, then runs five passes:
  1. **Adopt** — an unlinked Notion sub-task and an unlinked Todoist task that share a title *one-for-one* get the `task_links` row they were always missing, and are merged: what one side left blank is filled in from the other, and where both are filled in and disagree the newer one wins. Two rows on either side stay ambiguous and are reported, never guessed at. Give each pair a title of its own, the same in both apps, and the next run links them.
  2. **Drift** — compare every linked pair with what both sides looked like when they last agreed, and pass on whatever changed since.
  3. **Notion → Todoist** — create the Todoist side of Notion sub-tasks that never had one. New tasks land in the Todoist project named **Notion** (the inbox if there is no such project).
  4. **Todoist → Notion** — create the Notion side of Todoist tasks that never had one, filed under the Notion project row whose title matches their Todoist project and under the project row named **Inbox** when nothing matches. Todoist's own inbox is called "Inbox" too, so unfiled work lands in the Notion Inbox by the same rule. Tasks in the Todoist **Recurring** project (and anything nested under it) are habits, not tasks, and are left out entirely.
  5. **File out of the inbox** — a linked task sitting in the Todoist **Inbox** whose Notion page is filed under a project other than **Inbox** moves into the Todoist project whose name matches that Notion project, falling back to the **Notion** project when no name matches. It only ever moves tasks *out* of the inbox: a task you filed yourself stays where you put it. Nothing is remembered between runs, so Notion's filing keeps winning — drag a filed task back into the inbox and the next run files it again. Todoist sub-tasks are left alone (the move endpoint takes a project *or* a parent, so filing one would detach it), and a task with no matching project and no **Notion** project to fall back on is reported rather than moved somewhere arbitrary.

  Passes 3 and 4 are the only automatic *creates*, apart from the Notion webhook, which does pass 3 for the page it is about. Every other path is link-aware and skips a task with no link yet. Both are capped per run and hold back a task whose title the other side already carries; the toast says how many are left and how many were held back. Pass 5 is capped per run too, and reports what it could not place.
- **M3 — Orchestrator:** link-aware mirroring (`lib/sync/orchestrator.ts`), `audit_log`, ticks on repeating tasks that move both sides to the next date.
- **M4 — Writes:** dashboard task checkbox calls Notion + Todoist APIs and updates `task_links` / local cache (`applyDashboardToggle`).
- **M6:** webhook payload size limits + structured `audit_log`; installable PWA manifest (`src/app/manifest.ts` + `src/app/icon.svg`, and `apple-icon.png` for iPhones, which don't take an SVG); backups documented below.

## How linked tasks behave

What you change in one app shows up in the other. These cases are less obvious:

- **Changed in both apps.** Each change is kept: a new title in Notion and a new date in Todoist both arrive. If both apps changed the same thing, the one the dashboard hears from last wins.
- **Repeating tasks.** Ticking one, in either app or on the dashboard, completes one occurrence: the Todoist task and the Notion page both move to the next date and stay open. Notion can't show that a task repeats, so nothing you do there ends the repeat. A new date moves the current occurrence, and a cleared date is ignored. To stop a repeat, change it in Todoist or clear the date on the dashboard.
- **Times and date ranges.** Todoist has no end dates, so when a task with a range in Notion moves, the end moves along and the range keeps its length. If only Todoist knows the time, the dashboard shows it as long as both sides agree on the day.
- **Deleted in Todoist.** The Notion page becomes **Done** and keeps everything else. Undoing the deletion in Todoist reopens it. Reopening the page in Notion makes a new Todoist task.
- **Archived, ignored or deleted in Notion.** The Todoist task is closed, unless it repeats: closing would only move it to its next date, so it is left as it is. Bringing the page back reopens the task.
- **A status or priority the dashboard has no name for**, such as one you added in Notion yourself. It stays as it is until you change that same thing in Todoist, and the task is shown without it. The sync writes it to `audit_log` as `unknown_options`.
- **Renamed in Notion.** The sync goes by names. If the column `Status`, `Date`, `Priority` or `Parent task` is called something else, it stops and says so, rather than clear that everywhere in Todoist. If an option is, such as **Done**, the tasks that have it keep it, but the dashboard can't give it to any others until it has its old name back.
- **One app out of reach.** Reconcile then only compares the pairs that are linked already. It makes no new ones, since a task without a counterpart may just be one whose counterpart it can't see.

## Backups (Neon + optional `pg_dump`)

- **Neon:** use the Neon console to enable **point-in-time recovery** (plan-dependent) and use **branches** for ad-hoc snapshots before risky changes.
- **Self-managed dumps:** from a trusted machine with network access to Postgres, run `pg_dump "$DATABASE_URL" > backup.sql` on a schedule; keep the file outside the repo and rotate credentials if a dump leaks.

## Setup (do this once)

### 1. Credentials you need to create

| What | Where | What to grab |
|---|---|---|
| Postgres | [neon.tech](https://neon.tech) → new project | Pooled connection string → `DATABASE_URL` |
| Google OAuth | [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → OAuth 2.0 Client ID (Web app). Authorized redirect: `http://localhost:3000/api/auth/callback/google` (and the Vercel domain). Add scopes `calendar.readonly`. | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Notion integration | [notion.so/my-integrations](https://www.notion.so/my-integrations) → New internal integration. Then **share the Tasks page (or the parent "T&S Personal Home") with the integration** so it can read the To-Dos and Categories collections. | `NOTION_TOKEN` |
| Todoist | Todoist Settings → Integrations → Developer → "Copy API token" | `TODOIST_TOKEN` |
| Auth secret | `openssl rand -base64 32` | `AUTH_SECRET` |

### 2. Configure environment

```bash
cp .env.example .env.local
# fill in the values from step 1
```

`.env.example` already names the two Notion data sources, the calendars, and the email address that may sign in. The secrets for webhooks, schedules and the Mac app can wait until you get to those sections.

### 3. Run migrations + start dev

```bash
npm install
npx drizzle-kit push     # creates tables on Neon
npm run dev              # starts on http://localhost:3000
```

Sign in with Google, then click **Sync now** at the top right.

Run `npx drizzle-kit push` again after every change to `src/lib/db/schema.ts`.

`npm test` needs none of these credentials. The sync tests run the real webhook routes and server actions against an in-memory Todoist and Notion (`src/test/`) and a throwaway Postgres.

### 4. Deploy to Vercel

```bash
vercel link
vercel env add DATABASE_URL production
# …repeat for every entry in .env.example
vercel --prod
```

## Webhooks (do these once Vercel is live, optional for local dev)

- **Notion:** [my-integrations → your integration → Webhooks](https://www.notion.so/my-integrations) → add subscription pointing at `https://<your-domain>/api/webhooks/notion`. Notion will POST a `verification_token` on first ping; the route echoes it. Copy the secret it shows into `NOTION_WEBHOOK_SECRET`.
- **Todoist:** [Todoist App Console](https://developer.todoist.com/appconsole.html) → your app → Webhooks → URL `https://<your-domain>/api/webhooks/todoist`, events `item:*` and `project:*`. Copy the secret into `TODOIST_WEBHOOK_SECRET`.
- **Google Calendar push:** watches call `https://<your-domain>/api/webhooks/gcal`. Every full sync renews the channels that are about to end. Requires `GOOGLE_REFRESH_TOKEN` (and `APP_URL` / `VERCEL_URL` for the watch address).

### Getting a `GOOGLE_REFRESH_TOKEN`

Also the fix when the dashboard says that Google access was revoked:

1. Add `https://developers.google.com/oauthplayground` as an authorized redirect URI to the OAuth client.
2. In the [OAuth playground](https://developers.google.com/oauthplayground), open the settings (the cog), tick **Use your own OAuth credentials** and enter `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
3. Authorize `https://www.googleapis.com/auth/calendar.readonly` with the account that can see both calendars, then **Exchange authorization code for tokens**.
4. Put the refresh token in `.env.local` and in Vercel (`vercel env add GOOGLE_REFRESH_TOKEN production`), and redeploy.

If it stops working after a week, the OAuth consent screen is still in **Testing**, where Google ends every token after seven days. Publish it.

Without webhooks, changes arrive with the schedules below, with **Sync now** on the dashboard, and for Todoist and Calendar whenever the dashboard is open.

## Schedules

Webhooks bring a change in within seconds. What they miss is caught by the two schedules in `vercel.json`:

| When | What | Route |
|---|---|---|
| Every hour | Pull everything from Notion, Todoist and Calendar, and pass on what changed | `/api/sync/run` |
| Every night at 5:15, London time | Reconcile. Also renews the calendar's push channels, redoes webhooks that were cut short, and drops `audit_log` rows of over a month old | `/api/sync/reconcile` |

They need `CRON_SECRET` in Vercel (`openssl rand -hex 32`, then redeploy). Vercel sends it along with every call, and the routes refuse a call without it.

Think of the database before you make the first one run more often. Each run keeps it awake for five minutes, and on Neon's free plan it may be awake for about 400 hours a month. Every hour comes to 60 of those.

That plan also stops for the rest of the month once 5 GB has been read out of the database, which has happened. The dashboard now needs about a tenth of it. It stays that way as long as nothing reads every finished task, or the `raw` columns, on each load (see `src/lib/db/index.ts`).

`.github/workflows/background-sync.yml` calls the same routes from GitHub a few times a day, in case Vercel's schedules stop. It needs `SYNC_TRIGGER_SECRET`, with the same value in Vercel and in the repository's Actions secrets. GitHub emails you when one of its runs fails.

**When the dashboard says the reconcile is late** (the sync status, top right), the nightly run isn't getting through. `vercel schedules executions list reconcile --since 7d` shows what came of the last ones: a 401 means that `CRON_SECRET` is missing, or was added after the last deployment. `vercel schedules invoke reconcile` runs it at once.

## Mac app

`desktop/` wraps the **deployed** dashboard in a native window — it runs no server
of its own, so the Vercel deployment stays the single source of truth.

### Why the app doesn't use Google sign-in

Google refuses OAuth inside an embedded browser and detects Electron regardless of
how the user agent and `Sec-CH-UA` client hints are shaped — spoofing both still
gets "This browser or app may not be secure". Rather than fight that, the desktop
app authenticates with its own shared secret via a `desktop` credentials provider
in `src/lib/auth.ts`, and gets an ordinary Auth.js session in return.

This costs nothing in capability: the session is only an access gate. Calendar
reads run off `GOOGLE_REFRESH_TOKEN` server-side, because the session's Google
access token expires about an hour into a 30-day session (see
`getCalendarClient` in `src/lib/sync/gcal.ts`). Browser sign-in is unchanged —
Google still works there.

**Setup — one shared secret, in two places:**

```bash
openssl rand -hex 32
```

1. Server: set `DESKTOP_TOKEN` to that value in `.env.local` **and** in Vercel
   (`vercel env add DESKTOP_TOKEN production`), then redeploy. Without it on the
   server, the provider refuses every token and the app falls back to the
   (Google-blocked) sign-in screen.
2. App: put the same value in `desktopToken` in
   `~/Library/Application Support/Personal Dashboard/config.json`.

Rotate by changing both and restarting the app.

```bash
npm run mac
```

This needs macOS 13 or later. It produces `desktop/dist/mac-arm64/Personal Dashboard.app` (plus a `.dmg`).
Drag the app into `/Applications`:

```bash
cp -R "desktop/dist/mac-arm64/Personal Dashboard.app" /Applications/
```

Behaviour worth knowing:

- **It signs itself in**, and does so again when the session has ended. If the sign-in page stays, the token is missing or doesn't match the server's.
- **Closing the window doesn't quit** — the app stays in the Dock, ready to click. Cmd+Q really quits.
- It **looks for news** when you come back to it and when the Mac wakes. What you were typing stays.
- Window size and position are remembered; external links open in your real browser.
- Cmd+Shift+H returns to the dashboard, Cmd+R reloads.

It points at `APP_URL` by default. To aim it elsewhere, either set
`DASHBOARD_URL=http://localhost:3000 npm run mac:dev`, or edit `url` in
`~/Library/Application Support/Personal Dashboard/config.json`.

The build is unsigned (ad-hoc). Because you build it locally it isn't quarantined,
so it opens with no Gatekeeper prompt — but the `.dmg` will warn if you send it to
another machine. Rebuild it when something in `desktop/` or the icon has changed. A
new version of the dashboard itself arrives by itself, or at once with Cmd+R.

## Repo layout

```
src/
  app/
    page.tsx                 — dashboard (RSC)
    actions.ts               — server actions: every change made on the dashboard
    sign-in/page.tsx
    _panels/                 — everything on the page, one component per file
      server-actions.ts      — those actions, made to answer even when there is no connection
      auto-sync.tsx          — keeps an open page up to date; sync-pace.ts says how often
    api/
      auth/[...nextauth]/    — Auth.js handlers
      sync/run/              — full sync: the button, and every hour
      sync/reconcile/        — nightly reconcile, and the clearing up around it
      sync/{todoist,gcal,version}/ — what an open page asks for
      webhooks/{notion,todoist,gcal}/ — HMAC-verified (Notion/Todoist); GCal push uses Google headers
  lib/
    auth.ts                  — Auth.js config + allowlist
    secrets.ts               — who may call the scheduled routes
    db/{index,schema}.ts     — Drizzle, and which columns to read
    sync/
      notion.ts              — pulls To-Dos + Categories
      todoist.ts             — pulls tasks + projects
      gcal.ts                — pulls the next two weeks of each calendar, renews the push watches
      {notion,todoist}-reconcile.ts — pass on what a pull found changed
      orchestrator.ts        — link mirroring, merging new pairs, ticks on repeating tasks, dashboard toggle
      link-record.ts         — what each side said when a pair last agreed, to tell who changed what since
      link-sync-rules.ts     — the decisions behind it, free of database and API calls
      todoist-recurrence.ts  — moves a repeating task without losing its repeat rule
      mappings.ts            — Notion ↔ Todoist field translation (single source of truth)
      cross-post.ts          — creates a task or page in the other app
      reconcile.ts           — refresh both caches, then adopt → drift → both backfills → refile
      unlinked.ts            — finds the open work that only one app knows about
      link-adoption.ts       — links and merges unlinked rows that match one-for-one on title
      mirror-backfill.ts     — creates the Todoist side of never-mirrored Notion sub-tasks
      notion-backfill.ts     — creates the Notion side of never-mirrored Todoist tasks
      project-refile.ts      — moves linked Todoist inbox tasks into the project Notion filed them under
      todoist-projects.ts    — shared project-tree reading (which ids are Recurring)
      orphan-replay.ts       — redoes webhooks that were cut short
      data-version.ts        — tells an open page whether anything has changed
      audit.ts               — writes audit_log, and clears it after a month
    calendars.ts             — whose calendar is whose
    dashboard-data.ts        — server-side data composition for the page
    freshness.ts             — after how long a sync counts as late
    quick-add*.ts            — reads dates, priorities and projects out of "Call Sam tomorrow 9am p1"
    wall-clock.ts            — the dashboard's own time zone, wherever the browser is
    utils.ts                 — cn(), date helpers
  test/                      — in-memory Todoist and Notion for the sync tests
  proxy.ts                   — auth gate (was middleware.ts; renamed for Next 16)
scripts/                     — to run by hand; the top of each says what it does
desktop/
  main.js                    — Electron shell around the deployed app
  offline.html               — shown when the dashboard is unreachable
  scripts/make-icon.sh       — src/app/icon.svg → build/icon.icns
```
