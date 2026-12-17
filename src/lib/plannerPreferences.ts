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
