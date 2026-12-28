// The trip request as the form sends it, and the plain-language descriptions
// of it that both the research and the itinerary prompt are built from.
// Shared by generate-itinerary and research-trip so the two describe a trip
// in exactly the same words.
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { groupPlanningNotes, GROUP_SIZE_MAX, type Party, partyFor, stayBudgetFor, travelersLabelFor } from "./party.ts";
import { adventureLabelFor } from "./activityLevel.ts";
import { calendarDay, dayLabel } from "./commitments.ts";

export const PreferencesSchema = z.object({
  media: z.array(z.object({
    type: z.enum(['image', 'video']),
    preview: z.string().max(10000).optional(),
    url: z.string().max(1000).optional(), // Public URL from storage
    name: z.string().max(200).optional(),
    caption: z.string().max(5000).optional(), // An imported post's (see savedPosts.ts)
  })).max(10).default([]),
  cities: z.array(z.string().max(100)).max(20).default([]),
  // Where an event they are attending is, when the rest of the trip is open
  // (see eventPlace.ts). Never one of the cities.
  eventPlace: z.string().max(100).optional(),
  budgetAccommodation: z.number().min(0).max(100).default(50),
  budgetFlight: z.number().min(0).max(100).default(50),
  // false when the traveler never gave that budget: the slider then holds only
  // its starting point. Missing (older clients and saved trips) counts as set.
  stayBudgetSet: z.boolean().optional(),
  flightBudgetSet: z.boolean().optional(),
  dateFlexibility: z.string().max(50).default('anytime'),
  startDate: z.string().max(50).optional(),
  endDate: z.string().max(50).optional(),
  flexibleDays: z.number().min(1).max(14).optional(), // ± days flexibility when using exact dates
  targetMonth: z.string().max(50).default(''),
  durationFlexibility: z.string().max(50).default('1-week'),
  durationDays: z.number().min(1).max(90).default(7),
  noFlight: z.boolean().default(false),
  departureCity: z.string().max(100).default('').transform(departureOf),
  // Where the rest of the party flies from, when not everyone leaves from
  // departureCity. Empty for a trip with one starting point.
  extraDepartures: z.array(z.string().max(100).transform(departureOf)).max(8).default([]),
  flightDirectness: z.string().max(50).default('short-layover'),
  atmosphere: z.array(z.string().max(50)).max(10).default([]),
  adventureLevel: z.string().max(50).default('active'),
  // How hard an 'active' trip's activities should be (see activityLevel.ts)
  activityLevel: z.string().max(50).optional(),
  guidedPreference: z.string().max(50).default('some-guided'),
  foodDrink: z.array(z.string().max(50)).max(10).default([]),
  interests: z.array(z.string().max(50)).max(20).default([]),
  additionalNotes: z.string().max(5000).default(''),
  // Who is travelling: 'solo' | 'couple' | 'friends' | 'family', or '' when not said
  travelers: z.string().max(50).default(''),
  // Head count for friends and family; ignored for solo and couple
  groupSize: z.number().int().min(1).max(GROUP_SIZE_MAX).optional(),
});

export type TripPreferences = z.infer<typeof PreferencesSchema>;

export type BudgetInfo = { label: string; accommodation: string; daily: string };

// Derived, human-readable descriptions of the request. Every prompt and query
// that mentions budget, dates or duration reads these rather than the raw
// form values.
export type TripContext = {
  budgetInfo: BudgetInfo;
  flightBudget: string;
  durationContext: string;
  dateContext: string;
  guidedLabel: string;
  /** Adventure level, with how hard the activities should be; empty if none. */
  adventureLabel: string;
  travelersLabel: string;
  /** How a group changes the plan, as prompt lines; empty for solo and couple. */
  groupNotes: string;
  /** Whether the traveler gave each budget (see isBudgetSet). */
  stayBudgetSet: boolean;
  flightBudgetSet: boolean;
  /** Every airport the party flies from, the main one first. */
  origins: string[];
  /** What flying in from several places changes, as prompt lines; empty for one. */
  originsNotes: string;
};

/** A budget counts as set unless the request says it was not. Requests from
 *  before the flag existed always carried a budget the traveler saw. */
export const isBudgetSet = (flag?: boolean | null): boolean => flag !== false;

/** Said wherever a budget would otherwise be quoted, when the traveler gave none. */
export const NO_BUDGET_RULE = `The traveler did not set a budget. Aim for good mid-range value, and never mention a budget, a limit, a cap, "your budget" or "within budget" anywhere: there is no number of theirs to quote.`;

/** The stay budget as a prompt line's value, or that none was set. */
export const stayBudgetText = (budgetInfo: BudgetInfo, set: boolean): string =>
  set
    ? `${budgetInfo.label} (${budgetInfo.accommodation}, ~${budgetInfo.daily} total daily)`
    : `Not set by the traveler. Aim for good-value mid-range stays (roughly ${budgetInfo.accommodation} as a private guide, never to be quoted).`;

