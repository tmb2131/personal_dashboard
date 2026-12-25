import crypto from "node:crypto";

/**
 * Compare without giving away, by how long it takes, how much of a guess was
 * right. Hashing first makes both sides equally long, whatever was sent.
 */
export function secretsMatch(given: string, expected: string): boolean {
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

/**
 * Whether a scheduler sent this, rather than a signed-in browser: Vercel's cron
 * shows CRON_SECRET, and the schedule on GitHub SYNC_TRIGGER_SECRET.
 */
export function isFromScheduler(headers: Headers): boolean {
  const given = headers.get("authorization");
  if (!given) return false;
  return [process.env.CRON_SECRET, process.env.SYNC_TRIGGER_SECRET].some(
    (secret) => Boolean(secret) && secretsMatch(given, `Bearer ${secret}`),
  );
}
