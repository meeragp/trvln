/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
// Whole-trip links: the organizer shares every option at once; friends
// compare them, pick a favorite and weigh in on each. Feedback lands on each
// option's own version, so the organizer's per-option view sees it whichever
// link a friend came in by.
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { handleShareTrip } from "./shareTrip.ts";
import { handleTripLink } from "./tripLink.ts";
import { handleOrganizerFeedback } from "./organizerFeedback.ts";
import { isStopId, listStops } from "./stopIds.ts";
import { fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const ORGANIZER = "organizer-1";
const SAM = "a".repeat(64);
const PRIYA = "b".repeat(64);

const shareAll = (organizerName: string | null = "Maya") =>
  ({ action: "share" as const, tripId: "trip-1", variantId: null, organizerName });

async function sharedWholeTrip() {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const res = await handleShareTrip({ store, findCoverPlace: async () => "place-1" }, ORGANIZER, shareAll());
  store.events.length = 0;
  const token = res.body.token as string;
  const call = (device: string | null, input: Record<string, unknown>) =>
    handleTripLink({ store }, device, { token, ...input } as any);
  return { store, token, res, call };
}

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v]
    : Array.isArray(v) ? v.flatMap(strings)
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)])
    : [];

Deno.test("sharing the whole trip snapshots every written option, one link for all of them", async () => {
  const { store, res } = await sharedWholeTrip();
  strictEqual(res.status, 200);
  strictEqual(res.body.scope, "trip");
  assertEquals(res.body.variantIds, ["slow", "nightlife"], "the option still being written is left out");
  assertEquals(store.versions.map(v => [v.variant_id, v.version_number]), [["slow", 1], ["nightlife", 1]]);
  for (const v of store.versions) assert(listStops(v.itinerary).every(s => isStopId(s.id)));
  // Minted ids come back per option, for the browser to adopt.
  assertEquals(Object.keys(res.body.itineraries as object).sort(), ["nightlife", "slow"]);
  strictEqual(store.links.length, 1);
  strictEqual(store.links[0].variant_id, null);
  strictEqual(store.links[0].cover_place_id, "place-1");
});

Deno.test("sharing again keeps the link; an option written since joins it", async () => {
  const { store, res } = await sharedWholeTrip();
  const trip = store.trips[0];
  (trip.variants as any[])[2].structuredData = (trip.variants as any[])[1].structuredData;
  const again = await handleShareTrip({ store }, ORGANIZER, shareAll("Maya R"));
  strictEqual(again.body.token, res.body.token);
  strictEqual(again.body.organizerName, "Maya R");
  assertEquals(again.body.variantIds, ["slow", "nightlife", "pending"]);
  assertEquals(store.versions.map(v => v.variant_id), ["slow", "nightlife", "pending"]);
});

Deno.test("an option written after sharing joins the link on the next open, without sharing again", async () => {
  const { store, call, token } = await sharedWholeTrip();
  await call(SAM, { action: "join", name: "Sam" });
  // The organizer's app saves the third option once it's done; no new share.
  const trip = store.trips[0];
  const written = structuredClone((trip.variants as any[])[1].structuredData);
  for (const day of written.days) for (const p of day.periods) for (const a of p.activities) delete a.id;
  (trip.variants as any[])[2] = { ...(trip.variants as any[])[2], name: "Lisbon by Tram", content: "{}", structuredData: written };

  const body = (await call(SAM, { action: "view" })).body as any;
  assertEquals(body.options.list.map((o: any) => [o.id, o.name, o.versionNumber]), [
    ["slow", "Slow Lisbon", 1], ["nightlife", "Lisbon After Dark", 1], ["pending", "Lisbon by Tram", 1],
  ]);
  strictEqual(((await call(null, { action: "preview" })).body as any).trip.optionCount, 3);
  // Snapshotted once, with stop ids, and those ids written back to the organizer's copy.
  await call(PRIYA, { action: "view" });
  const v1 = store.versions.filter(v => v.variant_id === "pending");
  strictEqual(v1.length, 1, "opened twice, snapshotted once");
  const ids = listStops(v1[0].itinerary).map(s => s.id);
  assert(ids.length > 0 && ids.every(isStopId));
  assertEquals(listStops((trip.variants as any[])[2].structuredData).map(s => s.id), ids);
  // Friends can weigh in on it like the others.
  strictEqual((await call(SAM, { action: "react", variantId: "pending", stopId: ids[0], reaction: "love" })).status, 200);
  // Sharing again later keeps the same link and the same v1.
  const again = await handleShareTrip({ store }, ORGANIZER, shareAll());
  strictEqual(again.body.token, token);
  strictEqual(store.versions.filter(v => v.variant_id === "pending").length, 1);
});

Deno.test("an option still being written stays off the link until it's done", async () => {
  const { store, call } = await sharedWholeTrip();
  await call(SAM, { action: "join", name: "Sam" });
  const body = (await call(SAM, { action: "view" })).body as any;
  assertEquals(body.options.list.map((o: any) => o.id), ["slow", "nightlife"]);
  strictEqual(store.versions.some(v => v.variant_id === "pending"), false);
});

