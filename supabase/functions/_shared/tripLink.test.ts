/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { handleShareTrip } from "./shareTrip.ts";
import { handleTripLink, MAX_PARTICIPANTS } from "./tripLink.ts";
import { fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const DEVICE_A = "a".repeat(64);
const DEVICE_B = "b".repeat(64);

async function sharedTrip() {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const res = await handleShareTrip({ store, findCoverPlace: async () => "place-1" }, "organizer-1", {
    action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya",
  });
  store.events.length = 0;
  return { store, token: res.body.token as string };
}

// Every string anywhere in a payload, for "this must never appear" checks.
const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v]
    : Array.isArray(v) ? v.flatMap(strings)
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)])
    : [];

Deno.test("an unknown or revoked link is not found", async () => {
  const { store, token } = await sharedTrip();
  strictEqual((await handleTripLink({ store }, null, { action: "view", token: "f".repeat(32) })).status, 404);
  await handleShareTrip({ store }, "organizer-1", { action: "unshare", tripId: "trip-1", variantId: "slow" });
  strictEqual((await handleTripLink({ store }, null, { action: "view", token })).status, 404);
  strictEqual((await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Sam" })).status, 404);
});

Deno.test("before joining, view returns only the header: no plan, no versions, no preferences", async () => {
  const { store, token } = await sharedTrip();
  for (const device of [null, DEVICE_A]) {
    const res = await handleTripLink({ store }, device, { action: "view", token });
    strictEqual(res.status, 200);
    assertEquals(res.body, {
      trip: { title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true },
      version: null,
      versions: [],
      me: null,
    });
  }
  // Asking for a specific version doesn't get round the gate.
  const asked = await handleTripLink({ store }, DEVICE_A, { action: "view", token, version: 1 });
  strictEqual((asked.body as any).version, null);
  const all = strings(asked.body);
  for (const stop of ["Belém Tower", "LX Factory", "Time Out Market"]) assert(!all.includes(stop), `leaks ${stop}`);
});

Deno.test("once joined, view shows the shared theme's current version and header, and nothing private", async () => {
  const { store, token } = await sharedTrip();
  await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Sam" });
  const res = await handleTripLink({ store }, DEVICE_A, { action: "view", token });
  strictEqual(res.status, 200);
  const body = res.body as any;
  assertEquals(
    { title: body.trip.title, dates: body.trip.dates, organizerName: body.trip.organizerName, hasCover: body.trip.hasCover },
    { title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true },
  );
  strictEqual(body.version.number, 1);
  strictEqual(body.version.isCurrent, true);
  assertEquals(body.version.itinerary.days[0].periods[0].activities.map((a: any) => a.name), ["Belém Tower", "LX Factory"]);
  assertEquals(body.versions.map((v: any) => v.number), [1]);
  assertEquals(body.me, { name: "Sam" });

  const all = strings(body);
  for (const secret of ["organizer-1", "trip-1", "Boston", "private notes", "Lisbon After Dark", "place-1", token]) {
    assert(!all.includes(secret) && !all.some(s => s.includes(secret)), `payload leaks ${secret}`);
  }
});

Deno.test("view logs link_opened once per call, keyed to trip, version and inviter", async () => {
  const { store, token } = await sharedTrip();
  await handleTripLink({ store }, DEVICE_A, { action: "view", token });
  assertEquals(store.events.map(e => e.name), ["link_opened"]);
  const e = store.events[0];
  assertEquals([e.trip_id, e.version_number, e.inviter_id, e.participant_id], ["trip-1", 1, "organizer-1", null]);
  strictEqual(e.properties?.device, DEVICE_A);
});

Deno.test("join needs a device and a name, creates the participant once, and logs participant_joined once", async () => {
  const { store, token } = await sharedTrip();
  strictEqual((await handleTripLink({ store }, null, { action: "join", token, name: "Sam" })).status, 400);
  strictEqual((await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "   " })).status, 400);

  const joined = await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: " Sam " });
  strictEqual(joined.status, 200);
  // The join hands back the plan, so the page doesn't have to ask again.
  assertEquals((joined.body as any).me, { name: "Sam" });
  strictEqual((joined.body as any).version.number, 1);
  assertEquals((joined.body as any).version.itinerary.days[0].periods[0].activities.map((a: any) => a.name), ["Belém Tower", "LX Factory"]);
  const renamed = await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Sammy" });
  assertEquals((renamed.body as any).me, { name: "Sammy" });

  strictEqual(store.participants.length, 1);
  strictEqual(store.participants[0].display_name, "Sammy");
  assertEquals(store.events.map(e => e.name), ["participant_joined"]);
  strictEqual(store.events[0].participant_id, store.participants[0].id);
});

