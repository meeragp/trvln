// Live fares from Google Flights, through SerpApi.
//
// Today the flight options in a plan are written by the model from a
// Perplexity search: the airline and route are usually right, but the price
// and especially the departure time are its reading of web pages, not a fare
// anyone can buy. This module asks Google Flights itself (via SerpApi's
// google_flights engine) and turns its answer into FlightOption entries, so
// what the traveler sees is what they will find when they click through.
//
// It is a SKETCH and is not wired into generate-itinerary yet. The intended
// wiring (see docs/flight-fares-spec.md):
//   1. Pass 1 (emit_trip_plan) also names the gateway airports: the IATA codes
//      the traveler flies into for day 1 and home from after the last day. The
//      flights research already asks which airports serve the destination.
//   2. As soon as the plan is in, one fare search per origin runs alongside
//      the day writers (a few seconds; never on the critical path).
//   3. The flights part of the details pass gets the fares as text and writes
//      only flights.context; flights.options are these, not the model's. The
//      costs part prices the Flights budget line from them.
//   4. No key, no exact dates, a failed or late search: the plan is written
//      as it is today, from the research.
//
// Not stated in SerpApi's docs, and to confirm on a live call before relying
// on it: that a round-trip result's `price` is the round-trip total (it is on
// Google Flights) and is per traveler when adults=1.

import { calendarDay } from "./commitments.ts";

const ENDPOINT = "https://serpapi.com/search.json";

// The airport picker offers "All <city> airports" under a metro code. Google
// Flights takes a comma-separated list, so each one is spelled out. SFB is
// the picker's code for the San Francisco Bay Area, but SFB is really Orlando
// Sanford: without this entry a Bay Area traveler would be searched from
// Florida.
const METRO_AIRPORTS: Record<string, string> = {
  NYC: "JFK,LGA,EWR",
  LON: "LHR,LGW,STN,LTN,LCY,SEN",
  PAR: "CDG,ORY",
  TYO: "HND,NRT",
  CHI: "ORD,MDW",
  WAS: "IAD,DCA,BWI",
  SFB: "SFO,OAK,SJC",
  MIL: "MXP,LIN,BGY",
  SEL: "ICN,GMP",
  SHA: "PVG,SHA",
  BJS: "PEK,PKX",
};

/** The departure_id / arrival_id for what the traveler picked: an IATA code,
 *  a metro code, or an older "City (XYZ)" string. null when there is none. */
export function airportIds(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim().toUpperCase();
  const code = /^[A-Z]{3}$/.test(text) ? text : text.match(/\(([A-Z]{3})\)\s*$/)?.[1];
  if (!code) return null;
  return METRO_AIRPORTS[code] ?? code;
}

export type FareQuery = {
  /** One origin as the traveler gave it (departureCity or an extraDeparture). */
  origin: string;
  /** IATA codes the trip flies into, for day 1. */
  arriveAt: string[];
  /** IATA codes it flies home from. Empty or equal to arriveAt: a round trip. */
  leaveFrom?: string[];
  startDate?: string;
  endDate?: string;
  currency?: string;
};

const codes = (list: string[] | undefined) =>
  (list ?? []).map(c => c.trim().toUpperCase()).filter(c => /^[A-Z]{3}$/.test(c));

/** SerpApi query parameters for one origin, or null when a search would be
 *  guesswork: no airport, no exact dates, or dates already past. A trip with
 *  only a target month keeps today's research-written flights. */
export function fareSearchParams(q: FareQuery, today = new Date()): Record<string, string> | null {
  const from = airportIds(q.origin);
  const arrive = codes(q.arriveAt);
  const leave = codes(q.leaveFrom);
  const out = calendarDay(q.startDate);
  const back = calendarDay(q.endDate);
  if (!from || arrive.length === 0 || !out || !back || back < out) return null;
  if (out < today.toISOString().slice(0, 10)) return null;

  const base = {
    engine: "google_flights",
    currency: q.currency ?? "USD",
    hl: "en",
    adults: "1", // per person, as the budget is
    travel_class: "1",
    stops: "0", // any: a nonstop preference ranks, it does not filter
  };
  const openJaw = leave.length > 0 && leave.join(",") !== arrive.join(",");
  if (!openJaw) {
    return { ...base, type: "1", departure_id: from, arrival_id: arrive.join(","), outbound_date: out, return_date: back };
  }
  // Into one city, home from another: a two-leg multi-city search. Its first
  // page prices the whole itinerary but lists only the first leg's flights.
  return {
    ...base,
    type: "3",
    multi_city_json: JSON.stringify([
      { departure_id: from, arrival_id: arrive.join(","), date: out },
      { departure_id: leave.join(","), arrival_id: from, date: back },
    ]),
  };
}

// --- The response, as much of it as we read -------------------------------

type Airport = { id?: string; name?: string; time?: string };
type Segment = {
  departure_airport?: Airport;
  arrival_airport?: Airport;
  duration?: number;
  airline?: string;
  flight_number?: string;
};
type Layover = { id?: string; name?: string; duration?: number; overnight?: boolean };
export type Itinerary = {
  flights?: Segment[];
  layovers?: Layover[];
  total_duration?: number;
  price?: number;
  booking_token?: string;
};
export type FlightsResponse = {
  best_flights?: Itinerary[];
  other_flights?: Itinerary[];
  price_insights?: { lowest_price?: number; price_level?: string; typical_price_range?: number[] };
  search_metadata?: { google_flights_url?: string };
  error?: string;
};

