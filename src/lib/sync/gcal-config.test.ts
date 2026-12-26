import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CALENDAR_IDS } from "@/lib/calendars";
import { calendarIds, describeGcalError } from "./gcal";

beforeEach(() => vi.stubEnv("GOOGLE_REFRESH_TOKEN", undefined));
afterEach(() => vi.unstubAllEnvs());

describe("calendarIds", () => {
  it("parses a configured comma-separated list", () => {
    vi.stubEnv("GCAL_CALENDAR_IDS", "a@example.com,b@example.com");

    expect(calendarIds()).toEqual(["a@example.com", "b@example.com"]);
  });

  it("trims whitespace and drops empty entries", () => {
    vi.stubEnv("GCAL_CALENDAR_IDS", " a@example.com , , b@example.com ,");

    expect(calendarIds()).toEqual(["a@example.com", "b@example.com"]);
  });

  it("falls back to the default when unset", () => {
    vi.stubEnv("GCAL_CALENDAR_IDS", undefined);

    expect(calendarIds()).toEqual(DEFAULT_CALENDAR_IDS);
  });

  it("falls back to the default when blank, rather than resolving empty", () => {
    // An empty list previously made every sync a silent no-op that still
    // reported success.
    vi.stubEnv("GCAL_CALENDAR_IDS", "   ,  ,");

    expect(calendarIds()).toEqual(DEFAULT_CALENDAR_IDS);
    expect(calendarIds().length).toBeGreaterThan(0);
  });

  it("returns a copy so callers cannot mutate the default", () => {
    vi.stubEnv("GCAL_CALENDAR_IDS", undefined);
    calendarIds().push("mutated@example.com");

    expect(calendarIds()).toEqual(DEFAULT_CALENDAR_IDS);
  });
});

describe("describeGcalError", () => {
  it("turns a revoked refresh token into an actionable message", () => {
    const message = describeGcalError(new Error("invalid_grant"));

    expect(message).toContain("revoked");
    expect(message).toContain("sign out");
  });

  it("asks for a new server token when the server has one of its own", () => {
    // Signing out and in again changes nothing then: the server doesn't use the
    // token that comes with it.
    vi.stubEnv("GOOGLE_REFRESH_TOKEN", "revoked");
    const message = describeGcalError(new Error("invalid_grant"));

    expect(message).toContain("GOOGLE_REFRESH_TOKEN");
    expect(message).not.toContain("sign out");
  });

  it("recognises a 401 as a credential failure", () => {
    expect(describeGcalError({ code: 401, message: "Unauthorized" })).toContain("revoked");
  });

  it("explains a missing calendar scope", () => {
    const message = describeGcalError({ code: 403, message: "insufficientPermissions" });

    expect(message).toContain("permission");
  });

  it("does not mistake being asked too often for a missing permission", () => {
    const message = "Rate Limit Exceeded";
    expect(describeGcalError({ code: 403, message })).toBe(message);
  });

  it("passes other errors through unchanged", () => {
    expect(describeGcalError(new Error("ETIMEDOUT"))).toBe("ETIMEDOUT");
  });
});
