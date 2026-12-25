import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Everything on the dashboard comes out of these. */
const SHOWN = [
  schema.notionPages,
  schema.notionCategories,
  schema.todoistTasks,
  schema.todoistProjects,
  schema.gcalEvents,
];

/**
 * A mark that is different as soon as anything on the dashboard is.
 *
 * An open page holds the one it was drawn with against the current one. Its own
 * syncs tell it what they brought in, but not what arrived without it: by
 * webhook, or through the dashboard on another device, which had already stored
 * the change by the time this one asked.
 *
 * Both sides must come from this helper, over *all* rows. `loadDashboard` leaves
 * out archived pages, for one, and a mark made of what it reads would never
 * match this one and redraw the page forever.
 *
 * The number of rows is in it because a deleted one leaves no date behind.
 * `sync_state` is not, on purpose: that is written on every poll.
 */
export async function getDataVersion(): Promise<string> {
  const marks = SHOWN.map(
    (table) =>
      sql`(SELECT concat(count(*), '@', extract(epoch FROM max(${table.updatedAt}))) FROM ${table})`,
  );
  const { rows } = await db.execute<{ version: string }>(
    sql`SELECT concat_ws(' ', ${sql.join(marks, sql`, `)}) AS version`,
  );
  return rows[0].version;
}
