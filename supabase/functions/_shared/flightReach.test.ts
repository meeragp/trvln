import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { farthestAllowed, flightReach, placeQueries, reachLine, tooFarNote } from "./flightReach.ts";

const sfo = { departureCity: "San Francisco (SFO)", durationFlexibility: "1-week" };

Deno.test("the flight budget sets how far a trip may go; luxury has no limit", () => {
  assertEquals(flightReach({ ...sfo, budgetFlight: 10 })?.maxKm, 6000);
  assertEquals(flightReach({ ...sfo, budgetFlight: 30 })?.maxKm, 10000);
  assertEquals(flightReach({ ...sfo, budgetFlight: 50 })?.maxKm, 10000);
  assertEquals(flightReach({ ...sfo, budgetFlight: 70 })?.maxKm, 14000);
  assertEquals(flightReach({ ...sfo, budgetFlight: 90 }), null);
  // Unset reads as the form's default (moderate).
  assertEquals(flightReach(sfo)?.why, "a moderate flight budget");
});

Deno.test("a short trip can't go far, whatever the budget", () => {
  assertEquals(flightReach({ ...sfo, budgetFlight: 90, durationFlexibility: "weekend" })?.maxKm, 4000);
  assertEquals(flightReach({ ...sfo, budgetFlight: 30, durationFlexibility: "long-weekend" })?.maxKm, 7000);
  assertEquals(flightReach({ ...sfo, budgetFlight: 30, durationFlexibility: "strict", durationDays: 3 })?.why, "a trip of only a few days");
  assertEquals(flightReach({ ...sfo, budgetFlight: 30, durationFlexibility: "2-weeks" })?.maxKm, 10000);
});

Deno.test("no flight, or nowhere to fly from, means no reach", () => {
  assertEquals(flightReach({ ...sfo, noFlight: true }), null);
  assertEquals(flightReach({ ...sfo, departureCity: " " }), null);
  assertEquals(reachLine(null, "SFO"), "");
  const line = reachLine({ maxKm: 10000, why: "a moderate flight budget" }, "SFO");
  assert(line.includes("within about 10,000 km of SFO") && line.includes("about 13 hours"), line);
});

Deno.test("a swap is no harder to reach than what it replaces, or than a typical option on screen", () => {
  const reach = { maxKm: 10000, why: "a moderate flight budget" };
  const seen = [{ name: "Madeira", km: 8700 }, { name: "La Fortuna", km: 4900 }];
  const iceland = { name: "Iceland", km: 6900, reason: "Wrong season" };
  // Iceland (6,900) is farther than the typical option (6,800): it sets the cap.
  const cold = farthestAllowed(reach, seen, [iceland], iceland);
  assertEquals(Math.round(cold!.maxKm), Math.round(6900 * 1.15));
  assert(cold!.why.includes("the option it replaces (Iceland"), cold!.why);
  // Swapping a very close option is not boxed in by it: the typical one sets the cap.
  const cabo = { name: "Los Cabos", km: 2400, reason: "Not our vibe" };
  const near = farthestAllowed(reach, seen, [cabo], cabo);
  assertEquals(Math.round(near!.maxKm), Math.round(6800 * 1.15));
  assert(near!.why.includes("the options on screen"), near!.why);
  // Never past the reach.
  const wide = farthestAllowed({ maxKm: 6000, why: "a budget flight budget" }, seen, [iceland], iceland);
  assertEquals(wide!.maxKm, 6000);
});

Deno.test("an added option goes no farther than the farthest seen; one passed on as too far sets a closer cap", () => {
  const reach = { maxKm: 10000, why: "a moderate flight budget" };
  const added = farthestAllowed(reach, [{ name: "La Fortuna", km: 4900 }], [{ name: "Iceland", km: 6900 }]);
  assertEquals(Math.round(added!.maxKm), Math.round(6900 * 1.15));
  const madeira = { name: "Madeira", km: 8700, reason: "Too far" };
  const far = farthestAllowed(reach, [{ name: "La Fortuna", km: 4900 }], [madeira], madeira);
  assertEquals(Math.round(far!.maxKm), Math.round(8700 * 0.85));
  assert(far!.why.includes("as too far"), far!.why);
  // Nothing measured and no reach: no limit; a reach alone still applies.
  assertEquals(farthestAllowed(null, [{ name: "x", km: null }], []), null);
  assertEquals(farthestAllowed(reach, [{ name: "x", km: null }], [], { name: "y", km: null })?.maxKm, 10000);
});

Deno.test("a destination named by its anchor towns is also looked up by its first town", () => {
  assertEquals(placeQueries("La Fortuna to Puerto Viejo, Costa Rica"), ["La Fortuna to Puerto Viejo, Costa Rica", "La Fortuna, Costa Rica"]);
  assertEquals(placeQueries("Tepoztlán & Valle de Bravo, Mexico"), ["Tepoztlán & Valle de Bravo, Mexico", "Tepoztlán, Mexico"]);
  assertEquals(placeQueries("Torres del Paine, Chile (Puerto Natales to Refugio Grey)"), ["Torres del Paine, Chile (Puerto Natales to Refugio Grey)", "Torres del Paine, Chile"]);
  assertEquals(placeQueries("Chiang Mai, Thailand"), ["Chiang Mai, Thailand"]);
});

Deno.test("the retry note names the far places, their distance and the limit", () => {
  const note = tooFarNote([{ destination: "El Calafate, Argentina", km: 10620 }], { maxKm: 7935, why: "x" }, "SFO");
  assert(note.includes("El Calafate, Argentina (about 10,500 km) is too far from SFO"), note);
  assert(note.includes("within about 8,000 km of SFO"), note);
});
