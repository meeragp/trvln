// The trip request as the form sends it, and the plain-language descriptions
// of it that both the research and the itinerary prompt are built from.
// Shared by generate-itinerary and research-trip so the two describe a trip
// in exactly the same words.
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { groupPlanningNotes, GROUP_SIZE_MAX, type Party, partyFor, stayBudgetFor, travelersLabelFor } from "./party.ts";
import { calendarDay, dayLabel } from "./commitments.ts";

export const PreferencesSchema = z.object({
  media: z.array(z.object({
    type: z.enum(['image', 'video']),
    preview: z.string().max(10000).optional(),
    url: z.string().max(1000).optional(), // Public URL from storage
    name: z.string().max(200).optional(),
  })).max(10).default([]),
  cities: z.array(z.string().max(100)).max(20).default([]),
  budgetAccommodation: z.number().min(0).max(100).default(50),
  budgetFlight: z.number().min(0).max(100).default(50),
  dateFlexibility: z.string().max(50).default('anytime'),
  startDate: z.string().max(50).optional(),
  endDate: z.string().max(50).optional(),
  flexibleDays: z.number().min(1).max(14).optional(), // ± days flexibility when using exact dates
  targetMonth: z.string().max(50).default(''),
  durationFlexibility: z.string().max(50).default('1-week'),
  durationDays: z.number().min(1).max(90).default(7),
  noFlight: z.boolean().default(false),
  departureCity: z.string().max(100).default(''),
  flightDirectness: z.string().max(50).default('short-layover'),
  atmosphere: z.array(z.string().max(50)).max(10).default([]),
  adventureLevel: z.string().max(50).default('active'),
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
  travelersLabel: string;
  /** How a group changes the plan, as prompt lines; empty for solo and couple. */
  groupNotes: string;
};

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
        durationContext = "2-3 day weekend trip";
        break;
      case "long-weekend":
        durationContext = "4-5 day long weekend";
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
  const guidedLabel = guidedLabels[guidedPreference as string] || 'No preference';

  // Who is travelling, and how many, changes rooms, pace and where dinner makes sense
  const travelersLabel = travelersLabelFor(travelers, groupSize);
  const groupNotes = groupPlanningNotes(party);

  return { budgetInfo, flightBudget, durationContext, dateContext, guidedLabel, travelersLabel, groupNotes };
}
