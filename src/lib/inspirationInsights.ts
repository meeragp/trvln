// What the app read from a traveler's inspiration: the photos and videos they
// added and the words they typed. Beyond place names it reads the style of
// trip (the Vibe step) and the practical details (the Logistics step), and
// pre-fills both, so the traveler corrects a guess instead of answering every
// question from blank.
import type { TripPreferences } from "@/components/TripInputForm";
import type { ActivityLevel } from "@/lib/activityLevel";
import { flightPosition, stayPosition } from "@/lib/budgetScale";

export interface InferredVibe {
  summary: string;
  atmosphere: string[];
  adventureLevel: string | null;
  /** How hard the activities should be, for an active trip */
  activityLevel?: string | null;
  foodDrink: string[];
  interests: string[];
}

export type TripWhen = { month: string } | { start: string; end: string };

/** Mirrors InferredLogistics in supabase/functions/_shared/logistics.ts */
export interface InferredLogistics {
  when: TripWhen | null;
  /** A duration preset id, or a number of days */
  duration: string | number | null;
  stayTier: string | null;
  flightTier: string | null;
  /** A stated amount in US dollars: per person per night for the stay, per
   *  person round trip for flights. Wins over the tier when both are given. */
  stayPerNight?: number | null;
  flightFare?: number | null;
  noFlight: true | null;
  departureAirport: string | null;
  flightDirectness: string | null;
  travelers: string | null;
  /** Everyone going, for a group of friends or a family */
  groupSize?: number | null;
  guidedPreference: string | null;
}

/** Everything read from one source (the media, or the notes). */
export interface TripReading {
  vibe: InferredVibe | null;
  logistics: InferredLogistics | null;
}

export interface DestinationHints {
  bestTime: { label: string; why: string } | null;
  valueTime: { label: string; why: string } | null;
  stay: { budget: string; moderate: string; comfortable: string; luxury: string } | null;
}

// The form fields a reading can fill in
export const INFERABLE_FIELDS = [
  'dateFlexibility', 'targetMonth', 'startDate', 'endDate', 'durationFlexibility', 'durationDays',
  'budgetAccommodation', 'budgetFlight', 'noFlight', 'departureCity', 'flightDirectness',
  'travelers', 'groupSize', 'guidedPreference', 'atmosphere', 'adventureLevel', 'activityLevel', 'foodDrink', 'interests',
] as const satisfies readonly (keyof TripPreferences)[];

export type InferableField = typeof INFERABLE_FIELDS[number];
export type InferredFields = Partial<Pick<TripPreferences, InferableField>>;

// Who is going (and how many) is asked on the Logistics step, next to the
// stay it sizes, so it counts there.
export const VIBE_FIELDS = ['atmosphere', 'adventureLevel', 'activityLevel', 'guidedPreference', 'foodDrink', 'interests'] as const;
export const LOGISTICS_FIELDS = INFERABLE_FIELDS.filter(f => !(VIBE_FIELDS as readonly string[]).includes(f));

// Fields that are never put back when a reading stops mentioning them. The
// departure airport may have been remembered from the last trip, and putting
// "nothing" back in its place would lose that.
const NO_REVERT: ReadonlySet<InferableField> = new Set(['departureCity']);

// Slider positions for a tier named in words: the middle of that tier's
// quarter of the track (Moderate is 25–50, so about $70 a night for a stay)
// Where a tier named only in words lands on the slider. Mid-band, except
// "budget": the middle of the cheapest band is about $30 a night and $180
// flights, which almost nothing costs, so it sits near the top of its band
// instead (about $45 a night, $260 flights).
const TIER_VALUE: Record<string, number> = { budget: 22, moderate: 38, comfortable: 63, luxury: 88 };

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** Combine two vibe readings. The later summary and adventure level win;
 *  the lists add up. */
export function mergeVibes(prev: InferredVibe | null, next: InferredVibe | null): InferredVibe | null {
  if (!next) return prev;
  if (!prev) return next;
  return {
    summary: next.summary || prev.summary,
    atmosphere: union(prev.atmosphere, next.atmosphere),
    adventureLevel: next.adventureLevel ?? prev.adventureLevel,
    activityLevel: next.activityLevel ?? prev.activityLevel,
    foodDrink: union(prev.foodDrink, next.foodDrink),
    interests: union(prev.interests, next.interests),
  };
}

/** Combine two logistics readings, field by field: the later one wins
 *  wherever it says anything. */
