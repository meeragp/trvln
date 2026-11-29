// The practical trip details read from what a traveler wrote (or what their
// videos say on screen): when, how long, how much, who's going. The model is
// asked for ids from the same option lists the Logistics and Vibe steps show,
// and this keeps only values that are really on those lists, so a made-up or
// misspelled value can never reach the form.

export const LOGISTICS_OPTIONS = {
  duration: ["weekend", "long-weekend", "1-week", "2-weeks"],
  tier: ["budget", "moderate", "comfortable", "luxury"],
  flightDirectness: ["nonstop", "short-layover", "long-layover"],
  travelers: ["solo", "couple", "friends", "family"],
  guidedPreference: ["fully-guided", "some-guided", "self-guided"],
} as const;

// The head count a group can have, matching _shared/party.ts
const GROUP_MIN = 2;
const GROUP_MAX = 20;

export type TripWhen =
  | { month: string }
  | { start: string; end: string };

export interface InferredLogistics {
  when: TripWhen | null;
  /** A preset id from LOGISTICS_OPTIONS.duration, or a number of days */
  duration: string | number | null;
  stayTier: string | null;
  flightTier: string | null;
  /** A stated amount in US dollars per person per night */
  stayPerNight: number | null;
  /** A stated round-trip fare in US dollars per person */
  flightFare: number | null;
  /** Only ever true: not saying "no flight" is not the same as wanting one */
  noFlight: true | null;
  /** An IATA airport or metro code, e.g. "JFK" or "NYC" */
  departureAirport: string | null;
  flightDirectness: string | null;
  travelers: string | null;
  /** Everyone going, for a group of friends or a family */
  groupSize: number | null;
  guidedPreference: string | null;
}

/** The JSON shape the model is asked to return for `logistics`. Shared so the
 *  notes reader and the media reader describe it in the same words. */
export const LOGISTICS_PROMPT_SHAPE = `{
    "month": "<when they want to go, as a month, range or season, e.g. \\"February\\", \\"Late March – April\\", \\"Christmas week\\"> or null",
    "startDate": "<YYYY-MM-DD, only for exact dates they gave> or null",
    "endDate": "<YYYY-MM-DD> or null",
    "duration": ${LOGISTICS_OPTIONS.duration.map((d) => `"${d}"`).join(" | ")} | <a whole number of days> | null,
    "stayTier": ${LOGISTICS_OPTIONS.tier.map((d) => `"${d}"`).join(" | ")} | null,
    "flightTier": ${LOGISTICS_OPTIONS.tier.map((d) => `"${d}"`).join(" | ")} | null,
    "stayPerNight": <US dollars per person per night, only when they give an amount> | null,
    "flightFare": <US dollars per person for the round trip, only when they give an amount> | null,
    "noFlight": true | null,
    "departureAirport": "<3-letter IATA airport or metro code they are leaving from, e.g. \\"JFK\\" or \\"NYC\\"> or null",
    "flightDirectness": ${LOGISTICS_OPTIONS.flightDirectness.map((d) => `"${d}"`).join(" | ")} | null,
    "travelers": ${LOGISTICS_OPTIONS.travelers.map((d) => `"${d}"`).join(" | ")} | null,
    "groupSize": <how many people are going in all, counting the traveler, e.g. 6 for "six of us"> | null,
    "guidedPreference": ${LOGISTICS_OPTIONS.guidedPreference.map((d) => `"${d}"`).join(" | ")} | null
  }`;

const oneOf = (value: unknown, allowed: readonly string[]): string | null =>
  typeof value === "string" && allowed.includes(value) ? value : null;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const parseDay = (value: unknown): number | null => {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return null;
  const t = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls 2026-02-31 over to March; a real date round-trips
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== value ? null : t;
};

/** Exact dates survive only when both ends are real, in order, not already
 *  past and no longer than two months: anything else is a misread. */
function readDates(start: unknown, end: unknown, today: string): { start: string; end: string } | null {
  const s = parseDay(start);
  const e = parseDay(end);
  const t = parseDay(today);
  if (s === null || e === null || e < s || (e - s) / DAY_MS > 60) return null;
  if (t !== null && s < t) return null;
  return { start: start as string, end: end as string };
}

// An amount within reach of the slider's track, as a whole number of dollars
function readAmount(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "string" ? Number(value.replace(/[$,\s]/g, "")) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : null;
}

function readGroupSize(value: unknown): number | null {
  const n = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= GROUP_MIN && n <= GROUP_MAX ? n : null;
}

function readDuration(value: unknown): string | number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 60) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return readDuration(Number(value.trim()));
  return oneOf(value, LOGISTICS_OPTIONS.duration);
}

/** Null when the model gave nothing usable. `today` (YYYY-MM-DD) rules out
 *  exact dates that have already passed. */
export function sanitizeLogistics(raw: unknown, today: string): InferredLogistics | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  const dates = readDates(r.startDate, r.endDate, today);
  const month = typeof r.month === "string" ? r.month.trim().slice(0, 40) : "";
  const airport = typeof r.departureAirport === "string" ? r.departureAirport.trim().toUpperCase() : "";

  const logistics: InferredLogistics = {
    when: dates ?? (month ? { month } : null),
    duration: readDuration(r.duration),
    stayTier: oneOf(r.stayTier, LOGISTICS_OPTIONS.tier),
    flightTier: oneOf(r.flightTier, LOGISTICS_OPTIONS.tier),
    stayPerNight: readAmount(r.stayPerNight, 5, 5000),
    flightFare: readAmount(r.flightFare, 30, 20000),
    noFlight: r.noFlight === true ? true : null,
    departureAirport: /^[A-Z]{3}$/.test(airport) ? airport : null,
    flightDirectness: oneOf(r.flightDirectness, LOGISTICS_OPTIONS.flightDirectness),
    travelers: oneOf(r.travelers, LOGISTICS_OPTIONS.travelers),
    // A head count only means something for a group: solo is one, a couple two
    groupSize: r.travelers === "solo" || r.travelers === "couple" ? null : readGroupSize(r.groupSize),
    guidedPreference: oneOf(r.guidedPreference, LOGISTICS_OPTIONS.guidedPreference),
  };
  return Object.values(logistics).every((v) => v === null) ? null : logistics;
}

/** What footage can honestly tell us: when (a seasonal event or on-screen
 *  text) and how long (an on-screen "3 days in…"). Budget, flights and
 *  company describe the creator's trip, not the viewer's, so they are dropped. */
export function mediaLogistics(logistics: InferredLogistics | null): InferredLogistics | null {
  if (!logistics || (!logistics.when && logistics.duration === null)) return null;
  return {
    when: logistics.when,
    duration: logistics.duration,
    stayTier: null,
    flightTier: null,
    stayPerNight: null,
    flightFare: null,
    noFlight: null,
    departureAirport: null,
    flightDirectness: null,
    travelers: null,
    groupSize: null,
    guidedPreference: null,
  };
}

/** The caller's local date when it sent a sane one, else the server's (UTC). */
export function resolveToday(value: unknown): string {
  return typeof value === "string" && parseDay(value) !== null ? value : new Date().toISOString().slice(0, 10);
}
