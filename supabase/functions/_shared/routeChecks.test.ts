import { deepStrictEqual as assertEquals, ok, strictEqual } from "node:assert/strict";
import { altitudeNote, applyRouteFix, checkRoute, type FixedRoute, renumberDays, type RouteDay } from "./routeChecks.ts";

// Two weeks in Peru in an order that works: low on the coast, the Sacred
// Valley before Cusco, the highest day late.
const goodPeru = (): RouteDay[] => [
  { location: "Lima", hoursOut: 4 },
  { location: "Paracas", hoursOut: 10 },
  { location: "Huacachina", hoursOut: 6 },
  { location: "Lima", hoursOut: 6 },
  { location: "Ollantaytambo", sleepAltitudeM: 2800, highestPointM: 3400, hoursOut: 8 },
  { location: "Aguas Calientes", sleepAltitudeM: 2040, highestPointM: 2900, hoursOut: 7 },
  { location: "Maras", sleepAltitudeM: 3380, highestPointM: 3380, hoursOut: 11 },
  { location: "Maras", sleepAltitudeM: 3380, highestPointM: 3500, hoursOut: 5 },
  { location: "Cusco", sleepAltitudeM: 3400, highestPointM: 4200, hoursOut: 11 },
  { location: "Cusco", sleepAltitudeM: 3400, highestPointM: 3400, hoursOut: 5 },
  { location: "Cusco", sleepAltitudeM: 3400, highestPointM: 5000, hoursOut: 13 },
  { location: "Puerto Maldonado", hoursOut: 7 },
  { location: "Puerto Maldonado", hoursOut: 8 },
  { location: "Lima", hoursOut: 8 },
];

// The plan someone makes from a video: fly to Cusco, go up the mountain.
const eager = (): RouteDay[] => [
  { title: "Lima", location: "Lima", hoursOut: 4, anchors: ["Malecón, Miraflores"] },
  { title: "Fly to Cusco", location: "Cusco", sleepAltitudeM: 3400, highestPointM: 3400, hoursOut: 6, transitNote: "Morning flight from Lima", anchors: ["San Blas"] },
  { title: "Rainbow Mountain", location: "Cusco", sleepAltitudeM: 3400, highestPointM: 5000, hoursOut: 13, anchors: ["Rainbow Mountain"] },
  { title: "Sacred Valley", location: "Ollantaytambo", sleepAltitudeM: 2800, highestPointM: 3400, hoursOut: 8, transitNote: "Drive down from Cusco", anchors: ["Pisac"] },
  { title: "Machu Picchu", location: "Ollantaytambo", sleepAltitudeM: 2800, highestPointM: 2900, hoursOut: 11, anchors: ["Machu Picchu"] },
  { title: "Home", location: "Lima", hoursOut: 6 },
];
const eagerStays = () => [
  { location: "Lima", nights: 1 }, { location: "Cusco", nights: 2, area: "San Blas" }, { location: "Ollantaytambo", nights: 2 },
];
const applied = (r: FixedRoute | { rejected: string }): FixedRoute => {
  if ("rejected" in r) throw new Error(r.rejected);
  return r;
};

Deno.test("a route that acclimatises has nothing wrong with it", () => {
  assertEquals(checkRoute(goodPeru()), []);
});

Deno.test("sleeping high at once and climbing the next day are both caught, on their own days", () => {
  const problems = checkRoute(eager());
  assertEquals(problems.map(p => p.dayNumber), [2, 3]);
  ok(problems[0].finding.includes("3,400 m"));
  ok(problems[1].finding.includes("5,000 m"));
  for (const p of problems) assertEquals([...p.finding.matchAll(/\bday\s+(\d+)/gi)].map(m => Number(m[1])), [p.dayNumber]);
});

Deno.test("trips without altitudes, and heights given as text, are read safely", () => {
  assertEquals(checkRoute([{ location: "Lisbon" }, { location: "Sintra" }, { location: "Lisbon" }]), []);
  strictEqual(checkRoute([{ sleepAltitudeM: "3,400 m" as unknown as number }, {}]).length, 1);
});

Deno.test("a day too long is caught; hard days back to back are the planner's call", () => {
  assertEquals(checkRoute([{ hoursOut: 15 }, { hoursOut: 6 }, { hoursOut: 12 }, { hoursOut: 13 }]).map(p => p.dayNumber), [1]);
});

Deno.test("only health vetoes a new order: a longer day is a trade the route pass may make", () => {
  const fixed = applied(applyRouteFix(goodPeru(), peruStays(), { days: [{ dayNumber: 9, hoursOut: 15 }] }));
  strictEqual(fixed.days[8].hoursOut, 15);
  assertEquals(checkRoute(fixed.days).map(p => [p.dayNumber, p.health]), [[9, false]]);
});

