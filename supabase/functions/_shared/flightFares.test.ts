import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import {
  airportIds, applyLiveFares, dateRangeLabel, fareProviderFromEnv, faresForPrompt, fareWindow, fetchFareJson,
  type FlightsResponse, googleFlightsUrl, liveFares, monthWindow, pickDates, pickFlightOptions, SEARCHAPI, SERPAPI,
} from "./flightFares.ts";

const today = new Date("2026-12-18T12:00:00Z");

// ── Airports ──

Deno.test("airport ids: codes, metro codes, city lists and older strings", () => {
  assertEquals(airportIds("jfk"), "JFK");
  assertEquals(airportIds("NYC"), "JFK,LGA,EWR");
  assertEquals(airportIds("Houston (IAH, HOU)"), "IAH,HOU");
  assertEquals(airportIds("San Francisco Bay Area (SFO, OAK, SJC)"), "SFO,OAK,SJC");
  assertEquals(airportIds("San Francisco (SFO)"), "SFO");
  // What the picker stored for the Bay Area before; SFB is Orlando Sanford.
  assertEquals(airportIds("SFB"), "SFO,OAK,SJC");
  assertEquals(airportIds(""), null);
  assertEquals(airportIds("somewhere"), null);
});

// ── Dates ──

Deno.test("a month is the next such month, from tomorrow at the earliest", () => {
  assertEquals(monthWindow("March", today), { from: "2027-03-01", to: "2027-03-31", anchor: "2027-03-01" });
  assertEquals(monthWindow("late March", today)?.from, "2027-03-20");
  assertEquals(monthWindow("early April", today)?.to, "2027-04-10");
  assertEquals(monthWindow("mid-June", today), { from: "2027-06-10", to: "2027-06-20", anchor: "2027-06-10" });
  assertEquals(monthWindow("May – June", today)?.to, "2027-06-30");
  assertEquals(monthWindow("Feb 2028", today)?.from, "2028-02-01");
  // This month, already under way: what is left of it.
  assertEquals(monthWindow("December", today), { from: "2026-12-19", to: "2026-12-31", anchor: "2026-12-19" });
  assertEquals(monthWindow("December to January", today)?.to, "2027-01-31");
  assertEquals(monthWindow("February 2025", today), null);
  assertEquals(monthWindow("Summer", today), null);
});

Deno.test("exact dates are searched as given; ± days keep day 1 and follow the plan's length", () => {
  const strict = { dateFlexibility: "strict", startDate: "2027-03-10", endDate: "2027-03-17" };
  assertEquals(fareWindow(strict, 8, null, today), { kind: "fixed", out: "2027-03-10", back: "2027-03-17" });
  assertEquals(fareWindow({ ...strict, flexibleDays: 2 }, 6, null, today), { kind: "fixed", out: "2027-03-10", back: "2027-03-15" });
  // The form sends the traveler's local midnight as a UTC timestamp.
  assertEquals(fareWindow({ ...strict, startDate: "2027-03-10T05:00:00.000Z" }, 8, null, today)?.kind, "fixed");
  assertEquals(fareWindow({ ...strict, startDate: "2026-11-01", endDate: "2026-11-08" }, 8, null, today), null);
});

Deno.test("a month trip searches the whole month for the plan's length", () => {
  const w = fareWindow({ dateFlexibility: "month", targetMonth: "March" }, 7, null, today);
  assertEquals(w, { kind: "range", from: "2027-03-01", to: "2027-03-31", anchor: "2027-03-01", nights: 6, weekdays: undefined });
});

Deno.test("an approximate date searches three days either side of it", () => {
  const w = fareWindow({ dateFlexibility: "flexible-days", startDate: "2027-03-10" }, 5, null, today);
  assertEquals(w, { kind: "range", from: "2027-03-07", to: "2027-03-13", anchor: "2027-03-10", nights: 4, weekdays: undefined });
});

Deno.test("anytime and unreadable months use the month the plan chose", () => {
  assertEquals(fareWindow({ dateFlexibility: "anytime" }, 7, "April 2027", today)?.kind, "range");
  assertEquals(fareWindow({ dateFlexibility: "month", targetMonth: "Shoulder season" }, 7, "October", today)?.kind, "range");
  assertEquals(fareWindow({ dateFlexibility: "anytime" }, 7, null, today), null);
  assertEquals(fareWindow({ dateFlexibility: "anytime" }, 1, "April", today), null);
});

