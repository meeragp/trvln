/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { ensureStopIds, isStopId, listStops } from "./stopIds.ts";
import { fixtureItinerary } from "./testing/memoryFeedbackStore.ts";

Deno.test("ensureStopIds gives every activity and dining option a unique id", () => {
  const { itinerary, minted } = ensureStopIds(fixtureItinerary([{ activities: ["A", "B"], dining: ["C"] }, { activities: ["D"] }]));
  strictEqual(minted, 4);
  const stops = listStops(itinerary);
  assertEquals(stops.map(s => s.name), ["A", "B", "C", "D"]);
  assert(stops.every(s => isStopId(s.id)));
  strictEqual(new Set(stops.map(s => s.id)).size, 4);
  assertEquals(stops.map(s => s.kind), ["activity", "activity", "dining", "activity"]);
});

Deno.test("ensureStopIds is a no-op on an itinerary that already has ids", () => {
  const first = ensureStopIds(fixtureItinerary([{ activities: ["A"] }])).itinerary;
  const again = ensureStopIds(first);
  strictEqual(again.minted, 0);
  strictEqual(again.itinerary, first);
});

Deno.test("ensureStopIds re-mints a duplicated id and leaves junk alone", () => {
  const it = fixtureItinerary([{ activities: ["A", "B"] }]) as any;
  it.days[0].periods[0].activities[0].id = "s0000000000";
  it.days[0].periods[0].activities[1].id = "s0000000000";
  it.days.push("not a day");
  const { itinerary, minted } = ensureStopIds(it);
  strictEqual(minted, 1);
  strictEqual(listStops(itinerary)[0].id, "s0000000000");
  strictEqual((itinerary as any).days[1], "not a day");
});

Deno.test("listStops ignores stops without ids and non-objects", () => {
  assertEquals(listStops(fixtureItinerary([{ activities: ["A"] }])), []);
  assertEquals(listStops(null), []);
});
