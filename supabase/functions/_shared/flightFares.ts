// Live fares from Google Flights, through SearchApi or SerpApi.
//
// Without this the flight options in a plan are written by the model from a
// Perplexity search: the airline and route are usually right, but the price
// and especially the departure time are its reading of web pages, not a fare
// anyone can buy. This module asks Google Flights itself and puts its answer
// in the plan, so what the traveler sees is what they find when they click
// through. See docs/flight-fares-spec.md for how generate-itinerary uses it.
//
// Dates. A trip on exact dates is searched on them. Any other trip still gets
// real dates, the cheapest ones in its window: the month the traveler picked
// (or the plan's month for an "anytime" trip), or a few days either side of an
// approximate date, for the trip's own length. One price-calendar lookup per
// origin finds them; the traveler changes them on Google Flights.
//
// Neither provider's docs state, so scripts/compare-fares.ts checks on live
// calls: that a round-trip `price` is the round-trip total (it is on Google
// Flights) and is per traveler with adults=1.

import { calendarDay } from "./commitments.ts";

const DAY_MS = 86_400_000;

// ── Airports ────────────────────────────────────────────────────────────────

// IATA metropolitan codes the airport picker offers, spelled out as the
// airports Google Flights takes. SFB is what the picker stored for the San
// Francisco Bay Area before it was fixed; SFB itself is Orlando Sanford.
const METRO_AIRPORTS: Record<string, string> = {
  NYC: "JFK,LGA,EWR",
  LON: "LHR,LGW,STN,LTN,LCY,SEN",
  PAR: "CDG,ORY",
  TYO: "HND,NRT",
  CHI: "ORD,MDW",
  WAS: "IAD,DCA,BWI",
  MIL: "MXP,LIN,BGY",
  SEL: "ICN,GMP",
  BJS: "PEK,PKX",
  SFB: "SFO,OAK,SJC",
};

/** The departure_id / arrival_id for a departure as stored: an IATA code, a
 *  metropolitan code, "Houston (IAH, HOU)", or an older "City (XYZ)". */
export function airportIds(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(text)) return METRO_AIRPORTS[text] ?? text;
  const listed = text.match(/\(\s*([A-Z]{3}(?:\s*,\s*[A-Z]{3})*)\s*\)\s*$/)?.[1];
  return listed ? listed.split(",").map(c => c.trim()).join(",") : null;
}

const codes = (list: unknown) =>
  (Array.isArray(list) ? list : [])
    .map(c => String(c ?? "").trim().toUpperCase())
    .filter(c => /^[A-Z]{3}$/.test(c));

// ── Dates ───────────────────────────────────────────────────────────────────

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const daysApart = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
const endOfMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
const isoDay = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

// Capitalized only, so "you may" is not May. As monthStart in
// src/lib/stayLinks.ts, which dates the stay links the same way.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_RE = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b\.?(?:\s+(\d{1,2})(?!\d))?(?:[^\d]{0,12}?\b(20\d\d)\b)?/g;

/** The days a "March", "late March to early April" or "Feb 2028" trip may
 *  start on: in the next such month that has not passed, from tomorrow at the
 *  earliest. null when the text names no month, or a past one. */
export function monthWindow(text: string | null | undefined, today = new Date()): { from: string; to: string; anchor: string } | null {
  if (!text) return null;
  const matches = [...text.matchAll(MONTH_RE)];
  if (!matches.length) return null;
  const first = matches[0], last = matches[matches.length - 1];
  const tomorrow = addDays(today.toISOString().slice(0, 10), 1);
  const prefix = (m: RegExpMatchArray) => text.slice(Math.max(0, m.index! - 12), m.index!).toLowerCase();
  const isLate = (m: RegExpMatchArray) => /\b(late|end of)\s*$/.test(prefix(m));
  const isMid = (m: RegExpMatchArray) => /\bmid-?\s*$/.test(prefix(m));
  const isEarly = (m: RegExpMatchArray) => /\b(early|start of|beginning of)\s*$/.test(prefix(m));

  const month = MONTHS.indexOf(first[1].slice(0, 3));
  const named = first[2] ? Number(first[2]) : undefined;
  const startDay = named && named >= 1 && named <= 28 ? named : isLate(first) ? 20 : isMid(first) ? 10 : 1;
  let year = first[3] ? Number(first[3]) : today.getUTCFullYear();
  if (!first[3] && endOfMonth(year, month) < tomorrow) year += 1;
  if (endOfMonth(year, month) < tomorrow) return null;

  // Where the window ends: the last month named, or the first month's end,
  // narrowed by "early" / "mid".
  const endMonth = last === first ? month : MONTHS.indexOf(last[1].slice(0, 3));
  const endYear = last[3] ? Number(last[3]) : endMonth < month ? year + 1 : year;
  const endDay = isEarly(last) ? 10 : isMid(last) ? 20 : null;
  const to = endDay ? isoDay(endYear, endMonth, endDay) : endOfMonth(endYear, endMonth);

  const start = isoDay(year, month, startDay);
  const from = start < tomorrow ? tomorrow : start;
  return to < from ? null : { from, to, anchor: from };
}

