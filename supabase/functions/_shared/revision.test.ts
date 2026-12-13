/* eslint-disable @typescript-eslint/no-explicit-any -- these tests poke at untyped JSON payloads */
import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import {
  applyChanges, bookAheadDiff, checkNames, cleanRevision, feedbackRefs, namedIn, publicChangelog,
  revisionPrompt, type RevisionChange,
} from "./revision.ts";
import { checkRevision, openDuring, type PlaceFacts, weekdayOf } from "./revisionChecks.ts";
import { listStops } from "./stopIds.ts";
import type { SummaryPerson } from "./feedbackSummary.ts";

// Three days in Oaxaca; day 3 is locked (preview tier).
const plan = () => ({
  summary: { destination: "Oaxaca, Mexico" },
  bookingChecklist: [
    { item: "Hierve el Agua day tour", leadTime: "1 week", estimatedCost: "$40", url: "https://x", priority: "high" },
    { item: "Casa Oaxaca dinner reservation", leadTime: "2 weeks", estimatedCost: "$60", url: "https://y", priority: "medium" },
  ],
  days: [
    {
      dayNumber: 1, title: "Markets", location: "Oaxaca",
      periods: [
        { label: "Morning", activities: [{ id: "s0000000001", name: "Mercado 20 de Noviembre", description: "Market.", coords: { lat: 17.0587, lng: -96.7266 } }] },
        { label: "Evening", activities: [{ id: "s0000000002", name: "Mezcal tasting", description: "Mezcal." }],
          dining: [
            { id: "s0000000003", name: "Casa Oaxaca", description: "Dinner.", isPrimary: true },
            { id: "s0000000004", name: "Tlayudas Libres", description: "Street food.", isPrimary: false },
          ] },
      ],
    },
    {
      dayNumber: 2, title: "Out of town", location: "Valles Centrales",
      periods: [
        { label: "Morning", activities: [{ id: "s0000000005", name: "Hierve el Agua", description: "Petrified waterfalls.", coords: { lat: 16.8657, lng: -96.276 } }] },
        { label: "Afternoon", activities: [{ id: "s0000000006", name: "Mitla ruins", description: "Ruins." }] },
      ],
    },
    { dayNumber: 3, title: "Coast", location: "Puerto Escondido", locked: true, periods: [] },
  ],
});

const people: SummaryPerson[] = [
  { name: "Sam", overall: { sentiment: "mostly_good", note: "Fewer early starts please" }, vibes: [{ vibe_key: "outdoors", direction: "less" }],
    stops: [{ stop_id: "s0000000005", reaction: "not_for_me", reasons: ["timing"], note: "6am is rough" }] },
  { name: "Ana", overall: { sentiment: "needs_changes", note: null }, vibes: [{ vibe_key: "outdoors", direction: "less" }],
    stops: [{ stop_id: "s0000000005", reaction: "not_for_me", reasons: ["timing", "too_pricey"], note: null }] },
  { name: "Leo", overall: { sentiment: "love", note: null }, vibes: [], stops: [{ stop_id: "s0000000001", reaction: "love", reasons: [], note: null }] },
];
const NAMES = people.map(p => p.name);

const refs = () => feedbackRefs(people, listStops(plan()));

const SWAP = {
  type: "swap", stop_id: "s0000000005",
  new_stop: { kind: "activity", name: "Monte Albán", description: "Zapotec ruins above the city.", map_query: "Monte Albán, Oaxaca" },
  reason: "2 of 3 said Hierve el Agua starts too early.", feedback_refs: ["stop:s0000000005:not_for_me"],
};
const CUT = { type: "cut", stop_id: "s0000000002", reason: "2 of 3 want less on the go.", feedback_refs: ["vibe:outdoors:less"] };
const MOVE = { type: "reorder", stop_id: "s0000000006", to: { day: 1, period: "afternoon" }, reason: "Fewer early starts, per a note.", feedback_refs: ["note:1"] };
const ADD = {
  type: "add", new_stop: { kind: "restaurant", name: "Levadura de Olla", description: "Dinner.", map_query: "Levadura de Olla, Oaxaca", price_range: "$$$" },
  to: { day: 2, period: "Evening" }, reason: "2 of 3 asked for an easier day.", feedback_refs: ["overall:needs_changes", "vibe:outdoors:less"],
  book_ahead: { add: [{ item: "Levadura de Olla table", lead_time: "1 week", estimated_cost: "$50", priority: "medium" }] },
};

