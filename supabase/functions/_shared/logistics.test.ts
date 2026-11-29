import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { mediaLogistics, resolveToday, sanitizeLogistics } from "./logistics.ts";

const TODAY = "2026-11-29";

Deno.test("keeps only values that are on the form's option lists", () => {
  assertEquals(
    sanitizeLogistics({
      month: "  February ",
      duration: "long-weekend",
      stayTier: "luxury",
      flightTier: "first-class",
      noFlight: false,
      departureAirport: "jfk",
      flightDirectness: "nonstop",
      travelers: "couple",
      guidedPreference: "with a guide",
    }, TODAY),
    {
      when: { month: "February" },
      duration: "long-weekend",
      stayTier: "luxury",
      flightTier: null,
      noFlight: null,
      departureAirport: "JFK",
      flightDirectness: "nonstop",
      travelers: "couple",
      guidedPreference: null,
    },
  );
});

Deno.test("exact dates win over a month, but only when they are real", () => {
  assertEquals(sanitizeLogistics({ month: "December", startDate: "2026-12-20", endDate: "2026-12-27" }, TODAY)?.when,
    { start: "2026-12-20", end: "2026-12-27" });
  // Past, reversed, impossible or months long: fall back to the month
  for (const [startDate, endDate] of [
    ["2026-01-02", "2026-01-09"],
    ["2026-12-27", "2026-12-20"],
    ["2027-02-30", "2027-03-04"],
    ["2027-01-01", "2027-06-01"],
  ]) {
    assertEquals(sanitizeLogistics({ month: "December", startDate, endDate }, TODAY)?.when, { month: "December" });
  }
});

Deno.test("a duration is a preset or a sensible number of days", () => {
  assertEquals(sanitizeLogistics({ duration: 10 }, TODAY)?.duration, 10);
  assertEquals(sanitizeLogistics({ duration: "10" }, TODAY)?.duration, 10);
  assertEquals(sanitizeLogistics({ duration: 400 }, TODAY), null);
  assertEquals(sanitizeLogistics({ duration: "a while" }, TODAY), null);
});

Deno.test("nothing usable is null", () => {
  assertEquals(sanitizeLogistics(null, TODAY), null);
  assertEquals(sanitizeLogistics("soon", TODAY), null);
  assertEquals(sanitizeLogistics({ month: "", noFlight: "yes", departureAirport: "New York" }, TODAY), null);
});

Deno.test("footage keeps only when and how long", () => {
  const read = sanitizeLogistics({ month: "Late March – April", duration: 3, stayTier: "luxury", travelers: "family" }, TODAY);
  assertEquals(mediaLogistics(read), {
    when: { month: "Late March – April" },
    duration: 3,
    stayTier: null,
    flightTier: null,
    noFlight: null,
    departureAirport: null,
    flightDirectness: null,
    travelers: null,
    guidedPreference: null,
  });
  assertEquals(mediaLogistics(sanitizeLogistics({ stayTier: "luxury" }, TODAY)), null);
});

Deno.test("today falls back to the server's date when the caller's is unusable", () => {
  assertEquals(resolveToday("2026-11-29"), "2026-11-29");
  assertEquals(resolveToday("tomorrow").length, 10);
});