export type DatePrefs = {
  dateFlexibility?: string;
  startDate?: string;
  endDate?: string;
  flexibleDays?: number;
  targetMonth?: string;
  durationFlexibility?: string;
};

export type FareWindow =
  | { kind: "fixed"; out: string; back: string }
  // Outbound dates from..to, the trip `nights` long. anchor is the planned
  // start, which wins a tie; weekdays limits which days it may start on.
  | { kind: "range"; from: string; to: string; anchor: string; nights: number; weekdays?: number[] };

/** When to search for a trip of `dayCount` days. `planMonth` is the month the
 *  plan chose (pass 1), used when the traveler named none. null: nothing to go
 *  on, or dates already past. */
export function fareWindow(prefs: DatePrefs, dayCount: number, planMonth?: string | null, today = new Date()): FareWindow | null {
  const nights = Math.max(0, Math.round(dayCount) - 1);
  if (nights < 1) return null; // a day trip by plane is the traveler's to arrange
  const tomorrow = addDays(today.toISOString().slice(0, 10), 1);
  const start = calendarDay(prefs.startDate);

  if (prefs.dateFlexibility === "strict") {
    if (!start || start < tomorrow) return null;
    const end = calendarDay(prefs.endDate);
    // ± flexible days move the end, not day 1, so the plan's length decides it.
    const back = !prefs.flexibleDays && end && end > start ? end : addDays(start, nights);
    return { kind: "fixed", out: start, back };
  }

  // A weekend starts on a Friday; a long weekend on a Thursday or Friday.
  const weekdays = prefs.durationFlexibility === "weekend" ? [5]
    : prefs.durationFlexibility === "long-weekend" ? [4, 5]
    : undefined;

  if (prefs.dateFlexibility === "flexible-days") {
    if (!start) return null;
    const from = addDays(start, -3) < tomorrow ? tomorrow : addDays(start, -3);
    const to = addDays(start, 3);
    return to < from ? null : { kind: "range", from, to, anchor: start < from ? from : start, nights, weekdays };
  }

  const month = (prefs.dateFlexibility === "month" ? monthWindow(prefs.targetMonth, today) : null)
    ?? monthWindow(planMonth, today);
  return month ? { kind: "range", ...month, nights, weekdays } : null;
}

// ── Providers ───────────────────────────────────────────────────────────────
//
// Two services read Google Flights for us, and a 2026 benchmark found them
// returning the same cheapest fare to the dollar, so the choice is cost and
// terms: SearchApi (about $4 per 1,000 searches) is the default, SerpApi
// (about $25) the alternative. Each one builds its own requests and reads its
// own calendar; the flight results come back in the same shape.

type RangeWindow = Extract<FareWindow, { kind: "range" }>;

export type FareQuery = {
  origin: string;
  arriveAt: string[];
  /** Where the trip flies home from. Empty or equal to arriveAt: a round trip. */
  leaveFrom?: string[];
  out: string;
  back: string;
  currency?: string;
};

/** One day's price in a calendar: the trip leaving that day for its length. */
export type CalendarPrice = { outbound: string; price: number };

