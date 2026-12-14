/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
// Invitee feedback through the trip-link handler: the overall take, the vibe
// check, stop reactions and participation status, and the privacy rule that
// an invitee never gets the content of anyone else's feedback.
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { handleShareTrip } from "./shareTrip.ts";
import { cleanNote, handleTripLink } from "./tripLink.ts";
import { listStops } from "./stopIds.ts";
import { fixtureItinerary, fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const SAM = "a".repeat(64);
const PRIYA = "b".repeat(64);
const LEO = "c".repeat(64);

async function setup() {
  const trip = fixtureTrip();
  // Two days with tagged stops, so the plan has food, culture and outdoors.
  (trip.variants as any[])[0].structuredData = fixtureItinerary([
    { activities: ["Belém Tower", "Sintra hike"], tags: [["history"], ["nature"]], dining: ["Time Out Market"] },
    { activities: ["Tile Museum"], tags: [["museum"]] },
  ]);
  const store = memoryFeedbackStore([trip]);
  const shared = await handleShareTrip({ store, findCoverPlace: async () => null }, "organizer-1", {
    action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya",
  });
  const token = shared.body.token as string;
  const call = (device: string | null, input: Record<string, unknown>) =>
    handleTripLink({ store }, device, { token, ...input } as any);
  await call(SAM, { action: "join", name: "Sam" });
  await call(PRIYA, { action: "join", name: "Priya" });
  const stops = listStops(store.versions[0].itinerary);
  const stopId = (name: string) => stops.find(s => s.name === name)!.id;
  store.events.length = 0;
  return { store, token, call, stopId };
}

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v]
    : Array.isArray(v) ? v.flatMap(strings)
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)])
    : [];

Deno.test("feedback needs a joined device", async () => {
  const { call } = await setup();
  strictEqual((await call(null, { action: "overall", sentiment: "love" })).status, 403);
  strictEqual((await call(LEO, { action: "overall", sentiment: "love" })).status, 403);
  strictEqual((await call(LEO, { action: "vibes", vibes: {} })).status, 403);
  strictEqual((await call(LEO, { action: "react", stopId: "s0000000000", reaction: "love" })).status, 403);
});

Deno.test("the overall take is stored, editable, counts as taking part, and logs once per submit", async () => {
  const { store, call } = await setup();
  strictEqual((await call(SAM, { action: "overall", sentiment: "meh" })).status, 400);

  const first = await call(SAM, { action: "overall", sentiment: "mostly_good", note: "  Love the food, fewer museums  " });
  strictEqual(first.status, 200);
  assertEquals((first.body as any).mine.overall, { sentiment: "mostly_good", note: "Love the food, fewer museums" });
  assertEquals((first.body as any).status, { weighedIn: 1, joined: 2, names: ["Sam"] });

  const edited = await call(SAM, { action: "overall", sentiment: "love", note: "" });
  assertEquals((edited.body as any).mine.overall, { sentiment: "love", note: null });
  strictEqual(store.overall.length, 1);

  assertEquals(store.events.map(e => e.name), ["overall_submitted", "overall_submitted"]);
  assertEquals(store.events.map(e => e.properties?.edit), [false, true]);
  const e = store.events[0];
  assertEquals([e.trip_id, e.version_number, e.inviter_id, e.participant_id], ["trip-1", 1, "organizer-1", store.participants[0].id]);
});

Deno.test("the vibe check offers only the plan's sections and replaces the last answer", async () => {
  const { store, call } = await setup();
  const view = (await call(SAM, { action: "view" })).body as any;
  assertEquals(view.feedback.vibeSections.map((v: any) => v.key), ["food", "culture", "outdoors"]);
  strictEqual(view.feedback.open, true);

  strictEqual((await call(SAM, { action: "vibes", vibes: { nightlife: "more" } })).status, 400);
  strictEqual((await call(SAM, { action: "vibes", vibes: { food: "loads" } })).status, 400);

  const first = await call(SAM, { action: "vibes", vibes: { food: "more", culture: "less", outdoors: "just_right" } });
  assertEquals((first.body as any).mine.vibes, { food: "more", culture: "less", outdoors: "just_right" });
  const second = await call(SAM, { action: "vibes", vibes: { food: "just_right" } });
  assertEquals((second.body as any).mine.vibes, { food: "just_right" });
  strictEqual(store.vibes.length, 1);
  assertEquals(store.events.filter(e => e.name !== "link_opened").map(e => [e.name, e.properties?.count]), [["vibe_submitted", 3], ["vibe_submitted", 1]]);
  // A vibe check alone isn't weighing in: the overall take is.
  strictEqual((second.body as any).status.weighedIn, 0);
});