const proposal = (changes: unknown[]) => cleanRevision({ changes }, plan(), refs());

Deno.test("feedback refs carry counts and keep names out of their labels", () => {
  const r = refs();
  strictEqual(r.get("stop:s0000000005:not_for_me")!.count, 2);
  assertEquals(r.get("stop:s0000000005:not_for_me")!.names, ["Sam", "Ana"]);
  strictEqual(r.get("vibe:outdoors:less")!.label, "Vibe check, Outdoors: less");
  for (const [k, v] of r) for (const n of NAMES) assert(!k.includes(n) && !v.label.includes(n), `${k}: ${v.label}`);
});

Deno.test("the prompt shows the plan by stop id and the feedback without names", () => {
  const { system, user } = revisionPrompt({ tripTitle: "Oaxaca", dates: "Dec 30 – Jan 4", organizer: "Meera", itinerary: plan(), people, stops: listStops(plan()) });
  assert(user.includes("[s0000000005] Hierve el Agua"));
  assert(user.includes("Day 3 · Puerto Escondido · Coast · LOCKED"));
  assert(user.includes("[stop:s0000000005:not_for_me] Hierve el Agua (day 2, morning): not for me: 2. Reasons: timing 2, too pricey 1"));
  assert(user.includes('"Hierve el Agua day tour"'));
  for (const n of NAMES) assert(!user.includes(n), `prompt names ${n}`);
  assert(system.includes("blend first"));
  assert(system.includes("never name anyone") || system.includes("Never name anyone"));
});

Deno.test("cleanRevision keeps valid changes and writes their summaries", () => {
  const changes = proposal([SWAP, CUT, MOVE, ADD]);
  assertEquals(changes.map(c => c.summary), [
    "Swap Hierve el Agua for Monte Albán",
    "Cut Mezcal tasting",
    "Move Mitla ruins to day 1 afternoon",
    "Add Levadura de Olla on day 2 evening",
  ]);
  const swap = changes[0];
  assertEquals(swap.refs, [{ key: "stop:s0000000005:not_for_me", count: 2 }]);
  assertEquals(swap.to, { day: 2, period: "Morning" });
  assert(/^s[0-9a-z]{10}$/.test(swap.newStop!.id));
  strictEqual(swap.newStop!.kind, "activity");
  // The swapped-out stop's book-ahead item goes with it, unasked.
  assertEquals(swap.bookAhead.remove, ["Hierve el Agua day tour"]);
  strictEqual(changes[3].newStop!.kind, "dining");
  strictEqual(changes[3].newStop!.priceRange, "$$$");
  assert(changes[3].bookAhead.add[0].url.startsWith("https://www.google.com/search?q="));
});

Deno.test("cleanRevision drops what doesn't fit the plan or the feedback", () => {
  const changes = proposal([
    { ...SWAP, stop_id: "s9999999999" },                                     // no such stop
    { ...CUT, stop_id: "s0000000005", feedback_refs: ["made:up"] },          // cites nothing real
    { ...ADD, to: { day: 3, period: "Evening" } },                           // locked day
    { ...ADD, to: { day: 9, period: "Evening" } },                           // no such day
    { ...SWAP, new_stop: { ...SWAP.new_stop, name: "Mitla ruins" } },        // already in the plan
    { ...MOVE, to: { day: 2, period: "Afternoon" } },                         // moves nowhere
    { ...CUT, reason: "" },                                                   // no reason
    CUT,
    { ...CUT, reason: "Again." },                                             // same stop twice
    { type: "explode", stop_id: "s0000000001", reason: "x", feedback_refs: ["vibe:outdoors:less"] },
  ]);
  assertEquals(changes.map(c => c.summary), ["Cut Mezcal tasting"]);
  strictEqual(changes[0].id, "c1");
});

Deno.test("cleanRevision tidies wording: no em dashes, no exclamation marks, capped", () => {
  const [c] = proposal([{ ...CUT, reason: `Fun — but late!! ${"x".repeat(400)}` }]);
  assert(c.reason.startsWith("Fun, but late."));
  assert(c.reason.length <= 200);
});