export type FareProvider = {
  id: "searchapi" | "serpapi";
  label: string;
  endpoint: string;
  /** How the key is sent: a bearer header keeps it out of URLs and logs. */
  auth: "bearer" | "query";
  /** The calendar requests covering a window (more than one when the
   *  provider caps how many days one request may span). */
  calendarRequests(origin: string, arriveAt: string[], w: RangeWindow, opts: { currency?: string; today?: Date }): Record<string, string>[];
  calendarPrices(body: unknown, w: RangeWindow): CalendarPrice[];
  /** The flight search for one origin on set dates. Stops are not filtered:
   *  a nonstop preference ranks the results instead of emptying them. */
  searchParams(q: FareQuery): Record<string, string> | null;
  searchTimeoutMs: number;
};

// Prices depend on where the search is made from and in what currency, so
// both are always stated: a US point of sale, in dollars, for one adult.
const POINT_OF_SALE = { gl: "us", hl: "en" } as const;

const routeOf = (q: FareQuery) => {
  const from = airportIds(q.origin);
  const arrive = codes(q.arriveAt);
  const leave = codes(q.leaveFrom);
  if (!from || !arrive.length || !q.out || !q.back || q.back < q.out) return null;
  const openJaw = leave.length > 0 && leave.join(",") !== arrive.join(",");
  return { from, arrive: arrive.join(","), leave: openJaw ? leave.join(",") : null };
};

export const SEARCHAPI: FareProvider = {
  id: "searchapi",
  label: "SearchApi",
  endpoint: "https://www.searchapi.io/api/v1/search",
  auth: "bearer",
  // One calendar request may cover at most 200 departure × return pairs. A
  // trip of fixed length needs the return range to follow the departure range,
  // so a window is asked for 14 departure days at a time (14 × 14 = 196) and
  // only the pairs the trip's length apart are kept. Dates past 330 days out
  // are not offered.
  calendarRequests(origin, arriveAt, w, { currency = "USD", today = new Date() }) {
    const from = airportIds(origin);
    const arrive = codes(arriveAt);
    if (!from || !arrive.length) return [];
    const lastReturn = addDays(today.toISOString().slice(0, 10), 329);
    const requests: Record<string, string>[] = [];
    for (let a = w.from; a <= w.to; a = addDays(a, 14)) {
      let b = addDays(a, 13) < w.to ? addDays(a, 13) : w.to;
      if (addDays(b, w.nights) > lastReturn) b = addDays(lastReturn, -w.nights);
      if (b < a) break;
      requests.push({
        ...POINT_OF_SALE, engine: "google_flights_calendar", flight_type: "round_trip",
        currency, adults: "1", travel_class: "economy", stops: "any",
        departure_id: from, arrival_id: arrive.join(","),
        outbound_date: a, return_date: addDays(a, w.nights),
        outbound_date_start: a, outbound_date_end: b,
        return_date_start: addDays(a, w.nights), return_date_end: addDays(b, w.nights),
      });
    }
    return requests;
  },
  calendarPrices(body, w) {
    const days = (body as { calendar?: { departure?: string; return?: string; price?: number }[] })?.calendar ?? [];
    return days.flatMap(d => {
      const out = calendarDay(d.departure), back = calendarDay(d.return);
      return out && back && typeof d.price === "number" && daysApart(out, back) === w.nights ? [{ outbound: out, price: d.price }] : [];
    });
  },
  searchParams(q) {
    const r = routeOf(q);
    if (!r) return null;
    const base = { ...POINT_OF_SALE, engine: "google_flights", currency: q.currency ?? "USD", adults: "1", travel_class: "economy", stops: "any" };
    if (!r.leave) return { ...base, flight_type: "round_trip", departure_id: r.from, arrival_id: r.arrive, outbound_date: q.out, return_date: q.back };
    return {
      ...base, flight_type: "multi_city",
      multi_city_json: JSON.stringify([
        { departure_id: r.from, arrival_id: r.arrive, outbound_date: q.out },
        { departure_id: r.leave, arrival_id: r.from, outbound_date: q.back },
      ]),
    };
  },
  // Measured: most searches take 2-6s, one in six about 15s.
  searchTimeoutMs: 25_000,
};

