/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
// The full round: share, feedback, revise, accept some changes, publish v2.
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { handleShareTrip } from "./shareTrip.ts";
import { handleTripLink } from "./tripLink.ts";
import { handleOrganizerFeedback, type Summarize } from "./organizerFeedback.ts";
import { listStops } from "./stopIds.ts";
import { fixtureItinerary, fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const device = (i: number) => i.toString(16).padStart(64, "b");
const NAMES = ["Sam", "Priya", "Leo"];

async function setup() {
  const trip = fixtureTrip();
  const itinerary = fixtureItinerary([
    { activities: ["Belém Tower", "Sintra hike"], tags: [["history"], ["nature"]], dining: ["Time Out Market"] },
    { activities: ["LX Factory"] },
  ]);
  (itinerary as any).bookingChecklist = [
    { item: "Sintra hike guide", leadTime: "1 week", estimatedCost: "$30", url: "https://x", priority: "high" },
  ];
  (trip.variants as any[])[0].structuredData = itinerary;
  const store = memoryFeedbackStore([trip]);
  const shared = await handleShareTrip({ store, findCoverPlace: async () => null }, "organizer-1", {
    action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya",
  });
  const token = shared.body.token as string;
  const invitee = (i: number, input: Record<string, unknown>) =>
    handleTripLink({ store }, device(i), { token, ...input } as any);
  const stopId = (name: string) => listStops(store.versions[0].itinerary).find(s => s.name === name)!.id;

  for (let i = 0; i < 3; i++) await invitee(i, { action: "join", name: NAMES[i] });
  await invitee(0, { action: "overall", sentiment: "needs_changes", note: "Leo would hate the hike" });
  await invitee(1, { action: "overall", sentiment: "mostly_good" });
  await invitee(2, { action: "overall", sentiment: "love" });
  await invitee(0, { action: "vibes", vibes: { outdoors: "less" } });
  await invitee(1, { action: "vibes", vibes: { outdoors: "less" } });
  await invitee(0, { action: "react", stopId: stopId("Sintra hike"), reaction: "not_for_me", reasons: ["timing"] });
  await invitee(1, { action: "react", stopId: stopId("Sintra hike"), reaction: "not_for_me", reasons: ["not_my_vibe"] });
  await invitee(2, { action: "react", stopId: stopId("Belém Tower"), reaction: "love" });

  const prompts: { system: string; user: string }[] = [];
  const answers: unknown[] = [];
  const revise: Summarize = async p => { prompts.push(p); return { raw: answers.shift() ?? { changes: [] }, model: "test" }; };
  const organizer = (input: Record<string, unknown>, user: string | null = "organizer-1") =>
    handleOrganizerFeedback(
      { store, revise, lookupPlace: async () => ({ location: null, hours: null }) },
      user,
      { tripId: "trip-1", variantId: "slow", ...input } as any,
    );
  return { store, token, invitee, stopId, organizer, prompts, answers };
}

const swapSintra = (stopId: string, reason = "2 of 3 said the hike isn't for them.") => ({
  type: "swap", stop_id: stopId,
  new_stop: { kind: "activity", name: "Gulbenkian Museum", description: "Art and gardens, an easy morning.", map_query: "Gulbenkian, Lisbon" },
  reason, feedback_refs: ["stop:" + stopId + ":not_for_me", "vibe:outdoors:less"],
});
const moveLx = (stopId: string) => ({
  type: "reorder", stop_id: stopId, to: { day: 1, period: "Afternoon" }, reason: "1 of 3 asked for changes.", feedback_refs: ["overall:needs_changes"],
});
const addFado = {
  type: "add", new_stop: { kind: "restaurant", name: "Tasca do Chico", description: "Fado and petiscos.", map_query: "Tasca do Chico, Lisbon" },
  to: { day: 2, period: "Evening" }, reason: "2 of 3 want an easier pace.", feedback_refs: ["vibe:outdoors:less"],
  book_ahead: { add: [{ item: "Tasca do Chico table", lead_time: "3 days", estimated_cost: "$40", priority: "medium" }] },
};

Deno.test("only the owner can revise, decide or publish", async () => {
  const { organizer } = await setup();
  for (const input of [{ action: "revise" }, { action: "decide", proposalId: "x", all: true, decision: "accepted" }, { action: "publish", proposalId: "x" }]) {
    strictEqual((await organizer(input, null)).status, 401);
    strictEqual((await organizer(input, "someone-else")).status, 404);
  }
});

Deno.test("the full round: revise, accept some, publish v2; invitees see v2 with a name-free changelog", async () => {
  const { store, invitee, stopId, organizer, prompts, answers } = await setup();
  const sintra = stopId("Sintra hike");
  answers.push({ changes: [swapSintra(sintra), moveLx(stopId("LX Factory")), addFado] });

  // Revise.
  const revised = await organizer({ action: "revise" });
  strictEqual(revised.status, 200, JSON.stringify(revised.body));
  const proposal = (revised.body as any).proposal;
  assertEquals(proposal.changes.map((c: any) => c.summary), [
    "Swap Sintra hike for Gulbenkian Museum", "Move LX Factory to day 1 afternoon", "Add Tasca do Chico on day 2 evening",
  ]);
  // The organizer sees who is behind each change (rule 1)...
  assertEquals(proposal.changes[0].refs.map((r: any) => [r.count, r.names]), [[2, ["Sam", "Priya"]], [2, ["Sam", "Priya"]]]);
  // ...but the model never saw a name.
  strictEqual(prompts.length, 1);
  for (const n of NAMES) assert(!prompts[0].user.includes(n) || n === "Leo" && prompts[0].user.includes('"Leo would hate the hike"'), n);
  assert(prompts[0].user.includes("[stop:" + sintra + ":not_for_me]"));
  // Placed stops that Google couldn't check say so.
  assert(proposal.changes[0].flags.some((f: any) => f.kind === "unverified"));
  // The pending proposal comes back with the view.
  strictEqual(((await organizer({ action: "get" })).body as any).proposal.id, proposal.id);

  // Decide: accept the swap and the add, reject the move.
  const decide = (changeId: string, decision: string | null) => organizer({ action: "decide", proposalId: proposal.id, changeId, decision });
  strictEqual((await decide("c1", "accepted")).status, 200);
  strictEqual((await decide("c1", "accepted")).status, 200); // no-op: no second event
  await decide("c2", "rejected");
  await decide("c3", "accepted");
  const decided = ((await organizer({ action: "get" })).body as any).proposal;
  assertEquals(decided.changes.map((c: any) => c.decision), ["accepted", "rejected", "accepted"]);

  // Publish.
  const published = await organizer({ action: "publish", proposalId: proposal.id });
  strictEqual(published.status, 200, JSON.stringify(published.body));
  const body = published.body as any;
  strictEqual(body.versionNumber, 2);
  assertEquals(body.bookAhead, { added: ["Tasca do Chico table"], removed: ["Sintra hike guide"] });
  assertEquals(body.changelog.map((c: any) => c.summary), ["Swap Sintra hike for Gulbenkian Museum", "Add Tasca do Chico on day 2 evening"]);

  // v2 is live: stop ids kept, the rejected move not applied.
  const v2 = store.versions.find(v => v.version_number === 2)!;
  strictEqual(v2.status, "published");
  const v2stops = listStops(v2.itinerary);
  strictEqual(v2stops.find(s => s.name === "Belém Tower")!.id, stopId("Belém Tower"));
  strictEqual(v2stops.find(s => s.name === "LX Factory")!.dayNumber, 2);
  assert(!v2stops.some(s => s.name === "Sintra hike"));
  // The organizer's own copy is the new version too.
  assertEquals((store.trips[0].variants as any[])[0].structuredData, v2.itinerary);
  // The organizer's view of v2 says what changed; v1 changed nothing.
  const organizerV2 = (await organizer({ action: "get" })).body as any;
  assertEquals(organizerV2.version.changelog.map((c: any) => c.changeType), ["swap", "add"]);
  assertEquals(((await organizer({ action: "get", version: 1 })).body as any).version.changelog, []);

  // Invitees: v2, a changelog with no names, and a fresh slate for feedback.
  const view = (await invitee(0, { action: "view" })).body as any;
  strictEqual(view.version.number, 2);
  assertEquals(view.version.changelog.map((c: any) => c.changeType), ["swap", "add"]);
  const text = JSON.stringify(view.version.changelog);
  for (const n of NAMES) assert(!text.includes(n), `changelog names ${n}`);
  assertEquals(view.feedback.mine, { overall: null, vibes: {}, stops: {}, ideas: [] });
  strictEqual(view.feedback.status.weighedIn.length ?? view.feedback.status.weighedIn, 0);
  // v1 is still there to look at.
  strictEqual(((await invitee(0, { action: "view", version: 1 })).body as any).version.number, 1);

  // Events: one per action.
  const count = (name: string) => store.events.filter(e => e.name === name).length;
  assertEquals(
    ["revision_requested", "change_accepted", "change_rejected", "version_published"].map(count),
    [1, 2, 1, 1],
  );
  const pub = store.events.find(e => e.name === "version_published")!;
  assertEquals([pub.version_number, pub.inviter_id, (pub.properties as any).from_version], [2, "organizer-1", 1]);

  // The proposal is spent.
  strictEqual((await organizer({ action: "publish", proposalId: proposal.id })).status, 409);
  strictEqual(((await organizer({ action: "get" })).body as any).proposal, null);
});

Deno.test("publishing brings the text around the changed stops into line, even when the text pass fails", async () => {
  for (const answer of ["patch", "fails"]) {
    const { store, stopId } = await setup();
    const before = (store.trips[0].variants as any[])[0].structuredData;
    before.summary = { ...before.summary, highlights: ["Sintra hike", "Belém Tower"] };
    before.days[0].title = "Tower and hills";
    const change = swapSintra(stopId("Sintra hike"));
    const call = (input: Record<string, unknown>) => handleOrganizerFeedback({
      store,
      revise: async () => ({ raw: { changes: [change] }, model: "test" }),
      lookupPlace: async () => ({ location: null, hours: null }),
      syncPlan: async request => {
        assertEquals(request.changes.map(c => [c.type, c.old, c.new]), [["swap", "Sintra hike", "Gulbenkian Museum"]]);
        if (answer === "fails") throw new Error("down");
        return { days: [{ dayNumber: 1, title: "Tower and gardens" }], removeNotes: [], removeBookings: [] };
      },
    }, "organizer-1", { tripId: "trip-1", variantId: "slow", ...input } as any);
    const { proposal } = (await call({ action: "revise" })).body as any;
    await call({ action: "decide", proposalId: proposal.id, all: true, decision: "accepted" });
    strictEqual((await call({ action: "publish", proposalId: proposal.id })).status, 200);
    const v2 = store.versions.find(v => v.version_number === 2)!.itinerary as any;
    assertEquals(v2.summary.highlights, ["Gulbenkian Museum", "Belém Tower"]);
    strictEqual(v2.days[0].title, answer === "patch" ? "Tower and gardens" : "Tower and hills");
    assertEquals((store.trips[0].variants as any[])[0].structuredData, v2);
  }
});

Deno.test("accept all, and publishing with nothing accepted is refused", async () => {
  const { store, stopId, organizer, answers } = await setup();
  answers.push({ changes: [swapSintra(stopId("Sintra hike")), moveLx(stopId("LX Factory"))] });
  const { proposal } = (await organizer({ action: "revise" })).body as any;
  strictEqual((await organizer({ action: "publish", proposalId: proposal.id })).status, 409);
  await organizer({ action: "decide", proposalId: proposal.id, changeId: "c1", decision: "rejected" });
  const all = (await organizer({ action: "decide", proposalId: proposal.id, all: true, decision: "accepted" })).body as any;
  assertEquals(all.proposal.changes.map((c: any) => c.decision), ["accepted", "accepted"]);
  assertEquals(store.events.filter(e => e.name === "change_accepted").length, 2);
  strictEqual((await organizer({ action: "publish", proposalId: proposal.id })).status, 200);
});

Deno.test("a reason that names someone is regenerated, and dropped if it still does (rule 3)", async () => {
  const { stopId, organizer, prompts, answers } = await setup();
  const sintra = stopId("Sintra hike");
  answers.push({ changes: [swapSintra(sintra, "Sam and Priya said no."), moveLx(stopId("LX Factory"))] });
  answers.push({ changes: [swapSintra(sintra, "priya hated it"), moveLx(stopId("LX Factory"))] });
  const { proposal } = (await organizer({ action: "revise" })).body as any;
  strictEqual(prompts.length, 2);
  assert(prompts[1].user.includes("named a person"));
  assertEquals(proposal.changes.map((c: any) => [c.id, c.summary]), [["c1", "Move LX Factory to day 1 afternoon"]]);

  // Second run: the retry comes back clean, so nothing is lost.
  answers.push({ changes: [swapSintra(sintra, "Leo's call.")] });
  answers.push({ changes: [swapSintra(sintra)] });
  const again = (await organizer({ action: "revise" })).body as any;
  assertEquals(again.proposal.changes.map((c: any) => c.reason), ["2 of 3 said the hike isn't for them."]);
});

Deno.test("someone who joins after the proposal can't end up named in the changelog", async () => {
  const { store, stopId, organizer, invitee, answers } = await setup();
  answers.push({ changes: [{ ...moveLx(stopId("LX Factory")), reason: "Better with Gulbenkian nearby." }] });
  const { proposal } = (await organizer({ action: "revise" })).body as any;
  await invitee(7, { action: "join", name: "Gulbenkian" });
  await organizer({ action: "decide", proposalId: proposal.id, all: true, decision: "accepted" });
  const { changelog } = (await organizer({ action: "publish", proposalId: proposal.id })).body as any;
  assertEquals(changelog.map((c: any) => c.reason), ["Based on feedback from 1 person."]);
  assert(!JSON.stringify(store.versions.at(-1)!.changelog).includes("Gulbenkian"));
});

Deno.test("no feedback, nothing to change, and an unusable answer", async () => {
  const { organizer, answers, prompts, store } = await setup();
  answers.push("nonsense", { changes: "nope" });
  strictEqual((await organizer({ action: "revise" })).status, 502);
  strictEqual(prompts.length, 2);
  answers.push({ changes: [] });
  assertEquals((await organizer({ action: "revise" })).body, { proposal: null, reason: "no_changes" });
  strictEqual(store.proposals.length, 0);

  const fresh = memoryFeedbackStore([fixtureTrip()]);
  await handleShareTrip({ store: fresh }, "organizer-1", { action: "share", tripId: "trip-1", variantId: "slow" });
  const r = await handleOrganizerFeedback({ store: fresh, revise: async () => ({ raw: null, model: "t" }) }, "organizer-1", { action: "revise", tripId: "trip-1", variantId: "slow" });
  assertEquals([r.status, r.body], [409, { error: "no_feedback" }]);
});

Deno.test("organizer edits since sharing go out with the next version, noted in the changelog", async () => {
  const { store, stopId, organizer, answers } = await setup();
  // The organizer renames a stop in their own copy after sharing.
  const variants = structuredClone(store.trips[0].variants) as any[];
  variants[0].structuredData.days[1].periods[0].activities[0].name = "LX Factory market";
  store.trips[0].variants = variants;
  answers.push({ changes: [swapSintra(stopId("Sintra hike"))] });
  const { proposal } = (await organizer({ action: "revise" })).body as any;
  await organizer({ action: "decide", proposalId: proposal.id, all: true, decision: "accepted" });
  const { changelog } = (await organizer({ action: "publish", proposalId: proposal.id })).body as any;
  assertEquals(changelog.at(-1), { change_type: "edit", summary: "Other updates from Maya", reason: "", stop_id: null });
  assert(listStops(store.versions.at(-1)!.itinerary).some(s => s.name === "LX Factory market"));
});
