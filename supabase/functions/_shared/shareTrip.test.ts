/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { handleShareTrip, tripCoverPlace } from "./shareTrip.ts";
import { isShareToken } from "./shareLink.ts";
import { isStopId, listStops } from "./stopIds.ts";
import { fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const ORGANIZER = "organizer-1";
const share = (variantId = "slow", organizerName: string | null = "Maya") =>
  ({ action: "share" as const, tripId: "trip-1", variantId, organizerName });

Deno.test("share requires a signed-in owner; someone else's trip reads as missing", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  strictEqual((await handleShareTrip({ store }, null, share())).status, 401);
  const other = await handleShareTrip({ store }, "someone-else", share());
  strictEqual(other.status, 404);
  strictEqual(store.links.length, 0);
});

Deno.test("first share snapshots v1 with stop ids, makes a link, and logs trip_shared once", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const res = await handleShareTrip({ store, findCoverPlace: async q => (q === "Lisbon" ? "place-lisbon" : null) }, ORGANIZER, share());
  strictEqual(res.status, 200);
  assert(isShareToken(res.body.token));
  strictEqual(res.body.organizerName, "Maya");
  strictEqual(res.body.versionNumber, 1);

  strictEqual(store.versions.length, 1);
  const v1 = store.versions[0];
  strictEqual(v1.status, "published");
  assert(v1.published_at);
  const stops = listStops(v1.itinerary);
  strictEqual(stops.length, 3);
  assert(stops.every(s => isStopId(s.id)));

  // The minted ids went back to the organizer's saved copy and to the browser.
  const saved = (store.trips[0].variants as any[])[0].structuredData;
  assertEquals(listStops(saved).map(s => s.id), stops.map(s => s.id));
  assertEquals(listStops(res.body.itinerary).map(s => s.id), stops.map(s => s.id));

  strictEqual(store.links[0].cover_place_id, "place-lisbon");
  assertEquals(store.events.map(e => e.name), ["trip_shared"]);
  strictEqual(store.events[0].inviter_id, ORGANIZER);
  strictEqual(store.events[0].version_number, 1);
});

Deno.test("sharing again returns the same link and version, and logs nothing new", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const first = await handleShareTrip({ store }, ORGANIZER, share());
  const again = await handleShareTrip({ store }, ORGANIZER, share("slow", "Maya R"));
  strictEqual(again.body.token, first.body.token);
  strictEqual(again.body.organizerName, "Maya R");
  strictEqual(again.body.itinerary, undefined, "ids already minted, nothing to adopt");
  strictEqual(store.versions.length, 1);
  strictEqual(store.events.filter(e => e.name === "trip_shared").length, 1);
});

Deno.test("each theme gets its own link and its own v1", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const a = await handleShareTrip({ store }, ORGANIZER, share("slow"));
  const b = await handleShareTrip({ store }, ORGANIZER, share("nightlife"));
  assert(a.body.token !== b.body.token);
  assertEquals(store.versions.map(v => [v.variant_id, v.version_number]), [["slow", 1], ["nightlife", 1]]);
});

Deno.test("a theme still being written can't be shared", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  strictEqual((await handleShareTrip({ store }, ORGANIZER, share("pending"))).status, 409);
  strictEqual((await handleShareTrip({ store }, ORGANIZER, share("nope"))).status, 409);
});

Deno.test("unshare revokes the theme's link (and the old all-themes link); sharing again mints a new token on the same v1", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const first = await handleShareTrip({ store }, ORGANIZER, share());
  const off = await handleShareTrip({ store }, ORGANIZER, { action: "unshare", tripId: "trip-1", variantId: "slow" });
  strictEqual(off.status, 200);
  assert(store.links[0].revoked_at);
  assertEquals(store.legacyTokensCleared, ["trip-1"]);

  const again = await handleShareTrip({ store }, ORGANIZER, share());
  assert(again.body.token !== first.body.token);
  strictEqual(store.versions.length, 1);
  strictEqual(store.events.filter(e => e.name === "trip_shared").length, 2);
});

Deno.test("a cover lookup failure doesn't stop the share", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const res = await handleShareTrip({ store, findCoverPlace: () => Promise.reject(new Error("down")) }, ORGANIZER, share());
  strictEqual(res.status, 200);
  strictEqual(store.links[0].cover_place_id, null);
});

// A trip whose "slow" option has its pictures looked up: a summer trip's
// highlight, as add-trip-pictures saves it.
const picturedTrip = () => {
  const trip = fixtureTrip();
  const variants = trip.variants as any[];
  variants[0].structuredData.pictures = {
    version: 4,
    forHighlights: [],
    moments: [{ title: "Swim at Lost Lake", photo: null }, { title: "Peak 2 Peak", photo: { name: "places/p2p/photos/x", placeId: "place-p2p", attributions: [] } }],
    days: [{ dayNumber: 1, for: "Day 1", photo: { name: "places/day1/photos/y", placeId: "place-day1", attributions: [] } }],
  };
  return trip;
};

Deno.test("tripCoverPlace: the first highlight with a photo, else the first day's", () => {
  strictEqual(tripCoverPlace({ pictures: { moments: [{ photo: { placeId: "m" } }], days: [{ photo: { placeId: "d" } }] } }), "m");
  strictEqual(tripCoverPlace({ pictures: { moments: [{ photo: null }], days: [{ photo: { placeId: "d" } }] } }), "d");
  strictEqual(tripCoverPlace({ pictures: { moments: [], days: [] } }), null);
  strictEqual(tripCoverPlace({}), null);
});

Deno.test("the cover is a place the trip pictures, not a search for the destination", async () => {
  const store = memoryFeedbackStore([picturedTrip()]);
  let searched = false;
  const res = await handleShareTrip({ store, findCoverPlace: async () => { searched = true; return "place-lisbon"; } }, ORGANIZER, share());
  strictEqual(res.status, 200);
  strictEqual(store.links[0].cover_place_id, "place-p2p");
  strictEqual(searched, false);
});

Deno.test("sharing again moves a searched cover onto the trip's own picture", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  await handleShareTrip({ store, findCoverPlace: async () => "place-lisbon" }, ORGANIZER, share());
  strictEqual(store.links[0].cover_place_id, "place-lisbon");
  // The pictures land on the saved trip and on the shared version.
  const pictured = (picturedTrip().variants as any[])[0].structuredData.pictures;
  (store.trips[0].variants as any[])[0].structuredData.pictures = pictured;
  (store.versions[0].itinerary as any).pictures = pictured;
  await handleShareTrip({ store }, ORGANIZER, share());
  strictEqual(store.links[0].cover_place_id, "place-p2p");
});
