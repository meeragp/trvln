import { deepStrictEqual as assertEquals, notDeepStrictEqual as assertNotEquals, ok as assert } from "node:assert/strict";
import { CostTracker } from "./costs.ts";
import {
  buildQuerySpecs,
  parseSharedResearch,
  parseTripReading,
  parseDestinationList,
  readAgentResponse,
  readTrip,
  RESEARCH_INSTRUCTIONS,
  runResearch,
  sameDestination,
  THEME_SPECIFIC_KEY,
  type DestinationRow,
  type DestinationWaitLimits,
  type ResearchWaitLimits,
  type TimePhase,
  type TripReading,
  type TripResearchRow,
  waitForResolvedDestination,
  waitForTripReading,
  waitForTripResearch,
} from "./research.ts";
import type { TripContext, TripPreferences } from "./tripPreferences.ts";

const preferences = {
  media: [],
  cities: ["Dolomites, Italy"],
  budgetAccommodation: 50,
  budgetFlight: 50,
  dateFlexibility: "month",
  targetMonth: "July",
  durationFlexibility: "1-week",
  durationDays: 6,
  noFlight: false,
  departureCity: "Boston",
  flightDirectness: "short-layover",
  atmosphere: ["quiet"],
  adventureLevel: "active",
  guidedPreference: "self-guided",
  foodDrink: ["local"],
  interests: ["hiking", "food"],
  additionalNotes: "hut to hut, no driving",
} as TripPreferences;

const trip: TripContext = {
  budgetInfo: { label: "Moderate", accommodation: "$50-$100/night", daily: "$100-150/day" },
  flightBudget: "$300-$600",
  durationContext: "7 day trip",
  dateContext: "Target: July",
  guidedLabel: "Self-guided only - no guided tours, DIY everything",
  adventureLabel: "Active",
  travelersLabel: "A couple",
  groupNotes: "",
  stayBudgetSet: true,
  flightBudgetSet: true,
  origins: ["Boston"],
  originsNotes: "",
};

const reading: TripReading = {
  resolvedCities: ["Dolomites, Italy"],
  destinationWasResolved: false,
  sourcePlan: { tripCharacter: "A hut-to-hut traverse.", interpretations: ["Quiet means huts, not resorts."], avoid: [] },
};

const passThrough: TimePhase = (_name, fn) => fn();

Deno.test("only the activities query depends on the theme", () => {
  const a = buildQuerySpecs({ preferences, trip, reading, themeName: "Summit Chaser" });
  const b = buildQuerySpecs({ preferences, trip, reading, themeName: "Slow Valleys" });
  const shared = buildQuerySpecs({ preferences, trip, reading });

  assertEquals(a.map(s => s.key), b.map(s => s.key));
  for (const [i, spec] of a.entries()) {
    if (spec.key === THEME_SPECIFIC_KEY) {
      assertNotEquals(spec.query, b[i].query);
      assert(spec.query.includes("Summit Chaser"));
    } else {
      // Sharing these across a batch is only correct if no theme reaches them.
      assertEquals(spec.query, b[i].query, `${spec.key} changed with the theme`);
      assertEquals(spec.query, shared[i].query, `${spec.key} differs from the shared pass`);
    }
  }
});

Deno.test("the flight query runs only when there is a flight to research", () => {
  const withFlight = buildQuerySpecs({ preferences, trip, reading }).map(s => s.key);
  assertEquals(withFlight, ["activities", "restaurants", "accommodation", "nearbyAndTransport", "seasonal", "planning", "flights"]);
  const noFlight = buildQuerySpecs({ preferences: { ...preferences, noFlight: true }, trip, reading }).map(s => s.key);
  assert(!noFlight.includes("flights"));
  const noDeparture = buildQuerySpecs({ preferences: { ...preferences, departureCity: "" }, trip, reading }).map(s => s.key);
  assert(!noDeparture.includes("flights"));
});

Deno.test("a stored reading survives the round trip; malformed ones are rejected", () => {
  assertEquals(parseTripReading(JSON.parse(JSON.stringify(reading))), reading);
  assertEquals(parseTripReading({ ...reading, sourcePlan: null })?.sourcePlan, null);
  assertEquals(parseTripReading(null), null);
  assertEquals(parseTripReading({ resolvedCities: "Rome" }), null);
  assertEquals(parseTripReading({ resolvedCities: ["Rome"] }), null);
});

