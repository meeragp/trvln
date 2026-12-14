import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import {
  cleanDisplayName, formatTripDates, hashDeviceToken, isDeviceToken, isShareToken, mintShareToken,
  publicPreferences, tripHeadline,
} from "./shareLink.ts";

Deno.test("share tokens are 32 hex chars and distinct", () => {
  const a = mintShareToken();
  assert(isShareToken(a));
  assert(a !== mintShareToken());
  assert(!isShareToken("abc"));
  assert(!isShareToken(a.toUpperCase()));
});

Deno.test("device tokens hash to a stable 64-hex digest that isn't the token", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  assert(isDeviceToken(token));
  const h = await hashDeviceToken(token);
  strictEqual(h, await hashDeviceToken(token));
  assert(/^[0-9a-f]{64}$/.test(h));
  assert(!h.includes(token));
  assert(!isDeviceToken("not-a-token"));
});

Deno.test("cleanDisplayName trims, collapses, strips control and bidi characters, caps at 40", () => {
  strictEqual(cleanDisplayName("  Sam  "), "Sam");
  strictEqual(cleanDisplayName("Mary\u202e  Jane\n"), "Mary Jane");
  strictEqual(cleanDisplayName("x".repeat(60))?.length, 40);
  strictEqual(cleanDisplayName("   "), null);
  strictEqual(cleanDisplayName(42), null);
});

Deno.test("formatTripDates handles same month, month and year boundaries, and local-midnight instants", () => {
  strictEqual(formatTripDates("2027-03-03", "2027-03-09"), "Mar 3 – 9, 2027");
  strictEqual(formatTripDates("2027-03-28", "2027-04-02"), "Mar 28 – Apr 2, 2027");
  strictEqual(formatTripDates("2026-12-30", "2027-01-03"), "Dec 30, 2026 – Jan 3, 2027");
  // Midnight in Tokyo (UTC+9) and in Los Angeles (UTC-8) for Mar 3.
  strictEqual(formatTripDates("2027-03-02T15:00:00.000Z", null), "Mar 3, 2027");
  strictEqual(formatTripDates("2027-03-03T08:00:00.000Z", null), "Mar 3, 2027");
  strictEqual(formatTripDates(undefined, "2027-03-09"), null);
});

Deno.test("tripHeadline prefers the itinerary's destination and the picked dates", () => {
  assertEquals(
    tripHeadline("Lisbon · Mar 2027", { cities: ["Lisboa"], startDate: "2027-03-03", endDate: "2027-03-09" }, { summary: { destination: "Lisbon, Portugal" } }),
    { title: "Lisbon, Portugal", dates: "Mar 3 – 9, 2027" },
  );
  assertEquals(tripHeadline("Kyoto · Oct 2027", { targetMonth: "October" }, {}), { title: "Kyoto", dates: "October" });
  assertEquals(tripHeadline("Somewhere", {}, { summary: { duration: "5 days" } }), { title: "Somewhere", dates: "5 days" });
});

Deno.test("publicPreferences keeps only what the itinerary view renders", () => {
  assertEquals(
    publicPreferences({ cities: ["Lisbon"], groupSize: 6, departureCity: "Boston", additionalNotes: "secret", media: [1] }),
    { cities: ["Lisbon"], groupSize: 6 },
  );
});
