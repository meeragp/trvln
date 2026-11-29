import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { groupPlanningNotes, partyFor, stayBudgetFor, travelersLabelFor } from "./party.ts";
import { describeTrip, PreferencesSchema } from "./tripPreferences.ts";

const assertStringIncludes = (actual: string, expected: string) =>
  assert(actual.includes(expected), `expected "${actual}" to include "${expected}"`);

Deno.test("solo and couple keep the plain nightly budget and add no group notes", () => {
  assertEquals(stayBudgetFor(50, 100, partyFor("couple", 8)), "$50-$100/night");
  assertEquals(groupPlanningNotes(partyFor("solo")), "");
  assertEquals(travelersLabelFor("couple", 8), "A couple");
});

Deno.test("a group's stay budget is the nightly total for everyone", () => {
  const party = partyFor("friends", 6);
  assertEquals(party?.bedrooms, 3);
  assertEquals(stayBudgetFor(50, 100, party), "$50-$100/night for the whole group of 6");
  assertEquals(stayBudgetFor(200, null, partyFor("family", 4)), "$200+/night for the whole group of 4");
});

Deno.test("group size runs up to 20", () => {
  assertEquals(partyFor("friends", 20)?.size, 20);
  assertEquals(partyFor("friends", 30)?.size, 20);
  assertStringIncludes(groupPlanningNotes(partyFor("friends", 16)), "minibus");
});

Deno.test("describeTrip carries the head count into every prompt field", () => {
  const trip = describeTrip(PreferencesSchema.parse({ travelers: "friends", groupSize: 8, budgetAccommodation: 50 }));
  assertEquals(trip.travelersLabel, "A group of 8 friends");
  assertEquals(trip.budgetInfo.accommodation, "$50-$100/night for the whole group of 8");
  assertStringIncludes(trip.budgetInfo.daily, "per person");
  assertStringIncludes(trip.groupNotes, "sleep all 8");
  assertStringIncludes(trip.groupNotes, "van");
});

Deno.test("a saved trip without a head count falls back to the default", () => {
  const trip = describeTrip(PreferencesSchema.parse({ travelers: "family" }));
  assertEquals(trip.travelersLabel, "A family of 4 with kids");
  assert(!trip.groupNotes.includes("van"));
});
