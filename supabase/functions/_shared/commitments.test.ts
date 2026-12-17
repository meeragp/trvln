import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import {
  calendarBlock, calendarDay, commitmentKeeper, parseCommitments, pinCommitments, tripCalendar, tripDayCount,
} from "./commitments.ts";
import { dedupeAnchors } from "./planChecks.ts";

// The trip that came back wrong: "going to Whistler for a wedding August
// 20-21 and welcome dinner Aug 19", dates set Wednesday Aug 19 to Sunday
// Aug 23. The plan put the welcome dinner on Day 3 and one wedding day on Day 4.
const WHISTLER = parseCommitments([
  { name: "Welcome dinner", dates: ["2026-08-19"], period: "evening" },
  { name: "Wedding", dates: ["2026-08-20", "2026-08-21"], period: "All day" },
]);
const calendar = tripCalendar("2026-08-19T07:00:00.000Z", 5);

Deno.test("calendarDay reads the traveler's local midnight as the day they picked", () => {
  strictEqual(calendarDay("2026-08-19T07:00:00.000Z"), "2026-08-19"); // Pacific
  strictEqual(calendarDay("2026-08-18T14:00:00.000Z"), "2026-08-19"); // Sydney
  strictEqual(calendarDay("2026-08-18T18:30:00.000Z"), "2026-08-19"); // India
  strictEqual(calendarDay("2026-08-19"), "2026-08-19");
  strictEqual(calendarDay("nonsense"), null);
  strictEqual(calendarDay(undefined), null);
});

Deno.test("tripCalendar dates each day with its weekday", () => {
  assertEquals(calendar.map(d => d.label), [
    "Wednesday, August 19", "Thursday, August 20", "Friday, August 21", "Saturday, August 22", "Sunday, August 23",
  ]);
  strictEqual(tripDayCount("2026-08-19T07:00:00.000Z", "2026-08-23T07:00:00.000Z"), 5);
  // Across a clock change the span is an hour short of whole days.
  strictEqual(tripDayCount("2026-03-07T08:00:00.000Z", "2026-03-09T07:00:00.000Z"), 3);
  strictEqual(tripDayCount("2026-08-23", "2026-08-19"), 0);
});

Deno.test("parseCommitments keeps only events it can place", () => {
  const parsed = parseCommitments([
    { name: "Rehearsal", dates: ["Aug 19"] },
    { name: "", dates: ["2026-08-19"] },
    { name: "Concert", dates: ["2026-08-22", "2026-08-22"], period: "Tonight", place: "Olympic Plaza" },
    "wedding",
  ]);
  assertEquals(parsed, [{ name: "Concert", dates: ["2026-08-22"], place: "Olympic Plaza" }]);
  assertEquals(parseCommitments(undefined), []);
});

Deno.test("calendarBlock names each event on the day it falls on", () => {
  const text = calendarBlock(calendar, WHISTLER);
  assert(text.includes("- Day 1: Wednesday, August 19 — FIXED: Welcome dinner (evening)"), text);
  assert(text.includes("- Day 2: Thursday, August 20 — FIXED: Wedding"), text);
  assert(text.includes("- Day 3: Friday, August 21 — FIXED: Wedding"), text);
  assert(text.includes("- Day 4: Saturday, August 22\n"), text);
  assert(!text.includes("outside the trip"), text);
});

Deno.test("calendarBlock says when an event falls outside the trip", () => {
  const text = calendarBlock(tripCalendar("2026-08-20", 4), WHISTLER);
  assert(text.includes("Wednesday, August 19 falls outside the trip's dates, so Welcome dinner cannot be placed"), text);
});

Deno.test("pinCommitments moves the events in the reported plan onto their dates", () => {
  // The plan as it came back.
  const days = [
    { title: "Arrival and Village Evening", anchors: ["Whistler Village Stroll"], dining: { Evening: ["Bar Oso"] } },
    { title: "High Note Alpine Hike", anchors: ["High Note Trail, Whistler Peak", "Peak 2 Peak Gondola"] },
    { title: "Lakes, Museum and Welcome Dinner", anchors: ["Lost Lake loop", "Audain Art Museum", "Welcome dinner"], dining: { Evening: ["Araxi"] } },
    { title: "Wedding Day One", anchors: ["Wedding day one, Whistler"] },
    { title: "Creekside Morning and Departure", anchors: ["Creekside village"] },
  ];
  const findings = pinCommitments(days, WHISTLER, calendar);

  strictEqual(days[0].anchors[0], "Welcome dinner (evening)");
  assertEquals(days[0].dining, { Evening: [] }); // the dinner is the event's
  strictEqual(days[1].anchors[0], "Wedding");
  strictEqual(days[2].anchors[0], "Wedding");
  assertEquals(days[2].anchors.slice(1), ["Lost Lake loop", "Audain Art Museum"]);
  assertEquals(days[3].anchors, []);
  assertEquals(days[4].anchors, ["Creekside village"]);

  // One finding per affected day, naming only that day.
  for (const f of findings) strictEqual([...f.matchAll(/\bday\s*(\d+)/gi)].length, 1, f);
  assert(findings.find(f => f.startsWith("Day 1 (Wednesday, August 19): the traveler is attending Welcome dinner")));
  assert(findings.find(f => f.startsWith("Day 2 (Thursday, August 20)"))!.includes("Retitle"));
  assert(findings.find(f => f.startsWith("Day 4 (Saturday, August 22)"))!.includes('"Wedding day one, Whistler" does not happen on this date'));
  assert(!findings.some(f => f.startsWith("Day 5")));
});

Deno.test("pinCommitments leaves a plan that already has the events right alone", () => {
  const days = [
    { title: "Arrival and the Welcome Dinner", anchors: ["Welcome dinner at the lodge", "Village stroll"] },
    { title: "Wedding Day", anchors: ["Wedding ceremony"] },
  ];
  pinCommitments(days, WHISTLER, calendar);
  assertEquals(days[0].anchors, ["Welcome dinner at the lodge", "Village stroll"]);
  assertEquals(days[1].anchors, ["Wedding ceremony"]);
});

Deno.test("dedupeAnchors keeps a multi-day event on each of its days", () => {
  const days = [{ anchors: ["Village stroll"] }, { anchors: [] as string[] }, { anchors: [] as string[] }];
  pinCommitments(days, WHISTLER, calendar);
  const findings = dedupeAnchors(days, commitmentKeeper(WHISTLER, calendar));
  assertEquals(days[1].anchors, ["Wedding"]);
  assertEquals(days[2].anchors, ["Wedding"]);
  assertEquals(findings, []);
});

Deno.test("nothing to pin without a calendar or events", () => {
  const days = [{ anchors: ["Wedding"] }];
  assertEquals(pinCommitments(days, WHISTLER, []), []);
  assertEquals(pinCommitments(days, [], calendar), []);
  strictEqual(calendarBlock([], []), "");
});
