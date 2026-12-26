import { afterEach, describe, expect, it, vi } from "vitest";
import { isFromScheduler, secretsMatch } from "./secrets";

afterEach(() => vi.unstubAllEnvs());

describe("secretsMatch", () => {
  it("only accepts the very same secret", () => {
    expect(secretsMatch("s3cret", "s3cret")).toBe(true);
    for (const guess of ["", "s3cre", "s3crets", "S3cret"]) {
      expect(secretsMatch(guess, "s3cret")).toBe(false);
    }
  });

  it("refuses a guess that is as long in letters but not in bytes", () => {
    // Comparing the bytes directly throws on this one, which turned a wrong
    // signature into a server error.
    expect(secretsMatch("s3crét", "s3cret")).toBe(false);
  });
});

describe("isFromScheduler", () => {
  const request = (authorization?: string) =>
    new Headers(authorization === undefined ? {} : { authorization });

  it("knows both schedulers by their secret", () => {
    vi.stubEnv("CRON_SECRET", "cron");
    vi.stubEnv("SYNC_TRIGGER_SECRET", "trigger");
    expect(isFromScheduler(request("Bearer cron"))).toBe(true);
    expect(isFromScheduler(request("Bearer trigger"))).toBe(true);
    expect(isFromScheduler(request("cron"))).toBe(false);
    expect(isFromScheduler(request())).toBe(false);
  });

  it("knows nobody while no secret is set", () => {
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("SYNC_TRIGGER_SECRET", undefined);
    for (const guess of ["Bearer ", "Bearer", "Bearer undefined"]) {
      expect(isFromScheduler(request(guess))).toBe(false);
    }
  });
});