/** Run one search. Never throws: null when there is no answer in time. */
export async function fetchFares(
  params: Record<string, string>,
  apiKey: string,
  { timeoutMs = 8000, fetchImpl = fetch }: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<FlightsResponse | null> {
  const url = `${ENDPOINT}?${new URLSearchParams({ ...params, api_key: apiKey })}`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.json() as FlightsResponse;
    if (!res.ok || body.error) {
      console.error(`[fares] SerpApi ${res.status}: ${body.error ?? "no body"}`);
      return null;
    }
    return body;
  } catch (err) {
    console.error("[fares] SerpApi request failed:", err);
    return null;
  }
}

// --- Into the plan's shape -------------------------------------------------

// Mirrors src/types/itinerary.ts FlightOption.
export type FlightOption = {
  description: string;
  price: string;
  url: string;
  airlineCode?: string;
  route?: string;
  viaCity?: string;
  airline?: string;
  stops?: string;
  duration?: string;
  departureTime?: string;
  badge?: string;
};

const hm = (minutes: number) => {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};

// "2027-03-10 19:15" → "7:15 PM"
const clock = (time?: string) => {
  const m = time?.match(/(\d{1,2}):(\d{2})$/);
  if (!m) return undefined;
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
};

const money = (n: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);

const stopCount = (it: Itinerary) => Math.max(0, (it.flights?.length ?? 1) - 1);

/** The Google Flights page for this search, so the traveler lands on the same
 *  fares. SerpApi's own link when it sends one, else a query like today's. */
export function googleFlightsUrl(params: Record<string, string>, response?: FlightsResponse | null): string {
  if (response?.search_metadata?.google_flights_url) return response.search_metadata.google_flights_url;
  const legs = params.type === "3"
    ? (JSON.parse(params.multi_city_json) as { departure_id: string; arrival_id: string; date: string }[])
      .map(l => `${l.departure_id} to ${l.arrival_id} on ${l.date}`).join(" then ")
    : `${params.departure_id} to ${params.arrival_id} on ${params.outbound_date} returning ${params.return_date}`;
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${legs}`)}`;
}

function toOption(it: Itinerary, url: string, currency: string, badge?: string): FlightOption | null {
  const segs = it.flights ?? [];
  if (!segs.length || typeof it.price !== "number") return null;
  const first = segs[0], last = segs[segs.length - 1];
  const from = first.departure_airport?.id ?? "", to = last.arrival_airport?.id ?? "";
  const airlines = [...new Set(segs.map(s => s.airline).filter(Boolean))] as string[];
  const stops = stopCount(it);
  const via = (it.layovers ?? []).map(l => l.name?.replace(/ (International )?Airport.*$/, "") ?? l.id).filter(Boolean).join(", ");
  const duration = it.total_duration ? hm(it.total_duration) : undefined;
  return {
    description: [`${from} to ${to}`, via && `via ${via}`, airlines.join(" + "), duration].filter(Boolean).join(" · "),
    price: money(it.price, currency),
    url,
    airlineCode: first.flight_number?.split(" ")[0],
    route: `${from} → ${to}`,
    viaCity: via || undefined,
    airline: airlines.join(" + ") || undefined,
    stops: stops === 0 ? "Nonstop" : `${stops} stop${stops > 1 ? "s" : ""}`,
    duration,
    departureTime: clock(first.departure_airport?.time),
    badge,
  };
}

/** Up to three options: the cheapest, the fastest, and Google's top pick or
 *  (when the traveler wants one) the best nonstop — no itinerary twice. */
export function pickFlightOptions(
  response: FlightsResponse,
  { url, flightDirectness, currency = "USD", max = 3 }:
    { url: string; flightDirectness?: string; currency?: string; max?: number },
): FlightOption[] {
  const all = [...(response.best_flights ?? []), ...(response.other_flights ?? [])]
    .filter(it => typeof it.price === "number" && it.flights?.length);
  if (!all.length) return [];
  const byPrice = [...all].sort((a, b) => a.price! - b.price!);
  const byTime = [...all].sort((a, b) => (a.total_duration ?? Infinity) - (b.total_duration ?? Infinity));
  const nonstop = byPrice.find(it => stopCount(it) === 0);

  const picks: [Itinerary | undefined, string][] = flightDirectness === "nonstop"
    ? [[nonstop, "Nonstop"], [byPrice[0], "Best value"], [byTime[0], "Fastest"], [response.best_flights?.[0], "Top pick"]]
    : [[byPrice[0], "Best value"], [byTime[0], "Fastest"], [response.best_flights?.[0], "Top pick"], [nonstop, "Nonstop"]];

  const seen = new Set<Itinerary>();
  const options: FlightOption[] = [];
  for (const [it, badge] of picks) {
    if (!it || seen.has(it) || options.length >= max) continue;
    seen.add(it);
    const option = toOption(it, url, currency, badge);
    if (option) options.push(option);
  }
  return options;
}

/** The fares as a block for the details pass: the flights part writes its
 *  context line from it, the costs part prices the Flights budget line. */
export function faresForPrompt(
  results: { origin: string; options: FlightOption[]; insights?: FlightsResponse["price_insights"] }[],
): string {
  const found = results.filter(r => r.options.length);
  if (!found.length) return "";
  const lines = ["### LIVE FARES (Google Flights, per person, round trip, searched just now)",
    "These are real fares. Use them for the Flights budget line and do not invent other flight prices."];
  for (const r of found) {
    lines.push(`From ${r.origin}:`);
    for (const o of r.options) lines.push(`- ${o.badge}: ${o.price} · ${o.description} · ${o.stops}${o.departureTime ? ` · departs ${o.departureTime}` : ""}`);
    const range = r.insights?.typical_price_range;
    if (r.insights?.price_level && range?.length === 2) {
      lines.push(`- Google rates these prices ${r.insights.price_level}; typical is $${range[0]}–$${range[1]}.`);
    }
  }
  return lines.join("\n");
}