export const SERPAPI: FareProvider = {
  id: "serpapi",
  label: "SerpApi",
  endpoint: "https://serpapi.com/search.json",
  auth: "query",
  // One request per window: a price per outbound date for a trip of
  // round_trip_days. The return date is worked out here, not read back.
  calendarRequests(origin, arriveAt, w, { currency = "USD" }) {
    const from = airportIds(origin);
    const arrive = codes(arriveAt);
    if (!from || !arrive.length) return [];
    return [{
      ...POINT_OF_SALE, engine: "google_flights_calendar", type: "1", currency, adults: "1", travel_class: "1", stops: "0",
      departure_id: from, arrival_id: arrive.join(","),
      date_range_start: w.from, date_range_end: w.to, round_trip_days: String(w.nights),
    }];
  },
  calendarPrices(body) {
    const prices = (body as { prices?: { outbound_date?: string; price?: number }[] })?.prices ?? [];
    return prices.flatMap(p => {
      const out = calendarDay(p.outbound_date);
      return out && typeof p.price === "number" ? [{ outbound: out, price: p.price }] : [];
    });
  },
  searchParams(q) {
    const r = routeOf(q);
    if (!r) return null;
    // deep_search returns what the Google Flights page shows; the faster
    // default can miss the cheapest fares (SerpApi's own example: $10,012 by
    // default, $2,238 with it, the browser's price).
    const base = { ...POINT_OF_SALE, engine: "google_flights", deep_search: "true", currency: q.currency ?? "USD", adults: "1", travel_class: "1", stops: "0" };
    if (!r.leave) return { ...base, type: "1", departure_id: r.from, arrival_id: r.arrive, outbound_date: q.out, return_date: q.back };
    return {
      ...base, type: "3",
      multi_city_json: JSON.stringify([
        { departure_id: r.from, arrival_id: r.arrive, date: q.out },
        { departure_id: r.leave, arrival_id: r.from, date: q.back },
      ]),
    };
  },
  // Deep search is slower; it runs off the critical path.
  searchTimeoutMs: 20_000,
};

const PROVIDERS = { searchapi: SEARCHAPI, serpapi: SERPAPI } as const;

/** The provider and key to use: FLIGHT_FARES_PROVIDER when set, else whichever
 *  key is present, SearchApi first. null: live fares are off. */
export function fareProviderFromEnv(get: (name: string) => string | undefined): { provider: FareProvider; apiKey: string } | null {
  const keyFor = (id: keyof typeof PROVIDERS) => get(id === "searchapi" ? "SEARCHAPI_API_KEY" : "SERPAPI_API_KEY")?.trim();
  const chosen = get("FLIGHT_FARES_PROVIDER")?.trim().toLowerCase();
  const order: (keyof typeof PROVIDERS)[] = chosen === "serpapi" ? ["serpapi"] : chosen === "searchapi" ? ["searchapi"] : ["searchapi", "serpapi"];
  for (const id of order) {
    const apiKey = keyFor(id);
    if (apiKey) return { provider: PROVIDERS[id], apiKey };
  }
  return null;
}

type Airport = { id?: string; name?: string; date?: string; time?: string };
type Segment = { departure_airport?: Airport; arrival_airport?: Airport; duration?: number; airline?: string; flight_number?: string };
type Layover = { id?: string; name?: string; duration?: number; overnight?: boolean };
export type Itinerary = { flights?: Segment[]; layovers?: Layover[]; total_duration?: number; price?: number; booking_token?: string };
export type FlightsResponse = {
  best_flights?: Itinerary[];
  other_flights?: Itinerary[];
  price_insights?: { lowest_price?: number; price_level?: string; typical_price_range?: number[] };
  search_metadata?: { google_flights_url?: string };
  error?: string;
};

/** One request to a provider. Never throws: null when there is no usable
 *  answer. */
export async function fetchFareJson<T>(
  provider: FareProvider,
  params: Record<string, string>,
  apiKey: string,
  { timeoutMs = 10_000, fetchImpl = fetch }: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<T | null> {
  const query = provider.auth === "query" ? { ...params, api_key: apiKey } : params;
  const url = `${provider.endpoint}?${new URLSearchParams(query)}`;
  const headers: Record<string, string> = provider.auth === "bearer" ? { Authorization: `Bearer ${apiKey}` } : {};
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.json().catch(() => null) as (T & { error?: unknown }) | null;
    if (!res.ok || !body || body.error) {
      console.error(`[fares] ${provider.label} ${params.engine} ${res.status}: ${String(body?.error ?? "no body")}`);
      return null;
    }
    return body;
  } catch (err) {
    console.error(`[fares] ${provider.label} ${params.engine} failed:`, err);
    return null;
  }
}