Deno.test("stop reactions: reasons and a note only for 'not for me', clearing removes it, unknown stops refused", async () => {
  const { store, call, stopId } = await setup();
  const tower = stopId("Belém Tower");
  strictEqual((await call(SAM, { action: "react", stopId: "s0000000000", reaction: "love" })).status, 400);
  strictEqual((await call(SAM, { action: "react", stopId: tower, reaction: "obsessed" })).status, 400);

  const loved = await call(SAM, { action: "react", stopId: tower, reaction: "love", reasons: ["timing"], note: "x" });
  assertEquals((loved.body as any).mine.stops[tower], { reaction: "love", reasons: [], note: null });

  const nope = await call(SAM, {
    action: "react", stopId: tower, reaction: "not_for_me", reasons: ["too_pricey", "made_up", "timing"], note: "Saw it last year",
  });
  assertEquals((nope.body as any).mine.stops[tower], { reaction: "not_for_me", reasons: ["too_pricey", "timing"], note: "Saw it last year" });
  strictEqual(store.stopReactions.length, 1);

  const cleared = await call(SAM, { action: "react", stopId: tower, reaction: null });
  assertEquals((cleared.body as any).mine.stops, {});
  // Clearing nothing logs nothing.
  await call(SAM, { action: "react", stopId: tower, reaction: null });
  assertEquals(store.events.map(e => [e.name, e.properties?.reaction, e.properties?.edit]), [
    ["stop_reacted", "love", false], ["stop_reacted", "not_for_me", true], ["stop_reacted", null, true],
  ]);
});

Deno.test("PRIVACY: no invitee response carries anyone else's feedback, only names and counts", async () => {
  const { call, stopId } = await setup();
  const tower = stopId("Belém Tower");
  const secrets = ["PRIYA-OVERALL-NOTE", "PRIYA-STOP-NOTE"];
  await call(PRIYA, { action: "overall", sentiment: "needs_changes", note: secrets[0] });
  await call(PRIYA, { action: "vibes", vibes: { culture: "less" } });
  await call(PRIYA, { action: "react", stopId: tower, reaction: "not_for_me", reasons: ["been_there"], note: secrets[1] });

  // Everything Sam can call, before and after Sam takes part.
  const responses = [
    await call(SAM, { action: "view" }),
    await call(SAM, { action: "join", name: "Sam" }),
    await call(SAM, { action: "overall", sentiment: "love" }),
    await call(SAM, { action: "vibes", vibes: { food: "more" } }),
    await call(SAM, { action: "react", stopId: tower, reaction: "love" }),
    await call(SAM, { action: "view", version: 1 }),
    await call(LEO, { action: "view" }),
    await call(null, { action: "preview" }),
  ];
  for (const res of responses) {
    const all = strings(res.body);
    for (const secret of [...secrets, "needs_changes", "been_there", "not_for_me"]) {
      assert(!all.some(s => s.includes(secret)), `invitee response leaks ${secret}: ${JSON.stringify(res.body)}`);
    }
    // No participant ids or device hashes either.
    assert(!all.some(s => /^part-\d+$/.test(s) || s === PRIYA), "leaks an identifier");
  }

  // What Sam does see: their own feedback, and who has weighed in.
  const view = (await call(SAM, { action: "view" })).body as any;
  assertEquals(view.feedback.mine.overall, { sentiment: "love", note: null });
  assertEquals(view.feedback.mine.vibes, { food: "more" });
  assertEquals(Object.values(view.feedback.mine.stops), [{ reaction: "love", reasons: [], note: null }]);
  assertEquals(view.feedback.status, { weighedIn: 2, joined: 2, names: ["Priya", "Sam"] });
});

Deno.test("feedback belongs to a version: a new version starts fresh and the old one is read-only", async () => {
  const { store, call } = await setup();
  await call(SAM, { action: "overall", sentiment: "mostly_good" });
  await store.insertVersion({
    trip_id: "trip-1", variant_id: "slow", version_number: 2, itinerary: store.versions[0].itinerary,
    changelog: [], status: "published", published_at: "2026-12-05T00:00:00Z",
  });
  const now = (await call(SAM, { action: "view" })).body as any;
  strictEqual(now.version.number, 2);
  strictEqual(now.feedback.mine.overall, null);
  assertEquals(now.feedback.status, { weighedIn: 0, joined: 2, names: [] });

  const then = (await call(SAM, { action: "view", version: 1 })).body as any;
  strictEqual(then.feedback.open, false);
  assertEquals(then.feedback.mine.overall, { sentiment: "mostly_good", note: null });

  // New feedback lands on the current version.
  await call(SAM, { action: "overall", sentiment: "love" });
  assertEquals(store.overall.map(o => [o.trip_version_id, o.sentiment]), [[store.versions[0].id, "mostly_good"], [store.versions[1].id, "love"]]);
});

Deno.test("cleanNote strips control and direction characters, keeps line breaks, caps the length", () => {
  strictEqual(cleanNote("  hi\u202e there\u0007 \n\n\n\nbye "), "hi there \n\nbye");
  strictEqual(cleanNote("   "), null);
  strictEqual(cleanNote(42), null);
  strictEqual(cleanNote("x".repeat(600))!.length, 500);
});
