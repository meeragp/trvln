import { deepStrictEqual as assertEquals, strictEqual } from "node:assert/strict";
import { completeTripDetails, missingFields, settleBy } from "./tripDetails.ts";

const FALLBACK = { destination: "Nosara, Costa Rica", dayCount: 7, noFlight: false };

Deno.test("settleBy returns the value when the promise beats the deadline", async () => {
  const r = await settleBy(Promise.resolve(42), Date.now() + 1000);
  assertEquals(r, { ok: true, value: 42 });
});

Deno.test("settleBy times out instead of waiting past the deadline", async () => {
  const never = new Promise<number>(() => {});
  const start = Date.now();
  const r = await settleBy(never, Date.now() + 20);
  strictEqual(r.ok, false);
  strictEqual(!r.ok && r.timedOut, true);
  strictEqual(Date.now() - start < 1000, true);
});

Deno.test("settleBy turns a rejection into a result rather than throwing", async () => {
  const r = await settleBy(Promise.reject(new Error("boom")), Date.now() + 1000);
  strictEqual(r.ok, false);
  strictEqual(!r.ok && r.timedOut, false);
});

Deno.test("settleBy past the deadline still takes work that already finished", async () => {
  const done = Promise.resolve("ready");
  await done;
  assertEquals(await settleBy(done, Date.now() - 1), { ok: true, value: "ready" });
  const r = await settleBy(new Promise(() => {}), Date.now() - 1);
  strictEqual(!r.ok && r.timedOut, true);
});

Deno.test("completeTripDetails keeps a good answer and puts what must be said first", () => {
  const out = completeTripDetails({
    summary: { destination: "Nosara", duration: "7 days", highlights: ["Surf"], assumptions: ["Rental car"] },
    budget: { items: [{ category: "Flights", range: "$500" }], total: "$2,000" },
    flights: { options: [{ airline: "Avianca" }] },
    bookingChecklist: [{ item: "Flights", priority: "high" }],
    alternatives: [{ title: "Add Monteverde" }],
  }, FALLBACK, ["Day 4 could not be generated"]);
  assertEquals((out.summary as Record<string, unknown>).assumptions, ["Day 4 could not be generated", "Rental car"]);
  assertEquals((out.budget as Record<string, unknown>).total, "$2,000");
  assertEquals((out.flights as Record<string, unknown>).options, [{ airline: "Avianca" }]);
  assertEquals(out.alternatives, [{ title: "Add Monteverde" }]);
});

Deno.test("completeTripDetails produces a renderable shape when the pass failed", () => {
  const out = completeTripDetails(null, FALLBACK);
  const summary = out.summary as Record<string, unknown>;
  strictEqual(summary.destination, "Nosara, Costa Rica");
  strictEqual(summary.duration, "7 days");
  assertEquals(summary.highlights, []);
  strictEqual((summary.assumptions as string[]).length, 1);
  assertEquals((out.budget as Record<string, unknown>).items, []);
  assertEquals((out.flights as Record<string, unknown>).options, []);
  assertEquals(out.bookingChecklist, []);
});

Deno.test("completeTripDetails repairs wrong types and honours noFlight", () => {
  const out = completeTripDetails({
    summary: { highlights: "great trip", assumptions: "solo" },
    budget: { items: "lots" },
    flights: { options: [{ airline: "X" }] },
    bookingChecklist: "none",
  }, { ...FALLBACK, noFlight: true });
  const summary = out.summary as Record<string, unknown>;
  assertEquals(summary.highlights, []);
  // An unusable checklist counts as missing; flights are not needed at all.
  assertEquals(summary.assumptions, [
    "The booking checklist could not be prepared in time — regenerate this version to fill it in.",
  ]);
  assertEquals((out.budget as Record<string, unknown>).items, []);
  assertEquals(out.flights, { skip: true, options: [] });
  assertEquals(out.bookingChecklist, []);
});

Deno.test("completeTripDetails names only the parts that are missing", () => {
  const out = completeTripDetails({
    summary: { highlights: ["Surf"], totalBudget: "$9" },
    budget: { items: [{ category: "Flights" }], total: "$2,000" },
  }, FALLBACK);
  const summary = out.summary as Record<string, unknown>;
  assertEquals(summary.assumptions, [
    "The flights and booking checklist could not be prepared in time — regenerate this version to fill them in.",
  ]);
  strictEqual(summary.totalBudget, "$2,000");
});

Deno.test("completeTripDetails adds no note when every part arrived", () => {
  const out = completeTripDetails({
    summary: { highlights: [] }, budget: { items: [], total: "" }, flights: { options: [] }, bookingChecklist: [],
  }, FALLBACK);
  assertEquals((out.summary as Record<string, unknown>).assumptions, []);
});

Deno.test("completeTripDetails drops a planner note the overview copied word for word", () => {
  const note = "Day 7: eat at Riva Grill if the flight is early.";
  const out = completeTripDetails(
    {
      summary: { destination: "Lake Tahoe", duration: "7 days", highlights: [], assumptions: [note, "Smoke can close trails."] },
      budget: { items: [], total: "$1" },
      flights: { options: [] },
      bookingChecklist: [],
    },
    FALLBACK,
    ["Day 3 could not be generated"],
    [`  ${note.replace("Riva", "riva")} `],
  );
  assertEquals((out.summary as Record<string, unknown>).assumptions, ["Day 3 could not be generated", note.replace("Riva", "riva"), "Smoke can close trails."]);
});

Deno.test("missingFields names what an answer left out or wrote in the wrong shape", () => {
  const all = ["summary", "flights", "alternatives"];
  assertEquals(missingFields({ summary: { destination: "Peru" }, flights: { options: [] }, alternatives: [] }, all), []);
  assertEquals(missingFields({ summary: { destination: "Lisbon" } }, all), ["flights", "alternatives"]);
  assertEquals(missingFields({}, all), all);
  assertEquals(missingFields({ summary: {}, flights: "TAP", alternatives: null }, all), all);
  assertEquals(missingFields(null, ["bookingChecklist"]), ["bookingChecklist"]);
});