Deno.test("a reordering carries nights, high points and the hotel's area with it", () => {
  const before = eager();
  const fixed = applied(applyRouteFix(before, eagerStays(), {
    order: [1, 4, 5, 2, 3, 6],
    days: [
      { dayNumber: 2, transitNote: "Fly to Cusco and drive straight down to the valley" },
      { dayNumber: 4, title: "Up to Cusco", transitNote: "Train and car up from Ollantaytambo" },
    ],
  }));
  assertEquals(fixed.days.map(d => d.location), ["Lima", "Ollantaytambo", "Ollantaytambo", "Cusco", "Cusco", "Lima"]);
  assertEquals(fixed.days.map(d => d.dayNumber), [1, 2, 3, 4, 5, 6]);
  assertEquals(fixed.stays, [
    { location: "Lima", nights: 1 }, { location: "Ollantaytambo", nights: 2 }, { location: "Cusco", nights: 2, area: "San Blas" },
  ]);
  assertEquals(checkRoute(fixed.days), []);
  // The plan it was made from is left alone.
  assertEquals(before, eager());
});

Deno.test("a journey described from a place the day no longer follows is dropped", () => {
  const fixed = applied(applyRouteFix(eager(), eagerStays(), { order: [1, 4, 5, 2, 3, 6] }));
  strictEqual(fixed.days[1].transitNote, undefined);
  strictEqual(fixed.days[3].transitNote, undefined);
});

Deno.test("moving a night to a lower town changes the stay and clears that day's restaurants", () => {
  const days = eager();
  days[1].dining = { Evening: ["Cicciolina"] };
  days[2].highestPointM = 3400;
  const fixed = applied(applyRouteFix(days, eagerStays(), {
    days: [{ dayNumber: 2, title: "Down to the valley", location: "Ollantaytambo", sleepAltitudeM: 2800, highestPointM: 3400 }],
  }));
  assertEquals(fixed.days[1].dining, {});
  assertEquals(fixed.stays.map(s => [s.location, s.nights]), [["Lima", 1], ["Ollantaytambo", 1], ["Cusco", 1], ["Ollantaytambo", 2]]);
});

Deno.test("a night in a place of its own between two in one town is kept", () => {
  const days: RouteDay[] = ["Arequipa", "Ollantaytambo", "Aguas Calientes", "Ollantaytambo", "Puno", "Nazca", "Arequipa"].map(location => ({ location }));
  const stays = days.slice(0, 6).map(d => ({ location: d.location, nights: 1 }));
  const fixed = applied(applyRouteFix(days, stays, { order: [1, 2, 3, 4, 6, 5, 7] }));
  assertEquals(fixed.stays.map(s => s.location), ["Arequipa", "Ollantaytambo", "Aguas Calientes", "Ollantaytambo", "Nazca", "Puno"]);
});

Deno.test("unusable or harmful fixes are turned down", () => {
  const rejected = (reason: RegExp, fix: Parameters<typeof applyRouteFix>[2], fixedDays?: number[], days = eager(), stays: Parameters<typeof applyRouteFix>[1] = eagerStays()) => {
    const r = applyRouteFix(days, stays, fix, fixedDays);
    ok("rejected" in r && reason.test(r.rejected), JSON.stringify([fix, r]));
  };
  rejected(/changes nothing/, {});
  rejected(/exactly once/, { order: [1, 2, 3, 4, 5] });
  rejected(/exactly once/, { order: [1, 2, 2, 4, 5, 6] });
  rejected(/first or last/, { order: [2, 1, 3, 4, 5, 6] });
  rejected(/first or last/, { order: [1, 2, 3, 4, 6, 5] });
  rejected(/moves a day with a fixed event/, { order: [1, 4, 5, 2, 3, 6] }, [3]);
  rejected(/rewrites a day with a fixed event/, { days: [{ dayNumber: 3, title: "X" }] }, [3]);
  rejected(/does not have/, { days: [{ dayNumber: 9, title: "X" }] });
  rejected(/how high/, { days: [{ dayNumber: 2, location: "Pisac" }] });
  rejected(/nights/, { order: [1, 4, 5, 2, 3, 6] }, [], eager(), [{ location: "Lima", nights: 2 }]);
  // The highest day brought forward in a trip that was fine.
  const good = goodPeru();
  rejected(/worse/, { order: [1, 2, 3, 4, 11, 5, 6, 7, 8, 9, 10, 12, 13, 14] }, [], good, good.slice(0, 13).map(d => ({ location: d.location, nights: 1 })));
});

Deno.test("notes follow their day to its new number, and ones it made untrue go", () => {
  const fixed = { order: [1, 4, 5, 2, 3, 6], patched: new Set([2]) };
  assertEquals(renumberDays([
    "Day 3: start early.",
    "Day 4 dinner is left open.",
    "Days 2–3 are in Cusco.",
    "Carry cash.",
    "Day 5: the last bus is at 5pm.",
  ], fixed), ["Day 5: start early.", "Carry cash.", "Day 3: the last bus is at 5pm."]);
});

Deno.test("the altitude note says how high, only when the trip goes high, and names no day", () => {
  const note = altitudeNote(goodPeru())!;
  ok(note.includes("3,400 m (11,200 ft)") && note.includes("5,000 m (16,400 ft)"), note);
  strictEqual(/\bday \d/i.test(note), false);
  strictEqual(altitudeNote([{ location: "Lisbon" }, { sleepAltitudeM: 2040, highestPointM: 2900 }]), null);
});