/** The outbound date for a range window: the cheapest for the whole party
 *  (every origin's fare added up, on dates every origin has a price for), the
 *  planned start breaking a tie. With no prices, the allowed day nearest it.
 *  calendars holds one list per origin, null where its lookup failed. */
export function pickDates(calendars: (CalendarPrice[] | null)[], w: RangeWindow): { out: string; back: string; priced: boolean } {
  const allowed = (d: string) => d >= w.from && d <= w.to && (!w.weekdays || w.weekdays.includes(weekday(d)));
  const priced = calendars.filter((c): c is CalendarPrice[] => !!c?.length);
  const totals = new Map<string, { sum: number; n: number }>();
  for (const cal of priced) {
    const cheapest = new Map<string, number>();
    for (const p of cal) {
      if (!allowed(p.outbound)) continue;
      cheapest.set(p.outbound, Math.min(cheapest.get(p.outbound) ?? Infinity, p.price));
    }
    for (const [d, price] of cheapest) {
      const t = totals.get(d) ?? { sum: 0, n: 0 };
      totals.set(d, { sum: t.sum + price, n: t.n + 1 });
    }
  }
  const nearAnchor = (a: string, b: string) =>
    Math.abs(daysApart(w.anchor, a)) - Math.abs(daysApart(w.anchor, b)) || (a < b ? -1 : 1);
  const best = [...totals].filter(([, t]) => t.n === priced.length)
    .sort(([a, ta], [b, tb]) => ta.sum - tb.sum || nearAnchor(a, b))[0]?.[0];
  if (best) return { out: best, back: addDays(best, w.nights), priced: true };

  const span = daysApart(w.from, w.to);
  const days = Array.from({ length: span + 1 }, (_, i) => addDays(w.from, i)).filter(allowed).sort(nearAnchor);
  const out = days[0] ?? w.anchor;
  return { out, back: addDays(out, w.nights), priced: false };
}

// ── Into the plan's shape ───────────────────────────────────────────────────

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

// Google Flights' own search links carry the search in `tfs`: a small
// protobuf, base64. A `?q=Flights from SEA to DEN…` link only fills in the
// dates and leaves the airports blank; this one opens the results.
//   Info       { 3: repeated Leg; 8: passenger (1 adult); 9: seat (1 economy); 19: trip (1 round trip, 3 multi-city) }
//   Leg        { 2: date "YYYY-MM-DD"; 13: repeated Airport from; 14: repeated Airport to }
//   Airport    { 1: type (1 airport); 2: IATA code }
const varint = (n: number) => { const b: number[] = []; while (n > 127) { b.push((n & 127) | 128); n >>>= 7; } b.push(n); return b; };
const pbBytes = (field: number, bytes: number[]) => [...varint((field << 3) | 2), ...varint(bytes.length), ...bytes];
const pbString = (field: number, text: string) => pbBytes(field, [...new TextEncoder().encode(text)]);
const pbInt = (field: number, n: number) => [...varint(field << 3), ...varint(n)];
const pbAirports = (field: number, list: string) => list.split(",").flatMap(code => pbBytes(field, [...pbInt(1, 1), ...pbString(2, code)]));
const pbLeg = (date: string, from: string, to: string) => pbBytes(3, [...pbString(2, date), ...pbAirports(13, from), ...pbAirports(14, to)]);

/** The Google Flights results page for this search, so the traveler lands on
 *  the same fares and dates and can change them there. */