Deno.test("a one-option link never takes in the trip's other options", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const one = await handleShareTrip({ store }, ORGANIZER, { action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya" });
  await handleTripLink({ store }, SAM, { action: "join", token: one.body.token as string, name: "Sam" });
  await handleTripLink({ store }, SAM, { action: "view", token: one.body.token as string });
  assertEquals(store.versions.map(v => v.variant_id), ["slow"]);
});

Deno.test("whole-trip and one-option links live side by side and share versions", async () => {
  const { store, res } = await sharedWholeTrip();
  const one = await handleShareTrip({ store }, ORGANIZER, { action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya" });
  assert(one.body.token !== res.body.token);
  strictEqual(one.body.versionNumber, 1);
  strictEqual(store.versions.length, 2, "slow's v1 is reused, not snapshotted again");

  // Turning one off leaves the other on.
  await handleShareTrip({ store }, ORGANIZER, { action: "unshare", tripId: "trip-1", variantId: null });
  strictEqual((await handleTripLink({ store }, null, { action: "view", token: res.body.token as string })).status, 404);
  strictEqual((await handleTripLink({ store }, null, { action: "view", token: one.body.token as string })).status, 200);
});

Deno.test("nothing to share when no option is written out yet", async () => {
  const store = memoryFeedbackStore([fixtureTrip({ variants: [{ id: "pending", name: "Still writing", emoji: "⏳", content: "" }] })]);
  strictEqual((await handleShareTrip({ store }, ORGANIZER, shareAll())).status, 409);
  strictEqual(store.links.length, 0);
});

Deno.test("before joining: the trip's header and how many options, and no plan", async () => {
  const { call } = await sharedWholeTrip();
  for (const device of [null, SAM]) {
    const res = await call(device, { action: "view" });
    assertEquals(res.body, {
      trip: { title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true, optionCount: 2 },
      version: null,
      versions: [],
      me: null,
    });
  }
  const preview = await call(null, { action: "preview" });
  strictEqual((preview.body as any).trip.optionCount, 2);
  // Naming an option doesn't get round the gate.
  const asked = strings((await call(SAM, { action: "view", variantId: "nightlife" })).body);
  for (const stop of ["Belém Tower", "Bairro Alto bars", "Lisbon After Dark"]) assert(!asked.includes(stop), `leaks ${stop}`);
});

Deno.test("once joined: every option to compare, the first open, and nothing private", async () => {
  const { call, token } = await sharedWholeTrip();
  const joined = await call(SAM, { action: "join", name: "Sam" });
  const body = joined.body as any;
  strictEqual(body.version.number, 1);
  assertEquals(body.version.itinerary.days[0].periods[0].activities.map((a: any) => a.name), ["Belém Tower", "LX Factory"]);
  assertEquals(body.options.active, "slow");
  assertEquals(body.options.myPick, null);
  assertEquals(body.options.list.map((o: any) => [o.id, o.name, o.emoji, o.tagline, o.versionNumber, o.weighedIn]), [
    ["slow", "Slow Lisbon", "🌿", null, 1, false],
    ["nightlife", "Lisbon After Dark", "🌙", null, 1, false],
  ]);
  strictEqual(body.options.list[1].itinerary.days[0].periods[0].activities[0].name, "Bairro Alto bars");

  const all = strings(body);
  for (const secret of ["organizer-1", "trip-1", "Boston", "private notes", "Still writing", "place-1", token]) {
    assert(!all.some(s => s.includes(secret)), `payload leaks ${secret}`);
  }
  // Only name, emoji and tagline of an option: not its other fields.
  assertEquals(Object.keys(body.options.list[0]).sort(), ["cover", "emoji", "id", "itinerary", "name", "tagline", "versionNumber", "weighedIn"]);
  strictEqual(body.options.list[0].cover, null, "no card photo yet");
});

Deno.test("view opens the option asked for; one the link doesn't carry is not found", async () => {
  const { call } = await sharedWholeTrip();
  await call(SAM, { action: "join", name: "Sam" });
  const night = (await call(SAM, { action: "view", variantId: "nightlife" })).body as any;
  strictEqual(night.options.active, "nightlife");
  strictEqual(night.version.itinerary.days[0].periods[0].activities[0].name, "Bairro Alto bars");
  strictEqual((await call(SAM, { action: "view", variantId: "pending" })).status, 404);
  strictEqual((await call(SAM, { action: "view", variantId: "nope" })).status, 404);
});

Deno.test("feedback must name its option, and lands on that option's version for the organizer", async () => {
  const { store, call } = await sharedWholeTrip();
  await call(SAM, { action: "join", name: "Sam" });
  const unnamed = await call(SAM, { action: "overall", sentiment: "love" });
  assertEquals([unnamed.status, unnamed.body.error], [400, "option_required"]);

  strictEqual((await call(SAM, { action: "overall", variantId: "nightlife", sentiment: "love", note: "Yes to this" })).status, 200);
  const stop = listStops(store.versions[1].itinerary)[0].id;
  strictEqual((await call(SAM, { action: "react", variantId: "nightlife", stopId: stop, reaction: "love" })).status, 200);
  // A stop of one option can't be reacted to as if it were another's.
  strictEqual((await call(SAM, { action: "react", variantId: "slow", stopId: stop, reaction: "love" })).status, 400);

  const view = (await call(SAM, { action: "view", variantId: "nightlife" })).body as any;
  assertEquals(view.feedback.mine.overall, { sentiment: "love", note: "Yes to this" });
  assertEquals(view.options.list.map((o: any) => o.weighedIn), [false, true]);

  const organizer = (variantId: string) =>
    handleOrganizerFeedback({ store }, ORGANIZER, { action: "get", tripId: "trip-1", variantId });
  const night = (await organizer("nightlife")).body as any;
  assertEquals(night.people.map((p: any) => [p.name, p.overall?.sentiment, p.stops.length]), [["Sam", "love", 1]]);
  strictEqual(night.linkToken, store.links[0].token, "the whole-trip link stands in when the option has none of its own");
  strictEqual(((await organizer("slow")).body as any).people[0].overall, null);
});

Deno.test("a pick: join first, one of the link's options, only your own shown, and where the page opens", async () => {
  const { store, call } = await sharedWholeTrip();
  strictEqual((await call(SAM, { action: "pick", variantId: "slow" })).status, 403);
  await call(SAM, { action: "join", name: "Sam" });
  await call(PRIYA, { action: "join", name: "Priya" });
  strictEqual((await call(SAM, { action: "pick", variantId: "pending" })).status, 400);

  assertEquals((await call(SAM, { action: "pick", variantId: "nightlife" })).body, { myPick: "nightlife" });
  const sam = (await call(SAM, { action: "view" })).body as any;
  assertEquals([sam.options.myPick, sam.options.active], ["nightlife", "nightlife"], "opens on your pick");
  const priya = (await call(PRIYA, { action: "view" })).body as any;
  assertEquals([priya.options.myPick, priya.options.active], [null, "slow"]);
  assert(!JSON.stringify(priya).includes("Sam"), "nothing of anyone else's pick");

  await call(PRIYA, { action: "pick", variantId: "nightlife" });
  const org = (await handleOrganizerFeedback({ store }, ORGANIZER, { action: "get", tripId: "trip-1", variantId: "slow" })).body as any;
  assertEquals(org.picks, [{ variantId: "nightlife", names: ["Sam", "Priya"] }]);

  // Taking it back.
  await call(SAM, { action: "pick", variantId: null });
  strictEqual(((await call(SAM, { action: "view" })).body as any).options.myPick, null);
});

Deno.test("one-option links: no pick, no options list, and only their own option", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const { body } = await handleShareTrip({ store }, ORGANIZER, { action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya" });
  const call = (input: Record<string, unknown>) => handleTripLink({ store }, SAM, { token: body.token, ...input } as any);
  const joined = (await call({ action: "join", name: "Sam" })).body as any;
  strictEqual(joined.options, undefined);
  strictEqual(joined.trip.optionCount, undefined);
  strictEqual((await call({ action: "pick", variantId: "slow" })).status, 400);
  strictEqual((await call({ action: "view", variantId: "slow" })).status, 200);
  strictEqual((await call({ action: "view", variantId: "nightlife" })).status, 404);
  strictEqual((await call({ action: "overall", sentiment: "love" })).status, 200, "no option needed on a one-option link");
});

const cardPhoto = (id: string) => ({ name: `places/${id}/photos/p`, placeId: id, attributions: [{ displayName: "Ana" }] });
const coverFor = (v: { name: string; tagline?: string }, id: string) =>
  ({ for: JSON.stringify([v.name, v.tagline ?? "", "when"]), photo: cardPhoto(id) });

Deno.test("friends' option cards show the organizer's card photos, and the first one heads the link", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const res = await handleShareTrip({ store, findCoverPlace: async () => "place-city" }, ORGANIZER, shareAll());
  strictEqual(store.links[0].cover_place_id, "place-city");
  // Card photos found after sharing: the link follows the trip as it is now.
  const variants = store.trips[0].variants as any[];
  variants[0].cover = coverFor(variants[0], "place-pyramids");
  variants[1].cover = { ...coverFor(variants[1], "place-lucha"), for: JSON.stringify(["Old name", "", "when"]) };
  const call = (device: string, input: Record<string, unknown>) =>
    handleTripLink({ store }, device, { token: res.body.token, ...input } as any);
  const joined = await call(SAM, { action: "join", name: "Sam" });
  const list = (joined.body as any).options.list;
  assertEquals(list[0].cover, cardPhoto("place-pyramids"));
  strictEqual(list[1].cover, null, "a cover found for an earlier name isn't this option's");
  strictEqual((joined.body as any).trip.hasCover, true);
  const { linkCoverPlace } = await import("./shareTrip.ts");
  strictEqual(linkCoverPlace(store.links[0], variants, ["slow", "nightlife"]), "place-pyramids");
  // Sharing again saves it on the link too.
  await handleShareTrip({ store }, ORGANIZER, shareAll());
  strictEqual(store.links[0].cover_place_id, "place-pyramids");
});
