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
    { title: "Sunset in Valle de la Luna", effort: "Easy · late afternoon", place: "Valle de la Luna, Chile", dayNumber: null, stop: null },
    { title: "Dawn at the El Tatio geysers", effort: "4:30am pickup · 4,300 m", place: null, dayNumber: null, stop: null },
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
  }, [], [{ dayNumber: 1 }, { dayNumber: 2 }, { dayNumber: 3 }]);
  assertEquals(out.days, [
    { dayNumber: 1, effort: "Flights + 1.5h drive", place: null, travel: { from: "Home", to: "San Pedro de Atacama", mode: "flight" } },
    { dayNumber: 2, effort: "Easy", place: "Valle de la Luna, Chile", travel: null },
  ]);
});

Deno.test("shapeAnswer: garbage in, nothing out", () => {
  assertEquals(shapeAnswer("nope", [], [{ dayNumber: 1 }]), { moments: [], days: [] });
});

const days = [
  { dayNumber: 1, stops: ["Valle de la Luna"], meals: ["Adobe"] },
  { dayNumber: 2, stops: ["El Tatio Geysers", "Machuca village"] },
];

Deno.test("buildPrompt: lists each day's meals and asks where each highlight is planned", () => {
  const prompt = buildPrompt("San Pedro de Atacama, Chile", highlights, [
    { dayNumber: 1, title: "Valle de la Luna", location: "San Pedro", stops: ["Valle de la Luna"], meals: ["Adobe"] },
  ]);
  assert(prompt.includes('"meals":["Adobe"]'));
  assert(/null when no day above contains it/.test(prompt));
  assert(/copied exactly as written there/.test(prompt));
});

Deno.test("shapeAnswer: a moment's day and stop, the stop only when that day has it", () => {
  const out = shapeAnswer({
    moments: [
      { title: "Sunset in Valle de la Luna", day: 1, stop: "valle de la luna" },
      { title: "Dawn at El Tatio", day: 2, stop: "Valle de la Luna" },
    ],
    days: [],
  }, highlights, days);
  assertEquals(out.moments.map(m => [m.dayNumber, m.stop]), [[1, "Valle de la Luna"], [2, null]]);
});

Deno.test("shapeAnswer: drops a highlight no day contains, keeps one whose day is merely unknown", () => {
  const out = shapeAnswer({
    moments: [
      { title: "Brewery in Function Junction", day: null, stop: null },
      { title: "Dawn at El Tatio", day: 9 },
      { title: "Machuca", effort: "Easy" },
    ],
    days: [],
  }, [...highlights, "Machuca village"], days);
  assertEquals(out.moments.map(m => [m.title, m.dayNumber]), [["Dawn at El Tatio", null], ["Machuca", null]]);
});