export function googleFlightsUrl(q: FareQuery, response?: FlightsResponse | null): string {
  if (response?.search_metadata?.google_flights_url) return response.search_metadata.google_flights_url;
  const r = routeOf(q);
  if (!r) return "https://www.google.com/travel/flights";
  const legs = [pbLeg(q.out, r.from, r.arrive), pbLeg(q.back, r.leave ?? r.arrive, r.from)];
  const bytes = [...legs.flat(), ...pbInt(8, 1), ...pbInt(9, 1), ...pbInt(19, r.leave ? 3 : 1)];
  const tfs = btoa(String.fromCharCode(...bytes));
  return `https://www.google.com/travel/flights/search?tfs=${encodeURIComponent(tfs)}&hl=en&gl=us&curr=${q.currency ?? "USD"}`;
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

/** Up to `max` options: the cheapest, the fastest, and Google's top pick or
 *  (when the traveler wants one) the best nonstop first. No itinerary twice. */
export function pickFlightOptions(
  response: FlightsResponse,
  { url, flightDirectness, currency = "USD", max = 3 }: { url: string; flightDirectness?: string; currency?: string; max?: number },
): FlightOption[] {
  const all = [...(response.best_flights ?? []), ...(response.other_flights ?? [])]
    .filter(it => typeof it.price === "number" && it.flights?.length);
  if (!all.length) return [];
  const byPrice = [...all].sort((a, b) => a.price! - b.price!);
  const byTime = [...all].sort((a, b) => (a.total_duration ?? Infinity) - (b.total_duration ?? Infinity));
  const nonstop = byPrice.find(it => stopCount(it) === 0);
  const top = response.best_flights?.[0];

  const picks: [Itinerary | undefined, string][] = flightDirectness === "nonstop"
    ? [[nonstop, "Nonstop"], [byPrice[0], "Best value"], [byTime[0], "Fastest"], [top, "Top pick"]]
    : [[byPrice[0], "Best value"], [byTime[0], "Fastest"], [top, "Top pick"], [nonstop, "Nonstop"]];

  const seen = new Set<Itinerary>();
  const options: FlightOption[] = [];
  for (const [it, badge] of picks) {
    if (!it || seen.has(it) || options.length >= max) continue;
    seen.add(it);
    const option = toOption(it, url, currency, badge);
    if (option) options.push(option);
  }
  // When the cheapest is also the fastest, the next cheapest fill the slots.
  for (const it of byPrice) {
    if (options.length >= max) break;
    if (seen.has(it)) continue;
    seen.add(it);
    const option = toOption(it, url, currency);
    if (option) options.push(option);
  }
  return options;
}

// ── The whole lookup ────────────────────────────────────────────────────────

export type OriginFares = {
  origin: string;
  options: FlightOption[];
  url: string;
  insights?: FlightsResponse["price_insights"];
};

export type LiveFares = {
  outbound: string;
  return: string;
  /** true when the dates were chosen here rather than given by the traveler */
  picked: boolean;
  results: OriginFares[];
  /** Which service answered, and how many requests it took (cost log) */
  provider: FareProvider["id"];
  searches: number;
  searchedAt: string;
};

export type LiveFaresInput = {
  provider: FareProvider;
  apiKey: string;
  origins: string[];
  arriveAt: string[];
  leaveFrom?: string[];
  window: FareWindow;
  flightDirectness?: string;
  currency?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
};

const MAX_ORIGINS = 4;

/** Dates (for a range window, from the price calendar) and then the fares on
 *  them, one search per origin, all origins at once. null when no origin got
 *  a fare: the plan then keeps the flights its research wrote. */
export async function liveFares(input: LiveFaresInput): Promise<LiveFares | null> {
  const origins = input.origins.filter(o => airportIds(o)).slice(0, MAX_ORIGINS);
  if (!origins.length || !codes(input.arriveAt).length) return null;
  const { provider } = input;
  let searches = 0;
  const call = <T>(params: Record<string, string>, timeoutMs: number) => {
    searches++;
    return fetchFareJson<T>(provider, params, input.apiKey, { fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs ?? timeoutMs });
  };

  let out: string, back: string;
  const w = input.window;
  if (w.kind === "fixed") {
    ({ out, back } = w);
  } else {
    // Each origin's calendar, its requests merged. null only when every
    // request for it failed, so one failed chunk costs only its days.
    const calendars = await Promise.all(origins.map(async o => {
      const requests = provider.calendarRequests(o, input.arriveAt, w, { currency: input.currency, today: input.now });
      const bodies = await Promise.all(requests.map(params => call<unknown>(params, 10_000)));
      const answered = bodies.filter(b => b !== null);
      return answered.length ? answered.flatMap(b => provider.calendarPrices(b, w)) : null;
    }));
    ({ out, back } = pickDates(calendars, w));
  }

  // Fewer options each when several origins share the list.
  const perOrigin = origins.length === 1 ? 3 : origins.length === 2 ? 2 : 1;
  const results = await Promise.all(origins.map(async (origin): Promise<OriginFares | null> => {
    const query = { origin, arriveAt: input.arriveAt, leaveFrom: input.leaveFrom, out, back, currency: input.currency };
    const params = provider.searchParams(query);
    if (!params) return null;
    const response = await call<FlightsResponse>(params, provider.searchTimeoutMs);
    if (!response) return null;
    const url = googleFlightsUrl(query, response);
    const options = pickFlightOptions(response, { url, flightDirectness: input.flightDirectness, currency: input.currency, max: perOrigin });
    return options.length ? { origin, options, url, insights: response.price_insights } : null;
  }));

  const found = results.filter((r): r is OriginFares => !!r);
  if (!found.length) {
    console.error(`[fares] ${provider.label}: no fares for ${origins.join(", ")} → ${input.arriveAt.join(",")} ${out}–${back}`);
    return null;
  }
  return {
    outbound: out, return: back, picked: w.kind === "range", results: found, provider: provider.id, searches,
    searchedAt: (input.now ?? new Date()).toISOString(),
  };
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const shortDay = (iso: string) => `${DAY_NAMES[weekday(iso)]}, ${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

/** "Tue, Mar 10 – Tue, Mar 16, 2027" */
export function dateRangeLabel(out: string, back: string): string {
  const sameYear = out.slice(0, 4) === back.slice(0, 4);
  return `${shortDay(out)}${sameYear ? "" : `, ${out.slice(0, 4)}`} – ${shortDay(back)}, ${back.slice(0, 4)}`;
}

/** The fares as a block for the budget pass, so the Flights line is priced
 *  from them. "" when there are none. */
export function faresForPrompt(fares: LiveFares | null): string {
  if (!fares?.results.length) return "";
  const lines = [
    "### LIVE FARES (Google Flights, per person, round trip, searched just now)",
    `Dates: ${dateRangeLabel(fares.outbound, fares.return)}${fares.picked ? " — the cheapest in the traveler's window for this trip's length" : ""}.`,
    "These are real fares. Price the Flights budget line from them and do not invent other flight prices.",
  ];
  for (const r of fares.results) {
    lines.push(`From ${r.origin}:`);
    for (const o of r.options) lines.push(`- ${o.badge}: ${o.price} · ${o.description} · ${o.stops}${o.departureTime ? ` · departs ${o.departureTime}` : ""}`);
    const range = r.insights?.typical_price_range;
    if (r.insights?.price_level && range?.length === 2) {
      lines.push(`- Google rates these prices ${r.insights.price_level}; typical is $${range[0]}–$${range[1]}.`);
    }
  }
  return lines.join("\n");
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Put the fares in a finished plan's tail: the flight options, the dates
 *  they are for, and — when the dates were picked here — the plan's
 *  recommended dates and the flight booking link, so every part of the page
 *  points at the same days. */
export function applyLiveFares(tail: Obj, fares: LiveFares): void {
  const range = dateRangeLabel(fares.outbound, fares.return);
  const firstUrl = fares.results[0].url;
  tail.flights = {
    skip: false,
    context: fares.picked
      ? `Cheapest dates for this trip's length in your window: ${range}. Live Google Flights fares, per person, round trip. Open one to change the dates.`
      : `Live Google Flights fares for ${range}, per person, round trip.`,
    options: fares.results.flatMap(r => r.options),
    dates: { outbound: fares.outbound, return: fares.return, picked: fares.picked },
    searchedAt: fares.searchedAt,
  };
  if (fares.picked && isObj(tail.summary)) tail.summary.recommendedDates = range;
  if (Array.isArray(tail.bookingChecklist)) {
    for (const item of tail.bookingChecklist) {
      if (isObj(item) && /\bflights?\b/i.test(String(item.item ?? ""))) item.url = firstUrl;
    }
  }
}
