import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * Pieces for `onConflictDoUpdate`, where Postgres calls the row that was about
 * to be inserted `excluded`. Each sync names the columns it reads from its
 * source once, and both halves of the upsert follow from that list.
 */

type Columns = Record<string, AnyPgColumn>;

export const incoming = (column: AnyPgColumn): SQL => sql`excluded.${sql.identifier(column.name)}`;

/** Take every one of `columns` from the incoming row. */
export function takeIncoming<T extends Columns>(columns: T) {
  return Object.fromEntries(
    Object.entries(columns).map(([key, column]) => [key, incoming(column)]),
  ) as Record<keyof T, SQL>;
}

/**
 * Whether the incoming row says something else than the stored one in any of
 * `columns`.
 *
 * `IS DISTINCT FROM`, not `<>`: most of these columns are nullable, and `<>`
 * yields NULL (falsy) when either side is NULL, so a value being cleared
 * upstream would not register as a change.
 */
export function incomingDiffers(columns: Columns): SQL {
  const differs = Object.values(columns).map(
    (column) => sql`${column} IS DISTINCT FROM ${incoming(column)}`,
  );
  return sql`(${sql.join(differs, sql` OR `)})`;
}
