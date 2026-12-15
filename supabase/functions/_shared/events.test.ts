/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
// M5: every funnel event fires exactly once per action, keyed by trip,
// version and inviter, and nothing fires for a no-op, a refusal or a crawler.
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { EVENT_NAMES, type EventInput } from "./feedbackStore.ts";
import { handleShareTrip } from "./shareTrip.ts";
import { handleTripLink } from "./tripLink.ts";
import { handleOrganizerFeedback } from "./organizerFeedback.ts";
import { listStops } from "./stopIds.ts";
import { fixtureItinerary, fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const device = (i: number) => i.toString(16).padStart(64, "c");
const ORGANIZER = "organizer-1";

Deno.test("each action logs its one event, keyed by trip, version and inviter; no-ops log nothing", async () => {
  const trip = fixtureTrip();
  (trip.variants as any[])[0].structuredData = fixtureItinerary([
    { activities: ["Belém Tower", "Sintra hike"], tags: [["history"], ["nature"]], dining: ["Time Out Market"] },
  ]);
  const store = memoryFeedbackStore([trip]);
  let seen = 0;
  /** The events the last action logged, by name. */
  const logged = () => {
    const fresh = store.events.slice(seen);
    seen = store.events.length;
    return fresh;
  };
  const expectOnly = (fresh: EventInput[], name: string | null) =>
    assertEquals(fresh.map(e => e.name), name ? [name] : [], `expected ${name ?? "nothing"}, got ${fresh.map(e => e.name).join(", ") || "nothing"}`);

  const share = () => handleShareTrip({ store, findCoverPlace: async () => null }, ORGANIZER, {
    action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya",
  });
  const organizer = (input: Record<string, unknown>) => handleOrganizerFeedback({
    store,
    summarize: async () => ({ raw: { verdict: "Mostly a yes", keep: [], change: [], decide: [] }, model: "t" }),
    revise: async () => ({ raw: { changes: [
      { type: "cut", stop_id: stopId("Sintra hike"), reason: "1 of 1 said not for them.", feedback_refs: [`stop:${stopId("Sintra hike")}:not_for_me`] },
      { type: "reorder", stop_id: stopId("Belém Tower"), to: { day: 1, period: "Evening" }, reason: "1 of 1 wants a slower morning.", feedback_refs: ["overall:mostly_good"] },
    ] }, model: "t" }),
    lookupPlace: async () => null,
  }, ORGANIZER, { tripId: "trip-1", variantId: "slow", ...input } as any);

  // trip_shared: once, on the first share only.
  const { body } = await share();
  const token = body.token as string;
  const stopId = (name: string) => listStops(store.versions[0].itinerary).find(s => s.name === name)!.id;
  expectOnly(logged(), "trip_shared");
  await share();
  expectOnly(logged(), null);

  const friend = (input: Record<string, unknown>, i = 1) => handleTripLink({ store }, device(i), { token, ...input } as any);

  // A link preview crawler is not an open.
  await friend({ action: "preview" });
  expectOnly(logged(), null);

  // link_opened: once per open, named or not.
  await friend({ action: "view" });
  expectOnly(logged(), "link_opened");

  // participant_joined: once; joining again (or renaming) is not a join, and
  // the join's response carries the plan, so it isn't a second open either.
  await friend({ action: "join", name: "Sam" });
  expectOnly(logged(), "participant_joined");
  await friend({ action: "join", name: "Samuel" });
  expectOnly(logged(), null);

  // Feedback before joining, or invalid, logs nothing.
  await friend({ action: "overall", sentiment: "love" }, 9);
  await friend({ action: "overall", sentiment: "meh" });
  await friend({ action: "react", stopId: "s0000000000", reaction: "love" });
  expectOnly(logged(), null);

  await friend({ action: "overall", sentiment: "mostly_good", note: "Slower mornings" });
  expectOnly(logged(), "overall_submitted");
  await friend({ action: "overall", sentiment: "mostly_good", note: "Slower mornings please" }); // an edit is its own action
  expectOnly(logged(), "overall_submitted");

  await friend({ action: "vibes", vibes: { outdoors: "less" } });
  expectOnly(logged(), "vibe_submitted");

  await friend({ action: "react", stopId: stopId("Sintra hike"), reaction: "not_for_me", reasons: ["timing"] });
  expectOnly(logged(), "stop_reacted");
  await friend({ action: "react", stopId: stopId("Belém Tower"), reaction: null }); // clearing nothing
  expectOnly(logged(), null);

  // inspiration_added: once per new idea; pasting the same one again, an
  // unusable paste, removing one and polling are not additions.
  await friend({ action: "idea", text: "Monte Albán" });
  expectOnly(logged(), "inspiration_added");
  await friend({ action: "idea", text: "monte albán" });
  await friend({ action: "idea", text: "!!!" });
  await friend({ action: "ideas" });
  expectOnly(logged(), null);

  // summary_viewed: once per view of the summary; loading the panel isn't one.
  await organizer({ action: "get" });
  expectOnly(logged(), null);
  await organizer({ action: "summary" });
  expectOnly(logged(), "summary_viewed");

  // revision_requested: once per request.
  const { proposal } = (await organizer({ action: "revise" })).body as any;
  expectOnly(logged(), "revision_requested");

  // change_accepted / change_rejected: once per decision that changes something.
  const decide = (changeId: string, decision: string | null) => organizer({ action: "decide", proposalId: proposal.id, changeId, decision });
  await decide("c1", "accepted");
  expectOnly(logged(), "change_accepted");
  await decide("c1", "accepted");
  expectOnly(logged(), null);
  await decide("c2", "rejected");
  expectOnly(logged(), "change_rejected");
  await decide("c2", null); // undoing is not a decision
  expectOnly(logged(), null);
  await organizer({ action: "decide", proposalId: proposal.id, all: true, decision: "accepted" }); // only c2 changes
  expectOnly(logged(), "change_accepted");

  // version_published: once; a second publish of the same proposal is refused.
  await organizer({ action: "publish", proposalId: proposal.id });
  expectOnly(logged(), "version_published");
  strictEqual((await organizer({ action: "publish", proposalId: proposal.id })).status, 409);
  expectOnly(logged(), null);

  // Every event fired, and each carries trip, version and inviter. (A pick is
  // about the whole trip, not one version: see the whole-trip test below.)
  assertEquals([...new Set(store.events.map(e => e.name))].sort(), EVENT_NAMES.filter(n => n !== "option_picked").sort());
  for (const e of store.events) {
    strictEqual(e.trip_id, "trip-1", e.name);
    assert(e.trip_version_id, `${e.name}: version id`);
    assert(typeof e.version_number === "number", `${e.name}: version number`);
    strictEqual(e.inviter_id, ORGANIZER, e.name);
    strictEqual((e.properties as any)?.variant_id, "slow", `${e.name}: theme`);
  }
  // Who did it: the friend for theirs (once they've joined), the organizer for theirs.
  const sam = store.participants[0].id;
  for (const e of store.events) {
    if (["participant_joined", "overall_submitted", "vibe_submitted", "stop_reacted"].includes(e.name)) strictEqual(e.participant_id, sam, e.name);
    if (["trip_shared", "summary_viewed", "revision_requested", "change_accepted", "change_rejected", "version_published"].includes(e.name)) strictEqual(e.user_id, ORGANIZER, e.name);
  }
  // The published version's event names the new version.
  const pub = store.events.find(e => e.name === "version_published")!;
  assertEquals([pub.version_number, (pub.properties as any).from_version], [2, 1]);
});

Deno.test("a whole-trip link logs per option, and a pick once per change", async () => {
  const store = memoryFeedbackStore([fixtureTrip()]);
  const { body } = await handleShareTrip({ store }, ORGANIZER, { action: "share", tripId: "trip-1", variantId: null, organizerName: "Maya" });
  assertEquals(store.events.map(e => [e.name, (e.properties as any).scope, (e.properties as any).variant_ids]),
    [["trip_shared", "trip", ["slow", "nightlife"]]]);
  await handleShareTrip({ store }, ORGANIZER, { action: "share", tripId: "trip-1", variantId: null });
  strictEqual(store.events.length, 1, "sharing again is not a new share");

  const friend = (input: Record<string, unknown>) => handleTripLink({ store }, device(1), { token: body.token, ...input } as any);
  await friend({ action: "join", name: "Sam" });
  store.events.length = 0;

  // Opens and feedback name the option they were about, and the link they came by.
  await friend({ action: "view", variantId: "nightlife" });
  await friend({ action: "overall", variantId: "nightlife", sentiment: "love" });
  assertEquals(store.events.map(e => [e.name, (e.properties as any).variant_id, (e.properties as any).via, e.version_number]),
    [["link_opened", "nightlife", "trip", 1], ["overall_submitted", "nightlife", "trip", 1]]);
  store.events.length = 0;

  await friend({ action: "pick", variantId: "nightlife" });
  await friend({ action: "pick", variantId: "nightlife" }); // no change
  await friend({ action: "pick", variantId: null });
  assertEquals(store.events.map(e => [e.name, (e.properties as any).variant_id, (e.properties as any).from]),
    [["option_picked", "nightlife", null], ["option_picked", null, "nightlife"]]);
  for (const e of store.events) {
    strictEqual(e.inviter_id, ORGANIZER);
    strictEqual(e.participant_id, store.participants[0].id);
  }
});
