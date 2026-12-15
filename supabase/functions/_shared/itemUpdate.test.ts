// A swapped stop is a different place: its price and link come back with it,
// and the traveler's note is what the replacement must satisfy.
import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { feedbackInstruction, mapsSearchUrl, parseReplacement } from "./itemUpdate.ts";

Deno.test("a restaurant reply carries its own price and a link to find it", () => {
  const raw = '```json\n{"name": "Sunset Grill", "description": "Steaks above town.", "priceRange": "$60–$90/person"}\n```';
  assertEquals(parseReplacement(raw, true, "Moab"), {
    name: "Sunset Grill",
    description: "Steaks above town.",
    price: "$60–$90/person",
    url: "https://www.google.com/maps/search/?api=1&query=Sunset%20Grill%20Moab",
  });
});

Deno.test("an activity reply reads its cost; a missing price is left out", () => {
  assertEquals(parseReplacement('{"name": "Canyon hike", "description": "Up the wash.", "cost": "Free"}', false)?.price, "Free");
  assertEquals(parseReplacement('{"name": "Canyon hike", "description": "Up the wash."}', false)?.price, undefined);
});

Deno.test("no replacement from a reply that is not usable JSON", () => {
  assertEquals(parseReplacement("Try Sunset Grill instead.", true), null);
  assertEquals(parseReplacement('{"name": "Sunset Grill"}', true), null);
});

Deno.test("the link searches the name in its area, or the name alone", () => {
  assertEquals(mapsSearchUrl("Café du Monde", "New Orleans"),
    "https://www.google.com/maps/search/?api=1&query=Caf%C3%A9%20du%20Monde%20New%20Orleans");
  assertEquals(mapsSearchUrl("Sunset Grill"), "https://www.google.com/maps/search/?api=1&query=Sunset%20Grill");
});

Deno.test("a note sent without a vote is a change request the replacement must satisfy", () => {
  const text = feedbackInstruction(null, "somewhere fancier", true);
  assert(text.includes("CHANGED"));
  assert(text.includes('"somewhere fancier"'));
  assert(text.includes("even where it departs from the trip's general budget"));
});

Deno.test("a thumbs-down with no note still asks for something different", () => {
  const text = feedbackInstruction("down", null, false);
  assert(text.includes("DISLIKES this activity"));
  assert(!text.includes("Their request"));
});