Deno.test("stored shared research never supplies the theme's own query", () => {
  const stored = {
    research: {
      restaurants: { content: "Rifugio food", citations: ["https://example.com", 7] },
      activities: { content: "another theme's activities", citations: [] },
      seasonal: { content: 42 },
    },
    placesDining: [{ city: "Cortina", meals: { Breakfast: [] } }, { nope: true }],
  };
  const parsed = parseSharedResearch(stored)!;
  assertEquals(Object.keys(parsed.research).sort(), ["restaurants", "seasonal"]);
  assertEquals(parsed.research.restaurants.citations, ["https://example.com"]);
  assertEquals(parsed.research.seasonal.content, "");
  assertEquals(parsed.placesDining.length, 1);
  assertEquals(parseSharedResearch({ research: {} }), null);
  assertEquals(parseSharedResearch("ready"), null);
});

Deno.test("runResearch keys results by query, prices them, and skips Places when not asked", async () => {
  const realFetch = globalThis.fetch;
  const hosts: string[] = [];
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    hosts.push(url.host);
    return Promise.resolve(new Response(JSON.stringify({
      status: "completed",
      model: "openai/gpt-6-luna",
      effort: "low@2026-11-11.0",
      output: [
        { type: "search_results", queries: ["Cortina things to do"], results: [{ id: 1, url: "https://example.com/a", title: "A", snippet: "s" }] },
        { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Real places.[1]" }] },
      ],
      usage: { input_tokens: 100, output_tokens: 200, total_tokens: 300, cost: { currency: "USD", input_cost: 0, output_cost: 0, total_cost: 0.0021 } },
    })));
  }) as typeof fetch;
  try {
    const costs = new CostTracker();
    const { research, placesDining } = await runResearch({
      specs: [{ key: "activities", query: "What is worth doing?" }],
      resolvedCities: ["Cortina"],
      foodPrefs: [],
      perplexityKey: "test",
      includePlaces: false,
      placesKey: "places-test",
      costs,
      timePhase: passThrough,
    });
    assertEquals(research, { activities: { content: "Real places.[1]", citations: ["https://example.com/a"] } });
    assertEquals(placesDining, []);
    assertEquals(hosts, ["api.perplexity.ai"]);
    assertEquals(costs.entries.map(e => e.phase), ["research_activities"]);
    assertEquals(costs.entries.map(e => [e.model, e.usd]), [["openai/gpt-6-luna", 0.0021]]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// Fast limits so the timeout paths run in milliseconds.
const fast: ResearchWaitLimits = {
  pollMs: 5, startGraceMs: 30, readingTimeoutMs: 120, readyTimeoutMs: 120, maxAgeMs: 60_000,
};
const row = (over: Partial<TripResearchRow>): TripResearchRow => ({
  status: "pending", batch_id: "batch-1", created_at: new Date().toISOString(), reading: null, research: null, ...over,
});
// Hands out the given rows in turn, then keeps repeating the last.
const sequence = (...rows: (TripResearchRow | null | undefined)[]) => {
  let i = 0;
  return () => Promise.resolve(rows[Math.min(i++, rows.length - 1)]);
};

Deno.test("a variant waits through pending and picks up the reading", async () => {
  const lookup = sequence(undefined, row({}), row({ status: "reading", reading }));
  assertEquals(await waitForTripReading(lookup, "batch-1", fast), reading);
});

Deno.test("a variant stops waiting for a reading when it can't be used", async () => {
  // research-trip failed
  assertEquals(await waitForTripReading(sequence(row({ status: "error" })), "batch-1", fast), null);
  // research-trip never started: no row past the start grace
  const start = Date.now();
  assertEquals(await waitForTripReading(sequence(undefined), "batch-1", fast), null);
  assert(Date.now() - start < fast.readingTimeoutMs, "gave up at the start grace, not the full timeout");
  // stuck in pending
  assertEquals(await waitForTripReading(sequence(row({})), "batch-1", fast), null);
  // someone else's batch
  assertEquals(await waitForTripReading(sequence(row({ status: "reading", reading, batch_id: "other" })), "batch-1", fast), null);
  // stale
  const old = new Date(Date.now() - 2 * fast.maxAgeMs).toISOString();
  assertEquals(await waitForTripReading(sequence(row({ status: "ready", reading, created_at: old })), "batch-1", fast), null);
  // lookup failed (e.g. the table is missing)
  assertEquals(await waitForTripReading(sequence(null), "batch-1", fast), null);
  // malformed reading
  assertEquals(await waitForTripReading(sequence(row({ status: "reading", reading: { nope: 1 } })), "batch-1", fast), null);
});

Deno.test("a variant waits for the shared searches and falls back if they never finish", async () => {
  const research = { research: { seasonal: { content: "July is busy", citations: [] } }, placesDining: [] };
  const ready = sequence(row({ status: "reading", reading }), row({ status: "ready", reading, research }));
  assertEquals(await waitForTripResearch(ready, fast), { research: { seasonal: { content: "July is busy", citations: [] } }, placesDining: [] });

  assertEquals(await waitForTripResearch(sequence(row({ status: "reading", reading }), row({ status: "error" })), fast), null);
  assertEquals(await waitForTripResearch(sequence(row({ status: "reading", reading })), fast), null);
  assertEquals(await waitForTripResearch(sequence(undefined), fast), null);
});

const fastDestination: DestinationWaitLimits = { pollMs: 5, startGraceMs: 30, timeoutMs: 120, maxAgeMs: 60_000 };
const destRow = (over: Partial<DestinationRow>): DestinationRow => ({
  status: "pending", created_at: new Date().toISOString(), destinations: [], ...over,
});
const destSequence = (...rows: (DestinationRow | null | undefined)[]) => {
  let i = 0;
  return () => Promise.resolve(rows[Math.min(i++, rows.length - 1)]);
};

Deno.test("themes pick up the destination while the research row is still pending", async () => {
  const lookup = destSequence(undefined, destRow({}), destRow({ destinations: ["Oaxaca, Mexico"] }));
  assertEquals(await waitForResolvedDestination(lookup, fastDestination), ["Oaxaca, Mexico"]);
});

Deno.test("themes stop waiting for a destination that won't come", async () => {
  // research-trip failed
  assertEquals(await waitForResolvedDestination(destSequence(destRow({ status: "error" })), fastDestination), null);
  // resolution failed: the reading was stored without a destination
  assertEquals(await waitForResolvedDestination(destSequence(destRow({ status: "reading" })), fastDestination), null);
  // research-trip never started
  const start = Date.now();
  assertEquals(await waitForResolvedDestination(destSequence(undefined), fastDestination), null);
  assert(Date.now() - start < fastDestination.timeoutMs, "gave up at the start grace, not the full timeout");
  // stuck in pending
  assertEquals(await waitForResolvedDestination(destSequence(destRow({})), fastDestination), null);
  // lookup failed
  assertEquals(await waitForResolvedDestination(destSequence(null), fastDestination), null);
  // stale
  const old = new Date(Date.now() - 2 * fastDestination.maxAgeMs).toISOString();
  assertEquals(await waitForResolvedDestination(destSequence(destRow({ destinations: ["Lima"], created_at: old })), fastDestination), null);
});

Deno.test("readTrip reports the resolved destination before the request reading finishes", async () => {
  const realFetch = globalThis.fetch;
  let releaseReading!: () => void;
  const readingHeld = new Promise<void>(r => { releaseReading = r; });
  const reported: string[][] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const prompt = JSON.parse(String(init?.body)).messages[0].content as string;
    if (prompt.startsWith("You are a travel destination expert")) {
      return new Response(JSON.stringify({ content: [{ text: '["Oaxaca, Mexico"]' }], usage: {} }));
    }
    await readingHeld;
    return new Response(JSON.stringify({ content: [{ text: "{}" }], usage: {} }));
  }) as typeof fetch;
  try {
    const done = readTrip({
      preferences: { ...preferences, cities: [] },
      trip,
      anthropicKey: "test",
      costs: new CostTracker(),
      timePhase: passThrough,
      onDestination: async (cities) => { reported.push(cities); },
    });
    for (let i = 0; i < 50 && reported.length === 0; i++) await new Promise(r => setTimeout(r, 2));
    assertEquals(reported, [["Oaxaca, Mexico"]], "reported while the reading was still held");
    releaseReading();
    const result = await done;
    assertEquals(result.resolvedCities, ["Oaxaca, Mexico"]);
    assert(result.destinationWasResolved);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("readTrip uses the theme's destination instead of resolving one", async () => {
  const realFetch = globalThis.fetch;
  const prompts: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    prompts.push(JSON.parse(String(init?.body)).messages[0].content as string);
    return new Response(JSON.stringify({ content: [{ text: "{}" }], usage: {} }));
  }) as typeof fetch;
  try {
    const result = await readTrip({
      preferences: { ...preferences, cities: [] },
      trip,
      themeName: "Patagonian Wilderness Hike",
      themeDestination: ["Torres del Paine, Chile"],
      anthropicKey: "test",
      costs: new CostTracker(),
      timePhase: passThrough,
    });
    assertEquals(result.resolvedCities, ["Torres del Paine, Chile"]);
    assert(result.destinationWasResolved);
    assert(!prompts.some(p => p.startsWith("You are a travel destination expert")), "no resolution call");
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("resolving a destination for one theme tells the resolver the theme", async () => {
  const realFetch = globalThis.fetch;
  let resolution = "";
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const prompt = JSON.parse(String(init?.body)).messages[0].content as string;
    if (prompt.startsWith("You are a travel destination expert")) {
      resolution = prompt;
      return new Response(JSON.stringify({ content: [{ text: '["Torres del Paine, Chile"]' }], usage: {} }));
    }
    return new Response(JSON.stringify({ content: [{ text: "{}" }], usage: {} }));
  }) as typeof fetch;
  try {
    await readTrip({
      preferences: { ...preferences, cities: [] }, trip, themeName: "Patagonian Wilderness Hike",
      anthropicKey: "test", costs: new CostTracker(), timePhase: passThrough,
    });
    assert(resolution.includes('"Patagonian Wilderness Hike"'));
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("destinations compare by place, not by spacing or case", () => {
  assert(sameDestination(["Oaxaca, Mexico"], [" oaxaca, mexico"]));
  assert(!sameDestination(["Oaxaca, Mexico"], ["Torres del Paine, Chile"]));
  assert(!sameDestination(["Oaxaca, Mexico"], ["Oaxaca, Mexico", "Mexico City, Mexico"]));
});

// Answers the destination resolver with each of `picks` in turn.
function fakeResolver(picks: string[][]) {
  const prompts: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const prompt = JSON.parse(String(init?.body)).messages[0].content as string;
    if (prompt.startsWith("You are a travel destination expert")) {
      const pick = picks[Math.min(prompts.length, picks.length - 1)];
      prompts.push(prompt);
      return new Response(JSON.stringify({ content: [{ text: JSON.stringify(pick) }], usage: {} }));
    }
    return new Response(JSON.stringify({ content: [{ text: "{}" }], usage: {} }));
  }) as typeof fetch;
  return { prompts, restore: () => { globalThis.fetch = realFetch; } };
}

const resolve = (themeDestination?: string[]) => readTrip({
  preferences: { ...preferences, cities: [] }, trip, themeDestination,
  anthropicKey: "test", costs: new CostTracker(), timePhase: passThrough,
});

Deno.test("the resolver is told about travel advisories", async () => {
  const fake = fakeResolver([["Lisbon, Portugal"]]);
  try {
    assertEquals((await resolve()).resolvedCities, ["Lisbon, Portugal"]);
    assertEquals(fake.prompts.length, 1);
    assert(fake.prompts[0].includes("do not travel"));
  } finally { fake.restore(); }
});

Deno.test("a resolved destination in a do-not-travel country is refused and asked for again", async () => {
  const fake = fakeResolver([["Kamchatka, Russia (Petropavlovsk-Kamchatsky to Avacha Volcano)"], ["Hokkaido, Japan"]]);
  try {
    const result = await resolve();
    assertEquals(result.resolvedCities, ["Hokkaido, Japan"]);
    assert(result.destinationWasResolved);
    assert(fake.prompts[1].includes("You already suggested Kamchatka, Russia"));
  } finally { fake.restore(); }
});

Deno.test("an allowed half of a two-place pick is kept without asking again", async () => {
  const fake = fakeResolver([["Moscow, Russia", "Tbilisi, Georgia"]]);
  try {
    assertEquals((await resolve()).resolvedCities, ["Tbilisi, Georgia"]);
    assertEquals(fake.prompts.length, 1);
  } finally { fake.restore(); }
});

Deno.test("two refused picks leave the destination unresolved rather than unsafe", async () => {
  const fake = fakeResolver([["Kamchatka, Russia"], ["Caracas, Venezuela"]]);
  try {
    const result = await resolve();
    assertEquals(result.resolvedCities, []);
    assert(!result.destinationWasResolved);
    assertEquals(fake.prompts.length, 2);
  } finally { fake.restore(); }
});

Deno.test("a theme destination in a do-not-travel country is ignored and resolved afresh", async () => {
  const fake = fakeResolver([["Hokkaido, Japan"]]);
  try {
    assertEquals((await resolve(["Kamchatka, Russia"])).resolvedCities, ["Hokkaido, Japan"]);
  } finally { fake.restore(); }
});

Deno.test("the destination list is read out of an answer with words around it", () => {
  assertEquals(parseDestinationList('["Lisbon, Portugal"]'), ["Lisbon, Portugal"]);
  assertEquals(parseDestinationList('```json\n["Quito, Ecuador"]\n```'), ["Quito, Ecuador"]);
  assertEquals(
    parseDestinationList('Avoiding Russia [Level 4], I suggest:\n["Hokkaido, Japan (Sapporo to Niseko)"]'),
    ["Hokkaido, Japan (Sapporo to Niseko)"],
  );
  assertEquals(parseDestinationList("I cannot pick one."), null);
  assertEquals(parseDestinationList("[]"), null);
});

Deno.test("a chatty resolver answer still resolves", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const prompt = JSON.parse(String(init?.body)).messages[0].content as string;
    const text = prompt.startsWith("You are a travel destination expert")
      ? 'Steering clear of advisory countries, here is my pick:\n["Quito, Ecuador"]'
      : "{}";
    return new Response(JSON.stringify({ content: [{ text }], usage: {} }));
  }) as typeof fetch;
  try {
    const result = await readTrip({
      preferences: { ...preferences, cities: [] }, trip,
      anthropicKey: "test", costs: new CostTracker(), timePhase: passThrough,
    });
    assertEquals(result.resolvedCities, ["Quito, Ecuador"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("readAgentResponse numbers citations by result id and keeps the markers pointing at them", () => {
  const read = readAgentResponse({
    model: "openai/gpt-6-luna",
    effort: "low@2026-11-11.0",
    output: [
      { type: "search_results", results: [
        { id: 7, url: "https://b.example" },
        { id: 3, url: "https://a.example" },
        { id: 9, url: "" },
      ] },
      { type: "message", content: [
        { type: "output_text", text: "Hike Eagle Falls[3]. Kayak at dawn[7][3]. " },
        { type: "output_text", text: "Unsourced[9]. A [link](https://x.example) and [12](https://y.example)." },
      ] },
    ],
  });
  assertEquals(read.citations, ["https://a.example", "https://b.example"]);
  assertEquals(read.content, "Hike Eagle Falls[1]. Kayak at dawn[2][1]. Unsourced. A [link](https://x.example) and [12](https://y.example).");
  assertEquals(read.model, "openai/gpt-6-luna");
  assertEquals(read.effort, "low@2026-11-11.0");
});

Deno.test("readAgentResponse falls back to output_text and tolerates an empty response", () => {
  assertEquals(readAgentResponse({ output: [], output_text: "Plain[1]." }).content, "Plain.");
  assertEquals(readAgentResponse(null), { content: "", citations: [], usage: undefined, model: "low", effort: undefined });
});

Deno.test("research instructions keep the travel brief and ask for numbered citations", () => {
  assert(RESEARCH_INSTRUCTIONS.startsWith("You are a travel research assistant."));
  assert(RESEARCH_INSTRUCTIONS.includes("SOURCING instruction"));
  assert(RESEARCH_INSTRUCTIONS.includes("like [1] or [1][2]"));
  assert(RESEARCH_INSTRUCTIONS.includes("more options than it will use"));
  assert(RESEARCH_INSTRUCTIONS.includes("marked as an estimate"));
  assert(RESEARCH_INSTRUCTIONS.includes("search again with more specific queries"));
});

Deno.test("a party flying in from several places asks about flights from each", () => {
  const several = { ...trip, origins: ["Boston", "Chicago (ORD)"] };
  const flights = buildQuerySpecs({ preferences, trip: several, reading }).find(s => s.key === "flights");
  assert(flights?.query.includes("each of Boston; Chicago (ORD)"));
  const one = buildQuerySpecs({ preferences, trip, reading }).find(s => s.key === "flights");
  assert(one?.query.startsWith("Flights from Boston to"));
});

Deno.test("an option's own destination outranks the places the trip names", async () => {
  const fake = fakeResolver([["Lisbon, Portugal"]]);
  try {
    const result = await readTrip({
      preferences: { ...preferences, cities: ["La Paz, Bolivia"] }, trip, themeDestination: ["Cusco, Peru"],
      anthropicKey: "test", costs: new CostTracker(), timePhase: passThrough,
    });
    assertEquals(result.resolvedCities, ["Cusco, Peru"]);
    assertEquals(fake.prompts.length, 0);
  } finally { fake.restore(); }
});

Deno.test("a trip around an event resolves its free days, then ends at the event", async () => {
  const fake = fakeResolver([["Cusco, Peru"]]);
  try {
    const result = await readTrip({
      preferences: { ...preferences, cities: [], eventPlace: "La Paz, Bolivia" }, trip,
      anthropicKey: "test", costs: new CostTracker(), timePhase: passThrough,
    });
    assertEquals(result.resolvedCities, ["Cusco, Peru", "La Paz, Bolivia"]);
    assert(fake.prompts[0].includes("not the destination"));
  } finally { fake.restore(); }
});
