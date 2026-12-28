// The overview's telling of the trip: each day's few main
// things in the order they happen. It reads the same plan the Days tab does,
// so a stop the day leaves out (closed then) is left out of both.

import { activityKey, diningKey } from "@/lib/dayRoute";
import { daySections, stopRole } from "@/lib/dayView";
import { momentTarget } from "@/lib/tripPictures";
import type { AccommodationLocation, ItineraryData, TripMoment } from "@/types/itinerary";

export interface GlanceItem {
  key: string;
  name: string;
  /** The trip highlight this stop is, when it is one. */
  moment?: TripMoment;
}

export interface GlanceDay {
  dayIdx: number;
  /** True when a trip highlight is the day as a whole, not one stop on it. */
  highlight: boolean;
  /** The day's main things, in visit order, at most MAX_ITEMS. */
  items: GlanceItem[];
}

// More than this and the day stops being a summary.
const MAX_ITEMS = 4;

interface Options {
  moments?: TripMoment[] | null;
  /** Stops the day does not show, by route key. */
  skip?: ReadonlySet<string>;
}

export function glanceDays(data: ItineraryData, { moments, skip = new Set() }: Options = {}): GlanceDay[] {
  const byStop = new Map<string, TripMoment>();
  const wholeDays = new Set<number>();
  for (const m of moments ?? []) {
    const target = momentTarget(data, m);
    if (!target) continue;
    if (target.stopKey && !byStop.has(target.stopKey)) byStop.set(target.stopKey, m);
    else if (!target.stopKey) wholeDays.add(target.dayIdx);
  }
  const item = (key: string, name: string): GlanceItem => {
    const moment = byStop.get(key);
    return { key, name: moment?.title ?? name, ...(moment ? { moment } : {}) };
  };

  return data.days.map((day, d) => {
    const highlight = wholeDays.has(d);
    if (day.locked || day.generationFailed) return { dayIdx: d, highlight, items: [] };
    const stops: GlanceItem[] = [];
    const errands: GlanceItem[] = [];
    for (const it of daySections(day, d, skip).flatMap(s => s.items)) {
      const period = day.periods[it.periodIdx];
      if (it.kind === "activity") {
        const a = period.activities[it.itemIdx];
        (stopRole(a) === "logistics" ? errands : stops).push(item(activityKey(d, it.periodIdx, it.itemIdx), a.name));
        continue;
      }
      // A meal is only named when it is a highlight.
      (period.dining ?? []).forEach((o, i) => {
        const meal = item(diningKey(d, it.periodIdx, i), o.name);
        if (meal.moment && !skip.has(meal.key)) stops.push(meal);
      });
    }
    // Checking in or dropping bags is only news when nothing else happens.
    const all = stops.length ? stops : errands;
    // Highlights always make the cut; the rest fill what is left, in order.
    let room = MAX_ITEMS - all.filter(i => i.moment).length;
    return { dayIdx: d, highlight, items: all.filter(i => i.moment || room-- > 0) };
  });
}

const wordsOf = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The day's things its title does not already say ("Laguna Churup" on the
 *  "Laguna Churup Acclimatization Hike" day). */
export function beyondTitle(title: string, items: GlanceItem[]): GlanceItem[] {
  const said = new Set(wordsOf(title));
  return items.filter(i => !wordsOf(i.name).every(w => said.has(w)));
}

export interface GlanceBase {
  /** Where these days sleep; absent when the trip has one base, or the stays
   *  don't line up with the days. */
  location?: string;
  nights?: number;
  dayIdxs: number[];
}

/** The days grouped by where each night is spent. A day that moves on belongs
 *  to the place it ends in; the last day, with no night, to the last place. */
export function glanceBases(dayCount: number, accommodation: Pick<AccommodationLocation, "location" | "nights">[] | undefined): GlanceBase[] {
  const all = Array.from({ length: dayCount }, (_, i) => i);
  const stays = accommodation ?? [];
  const total = stays.reduce((n, s) => n + s.nights, 0);
  const usable = stays.length > 1
    && stays.every(s => s.location && Number.isInteger(s.nights) && s.nights > 0)
    && (total === dayCount || total === dayCount - 1);
  if (!usable) return [{ dayIdxs: all }];
  let from = 0;
  return stays.map((s, i) => {
    const to = i === stays.length - 1 ? dayCount : from + s.nights;
    const base = { location: s.location, nights: s.nights, dayIdxs: all.slice(from, to) };
    from = to;
    return base;
  });
}