Deno.test("namedIn finds whole-word names, ignoring case, but not inside place names", () => {
  assertEquals(namedIn("sam and Priya want it", ["Sam", "Priya", "Leo"]), ["Sam", "Priya"]);
  assertEquals(namedIn("Samuel's pick", ["Sam"]), []);
  assertEquals(namedIn("Dinner at Casa Rosa", ["Rosa"], ["Casa Rosa"]), []);
  assertEquals(namedIn("Rosa loved Casa Rosa", ["Rosa"], ["Casa Rosa"]), ["Rosa"]);
  assertEquals(namedIn("José dijo que sí", ["José"]), ["José"]);
  assertEquals(namedIn("It's fine", ["I"]), []); // one-letter names are skipped
});

Deno.test("checkNames flags any change that names a participant anywhere it would be published", () => {
  const changes = proposal([
    { ...SWAP, reason: "Sam said it starts too early." },
    CUT,
    { ...ADD, new_stop: { ...ADD.new_stop, description: "Ana will love the mole." } },
    { ...MOVE, reason: "Fewer early starts." },
  ]);
  assertEquals(checkNames(changes, NAMES, ["Oaxaca, Mexico"]), ["c1", "c3"]);
});

Deno.test("applyChanges: swap keeps the slot, cut removes, reorder moves, add inserts; other ids stay put", () => {
  const before = plan();
  const changes = proposal([SWAP, CUT, MOVE, ADD]);
  const { itinerary, applied, skipped } = applyChanges(before, changes);
  strictEqual(applied.length, 4);
  assertEquals(skipped, []);
  const after = listStops(itinerary);
  const ids = after.map(s => s.id);
  // Untouched stops keep their ids.
  for (const id of ["s0000000001", "s0000000003", "s0000000004"]) assert(ids.includes(id), id);
  assert(!ids.includes("s0000000005") && !ids.includes("s0000000002"));
  const monte = after.find(s => s.name === "Monte Albán")!;
  strictEqual(monte.id, changes[0].newStop!.id);
  assertEquals([monte.dayNumber, monte.periodLabel, monte.itemIdx], [2, "Morning", 0]);
  const mitla = after.find(s => s.id === "s0000000006")!;
  assertEquals([mitla.dayNumber, mitla.periodLabel], [1, "Afternoon"]);
  // The new period sits between morning and evening, and day 2's empty afternoon is gone.
  assertEquals((itinerary as any).days[0].periods.map((p: any) => p.label), ["Morning", "Afternoon", "Evening"]);
  assertEquals((itinerary as any).days[1].periods.map((p: any) => p.label), ["Morning", "Evening"]);
  const levadura = (itinerary as any).days[1].periods[1].dining[0];
  assertEquals([levadura.name, levadura.isPrimary], ["Levadura de Olla", true]);
  // The input is untouched.
  assertEquals(before, plan());
  // Book-ahead list follows the changes.
  assertEquals((itinerary as any).bookingChecklist.map((b: any) => b.item), ["Casa Oaxaca dinner reservation", "Levadura de Olla table"]);
  assertEquals(bookAheadDiff(before, itinerary), { added: ["Levadura de Olla table"], removed: ["Hierve el Agua day tour"] });
});

Deno.test("applyChanges with only some changes accepted applies just those", () => {
  const changes = proposal([SWAP, CUT, MOVE, ADD]);
  const { itinerary, applied } = applyChanges(plan(), [changes[1]]);
  strictEqual(applied.length, 1);
  const names = listStops(itinerary).map(s => s.name);
  assert(names.includes("Hierve el Agua") && names.includes("Mitla ruins"));
  assert(!names.includes("Mezcal tasting"));
  assertEquals(bookAheadDiff(plan(), itinerary), { added: [], removed: [] });
});

Deno.test("applyChanges: cutting the primary meal promotes the alternative", () => {
  const changes = proposal([{ type: "cut", stop_id: "s0000000003", reason: "Too pricey for 2 of 3.", feedback_refs: ["overall:needs_changes"] }]);
  const { itinerary } = applyChanges(plan(), changes);
  const dining = (itinerary as any).days[0].periods[1].dining;
  assertEquals(dining.map((d: any) => [d.id, d.isPrimary]), [["s0000000004", true]]);
  // And its reservation leaves the book-ahead list.
  assertEquals(bookAheadDiff(plan(), itinerary).removed, ["Casa Oaxaca dinner reservation"]);
});

Deno.test("applyChanges skips a change whose stop the organizer has since removed", () => {
  const changes = proposal([SWAP, CUT]);
  const edited = plan();
  (edited.days[1].periods[0] as any).activities = [];
  const { applied, skipped } = applyChanges(edited, changes);
  assertEquals(applied.map(c => c.id), ["c2"]);
  assertEquals(skipped, ["c1"]);
});

