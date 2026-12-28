import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { destinationInstructions, elsewhereInstructions, FALLBACK_THEMES, finalizeThemes, moreInstructions, passedOnSection, responseFormat, shapeInstructions, themeContextFor, uniqueId } from "./themes.ts";

const raw = [
  { id: "volcano", name: "Jungle Volcano Trek", emoji: "🌋", tagline: "a", destination: ["Antigua, Guatemala"] },
  { id: "patagonia", name: "Patagonian Wilderness Hike", emoji: "🏔️", tagline: "b", destination: ["Torres del Paine, Chile"] },
  { id: "coast", name: "Wild Coast", emoji: "🌊", tagline: "c", destination: "Big Sur, California" },
];

Deno.test("with no destination named, each theme keeps its own and the first takes the researched one", () => {
  const themes = finalizeThemes(raw, { pickDestinations: true, chosen: ["Oaxaca, Mexico"] });
  assertEquals(themes.map(t => t.destination), [["Oaxaca, Mexico"], ["Torres del Paine, Chile"], ["Big Sur, California"]]);
  assertEquals(themes.map(t => !!t.sharesResearch), [true, false, false]);
});

Deno.test("a later theme that lands on the researched destination shares the research", () => {
  const themes = finalizeThemes(
    [raw[0], { ...raw[1], destination: [" oaxaca, mexico "] }],
    { pickDestinations: true, chosen: ["Oaxaca, Mexico"] },
  );
  assertEquals(themes[1].destination, ["Oaxaca, Mexico"]);
  assert(themes[1].sharesResearch);
});

Deno.test("without researched destination, themes keep the ones they were given and share nothing", () => {
  const themes = finalizeThemes(raw, { pickDestinations: true, chosen: null });
  assertEquals(themes.map(t => t.destination), [["Antigua, Guatemala"], ["Torres del Paine, Chile"], ["Big Sur, California"]]);
  assert(themes.every(t => !t.sharesResearch));
  // A theme the model gave no destination is left for generate to resolve from its name.
  const [missing] = finalizeThemes([{ ...raw[1], destination: [] }], { pickDestinations: true, chosen: null });
  assertEquals(missing.destination, undefined);
});

Deno.test("generic fallback themes all stay where the research is", () => {
  const themes = finalizeThemes(null, { pickDestinations: true, chosen: ["Oaxaca, Mexico"] });
  assertEquals(themes.map(t => t.id), FALLBACK_THEMES.map(t => t.id));
  assert(themes.every(t => t.sharesResearch && t.destination?.[0] === "Oaxaca, Mexico"));
});

Deno.test("a destination the traveler named means no per-theme destinations", () => {
  const themes = finalizeThemes(raw, { pickDestinations: false, chosen: null });
  assert(themes.every(t => t.destination === undefined && t.sharesResearch === undefined));
  assertEquals(destinationInstructions(false, null), "");
  assert(!responseFormat(false).includes("destination"));
  assert(responseFormat(true).includes("destination"));
  assert(destinationInstructions(true, ["Oaxaca, Mexico"]).includes("Theme 1 MUST be set in Oaxaca, Mexico"));
  assert(destinationInstructions(true, null).includes("do not travel"));
});

Deno.test("options the traveler passed on are listed with why, so a reason rules out more than the one place", () => {
  assertEquals(passedOnSection([]), "");
  const section = passedOnSection([
    { name: "Glaciers & Waterfalls", destination: ["South Coast, Iceland"], reason: "Wrong time of year. Too cold in winter" },
    { name: "Wild Coast" },
  ]);
  assert(section.includes("Glaciers & Waterfalls (South Coast, Iceland)"));
  assert(section.includes('Why they passed: "Wrong time of year. Too cold in winter"'));
  assert(section.includes("Wild Coast\n  (No reason given)"));
});

