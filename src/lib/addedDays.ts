import type { ItineraryData } from "@/types/itinerary";

/** Days an edit left the trip longer or shorter by, on top of earlier edits. */
export const addedDaysAfter = (next: ItineraryData, previous: ItineraryData): number =>
  (previous.addedDays ?? 0) + next.days.length - previous.days.length;

/** The traveler's dates and length as an edited trip has them: a day added to
 *  the plan moves its end date out with it. A shorter plan keeps the dates. */
export function withAddedDays<T extends { endDate?: Date | string; durationDays?: number }>(
  prefs: T,
  data: Pick<ItineraryData, "addedDays"> | undefined,
): T {
  const added = data?.addedDays ?? 0;
  if (!(added > 0)) return prefs;
  const out = { ...prefs };
  if (prefs.durationDays) out.durationDays = prefs.durationDays + added;
  const end = prefs.endDate ? new Date(prefs.endDate) : undefined;
  if (end && !Number.isNaN(end.getTime())) {
    end.setDate(end.getDate() + added);
    out.endDate = end;
  }
  return out;
}
