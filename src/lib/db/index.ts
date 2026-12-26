import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-http";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { TODOIST_INBOX_FLAGS } from "@/lib/sync/todoist-projects";
import * as schema from "./schema";

function missingDatabaseUrlError() {
  return new Error("DATABASE_URL missing");
}

function createSqlClient(): NeonQueryFunction<false, false> {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl) return neon(databaseUrl);

  return Object.assign(
    () => Promise.reject(missingDatabaseUrlError()),
    {
      query: () => Promise.reject(missingDatabaseUrlError()),
      unsafe: () => {
        throw missingDatabaseUrlError();
      },
      transaction: () => Promise.reject(missingDatabaseUrlError()),
    },
  ) as unknown as NeonQueryFunction<false, false>;
}

export const db = drizzle(createSqlClient(), { schema });
export { schema };

/**
 * What to pass to `db.select()` for these tables, always: everything but `raw`.
 *
 * `raw` holds the full upstream API object per row and dwarfs everything else.
 * Nothing reads the Notion ones — they are written by the sync and never looked
 * at again — so a plain `db.select()` ships megabytes of dead jsonb over the wire.
 * Neon counts what is read, and once used up its allowance for the month in three
 * days that way. Then the dashboard is down until the next month. Derived via
 * `getTableColumns` so new columns are picked up automatically; only `raw` has to
 * be opted out. Where something in it *is* read, just that comes along.
 */
function withoutRaw<T extends { raw: unknown }>(columns: T): Omit<T, "raw"> {
  const rest = { ...columns };
  delete (rest as { raw?: unknown }).raw;
  return rest;
}

/** These keys of a `raw` column, and nothing else of it. */
function partsOf(raw: AnyPgColumn, keys: readonly string[]) {
  const pairs = keys.map((key) => sql`${sql.raw(`'${key}'`)}, ${raw} -> ${sql.raw(`'${key}'`)}`);
  return sql<unknown>`jsonb_build_object(${sql.join(pairs, sql`, `)})`.as("raw");
}

export const notionPageColumns = withoutRaw(getTableColumns(schema.notionPages));
export const notionCategoryColumns = withoutRaw(getTableColumns(schema.notionCategories));
export const todoistTaskColumns = {
  ...withoutRaw(getTableColumns(schema.todoistTasks)),
  raw: partsOf(schema.todoistTasks.raw, ["due"]),
};
export const todoistProjectColumns = {
  ...withoutRaw(getTableColumns(schema.todoistProjects)),
  raw: partsOf(schema.todoistProjects.raw, TODOIST_INBOX_FLAGS),
};
export const gcalEventColumns = {
  ...withoutRaw(getTableColumns(schema.gcalEvents)),
  // Where the link to the call can be.
  raw: partsOf(schema.gcalEvents.raw, ["hangoutLink", "conferenceData", "description"]),
};