Deno.test("weekends start on a Friday, long weekends on a Thursday or Friday", () => {
  const w = fareWindow({ dateFlexibility: "month", targetMonth: "March", durationFlexibility: "weekend" }, 3, null, today);
  assert(w?.kind === "range");
  assertEquals(w.weekdays, [5]);
  assertEquals(pickDates([], w), { out: "2027-03-05", back: "2027-03-07", priced: false });
  const lw = fareWindow({ dateFlexibility: "month", targetMonth: "March", durationFlexibility: "long-weekend" }, 4, null, today);
  assert(lw?.kind === "range");
  assertEquals(lw.weekdays, [4, 5]);
});

const march = { kind: "range" as const, from: "2027-03-01", to: "2027-03-31", anchor: "2027-03-01", nights: 6 };
const cal = (prices: [string, number][]) => prices.map(([outbound, price]) => ({ outbound, price }));

Deno.test("the cheapest outbound date in the window wins", () => {
  assertEquals(pickDates([cal([["2027-03-03", 640], ["2027-03-10", 455], ["2027-03-17", 470], ["2027-04-02", 300]])], march),
    { out: "2027-03-10", back: "2027-03-16", priced: true });
});

Deno.test("a tie goes to the date nearest the planned start", () => {
  const around = { ...march, from: "2027-03-07", to: "2027-03-13", anchor: "2027-03-10" };
  assertEquals(pickDates([cal([["2027-03-07", 455], ["2027-03-11", 455], ["2027-03-13", 455]])], around).out, "2027-03-11");
});

Deno.test("a party flying from several places gets the cheapest dates for all of them", () => {
  const jfk = cal([["2027-03-03", 400], ["2027-03-10", 500], ["2027-03-17", 450]]);
  const lax = cal([["2027-03-03", 900], ["2027-03-10", 600], ["2027-03-17", 620]]);
  // JFK alone would go on the 3rd; together the 17th costs least. The 24th
  // has only one origin's price and is not a candidate.
  assertEquals(pickDates([jfk, lax, null], march).out, "2027-03-17");
});

Deno.test("with no calendar the trip starts on the planned date", () => {
  assertEquals(pickDates([null], { ...march, anchor: "2027-03-12" }), { out: "2027-03-12", back: "2027-03-18", priced: false });
});

// ── Providers ──

Deno.test("SearchApi is the default; FLIGHT_FARES_PROVIDER or the only key present decides otherwise", () => {
  const env = (vars: Record<string, string>) => (name: string) => vars[name];
  assertEquals(fareProviderFromEnv(env({ SEARCHAPI_API_KEY: "a", SERPAPI_API_KEY: "b" }))?.provider.id, "searchapi");
  assertEquals(fareProviderFromEnv(env({ SERPAPI_API_KEY: "b" }))?.provider.id, "serpapi");
  assertEquals(fareProviderFromEnv(env({ SEARCHAPI_API_KEY: "a", SERPAPI_API_KEY: "b", FLIGHT_FARES_PROVIDER: "SerpApi" }))?.apiKey, "b");
  // Asked for one whose key is missing: off, rather than quietly the other.
  assertEquals(fareProviderFromEnv(env({ SEARCHAPI_API_KEY: "a", FLIGHT_FARES_PROVIDER: "serpapi" })), null);
  assertEquals(fareProviderFromEnv(env({ SEARCHAPI_API_KEY: "  " })), null);
});

Deno.test("SearchApi's calendar asks 14 departure days at a time, returns following by the trip's nights", () => {
  const reqs = SEARCHAPI.calendarRequests("NYC", ["PDL"], march, { today });
  assertEquals(reqs.map(r => [r.outbound_date_start, r.outbound_date_end, r.return_date_start, r.return_date_end]), [
    ["2027-03-01", "2027-03-14", "2027-03-07", "2027-03-20"],
    ["2027-03-15", "2027-03-28", "2027-03-21", "2027-04-03"],
    ["2027-03-29", "2027-03-31", "2027-04-04", "2027-04-06"],
  ]);
  const r = reqs[0];
  assertEquals([r.engine, r.flight_type, r.departure_id, r.arrival_id, r.outbound_date, r.return_date, r.gl, r.currency, r.adults],
    ["google_flights_calendar", "round_trip", "JFK,LGA,EWR", "PDL", "2027-03-01", "2027-03-07", "us", "USD", "1"]);
  // Never more than 200 departure × return pairs per request.
  for (const q of reqs) {
    const n = (Date.parse(q.outbound_date_end) - Date.parse(q.outbound_date_start)) / 86_400_000 + 1;
    assert(n * n <= 200);
  }
});

