import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import {
  airportIds, applyLiveFares, calendarParams, dateRangeLabel, faresForPrompt, fareSearchParams, fareWindow, fetchSerp,
  type FlightsResponse, googleFlightsUrl, liveFares, monthWindow, pickDates, pickFlightOptions,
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
const cal = (prices: [string, number][]) => ({ prices: prices.map(([outbound_date, price]) => ({ outbound_date, price })) });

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

// ── Requests ──

Deno.test("the calendar request covers the window for the trip's nights", () => {
  assertEquals(calendarParams("NYC", ["PDL"], march), {
    hl: "en", adults: "1", travel_class: "1", stops: "0",
    engine: "google_flights_calendar", currency: "USD", type: "1",
    departure_id: "JFK,LGA,EWR", arrival_id: "PDL",
    date_range_start: "2027-03-01", date_range_end: "2027-03-31", round_trip_days: "6",
  });
  assertEquals(calendarParams("", ["PDL"], march), null);
});

const trip = { origin: "JFK", arriveAt: ["PDL"], out: "2027-03-10", back: "2027-03-17" };

Deno.test("a round trip when the trip flies home from where it landed", () => {
  const p = fareSearchParams(trip)!;
  assertEquals([p.engine, p.type, p.departure_id, p.arrival_id, p.outbound_date, p.return_date],
    ["google_flights", "1", "JFK", "PDL", "2027-03-10", "2027-03-17"]);
  assertEquals(p.adults, "1");
  assertEquals(fareSearchParams({ ...trip, leaveFrom: ["pdl"] })!.type, "1");
});

Deno.test("an open-jaw trip is a two-leg multi-city search", () => {
  const p = fareSearchParams({ ...trip, origin: "NYC", arriveAt: ["LIS"], leaveFrom: ["OPO"] })!;
  assertEquals(p.type, "3");
  assertEquals(JSON.parse(p.multi_city_json), [
    { departure_id: "JFK,LGA,EWR", arrival_id: "LIS", date: "2027-03-10" },
    { departure_id: "OPO", arrival_id: "JFK,LGA,EWR", date: "2027-03-17" },
  ]);
});

Deno.test("no search without an airport at each end", () => {
  assertEquals(fareSearchParams({ ...trip, origin: "" }), null);
  assertEquals(fareSearchParams({ ...trip, arriveAt: ["Azores"] }), null);
  assertEquals(fareSearchParams({ ...trip, back: "2027-03-01" }), null);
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

Deno.test("a traveler who wants nonstop sees the nonstop first", () => {
  const options = pickFlightOptions(response, { url: "u", flightDirectness: "nonstop" });
  assertEquals(options.map(o => o.badge), ["Nonstop", "Best value", "Top pick"]);
});

Deno.test("an empty answer gives no options", () => {
  assertEquals(pickFlightOptions({}, { url: "u" }), []);
  assertEquals(pickFlightOptions({ other_flights: [{ flights: [], price: 100 }] }, { url: "u" }), []);
});

Deno.test("the link opens the same search on Google Flights", () => {
  const p = fareSearchParams(trip)!;
  assertEquals(googleFlightsUrl(p, { search_metadata: { google_flights_url: "https://g.test/x" } }), "https://g.test/x");
  assertEquals(decodeURIComponent(googleFlightsUrl(p).split("q=")[1]), "Flights from JFK to PDL on 2027-03-10 returning 2027-03-17");
});

Deno.test("a failed request is null, never a throw", async () => {
  const p = fareSearchParams(trip)!;
  const errored = (() => Promise.resolve(new Response(JSON.stringify({ error: "Invalid API key." }), { status: 401 }))) as typeof fetch;
  assertEquals(await fetchSerp(p, "k", { fetchImpl: errored }), null);
  const offline = (() => Promise.reject(new TypeError("network down"))) as typeof fetch;
  assertEquals(await fetchSerp(p, "k", { fetchImpl: offline }), null);
});

// ── The whole lookup, against a fake SerpApi ──

function fakeSerp(byEngine: Record<string, (q: URLSearchParams) => unknown>) {
  const asked: URLSearchParams[] = [];
  const fetchImpl = ((url: string) => {
    const q = new URL(url).searchParams;
    asked.push(q);
    const body = byEngine[q.get("engine")!]?.(q);
    return Promise.resolve(new Response(JSON.stringify(body ?? { error: "no fake" }), { status: body ? 200 : 500 }));
  }) as unknown as typeof fetch;
  return { fetchImpl, asked };
}

Deno.test("a month trip: the calendar picks the dates, then the fares are searched on them", async () => {
  const { fetchImpl, asked } = fakeSerp({
    google_flights_calendar: () => cal([["2027-03-03", 640], ["2027-03-10", 455]]),
    google_flights: () => response,
  });
  const fares = await liveFares({
    apiKey: "secret", origins: ["JFK"], arriveAt: ["PDL"], window: march, fetchImpl, now: today,
  });
  assertEquals(fares && [fares.outbound, fares.return, fares.picked, fares.searches], ["2027-03-10", "2027-03-16", true, 2]);
  assertEquals(fares!.results[0].options.length, 3);
  const search = asked.find(q => q.get("engine") === "google_flights")!;
  assertEquals([search.get("outbound_date"), search.get("return_date"), search.get("api_key")], ["2027-03-10", "2027-03-16", "secret"]);
});

Deno.test("exact dates skip the calendar; several origins share the list", async () => {
  const { fetchImpl, asked } = fakeSerp({ google_flights: () => response });
  const fares = await liveFares({
    apiKey: "k", origins: ["JFK", "Houston (IAH, HOU)", "nowhere"], arriveAt: ["PDL"],
    window: { kind: "fixed", out: "2027-03-10", back: "2027-03-17" }, fetchImpl,
  });
  assertEquals(asked.map(q => q.get("engine")), ["google_flights", "google_flights"]);
  assertEquals(fares!.picked, false);
  assertEquals(fares!.results.map(r => [r.origin, r.options.length]), [["JFK", 2], ["Houston (IAH, HOU)", 2]]);
});

Deno.test("no fares from any origin is null, so the research's flights stay", async () => {
  const { fetchImpl } = fakeSerp({});
  assertEquals(await liveFares({ apiKey: "k", origins: ["JFK"], arriveAt: ["PDL"], window: march, fetchImpl }), null);
  assertEquals(await liveFares({ apiKey: "k", origins: ["JFK"], arriveAt: [], window: march, fetchImpl }), null);
});

// ── Into the plan ──

Deno.test("date labels", () => {
  assertEquals(dateRangeLabel("2027-03-10", "2027-03-16"), "Wed, Mar 10 – Tue, Mar 16, 2027");
  assertEquals(dateRangeLabel("2026-12-28", "2027-01-03"), "Mon, Dec 28, 2026 – Sun, Jan 3, 2027");
});

const liveFor = (picked: boolean) => ({
  outbound: "2027-03-10", return: "2027-03-16", picked, searches: 2, searchedAt: "2026-12-18T12:00:00.000Z",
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
