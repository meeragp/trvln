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
      stayPerNight: null,
      flightFare: null,
      noFlight: null,
      departureAirport: "JFK",
      flightDirectness: "nonstop",
      travelers: "couple",
      groupSize: null,
      guidedPreference: null,
    },
  );
});

Deno.test("a head count is kept only for a group, within the form's range", () => {
  assertEquals(sanitizeLogistics({ travelers: "friends", groupSize: 6 }, TODAY)?.groupSize, 6);
  assertEquals(sanitizeLogistics({ travelers: "family", groupSize: "4" }, TODAY)?.groupSize, 4);
  assertEquals(sanitizeLogistics({ travelers: "couple", groupSize: 2 }, TODAY)?.groupSize, null);
  assertEquals(sanitizeLogistics({ travelers: "friends", groupSize: 40 }, TODAY)?.groupSize, null);
  assertEquals(sanitizeLogistics({ groupSize: 1 }, TODAY), null);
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
    stayPerNight: null,
    flightFare: null,
    noFlight: null,
    departureAirport: null,
    flightDirectness: null,
    travelers: null,
    groupSize: null,
    guidedPreference: null,
  });
  assertEquals(mediaLogistics(sanitizeLogistics({ stayTier: "luxury" }, TODAY)), null);
});

Deno.test("today falls back to the server's date when the caller's is unusable", () => {
  assertEquals(resolveToday("2026-11-29"), "2026-11-29");
  assertEquals(resolveToday("tomorrow").length, 10);
});

Deno.test("a stated price is kept as whole dollars within the slider's reach", () => {
  const read = sanitizeLogistics({ stayPerNight: "$80", flightFare: 499.6 }, TODAY);
  assertEquals([read?.stayPerNight, read?.flightFare], [80, 500]);
  assertEquals(sanitizeLogistics({ stayPerNight: 2, flightFare: "cheap" }, TODAY), null);
});
