// The overview's day-by-day summary: what each day holds, by part of the day,
// named and nothing more. It reads the same plan the Days tab does, so a stop
// the day leaves out (closed then) or that was swapped reads the same in both.

import { mainDiningIdx, activityKey, diningKey } from "@/lib/dayRoute";
import { daySections, stopRole } from "@/lib/dayView";
import { momentTarget } from "@/lib/tripPictures";
import type { AccommodationLocation, ItineraryData, TripMoment } from "@/types/itinerary";

export interface GlanceItem {
  key: string;
  name: string;
  /** The trip highlight this stop is, when it is one. */
  moment?: TripMoment;
}

export interface GlancePart {
  label: string;
  items: GlanceItem[];
}

export interface GlanceDay {
  dayIdx: number;
  /** Highlights that are the day as a whole rather than one stop on it. */
  wholeDay: TripMoment[];
  parts: GlancePart[];
}

interface Options {
  moments?: TripMoment[] | null;
  /** Stops the day does not show, by route key. */
  skip?: ReadonlySet<string>;
  /** Swapped stops' new names, by route key. */
  names?: ReadonlyMap<string, string>;
}

export function glanceDays(data: ItineraryData, { moments, skip = new Set(), names = new Map() }: Options = {}): GlanceDay[] {
  const byStop = new Map<string, TripMoment>();
  const byDay = new Map<number, TripMoment[]>();
  for (const m of moments ?? []) {
    const target = momentTarget(data, m);
    if (!target) continue;
    if (target.stopKey && !byStop.has(target.stopKey)) byStop.set(target.stopKey, m);
    else byDay.set(target.dayIdx, [...(byDay.get(target.dayIdx) ?? []), m]);
  }
  // A swapped stop is a different place, so no longer the highlight.
  const item = (key: string, name: string, prefix = ""): GlanceItem => {
    const moment = names.has(key) ? undefined : byStop.get(key);
    return { key, name: moment ? moment.title : prefix + (names.get(key) ?? name), ...(moment ? { moment } : {}) };
  };

  return data.days.map((day, d) => {
    if (day.locked || day.generationFailed) return { dayIdx: d, wholeDay: byDay.get(d) ?? [], parts: [] };
    const parts = daySections(day, d, skip).flatMap((section): GlancePart[] => {
      const stops: GlanceItem[] = [];
      const errands: GlanceItem[] = [];
      let dinner: GlanceItem | undefined;
      for (const it of section.items) {
        const period = day.periods[it.periodIdx];
        if (it.kind === "activity") {
          const a = period.activities[it.itemIdx];
          const key = activityKey(d, it.periodIdx, it.itemIdx);
          (stopRole(a) === "logistics" ? errands : stops).push(item(key, a.name));
          continue;
        }
        const dining = period.dining ?? [];
        // A meal is only named when it is a highlight, or is the evening.
        dining.forEach((o, i) => {
          const key = diningKey(d, it.periodIdx, i);
          if (byStop.has(key) && !names.has(key) && !skip.has(key)) stops.push(item(key, o.name));
        });
        const main = mainDiningIdx(dining, i => skip.has(diningKey(d, it.periodIdx, i)));
        if (main >= 0 && period.label.toLowerCase() === "evening") {
          dinner = item(diningKey(d, it.periodIdx, main), dining[main].name, "Dinner: ");
        }
      }
      // Checking in or dropping bags is only news when nothing else happens.
      const items = stops.length ? stops : dinner ? [...errands, dinner] : errands;
      return items.length ? [{ label: section.label, items }] : [];
    });
    return { dayIdx: d, wholeDay: byDay.get(d) ?? [], parts };
  });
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
