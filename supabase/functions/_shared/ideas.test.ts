/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
// Inspiration ideas end to end: a friend pastes a link or a place (alone, or
// in a sentence), it's read in the background, only they see it on their
// page, and the organizer sees it with their name and gets it in the summary
// and the revision.
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { handleShareTrip } from "./shareTrip.ts";
import { handleTripLink } from "./tripLink.ts";
import { handleOrganizerFeedback } from "./organizerFeedback.ts";
import type { IdeaDeps } from "./inspiration.ts";
import { MAX_IDEAS_PER_PERSON } from "./inspiration.ts";
import { listStops } from "./stopIds.ts";
import { fixtureItinerary, fixtureTrip, memoryFeedbackStore } from "./testing/memoryFeedbackStore.ts";

const SAM = "a".repeat(64);
const PRIYA = "b".repeat(64);

/** Fakes for the network: Places finds anything, TikToks show tlayudas. */
const fakeIdeas = (seen: string[] = []): IdeaDeps => ({
  lookupPlace: async q => { seen.push(q); return { location: { lat: 38.7, lng: -9.1 }, placeId: `pid:${q.split(",")[0].toLowerCase()}` }; },
  extractVideo: async () => ({ frameUrls: ["https://cdn.example/f1.jpg"], thumbnailUrl: "https://cdn.example/t.jpg", caption: "best pastéis in Lisbon" }),
  // Frames show the tart shop; a page of text names nothing specific.
  identify: async ({ imageUrls }) => imageUrls.length
    ? { summary: "custard tarts by the river", places: [{ name: "Pastéis de Belém", kind: "restaurant", confidence: "high" }] }
    : { summary: "a list of rooftop bars", places: [] },
  resolveRedirect: async () => "https://www.google.com/maps/place/Miradouro+da+Senhora+do+Monte/@38.719,-9.132,17z",
  fetchPage: async () => `<meta property="og:title" content="Lisbon's best rooftop bars">`,
});

async function setup(extra: { background?: (p: Promise<unknown>) => void; ideas?: IdeaDeps; now?: () => Date } = {}) {
  const trip = fixtureTrip();
  (trip.variants as any[])[0].structuredData = fixtureItinerary([
    { activities: ["Belém Tower", "Sintra hike"], tags: [["history"], ["nature"]], dining: ["Time Out Market"] },
    { activities: ["Tile Museum"], tags: [["museum"]] },
  ]);
  const store = memoryFeedbackStore([trip]);
  const shared = await handleShareTrip({ store, findCoverPlace: async () => null }, "organizer-1", {
    action: "share", tripId: "trip-1", variantId: "slow", organizerName: "Maya",
  });
  const token = shared.body.token as string;
  const deps = { store, ideas: extra.ideas ?? fakeIdeas(), background: extra.background, now: extra.now };
  const call = (device: string | null, input: Record<string, unknown>) => handleTripLink(deps, device, { token, ...input } as any);
  await call(SAM, { action: "join", name: "Sam" });
  await call(PRIYA, { action: "join", name: "Priya" });
  const stopId = (name: string) => listStops(store.versions[0].itinerary).find(s => s.name === name)!.id;
  store.events.length = 0;
  return { store, token, call, stopId };
}

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v]
    : Array.isArray(v) ? v.flatMap(strings)
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)])
    : [];

Deno.test("ideas need a joined device and something usable", async () => {
  const { call, store } = await setup();
  strictEqual((await call(null, { action: "idea", text: "Monte Albán" })).status, 403);
  strictEqual((await call("f".repeat(64), { action: "idea", text: "Monte Albán" })).status, 403);
  assertEquals((await call(SAM, { action: "idea", text: "   " })).body, { error: "invalid_idea" });
  assertEquals((await call(SAM, { action: "idea", text: "Pasteis", stopId: "s0000000000" })).body, { error: "unknown_stop" });
  strictEqual(store.ideas.length, 0);
});

