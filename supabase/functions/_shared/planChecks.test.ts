import { deepStrictEqual as assertEquals, strictEqual } from "node:assert/strict";
import { dedupeAnchors, dropOutingParts, reconcileStayNights } from "./planChecks.ts";

Deno.test("dedupeAnchors drops a repeated anchor from the later day only", () => {
  const days = [
    { anchors: ["Nosara Biological Reserve, Nosara", "Río Nosara estuary mangrove paddle, Nosara"] },
    { anchors: ["Ostional Wildlife Refuge, Ostional", "Rio Nosara estuary mangrove paddle, river mouth"] },
  ];
  const findings = dedupeAnchors(days);
  assertEquals(days[0].anchors.length, 2);
  assertEquals(days[1].anchors, ["Ostional Wildlife Refuge, Ostional"]);
  strictEqual(findings.length, 1);
  strictEqual(findings[0].startsWith("Day 2:"), true);
  // Names only its own day, so the earlier day's writer never sees it.
  strictEqual([...findings[0].matchAll(/\bday\s*(\d+)/gi)].length, 1);
});

Deno.test("dedupeAnchors keeps different things in the same place", () => {
  const days = [
    { anchors: ["Jerónimos cloisters, Belém", "Belém Tower, Belém"] },
    { anchors: ["Pastéis de Belém bakery, Belém", "MAAT riverside museum, Belém"] },
  ];
  assertEquals(dedupeAnchors(days), []);
  assertEquals(days[1].anchors.length, 2);
});

Deno.test("reconcileStayNights leaves a plan whose nights already add up", () => {
  const days = Array.from({ length: 7 }, (_, i) => ({ location: i < 4 ? "Nosara" : "Santa Teresa" }));
  strictEqual(reconcileStayNights(days, [{ location: "Nosara", nights: 4 }, { location: "Santa Teresa", nights: 3 }]), null);
  strictEqual(reconcileStayNights(days, [{ location: "Nosara", nights: 4 }, { location: "Santa Teresa", nights: 2 }]), null);
});

Deno.test("reconcileStayNights adds a dropped return to an earlier city", () => {
  // The production slip: 11 days ending back in Porto, stays for only 9 nights.
  const locs = ["Lisbon", "Lisbon", "Lisbon", "Lisbon", "Porto", "Porto", "Porto", "Pinhão", "Pinhão", "Porto", "Porto"];
  const days = locs.map((location, i) => ({
    location,
    title: i === 10 ? "Final Morning in Porto and Departure" : `Day ${i + 1}`,
  }));
  const out = reconcileStayNights(days, [
    { location: "Lisbon", nights: 4, area: "Chiado" },
    { location: "Porto", nights: 3, area: "Ribeira" },
    { location: "Pinhão", nights: 2, area: "riverside", fixedStay: "Quinta X" },
  ]);
  assertEquals(out, [
    { location: "Lisbon", nights: 4, area: "Chiado" },
    { location: "Porto", nights: 3, area: "Ribeira" },
    { location: "Pinhão", nights: 2, area: "riverside", fixedStay: "Quinta X" },
    { location: "Porto", nights: 1, area: "Ribeira" },
  ]);
});

Deno.test("reconcileStayNights treats a single day between two in one city as a day trip", () => {
  const locs = ["Lisbon", "Lisbon", "Sintra", "Lisbon", "Porto", "Porto"];
  const out = reconcileStayNights(locs.map(location => ({ location })), [
    { location: "Lisbon", nights: 3 },
    { location: "Porto", nights: 1 },
  ]);
  assertEquals(out, [{ location: "Lisbon", nights: 4 }, { location: "Porto", nights: 2 }]);
});

Deno.test("reconcileStayNights keeps a base named differently from its days", () => {
  const locs = ["Porto", "Porto", "Pinhão", "Pinhão", "Pinhão"];
  const out = reconcileStayNights(locs.map(location => ({ location })), [
    { location: "Porto", nights: 2 },
    { location: "Douro Valley", nights: 1, area: "Pinhão riverfront" },
  ]);
  assertEquals(out, [
    { location: "Porto", nights: 2 },
    { location: "Douro Valley", nights: 3, area: "Pinhão riverfront" },
  ]);
});