Deno.test("a fix that drops the high day instead of preparing for it is turned down", () => {
  const drop = applyRouteFix(eager(), eagerStays(), {
    days: [{ dayNumber: 3, title: "Cusco on foot", anchors: ["San Pedro market"], highestPointM: 3400, hoursOut: 5 }],
  });
  ok("rejected" in drop && /drops "Rainbow Mountain"/.test(drop.rejected), JSON.stringify(drop));
  // Kept in name only, at a height that is not the mountain's.
  const lower = applyRouteFix(eager(), eagerStays(), { days: [{ dayNumber: 3, highestPointM: 3500 }] });
  ok("rejected" in lower && /high point/.test(lower.rejected), JSON.stringify(lower));
});

Deno.test("a lesser day turned into an acclimatising one is taken, and the high day kept", () => {
  const fixed = applied(applyRouteFix(eager(), eagerStays(), {
    routeSummary: "Builds up to Rainbow Mountain.",
    order: [1, 4, 5, 2, 3, 6],
    days: [
      { dayNumber: 4, title: "Slow day above Cusco", anchors: ["Sacsayhuamán walk"] },
      { dayNumber: 5, anchors: ["Rainbow Mountain summit walk, Vinicunca"] },
    ],
  }));
  assertEquals(checkRoute(fixed.days), []);
  strictEqual(fixed.routeSummary, "Builds up to Rainbow Mountain.");
});

Deno.test("what a high day's writer is told keeps it in the trip", () => {
  ok(checkRoute(eager())[1].finding.includes("stays in the trip"));
});

const peruStays = () => ([["Lima", 1], ["Paracas", 1], ["Huacachina", 1], ["Lima", 1], ["Ollantaytambo", 1], ["Aguas Calientes", 1], ["Maras", 2], ["Cusco", 3], ["Puerto Maldonado", 2]] as [string, number][])
  .map(([location, nights]) => ({ location, nights }));

Deno.test("a whole region moves earlier so the trip no longer ends on a lodge boat", () => {
  const days = goodPeru();
  days[13].journeysBeforeFlightHome = 2;
  assertEquals(checkRoute(days).map(p => p.dayNumber), [14]);
  const fixed = applied(applyRouteFix(days, peruStays(), {
    order: [1, 2, 3, 4, 12, 13, 5, 6, 7, 8, 9, 10, 11, 14],
    days: [
      { dayNumber: 5, transitNote: "Fly from Lima" },
      { dayNumber: 7, transitNote: "Fly to Cusco and drive down to the valley" },
      { dayNumber: 14, transitNote: "Fly from Cusco to Lima", journeysBeforeFlightHome: 1 },
    ],
  }));
  assertEquals(checkRoute(fixed.days), []);
  assertEquals(fixed.stays.map(st => [st.location, st.nights]), [
    ["Lima", 1], ["Paracas", 1], ["Huacachina", 1], ["Lima", 1], ["Puerto Maldonado", 2],
    ["Ollantaytambo", 1], ["Aguas Calientes", 1], ["Maras", 2], ["Cusco", 3],
  ]);
  // The highest day is still the last thing before going home.
  strictEqual(fixed.days[12].highestPointM, 5000);
});

Deno.test("an easier way home is not worth a day climbed too soon", () => {
  const days = goodPeru();
  days[13].journeysBeforeFlightHome = 2;
  const r = applyRouteFix(days, peruStays(), {
    order: [1, 2, 3, 4, 11, 12, 13, 5, 6, 7, 8, 9, 10, 14],
    days: [{ dayNumber: 14, journeysBeforeFlightHome: 1 }],
  });
  ok("rejected" in r && /worse/.test(r.rejected), JSON.stringify(r));
});

Deno.test("waking a long drive from the flight home is raised, and a night moved earlier settles it", () => {
  // One journey by the count, and 4-5 hours of coast road.
  const days: RouteDay[] = [
    { location: "Lima" }, { location: "Cusco", sleepAltitudeM: 2900, highestPointM: 2900 }, { location: "Lima" }, { location: "Huacachina" },
    { location: "Lima", journeysBeforeFlightHome: 1, hoursToFlightHome: 4.5 },
  ];
  const stays = ["Lima", "Cusco", "Lima", "Huacachina"].map(location => ({ location, nights: 1 }));
  assertEquals(checkRoute(days).map(p => [p.dayNumber, p.health]), [[5, false]]);
  const fixed = applied(applyRouteFix(days, stays, {
    order: [1, 4, 3, 2, 5],
    days: [{ dayNumber: 5, transitNote: "Fly from Cusco to Lima", hoursToFlightHome: 0 }],
  }));
  assertEquals(checkRoute(fixed.days), []);
  assertEquals(fixed.stays.map(st => st.location), ["Lima", "Huacachina", "Lima", "Cusco"]);
  // An ordinary ride to the airport is nothing to raise.
  assertEquals(checkRoute([{ location: "Lisbon" }, { location: "Lisbon", hoursToFlightHome: 0.7 }]), []);
});
