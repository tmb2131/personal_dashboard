import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-http";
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
 * Projections without `raw` for the tables read in bulk.
 *
 * `raw` holds the full upstream API object per row and dwarfs everything else.
 * Nothing reads the Notion ones — they are written by the sync and never looked
 * at again — so a plain `db.select()` on these tables ships megabytes of dead
 * jsonb over the wire on every dashboard render. Pass these to `db.select()`
 * instead. Derived via `getTableColumns` so new columns are picked up
 * automatically; only `raw` has to be opted out.
 *
 * Of a Todoist task the due date in there *is* read, so that much comes along.
 * The calendar has no projection: few events are read, and their `raw` is where
 * the link to the call is.
 */
function withoutRaw<T extends { raw: unknown }>(columns: T): Omit<T, "raw"> {
  const rest = { ...columns };
  delete (rest as { raw?: unknown }).raw;
  return rest;
}

export const notionPageColumns = withoutRaw(getTableColumns(schema.notionPages));
export const notionCategoryColumns = withoutRaw(getTableColumns(schema.notionCategories));
export const todoistTaskColumns = {
  ...withoutRaw(getTableColumns(schema.todoistTasks)),
  raw: sql<unknown>`jsonb_build_object('due', ${schema.todoistTasks.raw} -> 'due')`.as("raw"),
};