Deno.test("a hike's way down is not a second activity; real stops stay", () => {
  const names = (days: unknown[]) =>
    (days as { periods: { activities: { name: string }[] }[] }[])[0].periods.map(p => p.activities.map(a => a.name));
  const day = (...periods: string[][]) => [{ periods: periods.map(p => ({ activities: p.map(name => ({ name })) })) }];
  assertEquals(names(dropOutingParts(day(["Mount Rundle scramble"], ["Summit, descent and recovery"], ["Bow River walk"]))),
    [["Mount Rundle scramble"], [], ["Bow River walk"]]);
  assertEquals(names(dropOutingParts(day(["Cory Pass"], ["Descent through Gargoyle Valley", "Hot springs"]))), [["Cory Pass"], ["Hot springs"]]);
  assertEquals(names(dropOutingParts(day(["Canoe"], ["Summit Trail hike"]))), [["Canoe"], ["Summit Trail hike"]]);
  assertEquals(names(dropOutingParts(day(["Descent into the Grand Canyon"]))), [["Descent into the Grand Canyon"]]);
  const byShuttle = [{ periods: [{ activities: [{ name: "Shuttle", tags: ["transit"] }, { name: "Descent into the Grand Canyon" }] }] }];
  assertEquals(names(dropOutingParts(byShuttle)), [["Shuttle", "Descent into the Grand Canyon"]]);
  assertEquals(dropOutingParts(undefined), []);
});

Deno.test("one night somewhere between two stays in the same city keeps its bed", () => {
  const days = ["Lima", "Huacachina", "Lima", "Cusco", "Cusco", "Lima"].map((location, i) => ({ location, title: i === 5 ? "Fly home" : "" }));
  const bases = (stays: { location: string; nights: number }[]) => reconcileStayNights(days, stays)!.map(s => [s.location, s.nights]);
  // A night short, so the nights are recounted from the days.
  assertEquals(bases([{ location: "Lima", nights: 1 }, { location: "Huacachina", nights: 1 }, { location: "Lima", nights: 1 }, { location: "Cusco", nights: 1 }]),
    [["Lima", 1], ["Huacachina", 1], ["Lima", 1], ["Cusco", 2]]);
  // Not booked as a base: a day trip, as before.
  assertEquals(bases([{ location: "Lima", nights: 2 }, { location: "Cusco", nights: 1 }]), [["Lima", 3], ["Cusco", 2]]);
});

Deno.test("hotels in the wrong base are put back on their nights, even when the total is right", () => {
  const places = ["Lima", "Paracas", "Huacachina", "Lima", "Tambopata", "Tambopata", "Ollantaytambo", "Ollantaytambo", "Aguas Calientes", "Ollantaytambo", "Cusco", "Cusco", "Cusco", "Lima"];
  const days = places.map((location, i) => ({ location, title: i === 13 ? "Fly Cusco to Lima, fly home" : "" }));
  // A live trip, as it shipped.
  const stays = [["Lima", 1], ["Paracas", 1], ["Huacachina", 1], ["Tambopata", 3], ["Ollantaytambo", 2], ["Aguas Calientes", 1], ["Cusco", 4], ["Lima", 1]]
    .map(([location, nights]) => ({ location: location as string, nights: nights as number }));
  assertEquals(reconcileStayNights(days, stays)!.map(s => [s.location, s.nights]), [
    ["Lima", 1], ["Paracas", 1], ["Huacachina", 1], ["Lima", 1], ["Tambopata", 2], ["Ollantaytambo", 2], ["Aguas Calientes", 1], ["Ollantaytambo", 1], ["Cusco", 3],
  ]);
  // Day trips from one base stay day trips.
  strictEqual(reconcileStayNights(["Lisbon", "Sintra", "Lisbon", "Cascais", "Lisbon"].map(location => ({ location })), [{ location: "Lisbon", nights: 4 }]), null);
});
