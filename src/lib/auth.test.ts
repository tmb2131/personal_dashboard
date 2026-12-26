/**
 * Without a GOOGLE_REFRESH_TOKEN the calendar is read with the token Google gave
 * at sign-in. It sits in the session cookie, where only the server can read it.
 */
import { NextRequest } from "next/server";
import { encode } from "next-auth/jwt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGoogleAccessToken } from "./auth";

const SECRET = "local-test-secret";

/** A request from a browser that signed in, with the cookie Auth.js gave it. */
async function requestWithCookie(name: string, { chunkSize = Infinity } = {}) {
  const value = await encode({ token: { accessToken: "from-google" }, secret: SECRET, salt: name });
  // A session too big for one cookie is spread over `name.0`, `name.1` and so on.
  const cookies =
    value.length <= chunkSize
      ? [`${name}=${value}`]
      : value
          .match(new RegExp(`.{1,${chunkSize}}`, "g"))!
          .map((part, i) => `${name}.${i}=${part}`);
  return new NextRequest("https://dashboard.test/api/sync/gcal", {
    headers: { cookie: cookies.join("; ") },
  });
}

describe("getGoogleAccessToken", () => {
  beforeEach(() => vi.stubEnv("AUTH_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());

  it("reads the session of the deployed dashboard", async () => {
    const req = await requestWithCookie("__Secure-authjs.session-token");
    expect(await getGoogleAccessToken(req)).toBe("from-google");
  });

  it("reads the session on localhost, which has no https", async () => {
    const req = await requestWithCookie("authjs.session-token");
    expect(await getGoogleAccessToken(req)).toBe("from-google");
  });

  it("reads a session that is spread over several cookies", async () => {
    const req = await requestWithCookie("__Secure-authjs.session-token", { chunkSize: 80 });
    expect(await getGoogleAccessToken(req)).toBe("from-google");
  });

  it("finds nothing without a session", async () => {
    const req = new NextRequest("https://dashboard.test/api/sync/gcal");
    expect(await getGoogleAccessToken(req)).toBeUndefined();
  });
});