/** The flight budget as a prompt line's value, or that none was set. */
export const flightBudgetText = (flightBudget: string, set: boolean): string =>
  set
    ? `${flightBudget} round trip, per person`
    : "Not set by the traveler. Look for good-value fares; never quote a flight budget.";

// The airport picker once stored the San Francisco Bay Area as SFB, which is
// Orlando Sanford's code: research and fares would have flown from Florida.
// Mirrors LEGACY_VALUES in src/components/AirportSelector.tsx.
const LEGACY_DEPARTURES: Record<string, string> = { SFB: "San Francisco Bay Area (SFO, OAK, SJC)" };

/** A departure as the planner should read it: an old picker code made current. */
export function departureOf(raw?: string | null): string {
  const d = typeof raw === "string" ? raw.trim() : "";
  return LEGACY_DEPARTURES[d.toUpperCase()] ?? d;
}

/** Every airport the party leaves from: the main one first, blanks and
 *  repeats dropped. */
export function originsOf(departureCity?: string | null, extraDepartures?: readonly string[] | null): string[] {
  const out: string[] = [];
  for (const raw of [departureCity ?? "", ...(extraDepartures ?? [])]) {
    const d = departureOf(raw);
    if (d && !out.some((o) => o.toLowerCase() === d.toLowerCase())) out.push(d);
  }
  return out;
}

/** The "Departing from" prompt line, or "" when no airport was given. */
export function departureLineFor(origins: string[]): string {
  if (origins.length === 0) return "";
  if (origins.length === 1) return `- Departing from: ${origins[0]}`;
  return `- Departing from several places (the party is not all flying from one airport): ${origins.join("; ")}`;
}

/** What a planner has to do when the party flies in from several airports. */
export function originsPlanningNotes(origins: string[]): string {
  if (origins.length < 2) return "";
  return [
    `The party flies in from ${origins.length} different places: ${origins.join("; ")}. Plan for all of them:`,
    `- Destination: it must be reasonable to reach from every one of these airports, not just the first. Weigh total travel time and fares across all of them.`,
    `- Flights: give at least one flight option from each origin, and say in its route which origin it is for. Price the Flights budget line as the range across the origins, per person, and name the cheapest and dearest origin in its description.`,
    `- Day 1: arrivals may land hours apart. Make the first afternoon and evening easy to join late, and say where everyone meets. The last day likewise allows for departures home at different times.`,
  ].join("\n");
}

// The budget sliders store a 0-100 position. Each quarter of the track spans
// one tier and prices grow geometrically inside it. Mirrors
// src/lib/budgetScale.ts; keep the two in sync.
const STAY_ANCHORS = [20, 50, 100, 200, 500];
const FLIGHT_ANCHORS = [100, 300, 600, 1000, 2500];

const interpolate = (value: number, anchors: number[]): number => {
  const v = Math.min(100, Math.max(0, value));
  const segment = Math.min(anchors.length - 2, Math.floor(v / 25));
  const t = (v - segment * 25) / 25;
  const lo = anchors[segment];
  const hi = anchors[segment + 1];
  return lo * Math.pow(hi / lo, t);
};

const roundPrice = (amount: number): number => {
  const unit = amount < 100 ? 5 : amount < 300 ? 10 : amount < 1000 ? 25 : 50;
  return Math.round(amount / unit) * unit;
};

const dollars = (amount: number) => `$${amount.toLocaleString("en-US")}`;

// A range about 15% either side of the slider's price, so the planner aims at
// what the traveler picked rather than the whole tier. `high` is null at the
// top of the track, which is open-ended.
const priceRange = (value: number, anchors: number[]): { low: number; high: number | null } => {
  const target = interpolate(value, anchors);
  if (value >= 100) return { low: roundPrice(target), high: null };
  const low = roundPrice(target * 0.85);
  return { low, high: Math.max(roundPrice(target * 1.15), low + 5) };
};

// The stay budget is an approximate rate per person per night, with the total
// for the party when it is known; the daily spend is per person too.
export const getBudgetLabel = (value = 50, party: Party | null = null): BudgetInfo => {
  const { low, high } = priceRange(value, STAY_ANCHORS);
  const daily = value <= 25 ? "$50-80/day" : value <= 50 ? "$100-150/day" : value <= 75 ? "$200-300/day" : "$400+/day";
  const label = value <= 25 ? "Budget" : value <= 50 ? "Moderate" : value <= 75 ? "Comfortable" : "Luxury";
  return { label, accommodation: stayBudgetFor(low, high, party), daily: `${daily} per person` };
};

export const getFlightBudget = (value = 50): string => {
  const { low, high } = priceRange(value, FLIGHT_ANCHORS);
  return high === null ? `${dollars(low)}+` : `${dollars(low)}-${dollars(high)}`;
};