Deno.test("a returning device is recognized on view; another device is not", async () => {
  const { store, token } = await sharedTrip();
  await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Sam" });
  const back = await handleTripLink({ store }, DEVICE_A, { action: "view", token });
  assertEquals((back.body as any).me, { name: "Sam" });
  const stranger = await handleTripLink({ store }, DEVICE_B, { action: "view", token });
  strictEqual((stranger.body as any).me, null);
  // The invitee payload never carries participant ids or device hashes.
  const all = strings(back.body);
  assert(!all.some(s => s.includes(store.participants[0].id) || s.includes(DEVICE_A)));
});

Deno.test("the same device is one participant across a trip's themes", async () => {
  const { store, token } = await sharedTrip();
  const other = await handleShareTrip({ store }, "organizer-1", { action: "share", tripId: "trip-1", variantId: "nightlife" });
  await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Sam" });
  const view = await handleTripLink({ store }, DEVICE_A, { action: "view", token: other.body.token as string });
  assertEquals((view.body as any).me, { name: "Sam" });
  strictEqual(store.participants.length, 1);
});

Deno.test("joins stop at the participant cap", async () => {
  const { store, token } = await sharedTrip();
  for (let i = 0; i < MAX_PARTICIPANTS; i++) {
    await store.insertParticipant({ trip_id: "trip-1", display_name: `P${i}`, device_token_hash: i.toString(16).padStart(64, "0") });
  }
  strictEqual((await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Late" })).status, 429);
});

Deno.test("preview returns only the header and logs nothing", async () => {
  const { store, token } = await sharedTrip();
  const res = await handleTripLink({ store }, null, { action: "preview", token });
  assertEquals(res.body, { trip: { title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true } });
  strictEqual(store.events.length, 0);
});

Deno.test("an earlier version can be opened by number; drafts can't", async () => {
  const { store, token } = await sharedTrip();
  await store.insertVersion({ trip_id: "trip-1", variant_id: "slow", version_number: 2, itinerary: { days: [] }, changelog: [{ change_type: "cut", summary: "Cut LX Factory", reason: "3 people wanted more downtime", feedback_refs: { stop: ["fb-1"] } }], status: "published", published_at: "2026-12-02T00:00:00Z" });
  await store.insertVersion({ trip_id: "trip-1", variant_id: "slow", version_number: 3, itinerary: { days: [] }, changelog: [], status: "draft", published_at: null });

  await handleTripLink({ store }, DEVICE_A, { action: "join", token, name: "Sam" });
  const current = (await handleTripLink({ store }, DEVICE_A, { action: "view", token })).body as any;
  strictEqual(current.version.number, 2);
  assertEquals(current.versions.map((v: any) => v.number), [1, 2]);
  // Changelog entries are reduced to change, summary and reason: no feedback refs.
  assertEquals(current.version.changelog, [{ changeType: "cut", summary: "Cut LX Factory", reason: "3 people wanted more downtime" }]);

  const v1 = (await handleTripLink({ store }, DEVICE_A, { action: "view", token, version: 1 })).body as any;
  strictEqual(v1.version.number, 1);
  strictEqual(v1.version.isCurrent, false);
  strictEqual((await handleTripLink({ store }, DEVICE_A, { action: "view", token, version: 3 })).status, 404);
});