Deno.test("publicChangelog has the summary and reason, and nothing about who", () => {
  const changes = proposal([SWAP]);
  const log = publicChangelog(changes);
  assertEquals(Object.keys(log[0]).sort(), ["change_type", "reason", "stop_id", "summary"]);
  strictEqual(log[0].stop_id, changes[0].newStop!.id);
});

// ── checks ─────────────────────────────────────────────────────────────────

const allWeek = (open: number, close: number) =>
  [0, 1, 2, 3, 4, 5, 6].map(day => ({ open: { day, hour: open }, close: { day, hour: close } }));

Deno.test("openDuring reads Google's opening periods, including ones past midnight", () => {
  const nineToFive = allWeek(9, 17);
  strictEqual(openDuring(nineToFive, 3, [9 * 60, 12 * 60]), true);
  strictEqual(openDuring(nineToFive, 3, [17 * 60, 22 * 60]), false);
  const bar = [{ open: { day: 6, hour: 20 }, close: { day: 0, hour: 2 } }]; // Saturday night into Sunday
  strictEqual(openDuring(bar, 6, [17 * 60, 22 * 60]), true);
  strictEqual(openDuring(bar, 0, [0, 60]), true);
  strictEqual(openDuring(bar, 0, [17 * 60, 22 * 60]), false);
  strictEqual(openDuring([{ open: { day: 0, hour: 0 } }], 4, [9 * 60, 12 * 60]), true); // 24/7
});

Deno.test("weekdayOf counts from the trip's first day", () => {
  strictEqual(weekdayOf("2026-12-30", 1), 3); // Wednesday
  strictEqual(weekdayOf("2026-12-30T06:00:00.000Z", 5), 0); // Sunday
  strictEqual(weekdayOf(null, 1), null);
});

Deno.test("checkRevision flags closed hours, long trips, and places it couldn't check", async () => {
  const changes = proposal([SWAP, MOVE, ADD]);
  const facts: Record<string, PlaceFacts | null> = {
    // Monte Albán: open mornings, but ~40 km from the next stop is still fine; far from Mercado isn't checked (other day).
    "Monte Albán, Oaxaca": { location: { lat: 17.0436, lng: -96.7678 }, placeId: "p1", hours: allWeek(8, 17) },
    // Levadura: closed Thursdays (day 2 is a Thursday if the trip starts Wednesday).
    "Levadura de Olla, Oaxaca": {
      location: { lat: 17.065, lng: -96.72 },
      hours: [0, 1, 2, 3, 5, 6].map(day => ({ open: { day, hour: 13 }, close: { day, hour: 22 } })),
    },
  };
  await checkRevision(plan(), changes, {
    startDate: "2026-12-30",
    destination: "Oaxaca, Mexico",
    lookupPlace: async q => facts[q] ?? null,
  });
  const [swap, move, add] = changes;
  assertEquals(swap.flags, []);
  assertEquals(swap.newStop!.coords, { lat: 17.0436, lng: -96.7678, placeId: "p1" });
  // Mitla has no map query and isn't in the fake: it says so.
  assertEquals(move.flags.map(f => f.kind), ["unverified"]);
  assertEquals(add.flags.map(f => f.text), ["Closed on Thursday evenings, per Google."]);
});

Deno.test("checkRevision flags a stop far from its neighbours", async () => {
  const far = { ...SWAP, stop_id: "s0000000002", new_stop: { ...SWAP.new_stop, name: "Playa Zicatela", map_query: "Zicatela" } };
  const changes = proposal([far]);
  await checkRevision(plan(), changes, {
    lookupPlace: async () => ({ location: { lat: 15.8613, lng: -97.0597 }, hours: allWeek(0, 23) }),
  });
  assert(changes[0].flags.some(f => f.kind === "travel" && f.text.includes("from Mercado 20 de Noviembre, the stop before")), JSON.stringify(changes[0].flags));
});

Deno.test("checkRevision without a lookup marks every placed stop unverified, and never throws", async () => {
  const changes = proposal([SWAP, CUT]);
  await checkRevision(plan(), changes, {});
  assertEquals(changes.map(c => c.flags.map(f => f.kind)), [["unverified"], []]);
  const boom = proposal([SWAP]);
  await checkRevision(plan(), boom, { lookupPlace: async () => { throw new Error("down"); } });
  assertEquals(boom[0].flags.map(f => f.kind), ["unverified"]);
});

export type { RevisionChange };