Deno.test("SearchApi's calendar stops at its 330-day horizon", () => {
  const far = { ...march, from: "2027-11-01", to: "2027-11-30" };
  const reqs = SEARCHAPI.calendarRequests("JFK", ["PDL"], far, { today });
  // Today + 329 days is 2027-11-12; the last return must not pass it.
  assertEquals(reqs.map(r => [r.outbound_date_start, r.outbound_date_end, r.return_date_end]), [["2027-11-01", "2027-11-06", "2027-11-12"]]);
});

Deno.test("SearchApi's calendar keeps only pairs the trip's length apart", () => {
  const body = { calendar: [
    { departure: "2027-03-01", return: "2027-03-07", price: 455 },
    { departure: "2027-03-01", return: "2027-03-08", price: 300 },
    { departure: "2027-03-02", return: "2027-03-08" },
    { departure: "2027-03-02", return: "2027-03-08", has_no_flights: true },
  ] };
  assertEquals(SEARCHAPI.calendarPrices(body, march), [{ outbound: "2027-03-01", price: 455 }]);
});

Deno.test("SerpApi's calendar is one request with the trip's nights", () => {
  assertEquals(SERPAPI.calendarRequests("NYC", ["PDL"], march, {}), [{
    gl: "us", hl: "en", engine: "google_flights_calendar", type: "1", currency: "USD", adults: "1", travel_class: "1", stops: "0",
    departure_id: "JFK,LGA,EWR", arrival_id: "PDL",
    date_range_start: "2027-03-01", date_range_end: "2027-03-31", round_trip_days: "6",
  }]);
  assertEquals(SERPAPI.calendarPrices({ prices: [{ outbound_date: "2027-03-03", return_date: "2027-03-09", price: 640 }] }, march), [{ outbound: "2027-03-03", price: 640 }]);
  assertEquals(SERPAPI.calendarRequests("", ["PDL"], march, {}), []);
});

const trip = { origin: "JFK", arriveAt: ["PDL"], out: "2027-03-10", back: "2027-03-17" };

Deno.test("a round trip when the trip flies home from where it landed", () => {
  const a = SEARCHAPI.searchParams(trip)!;
  assertEquals([a.engine, a.flight_type, a.departure_id, a.arrival_id, a.outbound_date, a.return_date, a.gl, a.adults],
    ["google_flights", "round_trip", "JFK", "PDL", "2027-03-10", "2027-03-17", "us", "1"]);
  const s = SERPAPI.searchParams({ ...trip, leaveFrom: ["pdl"] })!;
  assertEquals([s.type, s.outbound_date, s.return_date, s.gl], ["1", "2027-03-10", "2027-03-17", "us"]);
});

Deno.test("SerpApi searches deep, so its fares match the Google Flights page", () => {
  assertEquals(SERPAPI.searchParams(trip)!.deep_search, "true");
});

Deno.test("an open-jaw trip is a two-leg multi-city search", () => {
  const q = { ...trip, origin: "NYC", arriveAt: ["LIS"], leaveFrom: ["OPO"] };
  const a = SEARCHAPI.searchParams(q)!;
  assertEquals(a.flight_type, "multi_city");
  assertEquals(JSON.parse(a.multi_city_json), [
    { departure_id: "JFK,LGA,EWR", arrival_id: "LIS", outbound_date: "2027-03-10" },
    { departure_id: "OPO", arrival_id: "JFK,LGA,EWR", outbound_date: "2027-03-17" },
  ]);
  const s = SERPAPI.searchParams(q)!;
  assertEquals(s.type, "3");
  assertEquals(JSON.parse(s.multi_city_json)[1], { departure_id: "OPO", arrival_id: "JFK,LGA,EWR", date: "2027-03-17" });
});

Deno.test("no search without an airport at each end", () => {
  for (const p of [SEARCHAPI, SERPAPI]) {
    assertEquals(p.searchParams({ ...trip, origin: "" }), null);
    assertEquals(p.searchParams({ ...trip, arriveAt: ["Azores"] }), null);
    assertEquals(p.searchParams({ ...trip, back: "2027-03-01" }), null);
  }
});

// ── Results ──

