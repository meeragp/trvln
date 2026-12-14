import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { buildPrompt, shapeAnswer } from "./tripPictures.ts";

const highlights = [
  "Sunset walk through Valle de la Luna and Valle de la Muerte",
  "Dawn at the El Tatio geysers",
];

Deno.test("buildPrompt: names every highlight and day, and asks for facts, not verdicts", () => {
  const prompt = buildPrompt("San Pedro de Atacama, Chile", highlights, [
    { dayNumber: 1, title: "Arrive in San Pedro", location: "San Pedro de Atacama", transitNote: "Fly to Calama, 1.5h drive", stops: [] },
    { dayNumber: 2, title: "El Tatio at dawn", location: "San Pedro de Atacama", stops: ["El Tatio Geysers"] },
  ]);
  for (const h of highlights) assert(prompt.includes(h));
  assert(prompt.includes('"title":"El Tatio at dawn"'));
  assert(prompt.includes("Fly to Calama, 1.5h drive"));
  assert(/leave a fact out rather than guess/.test(prompt));
  assert(/Never a tour company, hotel, restaurant/.test(prompt));
});

Deno.test("shapeAnswer: one moment per highlight in order, falling back to the highlight's words", () => {
  const out = shapeAnswer({
    moments: [
      { title: "Sunset in Valle de la Luna", effort: "Easy · late afternoon", place: "Valle de la Luna, Chile" },
      { title: "", effort: "4:30am pickup · 4,300 m", place: "null" },
    ],
    days: [],
  }, highlights, []);
  assertEquals(out.moments, [
    { title: "Sunset in Valle de la Luna", effort: "Easy · late afternoon", place: "Valle de la Luna, Chile" },
    { title: "Dawn at the El Tatio geysers", effort: "4:30am pickup · 4,300 m", place: null },
  ]);
});

Deno.test("shapeAnswer: days by number, travel only when complete and of a known mode", () => {
  const out = shapeAnswer({
    moments: [],
    days: [
      { day: 1, effort: "Flights + 1.5h drive", place: null, travel: { from: "Home", to: "San Pedro de Atacama", mode: "flight" } },
      { day: 2, effort: "Easy", place: "Valle de la Luna, Chile", travel: { from: "A", to: "B", mode: "rocket" } },
      { day: 9, effort: "Not a day of this trip", place: null, travel: null },
    ],
  }, [], [1, 2, 3]);
  assertEquals(out.days, [
    { dayNumber: 1, effort: "Flights + 1.5h drive", place: null, travel: { from: "Home", to: "San Pedro de Atacama", mode: "flight" } },
    { dayNumber: 2, effort: "Easy", place: "Valle de la Luna, Chile", travel: null },
  ]);
});

Deno.test("shapeAnswer: garbage in, nothing out", () => {
  assertEquals(shapeAnswer("nope", [], [1]), { moments: [], days: [] });
});