Deno.test("each kind of paste is read into a place; text around a link becomes the note", async () => {
  const seen: string[] = [];
  const { call, stopId } = await setup({ ideas: fakeIdeas(seen) });
  const add = async (text: string, more: Record<string, unknown> = {}) => {
    const r = await call(SAM, { action: "idea", text, ...more });
    strictEqual(r.status, 200, JSON.stringify(r.body));
    return (r.body as any).ideas.at(-1);
  };

  const typed = await add("LX Factory");
  assertEquals([typed.kind, typed.status, typed.label, typed.place], ["place", "ready", "LX Factory", { name: "LX Factory" }]);
  assert(seen.includes("LX Factory, Lisbon"));

  const tiktok = await add("we HAVE to go here 😍 https://vm.tiktok.com/ZMabc/", { stopId: stopId("Time Out Market") });
  assertEquals(
    [tiktok.kind, tiktok.label, tiktok.note, tiktok.stopId, tiktok.summary, tiktok.thumbnailUrl],
    ["tiktok", "Pastéis de Belém", "we HAVE to go here 😍", stopId("Time Out Market"), "custard tarts by the river", "https://cdn.example/t.jpg"],
  );

  const maps = await add("maps.app.goo.gl/AbC123", { note: "for sunset" });
  assertEquals([maps.kind, maps.label, maps.note], ["maps", "Miradouro da Senhora do Monte", "for sunset"]);

  const page = await add("https://www.timeout.com/lisbon/bars/best-rooftop-bars");
  assertEquals([page.kind, page.label, page.status], ["link", "Lisbon's best rooftop bars", "ready"]);
});

Deno.test("a friend's ideas: no duplicates, a cap, and only their own to remove", async () => {
  const { call, store } = await setup();
  await call(SAM, { action: "idea", text: "LX Factory" });
  const again = await call(SAM, { action: "idea", text: "lx factory" });
  strictEqual((again.body as any).ideas.length, 1);
  strictEqual(store.ideas.length, 1);

  for (let i = 2; i <= MAX_IDEAS_PER_PERSON; i++) strictEqual((await call(SAM, { action: "idea", text: `Place ${"abcdefgh"[i]}` })).status, 200);
  assertEquals((await call(SAM, { action: "idea", text: "One too many" })).body, { error: "too_many_ideas" });

  const samsIdea = store.ideas[0].id;
  strictEqual((await call(PRIYA, { action: "idea_remove", ideaId: samsIdea })).status, 404);
  strictEqual(store.ideas.length, MAX_IDEAS_PER_PERSON);
  const removed = await call(SAM, { action: "idea_remove", ideaId: samsIdea });
  strictEqual((removed.body as any).ideas.length, MAX_IDEAS_PER_PERSON - 1);
});

Deno.test("PRIVACY: nobody else's ideas reach an invitee, and ideas aren't weighing in", async () => {
  const { call, stopId } = await setup();
  await call(SAM, { action: "idea", text: "SECRET-IDEA Pastelaria https://vm.tiktok.com/SECRET/", note: "SECRET-NOTE", stopId: stopId("Sintra hike") });
  await call(SAM, { action: "idea", text: "SECRET-PLACE Cervejaria" });

  const responses = [
    await call(PRIYA, { action: "view" }),
    await call(PRIYA, { action: "join", name: "Priya" }),
    await call(PRIYA, { action: "ideas" }),
    await call(PRIYA, { action: "overall", sentiment: "love" }),
    await call(PRIYA, { action: "idea", text: "Tram 28" }),
    await call(null, { action: "view" }),
    await call(null, { action: "preview" }),
  ];
  for (const r of responses) {
    const text = strings(r.body).join(" | ");
    for (const secret of ["SECRET", "Pastéis", "tiktok.com", "custard"]) assert(!text.includes(secret), `${secret} leaked: ${text.slice(0, 300)}`);
  }
  const priyaIdeas = (responses[4].body as any).ideas;
  assertEquals(priyaIdeas.map((i: any) => i.label), ["Tram 28"]);
  // Sam's ideas don't count Sam as having weighed in: only the overall take does.
  assertEquals((responses[3].body as any).status.names, ["Priya"]);
});

Deno.test("ideas are read in the background, and a dropped run is retried on the next poll", async () => {
  const queued: Promise<unknown>[] = [];
  let clock = Date.UTC(2026, 11, 14, 12);
  let reads = 0;
  const ideas = { ...fakeIdeas(), lookupPlace: async () => { reads++; return { location: { lat: 1, lng: 2 }, placeId: "p" }; } };
  const { call, store } = await setup({ ideas, background: p => { queued.push(p); }, now: () => new Date(clock) });

  const added = await call(SAM, { action: "idea", text: "LX Factory" });
  strictEqual((added.body as any).ideas[0].status, "pending");
  await Promise.all(queued);
  strictEqual((await call(SAM, { action: "ideas" })).body.ideas[0].status, "ready");

  // A run that never finished: still pending well after it was saved.
  store.ideas[0].status = "pending";
  store.ideas[0].updated_at = new Date(clock).toISOString();
  await call(SAM, { action: "ideas" });
  strictEqual(reads, 1, "too soon to retry");
  clock += 120_000;
  await call(SAM, { action: "ideas" });
  await Promise.all(queued);
  strictEqual(reads, 2);
  strictEqual(store.ideas[0].status, "ready");
});

