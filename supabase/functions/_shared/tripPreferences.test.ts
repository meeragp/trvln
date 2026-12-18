import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  departureLineFor, describeTrip, flightBudgetText, getBudgetLabel, isBudgetSet, originsOf,
  originsPlanningNotes, PreferencesSchema, stayBudgetText,
} from "./tripPreferences.ts";

const prefs = (extra: Record<string, unknown> = {}) => PreferencesSchema.parse({ cities: ["Lisbon"], ...extra });

Deno.test("a weekend is Friday to Sunday", () => {
  const { durationContext } = describeTrip(prefs({ durationFlexibility: "weekend" }));
  assert(durationContext.includes("Friday to Sunday"));
  assert(durationContext.includes("2 nights"));
});

Deno.test("a budget counts as set unless the request says it was not", () => {
  assertEquals(isBudgetSet(undefined), true);
  assertEquals(isBudgetSet(true), true);
  assertEquals(isBudgetSet(false), false);
  const trip = describeTrip(prefs({ stayBudgetSet: false, flightBudgetSet: false }));
  assertEquals(trip.stayBudgetSet, false);
  assertEquals(trip.flightBudgetSet, false);
  assertEquals(describeTrip(prefs()).stayBudgetSet, true);
});

Deno.test("an unset budget is never stated as the traveler's", () => {
  const info = getBudgetLabel(50);
  assert(stayBudgetText(info, true).startsWith("Moderate"));
  assert(stayBudgetText(info, false).startsWith("Not set by the traveler"));
  assert(!stayBudgetText(info, false).startsWith("Moderate"));
  assert(flightBudgetText("$300-$600", true).includes("$300-$600"));
  assert(!flightBudgetText("$300-$600", false).includes("$300"));
});

Deno.test("every airport the party flies from, main one first, repeats dropped", () => {
  assertEquals(originsOf("Boston (BOS)", ["", "Chicago (ORD)", "boston (bos)", " Denver (DEN) "]), ["Boston (BOS)", "Chicago (ORD)", "Denver (DEN)"]);
  assertEquals(originsOf("", []), []);
  assertEquals(departureLineFor([]), "");
  assertEquals(departureLineFor(["Boston"]), "- Departing from: Boston");
  assert(departureLineFor(["Boston", "Chicago"]).includes("several places"));
  assertEquals(originsPlanningNotes(["Boston"]), "");
  assert(originsPlanningNotes(["Boston", "Chicago"]).includes("from each origin"));
});

Deno.test("the trip says where everyone flies from, unless there is no flight", () => {
  const trip = describeTrip(prefs({ departureCity: "Boston", extraDepartures: ["Chicago"] }));
  assertEquals(trip.origins, ["Boston", "Chicago"]);
  assert(trip.originsNotes.length > 0);
  assertEquals(describeTrip(prefs({ departureCity: "Boston", extraDepartures: ["Chicago"], noFlight: true })).originsNotes, "");
});

Deno.test("the picker's old Bay Area code is read as the Bay Area, not Orlando Sanford", () => {
  const bay = "San Francisco Bay Area (SFO, OAK, SJC)";
  const p = prefs({ departureCity: "SFB", extraDepartures: ["sfb", "JFK"] });
  assertEquals(p.departureCity, bay);
  assertEquals(describeTrip(p).origins, [bay, "JFK"]);
  assertEquals(prefs({ departureCity: "HOU" }).departureCity, "HOU");
});
