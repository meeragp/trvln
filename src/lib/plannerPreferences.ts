import type { TripPreferences } from "@/components/TripInputForm";

type Shapeable = Partial<Pick<TripPreferences,
  "additionalNotes" | "extraNotes" | "departureCity" | "extraDepartures">> & { travelers?: string };

/** The preferences as the planner functions take them.
 *
 *  The form keeps the traveler's wish (the first step) and the "Anything
 *  else?" box (the last) apart, so neither fills the other. The planner reads
 *  them as one set of notes, the wish first.
 *
 *  Extra departure airports are tidied: blanks, repeats of the main airport
 *  and any left over from before the trip became a solo one are dropped. */
export function plannerPreferences<T extends Shapeable>(prefs: T): T {
  const wish = (prefs.additionalNotes ?? "").trim();
  const extra = (prefs.extraNotes ?? "").trim();
  const additionalNotes = wish && extra ? `${wish}\n\nAlso: ${extra}` : wish || extra;

  const main = (prefs.departureCity ?? "").trim().toLowerCase();
  const seen = new Set(main ? [main] : []);
  const extraDepartures = prefs.travelers === "solo" ? [] : (prefs.extraDepartures ?? [])
    .map(d => (typeof d === "string" ? d.trim() : ""))
    .filter(d => {
      const key = d.toLowerCase();
      if (!d || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const { extraNotes: _omit, ...rest } = prefs;
  return { ...rest, additionalNotes, extraDepartures } as T;
}

/** The preferences as one option sees them. An option set in its own place is
 *  about that place, so editing it or swapping a stop never pulls it back to
 *  the places the trip as a whole names. */
export function forOption<T extends { cities: string[] }>(prefs: T, option?: { destination?: string[] } | null): T {
  // 100 characters is what the planner functions take for a city.
  return option?.destination?.length ? { ...prefs, cities: option.destination.map(d => d.slice(0, 100)) } : prefs;
}
