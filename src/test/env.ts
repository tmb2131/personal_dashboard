/**
 * Environment for the sync tests. Import this before any app module: the Notion
 * data source ids are read while `notion.ts` loads, not when it is called.
 *
 * None of these are real. `sync-harness.ts` also replaces `fetch`, so nothing in
 * these tests can reach Todoist or Notion even if real tokens are exported.
 */
Object.assign(process.env, {
  DATABASE_URL: "postgresql://test:test@database.invalid/test",
  TODOIST_TOKEN: "test-todoist-token",
  TODOIST_WEBHOOK_SECRET: "test-todoist-webhook-secret",
  NOTION_TOKEN: "test-notion-token",
  NOTION_WEBHOOK_SECRET: "test-notion-webhook-secret",
  NOTION_TODOS_DATA_SOURCE_ID: "ds-todos",
  NOTION_CATEGORIES_DATA_SOURCE_ID: "ds-categories",
  ALLOWED_EMAIL: "me@example.com",
  // The server runs on London time (`src/instrumentation.ts`). The tests use
  // summer dates, when London and UTC disagree, so a time that is quietly
  // treated as UTC shows up as an hour out instead of passing.
  TZ: "Europe/London",
});
