import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { destinationInstructions, FALLBACK_THEMES, finalizeThemes, responseFormat } from "./themes.ts";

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