Deno.test("asking for one more names the options kept, the ask, and the ones passed on", () => {
  const text = moreInstructions(1, [{ name: "Volcano & Jungle", destination: ["La Fortuna, Costa Rica"] }], [{ name: "Glaciers" }], "somewhere warm");
  assert(text.includes("one more option"));
  assert(text.includes("- Volcano & Jungle (La Fortuna, Costa Rica)"));
  assert(text.includes("a different destination"));
  assert(text.includes('"somewhere warm"'));
  assert(text.includes("Never suggest an option they passed on"));
  // Nothing passed on and nothing asked: neither is mentioned.
  const plain = moreInstructions(1, [{ name: "Ramen Pilgrimage" }], [], "");
  assert(!plain.includes("passed on") && !plain.includes("in their words") && !plain.includes("different destination"));
  assert(responseFormat(true, 1).includes("JSON array of 1 object,"));
  assert(destinationInstructions(true, null, 1).includes("The theme must be set in a destination"));
});

Deno.test("more options keep only what was asked for, with ids not already taken, and no generic fallback", () => {
  const taken = new Set(["volcano", "coast"]);
  const themes = finalizeThemes(raw, { pickDestinations: true, chosen: null, count: 1, taken });
  assertEquals(themes.length, 1);
  assertEquals(themes[0].id, "volcano_2");
  assertEquals(themes[0].destination, ["Antigua, Guatemala"]);
  assertEquals(finalizeThemes(null, { pickDestinations: true, chosen: null, count: 1, taken }), []);
  // Two the model gave the same id stay apart.
  const twins = finalizeThemes([raw[0], raw[0]], { pickDestinations: false, chosen: null });
  assertEquals(twins.map(t => t.id), ["volcano", "volcano_2"]);
  assertEquals(uniqueId("coast", new Set(["coast", "coast_2"])), "coast_3");
});

Deno.test("a note left on an option before it was written reaches its plan, and outranks the theme", () => {
  const plain = themeContextFor({ name: "Volcano & Jungle", emoji: "🌋" });
  assert(plain.startsWith("## 🌋 THEME: VOLCANO & JUNGLE"));
  assert(!plain.includes("asked, in their words"));
  // Blank notes are no note.
  assertEquals(themeContextFor({ name: "Volcano & Jungle", emoji: "🌋", note: "   " }), plain);
  const noted = themeContextFor({ name: "Volcano & Jungle", emoji: "🌋", note: " less driving between towns " });
  assert(noted.startsWith(plain));
  assert(noted.includes('asked, in their words: "less driving between towns"'));
  assert(noted.includes("their ask wins"));
  assertEquals(themeContextFor(undefined), "");
  assertEquals(themeContextFor({ name: "" }), "");
});

Deno.test("more options: ids the model repeats, or leaves out, still come back unique", () => {
  const taken = new Set(["theme_1"]);
  const [noId] = finalizeThemes([{ name: "Coast", emoji: "🌊", tagline: "x" }], { pickDestinations: false, chosen: null, count: 1, taken });
  assertEquals(noId.id, "theme_1_2");
  // The caller's set is left alone: it may be reused for the next request.
  assertEquals([...taken], ["theme_1"]);
  // Asking for one never returns more than one, whatever the model sends.
  assertEquals(finalizeThemes(raw, { pickDestinations: true, chosen: null, count: 1, taken: new Set() }).length, 1);
  // An empty answer is nothing, not the generic fallbacks.
  assertEquals(finalizeThemes([], { pickDestinations: true, chosen: null, count: 1, taken: new Set() }), []);
});

Deno.test("a name written with its emoji in front loses the repeat, and nothing else", () => {
  const [a, b, c] = finalizeThemes([
    { id: "a", name: "🌵 Desert Canyons", emoji: "🌵", tagline: "" },
    { id: "b", name: "Desert 🌵 Canyons", emoji: "🌵", tagline: "" },
    { id: "c", name: "🌵", emoji: "🌵", tagline: "" },
  ], { pickDestinations: false, chosen: null });
  assertEquals([a.name, b.name, c.name], ["Desert Canyons", "Desert 🌵 Canyons", "🌵"]);
});

Deno.test("asking for more says every input still holds and an empty answer is not one", () => {
  const text = moreInstructions(1, [], [], "");
  assert(text.includes("Everything in their inputs still applies"));
  assert(text.includes("never an empty array"));
});