const seg = (from: string, to: string, dep: string, airline: string, flight: string, minutes: number) => ({
  departure_airport: { id: from, name: `${from} Airport`, time: dep },
  arrival_airport: { id: to, name: `${to} Airport` },
  duration: minutes, airline, flight_number: flight,
});

const response: FlightsResponse = {
  best_flights: [{
    flights: [seg("JFK", "LIS", "2027-03-10 19:15", "TAP Air Portugal", "TP 210", 400), seg("LIS", "PDL", "2027-03-11 09:40", "TAP Air Portugal", "TP 1861", 140)],
    layovers: [{ id: "LIS", name: "Humberto Delgado Airport", duration: 115 }],
    total_duration: 655, price: 612,
  }],
  other_flights: [
    { flights: [seg("JFK", "PDL", "2027-03-10 21:30", "Azores Airlines", "S4 322", 320)], total_duration: 320, price: 689 },
    {
      flights: [seg("EWR", "BOS", "2027-03-10 06:00", "United", "UA 1", 80), seg("BOS", "PDL", "2027-03-10 18:00", "Azores Airlines", "S4 224", 300)],
      layovers: [{ id: "BOS", name: "Boston Logan International Airport", duration: 600 }],
      total_duration: 980, price: 455,
    },
  ],
  price_insights: { lowest_price: 455, price_level: "typical", typical_price_range: [420, 720] },
};

Deno.test("cheapest, fastest and top pick, each once, in the plan's shape", () => {
  const options = pickFlightOptions(response, { url: "https://example.test/flights" });
  assertEquals(options.map(o => [o.badge, o.price, o.stops]), [
    ["Best value", "$455", "1 stop"],
    ["Fastest", "$689", "Nonstop"],
    ["Top pick", "$612", "1 stop"],
  ]);
  const tap = options[2];
  assertEquals(tap.route, "JFK → PDL");
  assertEquals(tap.viaCity, "Humberto Delgado");
  assertEquals(tap.airlineCode, "TP");
  assertEquals(tap.departureTime, "7:15 PM");
  assertEquals(tap.duration, "10h 55m");
  assertEquals(options[0].airline, "United + Azores Airlines");
});

Deno.test("when the cheapest is also the fastest, the next cheapest fill the slots", () => {
  const cheapFast = { flights: [seg("SEA", "DEN", "2027-01-22 13:33", "Frontier", "F9 1", 169)], total_duration: 169, price: 66 };
  const options = pickFlightOptions({
    best_flights: [cheapFast],
    other_flights: [
      { flights: [seg("SEA", "DEN", "2027-01-22 06:45", "Southwest", "WN 2", 150)], total_duration: 170, price: 157 },
      { flights: [seg("SEA", "DEN", "2027-01-22 09:00", "United", "UA 3", 175)], total_duration: 175, price: 140 },
    ],
  }, { url: "u" });
  assertEquals(options.map(o => [o.price, o.badge]), [["$66", "Best value"], ["$140", undefined], ["$157", undefined]]);
});

Deno.test("a traveler who wants nonstop sees the nonstop first", () => {
  const options = pickFlightOptions(response, { url: "u", flightDirectness: "nonstop" });
  assertEquals(options.map(o => o.badge), ["Nonstop", "Best value", "Top pick"]);
});

Deno.test("an empty answer gives no options", () => {
  assertEquals(pickFlightOptions({}, { url: "u" }), []);
  assertEquals(pickFlightOptions({ other_flights: [{ flights: [], price: 100 }] }, { url: "u" }), []);
});

Deno.test("the link opens the same search on Google Flights", () => {
  assertEquals(googleFlightsUrl(trip, { search_metadata: { google_flights_url: "https://g.test/x" } }), "https://g.test/x");
  // Checked against Google Flights on 2026-12-23: this link opened the
  // Seattle → Denver results for Jan 22-25 with the same $66 fare SearchApi
  // returned, and the New York one (three airports) the same $633.
  assertEquals(googleFlightsUrl({ origin: "SEA", arriveAt: ["DEN"], out: "2027-01-22", back: "2027-01-25" }),
    "https://www.google.com/travel/flights/search?tfs=" +
    encodeURIComponent("Gh4SCjIwMjctMDEtMjJqBwgBEgNTRUFyBwgBEgNERU4aHhIKMjAyNy0wMS0yNWoHCAESA0RFTnIHCAESA1NFQUABSAGYAQE=") +
    "&hl=en&gl=us&curr=USD");
  const tfsOf = (url: string) => atob(decodeURIComponent(new URL(url).searchParams.get("tfs")!));
  const nyc = tfsOf(googleFlightsUrl({ ...trip, origin: "NYC", arriveAt: ["LHR"] }));
  for (const code of ["JFK", "LGA", "EWR", "LHR"]) assert(nyc.includes(code));
  // Home from another city: a multi-city search, the second leg from Porto.
  const openJaw = tfsOf(googleFlightsUrl({ ...trip, arriveAt: ["LIS"], leaveFrom: ["OPO"] }));
  assert(openJaw.indexOf("OPO") > openJaw.indexOf("2027-03-17"));
  assertEquals(openJaw.charCodeAt(openJaw.length - 1), 3);
});