export function mergeLogistics(prev: InferredLogistics | null, next: InferredLogistics | null): InferredLogistics | null {
  if (!next) return prev;
  if (!prev) return next;
  const merged = { ...prev };
  for (const key of Object.keys(next) as (keyof InferredLogistics)[]) {
    if (next[key] !== null) (merged as Record<string, unknown>)[key] = next[key];
  }
  return merged;
}

/** Combine readings. Pass them oldest or weakest first: each video is read as
 *  it arrives, and what the traveler wrote outranks what a video shows. */
export function mergeReadings(...readings: (TripReading | null | undefined)[]): TripReading | null {
  let out: TripReading | null = null;
  for (const r of readings) {
    if (!r || (!r.vibe && !r.logistics)) continue;
    out = out
      ? { vibe: mergeVibes(out.vibe, r.vibe), logistics: mergeLogistics(out.logistics, r.logistics) }
      : r;
  }
  return out;
}

// "2026-12-20" as local midnight, which is what the date picker produces
const localDay = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** The form values a reading asks for. When the reading says nothing about
 *  when, the destination's best time to go stands in. */
export function readingTargets(
  reading: TripReading | null,
  bestTime?: { label: string } | null,
): InferredFields {
  const t: InferredFields = {};
  const l = reading?.logistics;
  const v = reading?.vibe;

  const when = l?.when;
  if (when && 'start' in when) {
    const start = localDay(when.start);
    const end = localDay(when.end);
    t.dateFlexibility = 'strict';
    t.startDate = start;
    t.endDate = end;
    t.durationFlexibility = 'strict';
    t.durationDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  } else {
    const month = when && 'month' in when ? when.month : bestTime?.label;
    if (month) {
      t.dateFlexibility = 'month';
      t.targetMonth = month;
    }
    const d = l?.duration;
    if (d === 7 || d === '1-week') t.durationFlexibility = '1-week';
    else if (d === 14 || d === '2-weeks') t.durationFlexibility = '2-weeks';
    else if (d === 'weekend' || d === 'long-weekend') t.durationFlexibility = d;
    else if (typeof d === 'number') {
      t.durationFlexibility = 'strict';
      t.durationDays = d;
    }
  }

  if (l?.stayPerNight) t.budgetAccommodation = stayPosition(l.stayPerNight);
  else if (l?.stayTier && l.stayTier in TIER_VALUE) t.budgetAccommodation = TIER_VALUE[l.stayTier];
  if (l?.flightFare) t.budgetFlight = flightPosition(l.flightFare);
  else if (l?.flightTier && l.flightTier in TIER_VALUE) t.budgetFlight = TIER_VALUE[l.flightTier];
  if (l?.noFlight) t.noFlight = true;
  if (l?.departureAirport) t.departureCity = l.departureAirport;
  if (l?.flightDirectness) t.flightDirectness = l.flightDirectness as TripPreferences['flightDirectness'];
  if (l?.travelers) t.travelers = l.travelers as TripPreferences['travelers'];
  if (l?.groupSize) t.groupSize = l.groupSize;
  if (l?.guidedPreference) t.guidedPreference = l.guidedPreference as TripPreferences['guidedPreference'];

  if (v?.atmosphere.length) t.atmosphere = v.atmosphere;
  if (v?.adventureLevel) t.adventureLevel = v.adventureLevel;
  // How hard only means something on an active trip, so a level read from a
  // video is dropped when their own words make the trip a relaxed one
  if (v?.activityLevel && (!v.adventureLevel || v.adventureLevel === 'active')) {
    t.activityLevel = v.activityLevel as ActivityLevel;
  }
  if (v?.foodDrink.length) t.foodDrink = v.foodDrink;
  if (v?.interests.length) t.interests = v.interests;
  return t;
}

const isBlank = (v: unknown) => v === undefined || v === null || v === '';

/** Equal as form values: dates by day, lists by membership. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isBlank(a) && isBlank(b)) return true;
  if (a instanceof Date || b instanceof Date) {
    const ta = a instanceof Date ? a.getTime() : typeof a === 'string' ? Date.parse(a) : NaN;
    const tb = b instanceof Date ? b.getTime() : typeof b === 'string' ? Date.parse(b) : NaN;
    return ta === tb;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every(x => b.includes(x));
  }
  return a === b;
}

/** Which inferable fields differ between two versions of the preferences. */
export function changedFields(prev: Partial<TripPreferences>, next: Partial<TripPreferences>): InferableField[] {
  return INFERABLE_FIELDS.filter(f => !sameValue(prev[f], next[f]));
}

