import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export async function logAudit(args: {
  source: string;
  op: string;
  payload?: unknown;
  error?: string | null;
  correlationId?: string;
}) {
  const id = crypto.randomUUID();
  await db.insert(schema.auditLog).values({
    id,
    source: args.source,
    op: args.op,
    payload: args.payload === undefined ? null : (args.payload as object),
    error: args.error ?? null,
  });
  return { id };
}

/**
 * Forget what is over a month old. The app itself looks back a day at most (see
 * `orphan-replay.ts`), and the rest is for finding out what went wrong.
 *
 * Every webhook leaves a few rows, and is checked against them for being a repeat.
 * There is no index for that, so it took longer with every day the app ran.
 */
export async function forgetOldAudit(): Promise<void> {
  await db
    .delete(schema.auditLog)
    .where(sql`${schema.auditLog.ts} < now() - interval '30 days'`);
}
