import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { destinationInstructions, FALLBACK_THEMES, finalizeThemes, moreInstructions, passedOnSection, responseFormat, uniqueId } from "./themes.ts";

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