Deno.test("with a destination named, options must differ in how they are built, and carry that to the planner", () => {
  const text = shapeInstructions(false);
  assert(text.includes("Every pair of themes must differ"));
  assert(text.includes("every destination they named"));
  assert(shapeInstructions(false, 1).includes("differ from each option they already have"));
  assert(responseFormat(false).includes('"shape"'));
  // Different places already set them apart.
  assertEquals(shapeInstructions(true), "");
  assert(!responseFormat(true).includes('"shape"'));

  const shaped = { id: "a", name: "Old Hills", emoji: "🌿", tagline: "Slow days", shape: " Based in Alfama. " };
  assertEquals(finalizeThemes([shaped], { pickDestinations: false, chosen: null })[0].shape, "Based in Alfama.");
  assertEquals(finalizeThemes([{ ...shaped, shape: 3 }], { pickDestinations: false, chosen: null })[0].shape, undefined);
  assert(moreInstructions(1, [shaped], [], "").includes("How it is built:  Based in Alfama."));
});

Deno.test("the planner is given the tagline, the shape and the other options in the same place", () => {
  const lisbon = { name: "Old Hills", emoji: "🌿", tagline: "Slow days in Alfama", shape: "One base in Alfama." };
  const others = [{ name: "Coast & Sintra", tagline: "Palaces and surf", shape: "Two nights in Cascais." }];
  const text = themeContextFor(lisbon, others);
  assert(text.includes('"Slow days in Alfama"'));
  assert(text.includes("How this version is built: One base in Alfama."));
  assert(text.includes("- Coast & Sintra — Palaces and surf\n  How it is built: Two nights in Cascais."));
  assert(text.includes("This never overrides the traveler"));
  // Nothing beside it: no mention of other versions to tell apart.
  assert(!themeContextFor(lisbon).includes("these other versions"));
  // Options set elsewhere can't overlap with it.
  const peru = { name: "Inca Trail", destination: ["Cusco, Peru"] };
  assert(!themeContextFor(peru, [{ name: "Wild Coast", destination: ["Big Sur, California"] }]).includes("these other versions"));
  assert(themeContextFor(peru, [{ name: "Culinary Cusco", destination: ["cusco, peru"] }]).includes("- Culinary Cusco"));
  // The traveler's note still comes last and outranks the theme.
  assert(themeContextFor({ ...lisbon, note: "less walking" }, others).endsWith("their ask wins."));
});

Deno.test("an option asked to go elsewhere keeps its destination on a trip that names its places", () => {
  const opts = { pickDestinations: false, chosen: null, count: 1, taken: new Set<string>(), elsewhere: ["La Paz, Bolivia"] };
  const peru = { id: "inca", name: "Machu Picchu Trek", emoji: "🏔️", tagline: "x", shape: "Cusco base.", destination: ["Cusco, Peru"] };
  const [there] = finalizeThemes([peru], opts);
  assertEquals(there.destination, ["Cusco, Peru"]);
  assertEquals(there.shape, "Cusco base.");
  // The trip's own places are no destination of its own, nor is one nobody asked for.
  assertEquals(finalizeThemes([{ ...peru, destination: ["la paz, bolivia"] }], opts)[0].destination, undefined);
  assertEquals(finalizeThemes([peru], { ...opts, elsewhere: undefined })[0].destination, undefined);
  assert(elsewhereInstructions(["La Paz, Bolivia"]).includes("that wins over the places named for the trip"));
  assert(responseFormat(false, 1, true).includes('"destination"'));
});

Deno.test("a trip around an event: options go to different places and all end at the event", () => {
  const eventPlace = "La Paz, Bolivia";
  const chosen = ["Uyuni, Bolivia", eventPlace];
  const themes = finalizeThemes([
    { id: "a", name: "Salt Flats", emoji: "🧂", tagline: "x", destination: ["Uyuni, Bolivia"] },
    { id: "b", name: "Machu Picchu", emoji: "🏔️", tagline: "x", destination: ["Cusco, Peru"] },
    { id: "c", name: "Atacama Skies", emoji: "🌵", tagline: "x" },
  ], { pickDestinations: true, chosen, eventPlace });
  assertEquals(themes.map(t => t.destination), [chosen, ["Cusco, Peru", eventPlace], undefined]);
  assertEquals(themes.map(t => !!t.sharesResearch), [true, false, false]);
  const text = destinationInstructions(true, chosen, 3, eventPlace);
  assert(text.includes("At most one of the themes may spend its free days in the same country"));
  assert(!destinationInstructions(true, null).includes("event"));
});
