import { deepStrictEqual as assertEquals, ok, strictEqual } from "node:assert/strict";
import { askedOf, askedProblems, isPlanned, leftOutNotes, placesLost, withoutLeftOutRepeats } from "./askedPlaces.ts";

const days = [
  { title: "Bus to the dunes", location: "Huacachina", anchors: ["Sunset buggy, Huacachina"] },
  { title: "Laguna Humantay", location: "Cusco", anchors: ["Humantay hike, Soraypampa"] },
  { title: "Machu Picchu", location: "Aguas Calientes" },
  { title: "Into the forest", location: "Tambopata", area: "Amazon lodge" },
];

Deno.test("a place is found by any of its names, whatever kind of place it is called", () => {
  for (const p of ["Humantay Lake", "Huacachina dunes", "Machu Picchu", "a rainforest lodge in the Amazon"]) ok(isPlanned(p, days), p);
  ok(isPlanned("Rainbow Mountain (Vinicunca)", [{ anchors: ["Vinicunca, Cusipata"] }]));
  ok(!isPlanned("Rainbow Mountain (Vinicunca)", days));
  // An optional extra in a travel line is not the same as having it.
  ok(!isPlanned("Rainbow Mountain", [{ title: "South Valley", transitNote: "Rainbow Mountain is optional" } as never]));
});

Deno.test("a place left out reaches the traveler with its reason, until a day has it", () => {
  const asked = askedOf([
    { place: "Humantay Lake", inTrip: true },
    { place: "Rainbow Mountain", inTrip: false, leftOut: "Rainbow Mountain is at 5,036 m. Two more nights in Cusco would make room for it, on horseback." },
    { place: "Colca Canyon", inTrip: false },
    { place: "  " }, "junk", null,
  ]);
  strictEqual(asked.length, 3);
  const notes = leftOutNotes(asked, days);
  assertEquals(notes[0], asked[1].leftOut);
  ok(notes[1].startsWith("Colca Canyon: not in these 4 days."));
  strictEqual(askedProblems(asked, days).length, 2);
  const withIt = [...days, { title: "Rainbow Mountain on horseback" }];
  strictEqual(leftOutNotes(asked, withIt).length, 1);
});

Deno.test("a place the plan says it has is queried, never announced as missing", () => {
  const asked = askedOf([{ place: "Paracas", inTrip: true }]);
  strictEqual(askedProblems(asked, days).length, 1);
  assertEquals(leftOutNotes(asked, days), []);
  assertEquals(askedOf(undefined), []);
});

Deno.test("the reason a place is out is said once", () => {
  const asked = askedOf([{ place: "Rainbow Mountain", inTrip: false, leftOut: "Rainbow Mountain is at 5,036 m." }]);
  const notes = ["Rainbow Mountain (about 5,000 m) is too steep here.", "Day 7: Rainbow Mountain is visible from the road.", "Carry soles."];
  assertEquals(withoutLeftOutRepeats(notes, asked, days), notes.slice(1));
  assertEquals(withoutLeftOutRepeats(notes, asked, [{ title: "Rainbow Mountain" }]), notes);
});

Deno.test("a new route that takes out a place asked for is noticed, whatever the plan said was in", () => {
  const asked = askedOf([{ place: "Huacachina", inTrip: true }, { place: "Machu Picchu", inTrip: true }, { place: "Colca Canyon", inTrip: false }]);
  assertEquals(placesLost(asked, days, [...days].reverse()), []);
  assertEquals(placesLost(asked, days, [{ title: "Free day in Lima" }, ...days.slice(1)]), ["Huacachina"]);
});