Deno.test("the organizer sees each idea with who sent it, and the summary and revision read them", async () => {
  const { call, store, stopId } = await setup();
  await call(SAM, { action: "overall", sentiment: "mostly_good" });
  await call(SAM, { action: "idea", text: "check this https://vm.tiktok.com/ZMabc/", stopId: stopId("Time Out Market") });
  await call(PRIYA, { action: "idea", text: "Pastéis de Belém", stopId: stopId("Time Out Market") });
  await call(PRIYA, { action: "idea", text: "LX Factory" });

  const prompts: { system: string; user: string }[] = [];
  const organizer = (input: Record<string, unknown>, revise?: (u: string) => unknown) => handleOrganizerFeedback({
    store,
    summarize: async p => { prompts.push(p); return { raw: { verdict: "Mostly a yes", keep: [], change: [], decide: [] }, model: "t" }; },
    revise: async p => { prompts.push(p); return { raw: revise ? revise(p.user) : { changes: [] }, model: "t" }; },
    lookupPlace: async () => null,
    ideas: fakeIdeas(),
  }, "organizer-1", { tripId: "trip-1", variantId: "slow", ...input } as any);

  // Not the owner: nothing.
  strictEqual((await handleOrganizerFeedback({ store }, "someone-else", { action: "get", tripId: "trip-1", variantId: "slow" })).status, 404);

  const view = (await organizer({ action: "get" })).body as any;
  assertEquals(view.ideas.map((i: any) => [i.by, i.label, i.source, i.stop?.name ?? null]), [
    ["Sam", "Pastéis de Belém", "tiktok", "Time Out Market"],
    ["Priya", "Pastéis de Belém", "place", "Time Out Market"],
    ["Priya", "LX Factory", "place", null],
  ]);
  strictEqual(view.ideas[0].note, "check this");
  strictEqual(view.ideas[0].url, "https://vm.tiktok.com/ZMabc/");

  await organizer({ action: "summary" });
  assert(prompts[0].user.includes("Idea instead of Time Out Market (day 1, morning): Pastéis de Belém (restaurant; from a TikTok: custard tarts by the river)"), prompts[0].user);

  // The revision sees one idea for the swap, backed by two people, and can cite it.
  let ideaKey = "";
  const { body } = await organizer({ action: "revise" }, user => {
    const line = user.split("\n").find(l => l.includes("Instead of Time Out Market"))!;
    assert(line.includes("suggested by 2"), line);
    ideaKey = line.match(/\[(idea:\d+)\]/)![1];
    return { changes: [{
      type: "swap", stop_id: stopId("Time Out Market"),
      new_stop: { name: "Pastéis de Belém", kind: "restaurant", description: "Custard tarts by the river." },
      reason: "2 people suggested it instead.", feedback_refs: [ideaKey],
    }] };
  });
  const change = (body as any).proposal.changes[0];
  strictEqual(change.newStop.name, "Pastéis de Belém");
  assertEquals(change.refs.map((r: any) => [r.key, r.count, r.names]), [[ideaKey, 2, ["Sam", "Priya"]]]);
});

Deno.test("a revise first finishes reading ideas that are still pending", async () => {
  const queued: Promise<unknown>[] = [];
  // The friend's page queues the read but it never runs (the instance stopped).
  const { call, store } = await setup({ background: p => { queued.push(p.catch(() => {})); } });
  store.ideas.length = 0;
  const realRuns: string[] = [];
  const idleDeps: IdeaDeps = { lookupPlace: async q => { realRuns.push(q); return null; } };
  await handleTripLink({ store, ideas: idleDeps, background: () => {} }, SAM, { token: store.links[0].token, action: "idea", text: "LX Factory" } as any);
  strictEqual(store.ideas[0].status, "pending");
  realRuns.length = 0;

  let user = "";
  await handleOrganizerFeedback({
    store, lookupPlace: async () => null, ideas: fakeIdeas(),
    revise: async p => { user = p.user; return { raw: { changes: [] }, model: "t" }; },
  }, "organizer-1", { action: "revise", tripId: "trip-1", variantId: "slow" });
  strictEqual(store.ideas[0].status, "ready");
  assert(user.includes("For the trip: LX Factory"), user);
});