Deno.test("a failed request is null, never a throw", async () => {
  const p = SEARCHAPI.searchParams(trip)!;
  const errored = (() => Promise.resolve(new Response(JSON.stringify({ error: "Invalid API key." }), { status: 401 }))) as typeof fetch;
  assertEquals(await fetchFareJson(SEARCHAPI, p, "k", { fetchImpl: errored }), null);
  const offline = (() => Promise.reject(new TypeError("network down"))) as typeof fetch;
  assertEquals(await fetchFareJson(SEARCHAPI, p, "k", { fetchImpl: offline }), null);
  const notJson = (() => Promise.resolve(new Response("<html>", { status: 502 }))) as typeof fetch;
  assertEquals(await fetchFareJson(SERPAPI, p, "k", { fetchImpl: notJson }), null);
});

// ── The whole lookup, against a fake SerpApi ──

function fakeProvider(byEngine: Record<string, (q: URLSearchParams) => unknown>) {
  const asked: URLSearchParams[] = [];
  const fetchImpl = ((url: string, init?: RequestInit) => {
    const q = new URL(url).searchParams;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (auth) q.set("authorization", auth);
    asked.push(q);
    const body = byEngine[q.get("engine")!]?.(q);
    return Promise.resolve(new Response(JSON.stringify(body ?? { error: "no fake" }), { status: body ? 200 : 500 }));
  }) as unknown as typeof fetch;
  return { fetchImpl, asked };
}

Deno.test("a month trip on SearchApi: the calendar picks the dates, then the fares are searched on them", async () => {
  const { fetchImpl, asked } = fakeProvider({
    // Each chunk answers for its own days; the 10th is cheapest for 6 nights.
    google_flights_calendar: q => ({ calendar: [
      { departure: q.get("outbound_date_start"), return: q.get("return_date_start"), price: 640 },
      ...(q.get("outbound_date_start") === "2027-03-01" ? [
        { departure: "2027-03-10", return: "2027-03-16", price: 455 },
        { departure: "2027-03-10", return: "2027-03-12", price: 120 },
      ] : []),
    ] }),
    google_flights: () => response,
  });
  const fares = await liveFares({
    provider: SEARCHAPI, apiKey: "secret", origins: ["JFK"], arriveAt: ["PDL"], window: march, fetchImpl, now: today,
  });
  assertEquals(fares && [fares.outbound, fares.return, fares.picked, fares.provider, fares.searches], ["2027-03-10", "2027-03-16", true, "searchapi", 4]);
  assertEquals(fares!.results[0].options.length, 3);
  const search = asked.find(q => q.get("engine") === "google_flights")!;
  assertEquals([search.get("outbound_date"), search.get("return_date")], ["2027-03-10", "2027-03-16"]);
  // SearchApi's key goes in a header, never the URL.
  assertEquals([search.get("authorization"), search.get("api_key")], ["Bearer secret", null]);
});

Deno.test("a month trip on SerpApi: one calendar request, then a deep search", async () => {
  const { fetchImpl, asked } = fakeProvider({
    google_flights_calendar: () => ({ prices: [{ outbound_date: "2027-03-03", price: 640 }, { outbound_date: "2027-03-10", price: 455 }] }),
    google_flights: () => response,
  });
  const fares = await liveFares({ provider: SERPAPI, apiKey: "k", origins: ["JFK"], arriveAt: ["PDL"], window: march, fetchImpl, now: today });
  assertEquals(fares && [fares.outbound, fares.provider, fares.searches], ["2027-03-10", "serpapi", 2]);
  assertEquals(asked.find(q => q.get("engine") === "google_flights")!.get("deep_search"), "true");
  assertEquals(asked[0].get("api_key"), "k");
});

