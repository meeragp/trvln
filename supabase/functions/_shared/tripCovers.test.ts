import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { buildCoverPrompt, shapeCovers } from "./tripCovers.ts";

const options = [
  { id: "a", name: "Red Rock Retreat", tagline: "Canyon hikes", place: "Zion National Park, Utah" },
  { id: "b", name: "Baja Desert Coast", place: "La Paz, Mexico" },
];

Deno.test("buildCoverPrompt: lists each option with its place", () => {
  const p = buildCoverPrompt(options);
  assert(p.includes('"name":"Red Rock Retreat"') && p.includes('"tagline":"Canyon hikes"'));
  assert(p.includes('"option":2') && p.includes("La Paz, Mexico"));
});

Deno.test("shapeCovers: maps answers to options by number, skipping junk", () => {
  const out = shapeCovers({
    covers: [
      { option: 2, sight: " Balandra Beach, La Paz, Mexico " },
      { option: 1, sight: null },
      { option: 9, sight: "Nowhere" },
      { option: 2, sight: "Second answer" },
      "junk",
    ],
  }, options);
  assertEquals([...out], [["b", "Balandra Beach, La Paz, Mexico"]]);
  assertEquals(shapeCovers("nope", options).size, 0);
});

Deno.test("buildCoverPrompt: says when the trip is, so the sight fits the season", () => {
  const p = buildCoverPrompt([{ id: "w", name: "Alpine Summer", place: "Whistler, Canada", when: "August" }]);
  assert(p.includes('"when":"August"'));
  assert(p.includes("never a ski run"));
  assert(!buildCoverPrompt(options).includes('"when"'));
});
