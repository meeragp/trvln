// A swapped stop is a different place: its price and link come back with it,
// and the traveler's note is what the replacement must satisfy.
import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { feedbackInstruction, historyBlock, isRepeat, mapsSearchUrl, parseReplacement, swapResearchQuery, problemText, swapProblem } from "./itemUpdate.ts";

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

Deno.test("a place already turned down is recognised however it is written", () => {
  assert(isRepeat("Café Mistral", ["cafe mistral"], true));
  assert(isRepeat("Mistral Roma Norte", ["Mistral"], true));
  assert(isRepeat("Contramar", ["New Year's Eve dinner at Contramar"], false));
  assert(!isRepeat("New Year's Eve dinner at Mistral", ["New Year's Eve dinner at Contramar"], false));
  // A longer activity title can be a different outing.
  assert(!isRepeat("Sunset kayaking on the bay", ["Kayaking"], false));
  assert(!isRepeat("Mistral", [], true));
});

Deno.test("a second request carries the first one and what was turned down", () => {
  const text = historyBlock(["Contramar", "Broka"], ["fun, lively but also romantic"]);
  assert(text.includes("- Contramar\n- Broka"));
  assert(text.includes('"fun, lively but also romantic"'));
  assertEquals(historyBlock([], []), "");
});

Deno.test("the search knows the date, the whole request and what to skip", () => {
  const q = swapResearchQuery({
    itemContent: "Contramar: Seafood", itemContext: "Day 3: Roma > Evening", itemDate: "Thursday, December 31, 2026",
    area: "Mexico City", requests: ["lively but romantic", "fancier"], rejected: ["Contramar"],
  });
  assert(q.includes("Mexico City"));
  assert(q.includes("Thursday, December 31, 2026, Day 3: Roma > Evening"));
  assert(q.includes('"lively but romantic"; then "fancier"'));
  assert(q.includes("do not include: Contramar"));
});

Deno.test("source marks from the research stay off the card", () => {
  assertEquals(parseReplacement('{"name": "Mistral [2]", "description": "Piano, then a DJ [1][3].", "priceRange": "MX$3,300/person"}', true)?.description, "Piano, then a DJ.");
});

Deno.test("a restaurant in another city, or already in the day, can't replace a stop", () => {
  const moab = { lat: 38.5733, lng: -109.5498 };
  const base = { name: "Sabai Thai Kitchen", isDining: true, rejected: ["Desert Bistro"], taken: ["Moab Diner"], near: [moab] };
  assertEquals(swapProblem({ ...base, at: { lat: 29.6256, lng: -98.4963 } }), "far");
  assertEquals(swapProblem({ ...base, at: { lat: 38.5625, lng: -109.5497 } }), null);
  assertEquals(swapProblem({ ...base, name: "The Moab Diner" }), "taken");
  assertEquals(swapProblem({ ...base, name: "Desert Bistro" }), "repeat");
  // Nothing found, or nothing to compare with, proves nothing.
  assertEquals(swapProblem(base), null);
  assertEquals(swapProblem({ ...base, near: [], at: { lat: 29.6256, lng: -98.4963 } }), null);
  assert(problemText("far", "Sabai Thai Kitchen", "Moab").includes("not in or near Moab"));
});