Deno.test("one failed calendar chunk costs only its days", async () => {
  const { fetchImpl } = fakeProvider({
    google_flights_calendar: q => q.get("outbound_date_start") === "2027-03-01" ? null
      : { calendar: [{ departure: "2027-03-20", return: "2027-03-26", price: 500 }] },
    google_flights: () => response,
  });
  const fares = await liveFares({ provider: SEARCHAPI, apiKey: "k", origins: ["JFK"], arriveAt: ["PDL"], window: march, fetchImpl, now: today });
  assertEquals(fares?.outbound, "2027-03-20");
});

Deno.test("exact dates skip the calendar; several origins share the list", async () => {
  const { fetchImpl, asked } = fakeProvider({ google_flights: () => response });
  const fares = await liveFares({
    provider: SEARCHAPI, apiKey: "k", origins: ["JFK", "Houston (IAH, HOU)", "nowhere"], arriveAt: ["PDL"],
    window: { kind: "fixed", out: "2027-03-10", back: "2027-03-17" }, fetchImpl,
  });
  assertEquals(asked.map(q => q.get("engine")), ["google_flights", "google_flights"]);
  assertEquals(fares!.picked, false);
  assertEquals(fares!.results.map(r => [r.origin, r.options.length]), [["JFK", 2], ["Houston (IAH, HOU)", 2]]);
});

Deno.test("no fares from any origin is null, so the research's flights stay", async () => {
  const { fetchImpl } = fakeProvider({});
  assertEquals(await liveFares({ provider: SEARCHAPI, apiKey: "k", origins: ["JFK"], arriveAt: ["PDL"], window: march, fetchImpl, now: today }), null);
  assertEquals(await liveFares({ provider: SERPAPI, apiKey: "k", origins: ["JFK"], arriveAt: [], window: march, fetchImpl }), null);
});

// ── Into the plan ──

Deno.test("date labels", () => {
  assertEquals(dateRangeLabel("2027-03-10", "2027-03-16"), "Wed, Mar 10 – Tue, Mar 16, 2027");
  assertEquals(dateRangeLabel("2026-12-28", "2027-01-03"), "Mon, Dec 28, 2026 – Sun, Jan 3, 2027");
});

const liveFor = (picked: boolean) => ({
  outbound: "2027-03-10", return: "2027-03-16", picked, provider: "searchapi" as const, searches: 2, searchedAt: "2026-12-18T12:00:00.000Z",
  results: [{ origin: "JFK", url: "https://g.test/x", options: pickFlightOptions(response, { url: "https://g.test/x" }), insights: response.price_insights }],
});

Deno.test("the prompt block gives the dates and every origin's fares", () => {
  const text = faresForPrompt(liveFor(true));
  assert(text.includes("Dates: Wed, Mar 10 – Tue, Mar 16, 2027 — the cheapest"));
  assert(text.includes("From JFK:"));
  assert(text.includes("Best value: $455"));
  assert(text.includes("typical is $420–$720"));
  assertEquals(faresForPrompt(null), "");
});

Deno.test("picked dates become the plan's dates; the flight checklist item links to them", () => {
  const tail: Record<string, unknown> = {
    summary: { recommendedDates: "March (shoulder season)" },
    flights: { skip: false, context: "From research", options: [{ description: "made up", price: "$300", url: "x" }] },
    bookingChecklist: [{ item: "Flights (JFK to PDL)", url: "https://www.google.com/travel/flights?q=old" }, { item: "Whale watching", url: "y" }],
  };
  applyLiveFares(tail, liveFor(true));
  const flights = tail.flights as { options: unknown[]; dates: unknown; context: string };
  assertEquals(flights.options.length, 3);
  assertEquals(flights.dates, { outbound: "2027-03-10", return: "2027-03-16", picked: true });
  assert(flights.context.startsWith("Cheapest dates"));
  assertEquals((tail.summary as { recommendedDates: string }).recommendedDates, "Wed, Mar 10 – Tue, Mar 16, 2027");
  const checklist = tail.bookingChecklist as { url: string }[];
  assertEquals(checklist.map(c => c.url), ["https://g.test/x", "y"]);
});

Deno.test("the traveler's own dates leave the plan's dates alone", () => {
  const tail: Record<string, unknown> = { summary: { recommendedDates: "Mar 10 – 17" } };
  applyLiveFares(tail, liveFor(false));
  assertEquals((tail.summary as { recommendedDates: string }).recommendedDates, "Mar 10 – 17");
});
