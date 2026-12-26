import { describe, expect, it } from "vitest";
import { savedStateFrom } from "./saved-state";

/**
 * What comes out of this is written into the page, where any script can read it.
 * The session cookie sits in the same list, and is kept from scripts on purpose.
 */
describe("savedStateFrom", () => {
  it("takes what the dashboard stored and nothing else", () => {
    expect(
      savedStateFrom([
        { name: "__Secure-authjs.session-token", value: "secret" },
        { name: "authjs.session-token", value: "secret" },
        { name: "__Host-authjs.csrf-token", value: "secret" },
        { name: "authjs.callback-url", value: "https://example.com" },
        { name: "dashboard-active-view", value: "today" },
        { name: "personal-dashboard-section-hidden", value: '{"life-areas":true}' },
        { name: "next3days-swipe-hint-dismissed", value: "1" },
      ]),
    ).toEqual({
      "dashboard-active-view": "today",
      "personal-dashboard-section-hidden": '{"life-areas":true}',
      "next3days-swipe-hint-dismissed": "1",
    });
  });
});