export interface FillState {
  /** Fields the traveler set themselves: never filled again */
  touched: ReadonlySet<string>;
  /** The value the app last put in each field it filled */
  auto: InferredFields;
  /** Values other automation put in (the airport remembered from the last
   *  trip): a reading may replace them, and they are not marked as read */
  presets?: InferredFields;
}

/** Fill the form from a reading without overriding the traveler.
 *
 *  A field is the app's to fill while the traveler hasn't touched it and it
 *  still holds either its default or the value the app last put there. Such a
 *  field follows the reading: it takes the newest value, and goes back to its
 *  default when the reading stops mentioning it (say the traveler deletes "in
 *  March" from their notes). Anything else stays as the traveler left it.
 *
 *  Returns the fields that change and the new record of what the app filled. */
export function fillFromReading(
  prefs: TripPreferences,
  targets: InferredFields,
  defaults: TripPreferences,
  state: FillState,
): { updates: InferredFields; auto: InferredFields } {
  const updates: Record<string, unknown> = {};
  const auto: Record<string, unknown> = { ...state.auto };
  const fields = new Set([...Object.keys(targets), ...Object.keys(state.auto)]) as Set<InferableField>;

  for (const f of fields) {
    if (state.touched.has(f)) { delete auto[f]; continue; }
    const current = prefs[f];
    const ours = sameValue(current, defaults[f])
      || (f in state.auto && sameValue(current, state.auto[f]))
      || (!!state.presets && f in state.presets && sameValue(current, state.presets[f]));
    if (!ours) { delete auto[f]; continue; }
    if (f in targets) {
      if (!sameValue(current, targets[f])) updates[f] = targets[f];
      auto[f] = targets[f];
    } else if (!NO_REVERT.has(f)) {
      if (!sameValue(current, defaults[f])) updates[f] = defaults[f];
      delete auto[f];
    }
  }
  return { updates: updates as InferredFields, auto: auto as InferredFields };
}

/** Whether a field currently shows a value the app filled in, so the form
 *  can mark it. For lists, pass the option id to ask about one choice. */
export function isInferred(
  prefs: TripPreferences,
  inferred: InferredFields | null | undefined,
  field: InferableField,
  option?: string,
): boolean {
  if (!inferred || !(field in inferred)) return false;
  const value = inferred[field];
  if (option !== undefined && Array.isArray(value)) {
    const chosen = prefs[field];
    return value.includes(option) && Array.isArray(chosen) && chosen.includes(option);
  }
  return sameValue(prefs[field], value);
}

/** How many of the given fields' current choices match the reading: the
 *  number the Vibe step quotes ("3 of these came from your video"). A list
 *  counts each matching choice. */
export function countInferred(
  prefs: TripPreferences,
  inferred: InferredFields | null | undefined,
  fields: readonly InferableField[],
): number {
  if (!inferred) return 0;
  return fields.reduce((n, f) => {
    const value = inferred[f];
    if (value === undefined) return n;
    if (Array.isArray(value)) {
      const chosen = prefs[f];
      return n + (Array.isArray(chosen) ? chosen.filter(id => value.includes(id)).length : 0);
    }
    return n + (sameValue(prefs[f], value) ? 1 : 0);
  }, 0);
}

/** Add the places a notes reading found, and take back the ones an earlier
 *  reading of the notes added that the notes no longer mention. Places that
 *  came from media or were typed in the list are never removed here. */
export function syncNotePlaces(
  cities: string[],
  places: string[],
  fromNotes: ReadonlySet<string>,
  isDismissed: (place: string) => boolean,
): { cities: string[]; fromNotes: Set<string> } {
  const lower = (s: string) => s.toLowerCase();
  const wanted = new Set(places.map(lower));
  const kept = cities.filter(c => !fromNotes.has(lower(c)) || wanted.has(lower(c)));
  const nextFromNotes = new Set([...fromNotes].filter(p => wanted.has(p) && kept.some(c => lower(c) === p)));
  for (const place of places) {
    if (isDismissed(place)) continue;
    const overlaps = kept.some(c => lower(c).includes(lower(place)) || lower(place).includes(lower(c)));
    if (overlaps) continue;
    kept.push(place);
    nextFromNotes.add(lower(place));
  }
  return { cities: kept, fromNotes: nextFromNotes };
}
