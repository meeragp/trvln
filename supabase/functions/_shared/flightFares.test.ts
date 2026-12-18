import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import {
  airportIds, faresForPrompt, fareSearchParams, fetchFares, type FlightsResponse, googleFlightsUrl, pickFlightOptions,
} from "./flightFares.ts";

const today = new Date("2026-12-18T12:00:00Z");
const trip = { origin: "JFK", arriveAt: ["PDL"], startDate: "2027-03-10", endDate: "2027-03-17" };

Deno.test("airport ids: codes, metro codes and older 'City (XYZ)' strings", () => {
  assertEquals(airportIds("jfk"), "JFK");
  assertEquals(airportIds("NYC"), "JFK,LGA,EWR");
  assertEquals(airportIds("San Francisco (SFO)"), "SFO");
  // The picker's Bay Area code is Orlando Sanford's real IATA code.
  assertEquals(airportIds("SFB"), "SFO,OAK,SJC");
  assertEquals(airportIds(""), null);
  assertEquals(airportIds("somewhere"), null);
});

Deno.test("a round trip when the trip flies home from where it landed", () => {
  const p = fareSearchParams(trip, today)!;
  assertEquals(p.type, "1");
  assertEquals([p.departure_id, p.arrival_id, p.outbound_date, p.return_date], ["JFK", "PDL", "2027-03-10", "2027-03-17"]);
  assertEquals(p.adults, "1");
  assertEquals(fareSearchParams({ ...trip, leaveFrom: ["pdl"] }, today)!.type, "1");
});

Deno.test("an open-jaw trip is a two-leg multi-city search", () => {
  const p = fareSearchParams({ origin: "NYC", arriveAt: ["LIS"], leaveFrom: ["OPO"], startDate: "2027-03-10", endDate: "2027-03-17" }, today)!;
  assertEquals(p.type, "3");
  assertEquals(JSON.parse(p.multi_city_json), [
    { departure_id: "JFK,LGA,EWR", arrival_id: "LIS", date: "2027-03-10" },
    { departure_id: "OPO", arrival_id: "JFK,LGA,EWR", date: "2027-03-17" },
  ]);
  assert(!("outbound_date" in p));
});

Deno.test("no search without an airport at each end and exact, future dates", () => {
  assertEquals(fareSearchParams({ ...trip, origin: "" }, today), null);
  assertEquals(fareSearchParams({ ...trip, arriveAt: ["Azores"] }, today), null);
  assertEquals(fareSearchParams({ ...trip, startDate: undefined }, today), null);
  assertEquals(fareSearchParams({ ...trip, endDate: "2027-03-01" }, today), null);
  assertEquals(fareSearchParams({ ...trip, startDate: "2026-11-01", endDate: "2026-11-08" }, today), null);
});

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
  assertEquals(options[1].airline, "Azores Airlines");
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
  const p = fareSearchParams(trip, today)!;
  assertEquals(googleFlightsUrl(p, { search_metadata: { google_flights_url: "https://g.test/x" } }), "https://g.test/x");
  assertEquals(decodeURIComponent(googleFlightsUrl(p).split("q=")[1]), "Flights from JFK to PDL on 2027-03-10 returning 2027-03-17");
});

Deno.test("the prompt block lists every origin with fares and Google's price read", () => {
  const options = pickFlightOptions(response, { url: "u" });
  const text = faresForPrompt([{ origin: "JFK", options, insights: response.price_insights }, { origin: "BOS", options: [] }]);
  assert(text.includes("From JFK:"));
  assert(!text.includes("From BOS:"));
  assert(text.includes("Best value: $455"));
  assert(text.includes("typical is $420–$720"));
  assertEquals(faresForPrompt([{ origin: "BOS", options: [] }]), "");
});

Deno.test("a failed search is null, never a throw", async () => {
  const p = fareSearchParams(trip, today)!;
  const errored = (() => Promise.resolve(new Response(JSON.stringify({ error: "Invalid API key." }), { status: 401 }))) as typeof fetch;
  assertEquals(await fetchFares(p, "k", { fetchImpl: errored }), null);
  const offline = (() => Promise.reject(new TypeError("network down"))) as typeof fetch;
  assertEquals(await fetchFares(p, "k", { fetchImpl: offline }), null);
  let asked = "";
  const ok = ((url: string) => { asked = url; return Promise.resolve(new Response(JSON.stringify(response))); }) as unknown as typeof fetch;
  assertEquals((await fetchFares(p, "secret", { fetchImpl: ok }))?.price_insights?.lowest_price, 455);
  assert(asked.startsWith("https://serpapi.com/search.json?engine=google_flights"));
  assert(asked.includes("api_key=secret"));
});