export function describeTrip(preferences: TripPreferences): TripContext {
  const {
    budgetAccommodation,
    budgetFlight,
    dateFlexibility,
    startDate,
    endDate,
    flexibleDays,
    targetMonth,
    durationFlexibility,
    durationDays,
    guidedPreference,
    travelers,
    groupSize,
  } = preferences;
  const party = partyFor(travelers, groupSize);

  // Build budget context
  const budgetInfo = getBudgetLabel(budgetAccommodation, party);
  const flightBudget = getFlightBudget(budgetFlight);

  // Build duration context
  const computeInclusiveDays = (startISO?: string, endISO?: string) => {
    if (!startISO || !endISO) return null;
    // Calendar days, not elapsed time: a Date the client sends is local
    // midnight, and a span across a clock change is an hour short of whole days.
    const start = calendarDay(startISO);
    const end = calendarDay(endISO);
    if (!start || !end) return null;
    const diffDays = Math.round((Date.parse(end) - Date.parse(start)) / (1000 * 60 * 60 * 24));
    return diffDays + 1; // inclusive
  };

  let durationContext = "";

  // If user chose exact dates, calculate base duration and apply flexibility
  if (dateFlexibility === "strict") {
    const daysFromDates = computeInclusiveDays(startDate, endDate);
    if (daysFromDates) {
      if (flexibleDays && flexibleDays > 0) {
        // User has exact dates but with ± N days flexibility
        const minDays = Math.max(1, daysFromDates - flexibleDays);
        const maxDays = daysFromDates + flexibleDays;
        durationContext = `${minDays}-${maxDays} days (base: ${daysFromDates} days, ±${flexibleDays} days flexible)`;
      } else {
        durationContext = `exactly ${daysFromDates} days`;
      }
    } else {
      durationContext = "dates provided but duration unclear";
    }
  } else {
    switch (durationFlexibility) {
      case "weekend":
        durationContext = "a weekend trip: Friday to Sunday (3 days, 2 nights). Day 1 is the Friday, arriving after travel; the last day is the Sunday, heading home that evening";
        break;
      case "long-weekend":
        durationContext = "a long weekend: 4 days around a weekend, Friday to Monday or Thursday to Sunday (3 nights)";
        break;
      case "1-week":
        durationContext = "7 day trip";
        break;
      case "2-weeks":
        durationContext = "14 day trip";
        break;
      case "strict":
        durationContext = `exactly ${durationDays} days`;
        break;
      case "flexible-days":
        durationContext = `approximately ${durationDays} days (±2 days flexible)`;
        break;
      default:
        durationContext = "flexible duration - suggest optimal length";
    }
  }

  // Build date context. Dates are written as the calendar day with its
  // weekday — the raw value is a UTC timestamp of the traveler's local
  // midnight, which reads as the day before for anyone east of UTC.
  const shown = (d: unknown) => {
    const day = calendarDay(d);
    return day ? `${dayLabel(day)}, ${day.slice(0, 4)} (${day})` : String(d);
  };
  let dateContext = "";
  switch (dateFlexibility) {
    case "strict":
      if (startDate && endDate) {
        if (flexibleDays && flexibleDays > 0) {
          // Exact dates with flexibility - AI can extend trip by ± N days on either end
          // Day 1 stays on the start date: flights, stays and the trip
          // calendar are all dated from it. The flexibility is in the length.
          dateContext = `Target dates: ${shown(startDate)} to ${shown(endDate)}. Day 1 is ${shown(startDate)}; the trip may end up to ${flexibleDays} days earlier or later if it improves the trip. Choose what works best for the destination and activities.`;
        } else {
          dateContext = `Fixed dates: ${shown(startDate)} to ${shown(endDate)}`;
        }
      } else {
        dateContext = "Specific dates (not provided)";
      }
      break;
    case "flexible-days":
      dateContext = startDate ? `Around ${shown(startDate)} (±few days flexible)` : "Flexible around specific dates";
      break;
    case "month":
      dateContext = targetMonth ? `Target: ${targetMonth}` : "Specific month/season";
      break;
    default:
      dateContext = "Anytime - recommend best time to visit";
  }

  // Build vibe context
  const guidedLabels: Record<string, string> = {
    'fully-guided': 'Prefer guided tours and organized activities',
    'some-guided': 'Mix of guided activities and self-exploration',
    'self-guided': 'Self-guided only - no guided tours, DIY everything'
  };
  const adventureLabel = adventureLabelFor(preferences.adventureLevel, preferences.activityLevel);
  const guidedLabel = guidedLabels[guidedPreference as string] || 'No preference';

  // Who is travelling, and how many, changes rooms, pace and where dinner makes sense
  const travelersLabel = travelersLabelFor(travelers, groupSize);
  const groupNotes = groupPlanningNotes(party);

  const origins = originsOf(preferences.departureCity, preferences.extraDepartures);

  return {
    budgetInfo, flightBudget, durationContext, dateContext, guidedLabel, adventureLabel, travelersLabel, groupNotes,
    stayBudgetSet: isBudgetSet(preferences.stayBudgetSet),
    flightBudgetSet: isBudgetSet(preferences.flightBudgetSet),
    origins,
    originsNotes: preferences.noFlight ? "" : originsPlanningNotes(origins),
  };
}
